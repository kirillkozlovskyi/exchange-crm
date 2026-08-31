import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { startOfDay, endOfDay, startOfWeek, endOfWeek, startOfMonth, endOfMonth, subDays, format } from 'date-fns';
import { usdtProfit, usdtProfitUsd } from '../common/usdt.util';
import { ExpensesService } from '../expenses/expenses.service';

/**
 * Фінансові підсумки по точках. Прибуток — ЄДИНА модель із закриттям зміни
 * ($-числовник): нативний $ (сума op.profitUsd) + маржа USDT у $; поруч —
 * гривневі знімки (op.profit, за курсом моменту операції). Сторновані операції
 * не входять ані в прибуток, ані в обсяг. Витрати ведуться в ₴, тож чистий
 * прибуток (netProfit) — гривневий.
 */
@Injectable()
export class FinanceService {
  constructor(
    private prisma: PrismaService,
    private expenses: ExpensesService,
  ) {}

  async getDailySummary(date: Date = new Date()) {
    return this.summary(startOfDay(date), endOfDay(date));
  }

  async getWeeklySummary(date: Date = new Date()) {
    return this.summary(startOfWeek(date, { weekStartsOn: 1 }), endOfWeek(date, { weekStartsOn: 1 }));
  }

  async getMonthlySummary(date: Date = new Date()) {
    return this.summary(startOfMonth(date), endOfMonth(date));
  }

  /**
   * Серія «прибуток по днях» за останні N днів (для дашборда «Огляд»).
   *
   * Віддає ті самі складові, що й підсумок періоду, і рахує netProfit ТІЄЮ Ж
   * формулою (валовий + доходи за послуги − витрати). Раніше серія знала лише
   * про торгівлю, і графік розходився з «Фінансами» на всю оренду й зарплату
   * (30.08 KURSOK: 5 360 ₴ на графіку проти 790 ₴ у фінансах). Дві різні
   * відповіді на питання «скільки заробили» — найшвидший спосіб втратити
   * довіру до звітів, тим паче після скарги на розбіжність.
   *
   * Обережно з подвійним рахунком: рух готівки з категорією ВИТРАТИ (кешбек)
   * створює парний документ Expense, тож у витрати він потрапляє звідти —
   * знімок m.profit тут брати не можна. Дохід за послугу парного документа не
   * має, його беремо з руху.
   *
   * netProfit лише в ₴: витрати ведуться в гривні, і вигадувати для них курс
   * назад у долари — гірше, ніж чесно різні бази (так само в summary()).
   */
  async getDailySeries(days = 14) {
    const n = Math.min(Math.max(Math.trunc(days) || 14, 1), 90);
    const to = endOfDay(new Date());
    const from = startOfDay(subDays(new Date(), n - 1));

    const [operations, usdtOps, incomes, expenses] = await Promise.all([
      this.prisma.operation.findMany({
        where: { createdAt: { gte: from, lte: to }, cancelled: false },
        select: { createdAt: true, profit: true, profitUsd: true },
      }),
      this.prisma.usdtOperation.findMany({
        // Сторновані USDT-операції не входять у прибуток (як і валютні) — інакше
        // денна серія показувала маржу скасованих операцій.
        where: { createdAt: { gte: from, lte: to }, cancelled: false },
        select: { createdAt: true, profitUah: true, profitUsd: true, settleAmount: true, settleRate: true, usdtAmount: true, side: true },
      }),
      // Доходи за послуги (перевірка валюти) — підкріплення з категорією доходу.
      this.prisma.cashMovement.findMany({
        where: { createdAt: { gte: from, lte: to }, cancelled: false, NOT: { incomeCategory: null } },
        select: { createdAt: true, profit: true, profitUsd: true },
      }),
      // Витрати точок: оренда, зарплати + парні документи кешбеку/витрати каси.
      this.expenses.listForSeries(from, to),
    ]);

    const dayKey = (d: Date | string) => format(new Date(d), 'yyyy-MM-dd');
    const bump = (m: Record<string, number>, k: string, v: number) => (m[k] = (m[k] ?? 0) + v);
    const profitByDay: Record<string, number> = {};
    const profitUsdByDay: Record<string, number> = {};
    const incomeByDay: Record<string, number> = {};
    const incomeUsdByDay: Record<string, number> = {};
    const expensesByDay: Record<string, number> = {};
    const countByDay: Record<string, number> = {};

    for (const op of operations) {
      const k = dayKey(op.createdAt);
      bump(profitByDay, k, Number(op.profit));
      bump(profitUsdByDay, k, Number(op.profitUsd));
      bump(countByDay, k, 1);
    }
    for (const u of usdtOps) {
      const k = dayKey(u.createdAt);
      bump(profitByDay, k, Number(u.profitUah));
      bump(profitUsdByDay, k, usdtProfitUsd([u as any]));
    }
    for (const m of incomes) {
      const k = dayKey(m.createdAt);
      bump(incomeByDay, k, Number(m.profit ?? 0));
      bump(incomeUsdByDay, k, Number(m.profitUsd ?? 0));
    }
    for (const e of expenses) bump(expensesByDay, dayKey(e.date), Number(e.amount));

    const r2 = (v: number) => Math.round(v * 100) / 100;
    const series: {
      date: string; profit: number; profitUsd: number; income: number; incomeUsd: number;
      expenses: number; netProfit: number; operations: number;
    }[] = [];
    for (let i = n - 1; i >= 0; i--) {
      const key = format(subDays(new Date(), i), 'yyyy-MM-dd');
      const profit = profitByDay[key] ?? 0;
      const income = incomeByDay[key] ?? 0;
      const exp = expensesByDay[key] ?? 0;
      series.push({
        date: key,
        // Валовий торговий результат (₴-знімок і нативний $) — як у summary().
        profit: r2(profit),
        profitUsd: r2(profitUsdByDay[key] ?? 0),
        income: r2(income),
        incomeUsd: r2(incomeUsdByDay[key] ?? 0),
        expenses: r2(exp),
        // Те саме число, що «чистий прибуток» на сторінці Фінансів.
        netProfit: r2(profit + income - exp),
        operations: countByDay[key] ?? 0,
      });
    }
    return series;
  }

  /**
   * Деталізація періоду ПО ДНЯХ І ЗМІНАХ: підсумку «за сьогодні / за тиждень»
   * власниці замало — потрібно бачити кожну зміну окремо (яка каса, хто
   * працював, скільки заробила).
   *
   * Беремо зміни, що ПЕРЕТИНАЮТЬСЯ з періодом, а не лише відкриті в ньому.
   * Нічна зміна KURSOK відкривається ввечері й закривається наступного дня:
   * за фільтром «відкрита сьогодні» вона зникала з «За сьогодні» цілком, хоча
   * саме її операції формували денний підсумок вище — звідси і питання «а де
   * мої 400 USDG, вони ж у цій зміні». Зміну, що почалась раніше періоду,
   * показуємо в його першому дні з поміткою spansPeriodStart.
   *
   * Увага: підсумок періоду вище ріже за ДАТОЮ ОПЕРАЦІЇ, а цей блок — за
   * ЗМІНАМИ. Для змін через північ це різні числа, і так і має бути: одне
   * питання «скільки заробили 30-го», інше — «скільки заробила ця зміна».
   *
   * Прибуток закритої зміни — збережений підсумок (shift.profit/profitUsd: вже
   * з маржею USDT та доходами/витратами руху готівки). Відкрита ще не має
   * підсумку, тож рахуємо живий тією ж формулою — інакше поточна зміна
   * показувала б нуль.
   */
  async getShiftsByDay(from: Date, to: Date) {
    const shifts = await this.prisma.shift.findMany({
      where: {
        openedAt: { lte: to },
        OR: [{ closedAt: { gte: from } }, { closedAt: null }],
      },
      orderBy: { openedAt: 'desc' },
      include: {
        cashDesk: { include: { exchangePoint: { select: { id: true, name: true } } } },
        openedBy: { select: { id: true, name: true } },
        operations: { select: { profit: true, profitUsd: true, cancelled: true } },
        usdtOperations: true,
        cashMovements: {
          select: { profit: true, profitUsd: true, cancelled: true, incomeCategory: true, expenseCategory: true },
        },
      },
    });

    const rows = shifts.map((sh) => {
      const live = sh.status !== 'CLOSED';
      const ops = sh.operations.filter((o) => !o.cancelled);
      const flows = sh.cashMovements.filter(
        (m) => !m.cancelled && (m.incomeCategory || m.expenseCategory),
      );
      const profit = live
        ? ops.reduce((s, o) => s + Number(o.profit), 0) +
          usdtProfit(sh.usdtOperations as any) +
          flows.reduce((s, m) => s + Number(m.profit ?? 0), 0)
        : Number(sh.profit);
      const profitUsd = live
        ? ops.reduce((s, o) => s + Number(o.profitUsd), 0) +
          usdtProfitUsd(sh.usdtOperations as any) +
          flows.reduce((s, m) => s + Number(m.profitUsd ?? 0), 0)
        : Number(sh.profitUsd);

      return {
        id: sh.id,
        number: sh.number,
        status: sh.status,
        openedAt: sh.openedAt,
        closedAt: sh.closedAt,
        // Зміна почалась до початку періоду (нічна) — фронт має це показати,
        // інакше «зміна о 18:49» у списку за сьогодні виглядає помилкою.
        spansPeriodStart: sh.openedAt < from,
        pointName: sh.cashDesk.exchangePoint?.name ?? '',
        deskName: sh.cashDesk.name,
        cashierName: sh.openedBy?.name ?? '',
        operationsCount: ops.length + sh.usdtOperations.filter((u: any) => !u.cancelled).length,
        profit,
        profitUsd,
        // Доходи/витрати каси всередині зміни — щоб було видно, що саме
        // «зробило» різницю між торговим результатом і підсумком зміни.
        income: flows.reduce((s, m) => s + Math.max(Number(m.profit ?? 0), 0), 0),
        expenses: flows.reduce((s, m) => s + Math.min(Number(m.profit ?? 0), 0), 0),
        // Факт від адміна — щоб розбіжність було видно й тут, не тільки у «Змінах».
        adminProfitUsd: sh.adminProfitUsd == null ? null : Number(sh.adminProfitUsd),
        adminProfitUah: sh.adminProfitUah == null ? null : Number(sh.adminProfitUah),
      };
    });

    // Групуємо за днем відкриття, але зміну, що почалась до періоду, кладемо
    // в перший день періоду — інакше «За сьогодні» містило б заголовок учора.
    const byDay = new Map<string, typeof rows>();
    for (const r of rows) {
      const key = format(r.spansPeriodStart ? from : new Date(r.openedAt), 'yyyy-MM-dd');
      (byDay.get(key) ?? byDay.set(key, []).get(key)!).push(r);
    }
    return Array.from(byDay.entries())
      .sort((a, b) => (a[0] < b[0] ? 1 : -1))
      .map(([date, list]) => ({
        date,
        profit: list.reduce((s, r) => s + r.profit, 0),
        profitUsd: list.reduce((s, r) => s + r.profitUsd, 0),
        operationsCount: list.reduce((s, r) => s + r.operationsCount, 0),
        shifts: list,
      }));
  }

  private async summary(from: Date, to: Date) {
    const [operations, usdtOps] = await Promise.all([
      this.prisma.operation.findMany({
        // Скасовані (сторно) не входять у фінансові підсумки.
        where: { createdAt: { gte: from, lte: to }, cancelled: false },
        include: {
          shift: { include: { cashDesk: { include: { exchangePoint: true } } } },
          cashier: { select: { id: true, name: true } },
        },
      }),
      this.prisma.usdtOperation.findMany({
        // Сторновані не входять ані в маржу, ані в обʼєм/лічильник операцій.
        where: { createdAt: { gte: from, lte: to }, cancelled: false },
        include: {
          cashDesk: { include: { exchangePoint: true } },
          createdBy: { select: { id: true, name: true } },
        },
      }),
    ]);

    type PointAgg = {
      pointName: string;
      totalProfit: number;
      totalProfitUsd: number;
      operationsCount: number;
      byCurrency: Record<string, { volume: number; profit: number; profitUsd: number }>;
      _ops: typeof operations;
      _usdt: typeof usdtOps;
    };
    const byPoint: Record<string, PointAgg> = {};
    const pointOf = (op: { shift?: any; cashDesk?: any }) =>
      op.shift?.cashDesk?.exchangePoint ?? op.cashDesk?.exchangePoint;
    // Каса операції: для звичайних — через зміну, для USDT — напряму.
    const deskOf = (op: { shift?: any; cashDesk?: any }) =>
      op.shift?.cashDesk ?? op.cashDesk;

    const ensure = (point: { id: number; name: string }): PointAgg =>
      (byPoint[String(point.id)] ??= {
        pointName: point.name,
        totalProfit: 0,
        totalProfitUsd: 0,
        operationsCount: 0,
        byCurrency: {},
        _ops: [],
        _usdt: [],
      });

    // Прибуток беремо з op.profitUsd (нативний $) + op.profit (₴-знімок).
    // Обʼєм і прибуток групуємо по точці й валюті операції.
    for (const op of operations) {
      const point = pointOf(op);
      if (!point) continue;
      const agg = ensure(point);
      agg._ops.push(op);
      agg.operationsCount += 1;
      const opProfit = Number(op.profit);
      const opProfitUsd = Number(op.profitUsd);
      agg.totalProfit += opProfit;
      agg.totalProfitUsd += opProfitUsd;
      (agg.byCurrency[op.currency] ??= { volume: 0, profit: 0, profitUsd: 0 });
      agg.byCurrency[op.currency].volume += Number(op.amount);
      agg.byCurrency[op.currency].profit += opProfit;
      agg.byCurrency[op.currency].profitUsd += opProfitUsd;
    }

    // USDT: чиста маржа (₴ і $) + обʼєм, окремим рядком «USDT».
    for (const uop of usdtOps) {
      const point = pointOf(uop);
      if (!point) continue;
      const agg = ensure(point);
      agg._usdt.push(uop);
      const margin = usdtProfit([uop as any]);
      const marginUsd = usdtProfitUsd([uop as any]);
      agg.operationsCount += 1;
      agg.totalProfit += margin;
      agg.totalProfitUsd += marginUsd;
      (agg.byCurrency.USDT ??= { volume: 0, profit: 0, profitUsd: 0 });
      agg.byCurrency.USDT.volume += Number(uop.usdtAmount);
      agg.byCurrency.USDT.profit += margin;
      agg.byCurrency.USDT.profitUsd += marginUsd;
    }

    // Витрати по точках за період → чистий прибуток = валовий − витрати (₴).
    const expensesByPoint = await this.expenses.sumByPoint(from, to);
    // Доходи від послуг (плата за перевірку валюти тощо) — підкріплення каси з
    // категорією доходу. Це не торгівля, тож у валовий торговий прибуток їх не
    // домішуємо: окремий рядок, який входить у ЧИСТИЙ прибуток (як витрати, але
    // зі знаком «+»). Сторновані рухи не рахуються.
    const incomeByPoint = await this.incomeByPoint(from, to);

    // Точки, де були лише витрати/доходи (без операцій), теж показуємо.
    const missingIds = Array.from(
      new Set([...Object.keys(expensesByPoint), ...Object.keys(incomeByPoint)].map(Number)),
    ).filter((id) => !byPoint[String(id)]);
    if (missingIds.length) {
      const pts = await this.prisma.exchangePoint.findMany({
        where: { id: { in: missingIds } },
        select: { id: true, name: true },
      });
      for (const p of pts) ensure(p);
    }

    // Прив'язуємо витрати й чистий прибуток по кожній точці за id + розбивку
    // прибутку по касах точки (валовий прибуток каси = її операції + USDT-маржа).
    const points = Object.entries(byPoint).map(([pid, agg]) => {
      const { _ops, _usdt, ...rest } = agg;

      // Прибуток каси = сума op.profit(Usd) її операцій + USDT-маржа.
      const desks: Record<string, { deskName: string; profit: number; profitUsd: number; operationsCount: number }> = {};
      const ensureDesk = (d: { id: number; name: string }) =>
        (desks[String(d.id)] ??= { deskName: d.name, profit: 0, profitUsd: 0, operationsCount: 0 });
      for (const op of _ops) {
        const d = deskOf(op);
        if (d) {
          const g = ensureDesk(d);
          g.profit += Number(op.profit);
          g.profitUsd += Number(op.profitUsd);
          g.operationsCount += 1;
        }
      }
      for (const u of _usdt) {
        const d = deskOf(u);
        if (d) {
          const g = ensureDesk(d);
          g.profit += usdtProfit([u as any]);
          g.profitUsd += usdtProfitUsd([u as any]);
          g.operationsCount += 1;
        }
      }
      const byDesk = Object.values(desks)
        .map((g) => ({ deskName: g.deskName, operationsCount: g.operationsCount, profit: g.profit, profitUsd: g.profitUsd }))
        .sort((a, b) => a.deskName.localeCompare(b.deskName));

      // Прибуток по КАСИРАХ точки: той самий касир може працювати на різних касах,
      // тому це окремий розріз, а не похідний від byDesk.
      const cashiers: Record<string, { cashierName: string; profit: number; profitUsd: number; operationsCount: number }> = {};
      const ensureCashier = (u: { id: number; name: string }) =>
        (cashiers[String(u.id)] ??= { cashierName: u.name, profit: 0, profitUsd: 0, operationsCount: 0 });
      for (const op of _ops) {
        const u = (op as any).cashier;
        if (!u) continue;
        const g = ensureCashier(u);
        g.profit += Number(op.profit);
        g.profitUsd += Number(op.profitUsd);
        g.operationsCount += 1;
      }
      for (const u of _usdt) {
        const who = (u as any).createdBy;
        if (!who) continue;
        const g = ensureCashier(who);
        g.profit += usdtProfit([u as any]);
        g.profitUsd += usdtProfitUsd([u as any]);
        g.operationsCount += 1;
      }
      const byCashier = Object.values(cashiers).sort((a, b) => b.profitUsd - a.profitUsd);

      const expenses = expensesByPoint[Number(pid)] ?? 0;
      const inc = incomeByPoint[Number(pid)] ?? { uah: 0, usd: 0, byCategory: {} };
      return {
        ...rest,
        expenses,
        income: inc.uah,
        incomeUsd: inc.usd,
        incomeByCategory: inc.byCategory,
        netProfit: rest.totalProfit + inc.uah - expenses,
        byDesk,
        byCashier,
      };
    });

    const totalProfit = points.reduce((s, p) => s + p.totalProfit, 0);
    const totalProfitUsd = points.reduce((s, p) => s + p.totalProfitUsd, 0);
    const totalExpenses = points.reduce((s, p) => s + p.expenses, 0);
    const totalIncome = points.reduce((s, p) => s + p.income, 0);
    const totalIncomeUsd = points.reduce((s, p) => s + p.incomeUsd, 0);
    const totalNetProfit = totalProfit + totalIncome - totalExpenses;
    return {
      totalProfit,
      totalProfitUsd,
      totalExpenses,
      totalIncome,
      totalIncomeUsd,
      totalNetProfit,
      points,
    };
  }

  /**
   * Доходи від послуг по точках за період: підкріплення каси з категорією
   * доходу (плата за перевірку валюти тощо). Знімок впливу на прибуток
   * зберігається на самому русі при створенні (₴ і $), тож тут лише сумуємо.
   */
  private async incomeByPoint(from: Date, to: Date) {
    const rows = await this.prisma.cashMovement.findMany({
      where: { createdAt: { gte: from, lte: to }, cancelled: false, NOT: { incomeCategory: null } },
      select: {
        incomeCategory: true,
        profit: true,
        profitUsd: true,
        cashDesk: { select: { exchangePointId: true } },
      },
    });
    const byPoint: Record<number, { uah: number; usd: number; byCategory: Record<string, number> }> = {};
    for (const r of rows) {
      const pid = r.cashDesk.exchangePointId;
      const agg = (byPoint[pid] ??= { uah: 0, usd: 0, byCategory: {} });
      const uah = Number(r.profit ?? 0);
      agg.uah += uah;
      agg.usd += Number(r.profitUsd ?? 0);
      const cat = r.incomeCategory ?? 'Дохід';
      agg.byCategory[cat] = (agg.byCategory[cat] ?? 0) + uah;
    }
    return byPoint;
  }
}
