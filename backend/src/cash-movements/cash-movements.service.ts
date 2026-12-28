import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { format } from 'date-fns';
import { shiftCashBalance, confirmedTransfersNetForDesk } from '../common/shift-ledger.util';
import { nextDocNumber } from '../common/number-seq.util';
import { CashBankService } from '../cash-bank/cash-bank.service';
import { SettingsService } from '../settings/settings.service';
import { ProfitService } from '../profit/profit.service';
import { valueCash } from '../common/cash-value.util';
import { getCustomerBalance, opsLeftToPayout } from '../customers/bonus';
import { payoutAdminMessage, payoutMessage } from '../customers/bonus-message';
import { TelegramService } from '../telegram/telegram.service';

type Direction = 'IN' | 'OUT';

@Injectable()
export class CashMovementsService {
  constructor(
    private prisma: PrismaService,
    private cashBank: CashBankService,
    private settings: SettingsService,
    private profit: ProfitService,
    private telegram?: TelegramService,
  ) {}

  // Окрема нумерація для підкріплень (REP-) та інкасацій (INC-).
  private async generateNumber(direction: Direction) {
    const date = format(new Date(), 'yyyyMMdd');
    const prefix = direction === 'IN' ? 'REP' : 'INC';
    const seq = await nextDocNumber(
      this.prisma,
      direction === 'IN' ? 'cash_movement_in_seq' : 'cash_movement_out_seq',
    );
    return `${prefix}-${date}-${String(seq).padStart(4, '0')}`;
  }

  // Касир створює рух готівки на відкритій зміні своєї каси.
  //  • IN  (підкріплення) — готівка приходить, перевірка залишку не потрібна.
  //  • OUT (інкасація) — готівка йде, перевіряємо достатній залишок.
  async create(
    dto: {
      shiftId: number;
      direction: Direction;
      currency: string;
      amount: number;
      source?: string;
      counterparty?: string; // 'BANK' | 'EXTERNAL' — контрагент руху
      note?: string;
      // Джерело «Кешбек/Витрата»: одночасно зі списанням готівки заводить
      // Expense (щоб не забувати другий документ — інкасація+витрата окремо
      // ламали касу, коли хтось ставив лише витрату без інкасації).
      expenseCategory?: string;
      // Джерело «Дохід» у підкріпленні: плата за послугу (перевірка валюти) —
      // готівка приходить без зустрічної видачі, тож уся сума йде в прибуток.
      incomeCategory?: string;
      // Видача бонусу клієнту: лише разом із «Кешбек» і лише в гривні;
      // сума не може перевищувати його бонусний баланс.
      customerId?: number | null;
    },
    userId: number,
  ) {
    const amount = Number(dto.amount);
    const direction: Direction = dto.direction === 'IN' ? 'IN' : 'OUT';
    // Банк можна вимкнути в налаштуваннях — тоді жоден рух не чіпає банк, навіть
    // якщо клієнт (стара вкладка, прямий запит) надішле counterparty=BANK.
    const bankEnabled = await this.settings.getCashBankEnabled();
    const counterparty = dto.counterparty === 'BANK' && bankEnabled ? 'BANK' : 'EXTERNAL';
    if (!dto.currency) throw new BadRequestException('Не вказано валюту');
    if (!(amount > 0)) throw new BadRequestException('Сума має бути більшою за 0');

    const expenseCategory = dto.expenseCategory?.trim();
    if (expenseCategory) {
      if (direction !== 'OUT')
        throw new BadRequestException('Витрата з каси можлива лише разом з інкасацією (OUT)');
    }

    // Дохід — дзеркало витрати: лише підкріплення (IN). Валюта — будь-яка з каси:
    // це фізична готівка, що прийшла/пішла; у ₴/$ оцінюємо через valueCash.
    const incomeCategory = dto.incomeCategory?.trim();
    if (incomeCategory) {
      if (direction !== 'IN')
        throw new BadRequestException('Дохід можливий лише разом з підкріпленням (IN)');
    }

    const customerId = dto.customerId ? Number(dto.customerId) : null;
    if (customerId) {
      if (direction !== 'OUT' || expenseCategory !== 'Кешбек')
        throw new BadRequestException('Бонус клієнту видається лише інкасацією «Кешбек»');
      if (dto.currency !== 'UAH')
        throw new BadRequestException('Бонус видається лише в гривні');
    }

    const shift = await this.prisma.shift.findUnique({
      where: { id: dto.shiftId },
      include: { operations: true, cashMovements: true, usdtOperations: true, cashDesk: true },
    });
    if (!shift) throw new NotFoundException('Зміну не знайдено');
    if (shift.status !== 'OPEN')
      throw new BadRequestException('Рух готівки можливий лише при відкритій зміні');

    if (direction === 'OUT') {
      // Поточний залишок каси — єдиний ledger-розрахунок (операції + рух готівки +
      // USDT-готівка + передачі), той самий, що бачить касир на екрані.
      const available = shiftCashBalance(
        {
          startBalance: shift.startBalance as Record<string, number>,
          operations: shift.operations,
          cashMovements: shift.cashMovements,
          usdtOperations: shift.usdtOperations as any,
        },
        await confirmedTransfersNetForDesk(this.prisma, shift.cashDeskId, shift.openedAt),
      );
      const have = available[dto.currency] ?? 0;
      if (have < amount) {
        throw new BadRequestException(
          `Недостатньо ${dto.currency}: в касі ${have.toFixed(2)}, інкасуєте ${amount.toFixed(2)}`,
        );
      }
    }

    const number = await this.generateNumber(direction);

    // Рух банку (контрагент BANK), рух готівки каси і супутня витрата — ОДНА
    // транзакція: якщо щось впаде (напр., гонка нумерації), усе відкотиться
    // разом, і каса/фінанси не розʼїдуться.
    const created = await this.prisma.$transaction(async (tx) => {
      if (customerId) {
        // Блокуємо рядок клієнта: дві одночасні видачі не мають обидві пройти
        // перевірку балансу й видати більше, ніж нараховано.
        const locked = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM "Customer" WHERE id = ${customerId} FOR UPDATE`;
        if (!locked.length) throw new BadRequestException('Клієнта не знайдено');
        const { balance, opsSincePayout } = await getCustomerBalance(tx, customerId);
        const cfg = await this.settings.getBonusConfig();
        const left = opsLeftToPayout(cfg, opsSincePayout);
        if (left > 0)
          throw new BadRequestException(
            `Кешбек можна видати після ${cfg.minOps} операцій: у клієнта ${opsSincePayout}, ще ${left}`,
          );
        if (amount > balance + 0.004)
          throw new BadRequestException(
            `Бонусний баланс клієнта ${balance.toFixed(2)} ₴ — не можна видати ${amount.toFixed(2)} ₴`,
          );
      }

      if (counterparty === 'BANK') {
        await this.cashBank.applyForCashMovement(
          {
            direction,
            currency: dto.currency,
            amount,
            cashDeskId: shift.cashDeskId,
            userId,
            note: dto.note,
          },
          tx,
        );
      }

      // Кешбек/Витрата: готівка йде БЕЗ зустрічного надходження — реальний
      // збиток зміни. Дохід (перевірка валюти) — те саме дзеркально: готівка
      // приходить без зустрічної видачі, тож уся сума є прибутком.
      // Оцінка в ₴/$ — valueCash (поточні курси продажу точки; гривня як є).
      let profit: number | null = null;
      let profitUsd: number | null = null;
      let valueUah = amount;
      if (expenseCategory || incomeCategory) {
        const rates = await tx.rate.findMany({
          where: { exchangePointId: shift.cashDesk.exchangePointId, status: 'ACTIVE' },
        });
        const v = valueCash(dto.currency, amount, rates);
        if (!v) throw new BadRequestException(`Немає курсу продажу для оцінки ${dto.currency} — задайте курс точки`);
        const sign = incomeCategory ? 1 : -1;
        valueUah = v.uah;
        profit = sign * v.uah;
        profitUsd = sign * v.usd;
      }

      // Витрату створюємо ПЕРЕД рухом, щоб зберегти її id у русі: сторно має
      // знати, який саме документ витрати прибрати разом із рухом.
      const expense = expenseCategory
        ? await tx.expense.create({
            data: {
              // Фінанси віднімають ₴; оригінал у валюті — поруч.
              amount: Math.round(valueUah * 100) / 100,
              currency: dto.currency,
              currencyAmount: dto.currency === 'UAH' ? null : amount,
              category: expenseCategory,
              note: dto.note?.trim() || null,
              exchangePointId: shift.cashDesk.exchangePointId,
            },
          })
        : null;

      return tx.cashMovement.create({
        data: {
          number,
          direction,
          currency: dto.currency,
          amount,
          source: dto.source,
          counterparty,
          note: dto.note,
          expenseCategory: expenseCategory || null,
          incomeCategory: incomeCategory || null,
          expenseId: expense?.id ?? null,
          profit,
          profitUsd,
          shiftId: shift.id,
          cashDeskId: shift.cashDeskId,
          createdById: userId,
          customerId,
        },
        include: { createdBy: { select: { name: true } } },
      });
    });
    // Видача кешбеку → клієнту в Telegram (fire-and-forget: збій бота не
    // скасовує вже проведену видачу).
    if (customerId) void this.notifyPayout(customerId, Number(created.amount), created.createdAt, (created as any).createdBy?.name ?? null).catch(() => {});
    return created;
  }

  // Клієнту — якщо сповіщення ввімкнені й чат привʼязаний; адміну (чат
  // власника з налаштувань Telegram) — про кожну видачу, як контроль каси.
  private async notifyPayout(customerId: number, amount: number, at: Date, cashier: string | null) {
    if (!this.telegram) return;
    const c = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { name: true, phone: true, telegramChatId: true } });
    if (!c) return;
    const [bal, bonusCfg, cfg] = await Promise.all([
      getCustomerBalance(this.prisma, customerId), this.settings.getBonusConfig(), this.settings.getBonusNotifyConfig(),
    ]);
    await Promise.all([
      this.telegram.send(payoutAdminMessage(c, amount, bal.balance, cashier, new Date(at))),
      cfg.enabled && c.telegramChatId
        ? this.telegram.sendToChat(c.telegramChatId, payoutMessage(cfg, c.name, amount, bal, bonusCfg.minOps, new Date(at)))
        : null,
    ]);
  }

  /**
   * Сторно помилкового руху готівки (класика: касир увів витрату 100 000 ₴
   * замість 1 000 — каса й прибуток зміни розʼїжджаються з реальністю).
   * Документ лишається в журналі як скасований, але ніде не рахується: каса,
   * прибуток зміни й позиція WAC пропускають cancelled. Те, що не відкотиться
   * саме, відкочуємо тут і в одній транзакції:
   *   • контрагент «Карта» — зворотний рух банку (гроші повертаються на карту);
   *   • кешбек/витрата — прибираємо створений разом документ Expense, інакше
   *     він лишився б у витратах точки й далі псував фінанси.
   * Лише при ВІДКРИТІЙ зміні: у закритої підсумки (прибуток, кінцевий залишок,
   * перенесена собівартість) уже збережені, і сторно їх не перерахує.
   */
  async storno(id: number, userId: number, note?: string) {
    const m = await this.prisma.cashMovement.findUnique({
      where: { id },
      include: {
        shift: { include: { operations: true, cashMovements: true, usdtOperations: true } },
        cashDesk: true,
      },
    });
    if (!m) throw new NotFoundException('Рух готівки не знайдено');
    if (m.cancelled) throw new BadRequestException('Цей рух готівки вже скасовано');
    if (m.shift.status !== 'OPEN')
      throw new BadRequestException(
        'Зміна закрита — сторно неможливе. Виправляйте до закриття зміни.',
      );

    const amount = Number(m.amount);
    // Сторно підкріплення забирає готівку назад — її вже могли продати клієнту,
    // тож перевіряємо залишок (дзеркало перевірки при інкасації).
    if (m.direction === 'IN') {
      const available = shiftCashBalance(
        {
          startBalance: m.shift.startBalance as Record<string, number>,
          operations: m.shift.operations,
          cashMovements: m.shift.cashMovements,
          usdtOperations: m.shift.usdtOperations as any,
        },
        await confirmedTransfersNetForDesk(this.prisma, m.cashDeskId, m.shift.openedAt),
      );
      const have = available[m.currency] ?? 0;
      if (have < amount)
        throw new BadRequestException(
          `Недостатньо ${m.currency} для сторно: в касі ${have.toFixed(2)}, потрібно ${amount.toFixed(2)}`,
        );
    }

    const result = await this.prisma.$transaction(async (tx) => {
      if (m.counterparty === 'BANK') {
        await this.cashBank.applyForCashMovement(
          {
            direction: m.direction === 'IN' ? 'OUT' : 'IN',
            currency: m.currency,
            amount,
            cashDeskId: m.cashDeskId,
            userId,
            note: `Сторно ${m.number}${note ? ' · ' + note : ''}`,
          },
          tx,
        );
      }

      // Парний документ витрати — теж СТОРНО, не видалення: інакше рух готівки
      // лишався б у журналі скасованим, а витрата зникала б без сліду, і
      // «оренду прибрали» неможливо було б ні побачити, ні відкотити.
      // У нових записів звʼязок по expenseId; у старих (до міграції) шукаємо за
      // збігом сума+категорія+точка ±5 хв від руху — з ризиком зачепити
      // вручну заведену витрату-двійника, тому спершу пробуємо звʼязок.
      if (m.expenseCategory) {
        const expense = m.expenseId
          ? await tx.expense.findUnique({ where: { id: m.expenseId } })
          : await tx.expense.findFirst({
              where: {
                amount,
                category: m.expenseCategory,
                exchangePointId: m.cashDesk.exchangePointId,
                cancelled: false,
                date: {
                  gte: new Date(m.createdAt.getTime() - 5 * 60 * 1000),
                  lte: new Date(m.createdAt.getTime() + 5 * 60 * 1000),
                },
              },
            });
        if (expense && !expense.cancelled)
          await tx.expense.update({
            where: { id: expense.id },
            data: {
              cancelled: true,
              cancelledAt: new Date(),
              cancelNote: `Сторно ${m.number}${note ? ' · ' + note : ''}`,
            },
          });
      }

      return tx.cashMovement.update({
        where: { id },
        data: {
          cancelled: true,
          cancelNote: note?.trim() || null,
          cancelledAt: new Date(),
          cancelledById: userId,
        },
        include: { createdBy: { select: { name: true } }, cancelledBy: { select: { name: true } } },
      });
    });

    // Рух готівки рухає позицію каси (WAC), тож прибуток операцій зміни треба
    // перерахувати — інакше до закриття зміни він лишиться порахованим
    // проти позиції, якої більше немає.
    await this.profit.recomputeShiftOps(m.shiftId);
    return result;
  }

  // Рух готівки конкретної зміни (для історії в касі та закриття зміни).
  async getForShift(shiftId: number) {
    return this.prisma.cashMovement.findMany({
      where: { shiftId },
      include: { createdBy: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  // Усі рухи готівки (адмінка), опційно по касі та/або напрямку. Найновіші перші.
  async getAll(cashDeskId?: number, direction?: Direction, date?: string) {
    // За конкретний день (YYYY-MM-DD) — усі записи дня (щоб фільтр діставав і
    // старі дні); без дати — останні 500.
    let createdAt: { gte: Date; lte: Date } | undefined;
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const from = new Date(date + 'T00:00:00');
      const to = new Date(date + 'T23:59:59.999');
      if (!Number.isNaN(from.getTime())) createdAt = { gte: from, lte: to };
    }
    return this.prisma.cashMovement.findMany({
      where: {
        ...(cashDeskId ? { cashDeskId } : {}),
        ...(direction ? { direction } : {}),
        ...(createdAt ? { createdAt } : {}),
      },
      include: {
        cashDesk: { include: { exchangePoint: true } },
        createdBy: { select: { name: true } },
        shift: { select: { number: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: createdAt ? undefined : 500,
    });
  }
}
