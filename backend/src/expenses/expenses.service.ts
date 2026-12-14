import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { valueCash } from '../common/cash-value.util';

// Витрати точки (оренда, зарплати, комунальні тощо). Віднімаються від валового
// прибутку у Фінансах, щоб бачити чистий результат.
//
// Скасування — СТОРНО, не видалення: документ лишається в журналі з поміткою,
// але ніде не рахується. Витрата впливає на фінанси точки, тож її зникнення
// без сліду неможливо ні пояснити («де оренда 4 500?»), ні відкотити. Те саме
// правило діє для Operation / UsdtOperation / CashMovement.
@Injectable()
export class ExpensesService {
  constructor(private prisma: PrismaService) {}

  private range(date?: string): { gte: Date; lte: Date } | undefined {
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
    return { gte: new Date(date + 'T00:00:00'), lte: new Date(date + 'T23:59:59.999') };
  }

  // Журнал показує і сторновані (фронт малює їх закресленими) — у цьому й сенс
  // сторно: слід лишається. Підсумки їх не беруть (див. sumByPoint).
  async findAll(params: { pointId?: number; date?: string } = {}) {
    const dateRange = this.range(params.date);
    return this.prisma.expense.findMany({
      where: {
        ...(params.pointId ? { exchangePointId: params.pointId } : {}),
        ...(dateRange ? { date: dateRange } : {}),
      },
      // За часом ЗАПИСУ (новіші зверху): id зростає з кожним записом, а date —
      // дата витрати (можна заднім числом, у ручних — завжди 12:00).
      orderBy: { id: 'desc' },
      take: dateRange ? undefined : 500,
      include: { exchangePoint: { select: { name: true } } },
    });
  }

  async create(dto: { amount: number; currency?: string; category: string; note?: string; exchangePointId: number; date?: string }) {
    const amount = Number(dto.amount);
    if (!(amount > 0)) throw new BadRequestException('Сума витрати має бути більшою за 0');
    if (!dto.category?.trim()) throw new BadRequestException('Вкажіть категорію витрати');
    if (!dto.exchangePointId) throw new BadRequestException('Вкажіть точку');
    // Витрата у валюті: Фінанси віднімають ₴-еквівалент за ПОТОЧНИМ курсом
    // продажу точки (навіть для заднього числа — історичних курсів тут не беремо).
    const currency = dto.currency?.trim() || 'UAH';
    let uah = amount;
    if (currency !== 'UAH') {
      const rates = await this.prisma.rate.findMany({
        where: { exchangePointId: dto.exchangePointId, status: 'ACTIVE' },
      });
      const v = valueCash(currency, amount, rates);
      if (!v) throw new BadRequestException(`Немає курсу продажу для оцінки ${currency} — задайте курс точки`);
      uah = Math.round(v.uah * 100) / 100;
    }
    return this.prisma.expense.create({
      data: {
        amount: uah,
        currency,
        currencyAmount: currency === 'UAH' ? null : amount,
        category: dto.category.trim(),
        note: dto.note?.trim() || null,
        exchangePointId: dto.exchangePointId,
        ...(dto.date && /^\d{4}-\d{2}-\d{2}$/.test(dto.date) ? { date: new Date(dto.date + 'T12:00:00') } : {}),
      },
    });
  }

  /** Сторно витрати. Повторне сторно — помилка, щоб не затирати автора й час. */
  async cancel(id: number, note?: string) {
    const exists = await this.prisma.expense.findUnique({ where: { id } });
    if (!exists) throw new NotFoundException('Витрату не знайдено');
    if (exists.cancelled) throw new BadRequestException('Цю витрату вже скасовано');
    return this.prisma.expense.update({
      where: { id },
      data: { cancelled: true, cancelNote: note?.trim() || null, cancelledAt: new Date() },
    });
  }

  /**
   * Витрати за період списком (дата + сума) — для денної серії на «Огляді».
   * Групування по днях робить FinanceService: тут не знаємо ні його ключа дня,
   * ні часового поясу звіту.
   */
  async listForSeries(from: Date, to: Date): Promise<{ date: Date; amount: unknown }[]> {
    return this.prisma.expense.findMany({
      where: { date: { gte: from, lte: to }, cancelled: false },
      select: { date: true, amount: true },
    });
  }

  /** Сума витрат по точках за період — для Фінансів. Повертає { [pointId]: сума }. */
  async sumByPoint(from: Date, to: Date): Promise<Record<number, number>> {
    const rows = await this.prisma.expense.groupBy({
      by: ['exchangePointId'],
      // Сторновані витрати не зменшують прибуток — відсічка на рівні запиту.
      where: { date: { gte: from, lte: to }, cancelled: false },
      _sum: { amount: true },
    });
    const map: Record<number, number> = {};
    for (const r of rows) map[r.exchangePointId] = Number(r._sum.amount ?? 0);
    return map;
  }
}
