import { FinanceService } from './finance.service';

/**
 * Фінанси = сума реалізованого прибутку операцій ($-числовник: op.profitUsd
 * нативний, op.profit — ₴-знімок) + маржа USDT. Рахується при операції/закритті.
 */
const POINT = { id: 1, name: 'Точка 1' };
const shiftOf = { cashDesk: { exchangePoint: POINT } };

function makePrisma(ops: any[], usdtOps: any[] = [], cashMovements: any[] = []) {
  return {
    operation: { findMany: jest.fn().mockResolvedValue(ops) },
    usdtOperation: { findMany: jest.fn().mockResolvedValue(usdtOps) },
    // Рухи готівки з категорією доходу (плата за перевірку валюти тощо).
    cashMovement: { findMany: jest.fn().mockResolvedValue(cashMovements) },
    exchangePoint: { findMany: jest.fn().mockResolvedValue([POINT]) },
    rate: {
      findMany: jest.fn().mockResolvedValue([
        { exchangePointId: 1, currency: 'USD', buy: 41, sell: 41.5, status: 'ACTIVE' },
      ]),
    },
  };
}

describe('FinanceService — єдина модель прибутку', () => {
  it('прибуток = сума op.profit (₴-знімок) і op.profitUsd (нативний $)', async () => {
    // Відкуп 100 @41 проти бази 41.5 → +1.2 $ (50 ₴); продаж — 0.
    const ops = [
      { type: 'BUY', currency: 'USD', amount: 100, totalUah: 4100, profit: 50, profitUsd: 1.2, cancelled: false, shift: shiftOf },
      { type: 'SELL', currency: 'USD', amount: 40, totalUah: 1660, profit: 0, profitUsd: 0, cancelled: false, shift: shiftOf },
    ];
    const service = new FinanceService(makePrisma(ops) as any, { sumByPoint: async () => ({}) } as any);

    const res = await service.getDailySummary();

    expect(res.totalProfit).toBeCloseTo(50);
    expect(res.totalProfitUsd).toBeCloseTo(1.2);
    expect(res.points[0].totalProfit).toBeCloseTo(50);
    expect(res.points[0].totalProfitUsd).toBeCloseTo(1.2);
    expect(res.points[0].operationsCount).toBe(2);
    expect(res.points[0].byCurrency.USD.volume).toBeCloseTo(140);
    expect(res.points[0].byCurrency.USD.profit).toBeCloseTo(50);
    expect(res.points[0].byCurrency.USD.profitUsd).toBeCloseTo(1.2);
  });

  it('маржа USDT входить окремим рядком (₴ і $)', async () => {
    const usdt = [
      { side: 'SELL', usdtAmount: 300, settleCurrency: 'UAH', settleAmount: 13500, profitUah: 120, profitUsd: 2.9, cashDesk: { exchangePoint: POINT } },
    ];
    const service = new FinanceService(makePrisma([], usdt) as any, { sumByPoint: async () => ({}) } as any);

    const res = await service.getDailySummary();

    expect(res.totalProfit).toBeCloseTo(120);
    expect(res.totalProfitUsd).toBeCloseTo(2.9);
    expect(res.points[0].byCurrency.USDT).toEqual({ volume: 300, profit: 120, profitUsd: 2.9 });
    expect(res.points[0].operationsCount).toBe(1);
  });

  it('дохід за послугу (перевірка валюти) не змішується з торговим прибутком, але входить у чистий', async () => {
    // Плата за перевірку валюти — не торгівля: валовий торговий прибуток має
    // лишитись 50 ₴, інакше показник «скільки заробили на курсі» перекошується.
    // Але гроші реальні, тож у чистому прибутку вони мають бути.
    const ops = [
      { type: 'BUY', currency: 'USD', amount: 100, totalUah: 4100, profit: 50, profitUsd: 1.2, cancelled: false, shift: shiftOf },
    ];
    const income = [
      { incomeCategory: 'Перевірка валюти', profit: 500, profitUsd: 12, cashDesk: { exchangePointId: POINT.id } },
    ];
    const service = new FinanceService(
      makePrisma(ops, [], income) as any,
      { sumByPoint: async () => ({ [POINT.id]: 200 }) } as any,
    );

    const res = await service.getDailySummary();

    expect(res.totalProfit).toBeCloseTo(50);
    expect(res.totalIncome).toBeCloseTo(500);
    expect(res.totalNetProfit).toBeCloseTo(50 + 500 - 200);
    expect(res.points[0].incomeByCategory['Перевірка валюти']).toBeCloseTo(500);
  });

  it('сторновані рухи готівки не дають доходу — відсічка на рівні запиту', async () => {
    const prisma = makePrisma([]);
    const service = new FinanceService(prisma as any, { sumByPoint: async () => ({}) } as any);
    await service.getDailySummary();
    expect(prisma.cashMovement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ cancelled: false }) }),
    );
  });

  it('сторновані операції відфільтровуються на рівні запиту', async () => {
    const prisma = makePrisma([]);
    const service = new FinanceService(prisma as any, { sumByPoint: async () => ({}) } as any);
    await service.getDailySummary();
    expect(prisma.operation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ cancelled: false }) }),
    );
  });
});

describe('FinanceService — денна серія має збігатися з підсумком', () => {
  const day = new Date();
  const at = (h: number) => new Date(new Date(day).setHours(h, 0, 0, 0));

  it('netProfit серії рахується тією ж формулою, що й netProfit підсумку', () => {
    // Графік на «Огляді» й сторінка «Фінанси» відповідають на одне питання
    // «скільки заробили». Поки серія знала лише про торгівлю, вона показувала
    // 5 360 ₴ там, де фінанси показували 790 ₴ — і це виглядало як ще одна
    // помилка в підрахунку. Формула має бути буквально одна.
    const ops = [{ createdAt: at(10), profit: 1000, profitUsd: 22 }];
    const incomes = [{ createdAt: at(11), profit: 60, profitUsd: 1.3 }];
    const expenses = [{ date: at(18), amount: 4500 }];
    const prisma = {
      operation: { findMany: jest.fn().mockResolvedValue(ops) },
      usdtOperation: { findMany: jest.fn().mockResolvedValue([]) },
      cashMovement: { findMany: jest.fn().mockResolvedValue(incomes) },
    };
    const service = new FinanceService(prisma as any, {
      listForSeries: async () => expenses,
    } as any);

    return service.getDailySeries(2).then((series) => {
      const today = series[series.length - 1];
      expect(today.profit).toBeCloseTo(1000, 2);   // валовий, як totalProfit
      expect(today.income).toBeCloseTo(60, 2);
      expect(today.expenses).toBeCloseTo(4500, 2);
      expect(today.netProfit).toBeCloseTo(1000 + 60 - 4500, 2); // = netProfit підсумку
    });
  });

  it('кешбек/витрата каси НЕ додається двічі — вона вже є документом Expense', () => {
    // Рух готівки з expenseCategory створює парний Expense (див.
    // CashMovementsService.create). Якщо брати ще й знімок m.profit, витрата
    // з'їдала б прибуток удвічі — тому в серію тягнемо лише incomeCategory.
    const prisma = {
      operation: { findMany: jest.fn().mockResolvedValue([]) },
      usdtOperation: { findMany: jest.fn().mockResolvedValue([]) },
      cashMovement: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new FinanceService(prisma as any, { listForSeries: async () => [] } as any);
    return service.getDailySeries(1).then(() => {
      expect(prisma.cashMovement.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ NOT: { incomeCategory: null }, cancelled: false }),
        }),
      );
    });
  });
});

describe('FinanceService — по змінах: нічна зміна не має зникати з дня', () => {
  const desk = { name: 'Каса 1', exchangePoint: POINT };
  const shift = (over: any) => ({
    id: 1, number: 'КО-1', status: 'CLOSED', profit: 100, profitUsd: 2,
    cashDesk: desk, openedBy: { id: 1, name: 'Анна' },
    operations: [], usdtOperations: [], cashMovements: [],
    adminProfitUsd: null, adminProfitUah: null,
    ...over,
  });
  const serviceWith = (shifts: any[]) =>
    new FinanceService({ shift: { findMany: jest.fn().mockResolvedValue(shifts) } } as any, {} as any);

  it('зміна, відкрита вчора ввечері й закрита сьогодні, потрапляє в сьогоднішній день', async () => {
    // Реальний випадок KURSOK: зміна 29.08 18:49 → 30.08 18:35. За фільтром
    // «відкрита в періоді» вона зникала з «За сьогодні» цілком, хоча її
    // операції формували денний підсумок вище — власниця не знаходила своїх
    // 400 USDG і вирішила, що система їх не порахувала.
    const from = new Date('2026-08-30T00:00:00Z');
    const to = new Date('2026-08-30T23:59:59Z');
    const days = await serviceWith([
      shift({ openedAt: new Date('2026-08-29T18:49:00Z'), closedAt: new Date('2026-08-30T18:35:00Z') }),
    ]).getShiftsByDay(from, to);

    expect(days).toHaveLength(1);
    expect(days[0].date).toBe('2026-08-30');           // у дні періоду, не 29-го
    expect(days[0].shifts[0].spansPeriodStart).toBe(true); // з поміткою «почалась раніше»
  });

  it('зміна, що закрилась до періоду, не потрапляє в нього', async () => {
    // Перетин має бути справжнім: інакше «За сьогодні» збирало б усю історію.
    const service = serviceWith([]);
    await service.getShiftsByDay(new Date('2026-08-30T00:00:00Z'), new Date('2026-08-30T23:59:59Z'));
    expect((service as any).prisma.shift.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          openedAt: { lte: new Date('2026-08-30T23:59:59Z') },
          OR: [{ closedAt: { gte: new Date('2026-08-30T00:00:00Z') } }, { closedAt: null }],
        }),
      }),
    );
  });

  it('відкрита зміна рахується наживо, бо збереженого підсумку ще немає', async () => {
    // Інакше поточна зміна показувала б 0 і виглядала б як «нічого не заробили».
    const days = await serviceWith([
      shift({
        status: 'OPEN', profit: 0, profitUsd: 0,
        openedAt: new Date('2026-08-31T06:12:00Z'), closedAt: null,
        operations: [{ profit: 250, profitUsd: 5.5, cancelled: false }],
        cashMovements: [{ profit: -800, profitUsd: -17.8, cancelled: false, expenseCategory: 'Зарплата', incomeCategory: null }],
      }),
    ]).getShiftsByDay(new Date('2026-08-31T00:00:00Z'), new Date('2026-08-31T23:59:59Z'));

    expect(days[0].shifts[0].profit).toBeCloseTo(-550, 2); // 250 торгівлі − 800 зарплати
    expect(days[0].shifts[0].expenses).toBeCloseTo(-800, 2);
  });
});
