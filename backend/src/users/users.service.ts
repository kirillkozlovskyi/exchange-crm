import { Injectable, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import * as bcrypt from 'bcryptjs';

@Injectable()
export class UsersService {
  constructor(private prisma: PrismaService) {}

  // Архів = active:false (вхід заблоковано в AuthService і JwtStrategy).
  async findAll(archived = false) {
    return this.prisma.user.findMany({
      where: { active: !archived },
      select: { id: true, name: true, login: true, role: true, active: true, exchangePointId: true, exchangePoint: true },
      orderBy: { name: 'asc' },
    });
  }

  async findOne(id: number) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, name: true, login: true, role: true, exchangePointId: true, exchangePoint: true },
    });
    if (!user) throw new NotFoundException('Користувача не знайдено');
    return user;
  }

  async create(dto: { name: string; login: string; password: string; role: string; exchangePointId?: number }) {
    const exists = await this.prisma.user.findUnique({ where: { login: dto.login } });
    if (exists) throw new ConflictException(exists.active ? 'Логін вже зайнятий' : 'Логін вже зайнятий користувачем з архіву');
    const passwordHash = await bcrypt.hash(dto.password, 10);
    return this.prisma.user.create({
      // Новий користувач змінює виданий пароль при першому вході.
      data: { name: dto.name, login: dto.login, passwordHash, role: dto.role as any, exchangePointId: dto.exchangePointId, mustChangePassword: true },
      select: { id: true, name: true, login: true, role: true, exchangePointId: true },
    });
  }

  async update(id: number, dto: { name?: string; role?: string; exchangePointId?: number; password?: string; active?: boolean }) {
    const data: any = {};
    if (dto.name) data.name = dto.name;
    if (dto.role) data.role = dto.role;
    if (dto.exchangePointId !== undefined) data.exchangePointId = dto.exchangePointId;
    // Скидання пароля адміном → користувач змінює його при наступному вході.
    if (dto.password) { data.passwordHash = await bcrypt.hash(dto.password, 10); data.mustChangePassword = true; }
    // Деактивація діє миттєво: JwtStrategy звіряє active на кожен запит.
    if (dto.active !== undefined) data.active = dto.active;

    return this.prisma.user.update({
      where: { id },
      data,
      select: { id: true, name: true, login: true, role: true, active: true, exchangePointId: true },
    });
  }

  async remove(id: number, currentUserId: number) {
    // Інакше адмін сам себе викидає з системи (і може лишитись без жодного адміна).
    if (id === currentUserId) throw new BadRequestException('Не можна видалити власний обліковий запис');
    const user = await this.prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!user) throw new NotFoundException('Користувача не знайдено');
    try {
      // Сповіщення — лише особиста скринька юзера, зносимо разом із ним.
      // Решта зв'язків (зміни, операції, курси, передачі…) — фінансова історія:
      // FK без каскаду свідомо не дає її осиротити.
      await this.prisma.$transaction([
        this.prisma.notification.deleteMany({ where: { userId: id } }),
        this.prisma.user.delete({ where: { id } }),
      ]);
    } catch (e) {
      // Є робоча історія → не видаляємо (зламали б звіти), а переносимо в архів.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003') {
        await this.prisma.user.update({ where: { id }, data: { active: false } });
        return { id, archived: true };
      }
      throw e;
    }
    return { id, archived: false };
  }
}
