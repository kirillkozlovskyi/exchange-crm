import { BadRequestException } from '@nestjs/common';
import type { BonusConfig } from '../settings/settings.service';

// Чисті хелпери бонусної програми — спільні для CustomersService,
// OperationsService і CashMovementsService (без DI, приймають prisma або tx).

/**
 * Нормалізація українського номера до 380XXXXXXXXX, щоб «067 123 45 67»,
 * «+380671234567» і «80671234567» були одним клієнтом. Повертає null, якщо
 * це не схоже на номер (тоді касир має виправити ввід).
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (/^380\d{9}$/.test(d)) return d;
  if (/^80\d{9}$/.test(d)) return '3' + d;
  if (/^0\d{9}$/.test(d)) return '38' + d;
  return null;
}

/**
 * Скільки «сотень» у сумі операції — у ЇЇ валюті (100 USD, 100 EUR, 100 PLN —
 * однаково). Округлення до найближчої (рішення власника 2026-12-28):
 * 249 → 2, 250 → 3, 50 → 1, 49 → 0.
 */
export function bonusUnits(amount: number): number {
  return Math.round(Math.abs(Number(amount) || 0) / 100);
}

/** Бонус ₴ = ставка адміна × «сотні» суми операції (0, якщо програма вимкнена). */
export function computeBonus(cfg: BonusConfig, amount: number): number {
  if (!cfg.enabled || !(cfg.value > 0)) return 0;
  return Math.round(bonusUnits(amount) * cfg.value * 100) / 100;
}

/**
 * Нараховано / видано / баланс клієнта + лічильник «наліпок»: операцій від
 * останньої видачі (до першої видачі — разом із наліпками паперової картки).
 * Скасовані документи не рахуються — сторно видачі повертає лічильник назад.
 */
export async function getCustomerBalance(db: any, customerId: number) {
  const [customer, acc, paid, lastPayout] = await Promise.all([
    db.customer.findUnique({ where: { id: customerId }, select: { initialOps: true, initialBonus: true } }),
    db.operation.aggregate({
      where: { customerId, cancelled: false },
      _sum: { bonusAmount: true },
    }),
    db.cashMovement.aggregate({
      where: { customerId, cancelled: false },
      _sum: { amount: true },
    }),
    db.cashMovement.findFirst({
      where: { customerId, cancelled: false },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    }),
  ]);
  // Наліпка = операція, за яку нараховано бонус: дрібний обмін (< 50) з 0 ₴
  // до видачі не наближає.
  const opsSince = await db.operation.count({
    where: { customerId, cancelled: false, bonusAmount: { gt: 0 }, ...(lastPayout ? { createdAt: { gt: lastPayout.createdAt } } : {}) },
  });
  const accrued = Number(acc._sum.bonusAmount ?? 0) + Number(customer?.initialBonus ?? 0);
  const paidOut = Number(paid._sum.amount ?? 0);
  return {
    accrued,
    paidOut,
    balance: Math.round((accrued - paidOut) * 100) / 100,
    opsSincePayout: opsSince + (lastPayout ? 0 : Number(customer?.initialOps ?? 0)),
  };
}

/** Скільки ще операцій до видачі (0 — можна видавати). */
export function opsLeftToPayout(cfg: BonusConfig, opsSincePayout: number): number {
  return Math.max(0, (cfg.minOps || 0) - opsSincePayout);
}

/** Знайти клієнта за телефоном або створити (офлайн-синк приносить лише телефон). */
export async function findOrCreateCustomerByPhone(db: any, rawPhone: string) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new BadRequestException('Некоректний номер телефону клієнта');
  const c = await db.customer.upsert({ where: { phone }, update: {}, create: { phone } });
  return (await linkPendingTelegram(db, c)) ?? c;
}

/**
 * Людина раніше поділилась цим номером з ботом, а касир щойно додав клієнта
 * (або виправив йому номер) — привʼязуємо її чат. Повертає оновленого клієнта
 * або null, якщо привʼязувати нічого. Один чат — один клієнт.
 */
export async function linkPendingTelegram(db: any, customer: { id: number; phone: string; telegramChatId?: string | null }) {
  if (customer.telegramChatId) return null;
  const pending = await db.telegramContact.findFirst({ where: { phone: customer.phone }, orderBy: { createdAt: 'desc' } });
  if (!pending) return null;
  await db.customer.updateMany({ where: { telegramChatId: pending.chatId }, data: { telegramChatId: null } });
  const updated = await db.customer.update({ where: { id: customer.id }, data: { telegramChatId: pending.chatId } });
  await db.telegramContact.delete({ where: { chatId: pending.chatId } });
  return updated;
}
