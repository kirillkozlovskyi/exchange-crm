import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { TelegramService } from '../telegram/telegram.service';
import { getCustomerBalance, linkPendingTelegram, normalizePhone } from './bonus';

// Паперова картка клієнта — максимум 12 наліпок. Більше попередніх операцій
// перенести не можна (разом із уже доданими), тож бонус за них не перевищить
// ставка × 12: касир не може «намалювати» клієнту великий баланс і видати його.
export const MAX_PRIOR_OPS = 12;

@Injectable()
export class CustomersService {
  constructor(private prisma: PrismaService, private settings: SettingsService, @Optional() private telegram?: TelegramService) {}

  // Сам chat id назовні не віддаємо — лише ознаку «клієнт підключив бота».
  private async withBalance<T extends { id: number; telegramChatId?: string | null }>({ telegramChatId, ...c }: T) {
    return { ...c, telegramLinked: !!telegramChatId, ...(await getCustomerBalance(this.prisma, c.id)) };
  }

  // Пошук для касира: за частиною імені або за цифрами телефону.
  async search(q: string) {
    const text = String(q ?? '').trim();
    if (text.length < 2) return [];
    const digits = text.replace(/\D/g, '');
    // «067123…» зберігається як «38067123…» — відкидаємо провідний 0/80/380,
    // щоб пошук за частиною номера в будь-якому форматі знаходив клієнта.
    const phonePart = digits.replace(/^(380|80|0)/, '');
    const or: any[] = [{ name: { contains: text, mode: 'insensitive' } }];
    if (phonePart.length >= 2) or.push({ phone: { contains: phonePart } });
    const found = await this.prisma.customer.findMany({
      where: { OR: or },
      orderBy: { name: 'asc' },
      take: 10,
    });
    return Promise.all(found.map((c) => this.withBalance(c)));
  }

  // initialOps — наліпки з паперової картки клієнта (переносить касир).
  async create(dto: { name?: string; phone: string; initialOps?: number }) {
    const phone = normalizePhone(dto.phone);
    if (!phone) throw new BadRequestException('Некоректний номер телефону (приклад: 067 123 45 67)');
    const name = dto.name?.trim() || null;
    const existing = await this.prisma.customer.findUnique({ where: { phone } });
    if (existing)
      throw new ConflictException({
        message: `Клієнт з цим номером уже є${existing.name ? `: ${existing.name}` : ''}`,
        customer: await this.withBalance(existing),
      });
    const initialOps = Math.floor(Number(dto.initialOps ?? 0));
    if (!Number.isFinite(initialOps) || initialOps < 0)
      throw new BadRequestException('Кількість попередніх операцій має бути цілим числом від 0');
    if (initialOps > MAX_PRIOR_OPS)
      throw new BadRequestException(`Попередніх операцій — не більше ${MAX_PRIOR_OPS} (як наліпок на картці)`);
    // Бонус за старі наліпки — знімок за поточною ставкою (лише «фіксовано за
    // операцію»: у режимі % сума старих операцій невідома).
    const cfg = await this.settings.getBonusConfig();
    const initialBonus = initialOps > 0 && cfg.enabled && cfg.mode === 'FIXED'
      ? Math.round(initialOps * cfg.value * 100) / 100 : 0;
    const created = await this.prisma.customer.create({ data: { phone, name, initialOps, initialBonus } });
    return this.withBalance((await this.linkTelegram(created)) ?? created);
  }

  /**
   * Додати попередні операції (зроблені до системи) вже доданому клієнту.
   * Лише до першої видачі: вони зараховуються тільки в перший цикл, а після
   * видачі лічильник уже почався з нуля. Бонус за них — знімок за поточною
   * ставкою (у режимі % — 0 ₴, сума старих операцій невідома).
   */
  async addPriorOps(id: number, count: number) {
    const current = await this.findOne(id);
    // Дробове не округлюємо мовчки — касир міг помилитися з числом.
    const n = Number(count);
    if (!Number.isInteger(n) || n < 1)
      throw new BadRequestException('Вкажіть кількість операцій від 1');
    const already = Number(current.initialOps ?? 0);
    if (already + n > MAX_PRIOR_OPS)
      throw new BadRequestException(
        `Попередніх операцій разом — не більше ${MAX_PRIOR_OPS} (як наліпок на картці); уже додано ${already}, можна ще ${Math.max(0, MAX_PRIOR_OPS - already)}`,
      );
    const payouts = await this.prisma.cashMovement.count({ where: { customerId: id, cancelled: false } });
    if (payouts > 0)
      throw new BadRequestException('Клієнт уже отримував кешбек — попередні операції можна додати лише до першої видачі');
    const cfg = await this.settings.getBonusConfig();
    const bonus = cfg.enabled && cfg.mode === 'FIXED' ? Math.round(n * cfg.value * 100) / 100 : 0;
    return this.withBalance(await this.prisma.customer.update({
      where: { id },
      data: { initialOps: { increment: n }, initialBonus: { increment: bonus } },
    }));
  }

  async findOne(id: number) {
    const c = await this.prisma.customer.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Клієнта не знайдено');
    return this.withBalance(c);
  }

  // Адмін: усі клієнти з балансом і кількістю операцій.
  async findAll() {
    const list = await this.prisma.customer.findMany({
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { operations: { where: { cancelled: false } } } } },
    });
    return Promise.all(
      list.map(async ({ _count, ...c }) => ({ ...(await this.withBalance(c)), operationsCount: _count.operations })),
    );
  }

  // Адмін: історія нарахувань і видач клієнта.
  async history(id: number) {
    await this.findOne(id);
    const [operations, payouts] = await Promise.all([
      this.prisma.operation.findMany({
        where: { customerId: id },
        orderBy: { createdAt: 'desc' },
        select: { id: true, number: true, type: true, currency: true, amount: true, totalUah: true, bonusAmount: true, cancelled: true, createdAt: true },
      }),
      this.prisma.cashMovement.findMany({
        where: { customerId: id },
        orderBy: { createdAt: 'desc' },
        select: { id: true, number: true, amount: true, cancelled: true, createdAt: true, createdBy: { select: { name: true } } },
      }),
    ]);
    return { operations, payouts };
  }

  async update(id: number, dto: { name?: string; phone?: string }) {
    const current = await this.findOne(id);
    const data: { name?: string | null; phone?: string; telegramChatId?: null } = {};
    if (dto.name !== undefined) data.name = dto.name.trim() || null;
    if (dto.phone !== undefined) {
      const phone = normalizePhone(dto.phone);
      if (!phone) throw new BadRequestException('Некоректний номер телефону');
      const other = await this.prisma.customer.findUnique({ where: { phone } });
      if (other && other.id !== id) throw new ConflictException('Цей номер уже має інший клієнт');
      data.phone = phone;
      // Інший номер — інша людина: чат, привʼязаний через старий (можливо,
      // помилковий) номер, відвʼязуємо, інакше вона й далі отримувала б
      // повідомлення про обміни цього клієнта.
      if (phone !== current.phone) data.telegramChatId = null;
    }
    const updated = await this.prisma.customer.update({ where: { id }, data });
    return this.withBalance((data.phone ? await this.linkTelegram(updated) : null) ?? updated);
  }

  /** Привʼязати чат, якщо людина вже ділилась цим номером з ботом, і привітати її там. */
  private async linkTelegram(c: { id: number; phone: string; name?: string | null; telegramChatId?: string | null }) {
    const linked = await linkPendingTelegram(this.prisma, c);
    if (linked?.telegramChatId) {
      // Галочка «Імʼя клієнта» в адмінці діє на всі повідомлення бота.
      const name = (await this.settings.getBonusNotifyConfig()).showName ? linked.name : null;
      void this.telegram?.sendToChat(linked.telegramChatId,
        `🎁 ${name ? `${name}, вас` : 'Вас'} додано в бонусну програму. Тепер тут з'являтимуться ваші бонуси після кожного обміну.`,
      ).catch(() => {});
    }
    return linked;
  }
}
