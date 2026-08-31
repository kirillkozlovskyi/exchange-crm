import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class NotificationsService {
  constructor(private prisma: PrismaService) {}

  /**
   * Сповіщення всім активним адмінам (центр сповіщень у хедері). Fire-and-forget:
   * помилка запису не має валити основну операцію (закриття зміни, велика оп. тощо).
   */
  async notifyAdmins(message: string) {
    try {
      const admins = await this.prisma.user.findMany({
        where: { role: 'ADMIN', active: true },
        select: { id: true },
      });
      if (!admins.length) return;
      await this.prisma.notification.createMany({
        data: admins.map((a) => ({ userId: a.id, message })),
      });
    } catch {
      /* мовчазно ігноруємо — сповіщення не критичні */
    }
  }

  /**
   * Сповіщення конкретним користувачам. Fire-and-forget, як і notifyAdmins:
   * зміна курсу не має падати через збій запису сповіщення.
   */
  async notifyUsers(userIds: number[], message: string, kind?: string) {
    try {
      const ids = Array.from(new Set(userIds)).filter((id) => Number.isFinite(id));
      if (!ids.length) return;
      await this.prisma.notification.createMany({
        data: ids.map((userId) => ({ userId, message, kind: kind ?? null })),
      });
    } catch {
      /* мовчазно ігноруємо — сповіщення не критичні */
    }
  }

  /**
   * Касирам, у яких ЗАРАЗ відкрита зміна на цій точці. Саме така адресація
   * потрібна для зміни курсу: сповіщення має прийти на всі відкриті каси
   * точки, і не турбувати тих, хто вже закрився чи працює на іншій точці.
   */
  async notifyOpenShiftCashiers(exchangePointId: number, message: string, kind?: string) {
    try {
      const shifts = await this.prisma.shift.findMany({
        where: { status: 'OPEN', cashDesk: { exchangePointId } },
        select: { openedById: true },
      });
      await this.notifyUsers(shifts.map((s) => s.openedById), message, kind);
    } catch {
      /* мовчазно ігноруємо */
    }
  }

  async getUnread(userId: number) {
    return this.prisma.notification.findMany({
      where: { userId, read: false },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Повний журнал сповіщень користувача (прочитані теж). Тост зникає з екрана,
   * і касир не мав де подивитись, що саме приходило — звідси журнал.
   */
  async getAll(userId: number, limit = 100) {
    const take = Math.min(Math.max(Math.trunc(limit) || 100, 1), 500);
    return this.prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take,
    });
  }

  async markRead(id: number, userId: number) {
    return this.prisma.notification.updateMany({
      where: { id, userId },
      data: { read: true },
    });
  }

  async markAllRead(userId: number) {
    return this.prisma.notification.updateMany({
      where: { userId, read: false },
      data: { read: true },
    });
  }
}
