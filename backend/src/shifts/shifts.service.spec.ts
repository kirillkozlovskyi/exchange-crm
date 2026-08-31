import { BadRequestException } from '@nestjs/common';
import { ShiftsService } from './shifts.service';
import { ProfitService } from '../profit/profit.service';

// Будує сервіс із реальним ProfitService на тому ж mock-prisma, доповнюючи його
// потрібними для $-числовника методами (собівартість каси, $transaction).
function build(prisma: any) {
  prisma.deskCostBasis = prisma.deskCostBasis ?? { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn() };
  prisma.$transaction = prisma.$transaction ?? ((arr: any[]) => Promise.all(arr));
  prisma.rate = prisma.rate ?? { findMany: jest.fn().mockResolvedValue([]) };
  return new ShiftsService(prisma, new ProfitService(prisma));
}

// where-свідомий мок курсів: getUsdTimeline фільтрує по currency='USD'.
function rateMock(rows: { currency: string; buy: number; sell: number }[]) {
  const withDates = rows.map((r) => ({ createdAt: new Date(0), ...r }));
  return {
    findMany: jest.fn((args: any) => {
      const cur = args?.where?.currency;
      return Promise.resolve(cur ? withDates.filter((r) => r.currency === cur) : withDates);
    }),
  };
}

describe('ShiftsService — закриття та коригування', () => {
  describe('closeShift()', () => {
    it('прибуток реалізується на ВІДКУПІ проти бази гривні (продаж USD — 0)', async () => {
      const shift = {
        id: 1,
        status: 'OPEN',
        startBalance: { UAH: 10000, USD: 500 },
        cashDesk: { exchangePointId: 1 },
        operations: [
          { type: 'BUY', currency: 'USD', amount: 100, totalUah: 4100, cancelled: false },  // відкуп @41
          { type: 'SELL', currency: 'USD', amount: 40, totalUah: 1660, cancelled: false },   // прод. @41.5 → 0
          { type: 'BUY', currency: 'USD', amount: 999, totalUah: 99999, cancelled: true },   // скасована
        ],
      };
      const prisma = {
        shift: {
          findUnique: jest.fn().mockResolvedValue(shift),
          update: jest.fn(({ data }: any) => Promise.resolve({ id: 1, ...data })),
        },
        rate: rateMock([{ currency: 'USD', buy: 41, sell: 41.5 }]),
        transfer: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const service = build(prisma);

      const res: any = await service.closeShift(1, { UAH: 7560, USD: 560 });

      // База гривні (fallback) = курс продажу USD 41.5. Відкуп 100 USD по 41:
      // profitUsd = 100 − 4100/41.5 ≈ 1.2048 $; у ₴ (×41.5) = рівно 50.
      // Продаж 40 @41.5 прибутку не дає (гривня заходить за курсом продажу).
      expect(Number(res.profitUsd)).toBeCloseTo(100 - 4100 / 41.5, 4);
      expect(Number(res.profit)).toBeCloseTo(50, 2);
      expect(Number(res.factualProfit)).toBeCloseTo(50, 2); // endBalance = calcBalance → без нестачі
      expect(res.calcBalance).toEqual({ UAH: 7560, USD: 560 });
      expect(Number(res.usdSellAtClose)).toBeCloseTo(41.5, 4);
    });

    it('фактичний прибуток менший за торговий при нестачі касира', async () => {
      const shift = {
        id: 1, status: 'OPEN', startBalance: { UAH: 10000 }, cashDesk: { exchangePointId: 1 },
        operations: [{ type: 'BUY', currency: 'USD', amount: 100, totalUah: 4100, cancelled: false }],
      };
      const prisma = {
        shift: { findUnique: jest.fn().mockResolvedValue(shift), update: jest.fn(({ data }: any) => Promise.resolve({ id: 1, ...data })) },
        rate: rateMock([{ currency: 'USD', buy: 41, sell: 41.5 }]),
        transfer: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const service = build(prisma);
      // calc: USD 100, UAH 5900. Касир нарахував лише 90 USD (нестача 10).
      const res: any = await service.closeShift(1, { UAH: 5900, USD: 90 });
      // Відкуп по 41 проти бази 41.5 → +50 ₴. Нестача за курсом ПРОДАЖУ: 10 × 41.5 = 415.
      expect(Number(res.profit)).toBeCloseTo(50, 2);
      expect(Number(res.factualProfit)).toBeCloseTo(50 - 415, 2);
      // У $ — та сама нестача через курс продажу USD на закритті.
      expect(Number(res.factualProfitUsd)).toBeCloseTo(Number(res.profitUsd) - 415 / 41.5, 3);
    });

    it('передачі між касами не входять у фактичний прибуток', async () => {
      const shift = {
        id: 1, status: 'OPEN', cashDeskId: 7, startBalance: { UAH: 10000 },
        cashDesk: { exchangePointId: 1 },
        operations: [{ type: 'BUY', currency: 'USD', amount: 100, totalUah: 4100, cancelled: false }],
      };
      const usdRow = { currency: 'USD', buy: 41, sell: 41.5, createdAt: new Date(0) };
      const prisma = {
        shift: { findUnique: jest.fn().mockResolvedValue(shift), update: jest.fn(({ data }: any) => Promise.resolve({ id: 1, ...data })) },
        rate: {
          findMany: jest.fn((args: any) =>
            Promise.resolve(args?.where?.currency === 'USD' ? [usdRow] : [usdRow])),
        },
        // На касу 7 надійшла передача 200 USD → фізично в касі 300 USD, але це не прибуток.
        // Мок чутливий до статусу: перевірка непідтверджених (PENDING) має бачити порожньо.
        transfer: { findMany: jest.fn(({ where }: any) =>
          Promise.resolve(where?.status === 'PENDING' ? [] : [
            { currency: 'USD', amount: 200, fromDeskId: 9, toDeskId: 7 },
          ])) },
      };
      const service = build(prisma);
      // Касир нарахував 300 USD (100 від операції + 200 передача), UAH 5900.
      const res: any = await service.closeShift(1, { UAH: 5900, USD: 300 });
      // Відкуп по 41 проти бази 41.5 → +50 ₴; передача прибутку не додає.
      expect(Number(res.profit)).toBeCloseTo(50, 2);
      // Фактичний: вилучаємо 200 USD передачі → залишок збігається з очікуваним → без нестачі.
      expect(Number(res.factualProfit)).toBeCloseTo(50, 2);
      expect(res.netTransfers).toEqual({ USD: 200 });
    });

    it('рух готівки (інкасація −, підкріплення +) змінює залишок, але не прибуток', async () => {
      const shift = {
        id: 1, status: 'OPEN', cashDeskId: 7, startBalance: { UAH: 10000 },
        cashDesk: { exchangePointId: 1 },
        operations: [{ type: 'BUY', currency: 'USD', amount: 100, totalUah: 4100, cancelled: false }],
        // Інкасували 40 USD (OUT) і підкріпили касу на 2000 UAH (IN).
        cashMovements: [
          { direction: 'OUT', currency: 'USD', amount: 40 },
          { direction: 'IN', currency: 'UAH', amount: 2000 },
        ],
      };
      const prisma = {
        shift: { findUnique: jest.fn().mockResolvedValue(shift), update: jest.fn(({ data }: any) => Promise.resolve({ id: 1, ...data })) },
        rate: rateMock([{ currency: 'USD', buy: 41, sell: 41.5 }]),
        transfer: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const service = build(prisma);
      // Очікуваний фізичний залишок: USD 60 (100 − 40), UAH 7900 (5900 + 2000 підкріплення).
      const res: any = await service.closeShift(1, { UAH: 7900, USD: 60 });
      // Розрахунковий залишок враховує рух готівки.
      expect(res.calcBalance).toEqual({ UAH: 7900, USD: 60 });
      // Відкуп @41 → +50 ₴; рух готівки прибутку не дає (гривня зайшла флоу за 1/S).
      expect(Number(res.profit)).toBeCloseTo(50, 2);
      // Фактичний: повертаємо інкасовані 40 USD і прибираємо 2000 UAH підкріплення →
      // залишок збігається з очікуваним → без нестачі.
      expect(Number(res.factualProfit)).toBeCloseTo(50, 2);
      expect(res.netCashMovements).toEqual({ USD: -40, UAH: 2000 });
    });

    it('закриття зберігає «касу в доларах» (tillUsd) за принципом власника', async () => {
      const shift = {
        id: 1, status: 'OPEN', startBalance: { UAH: 41500, USD: 100 },
        cashDesk: { exchangePointId: 1 },
        operations: [],
      };
      const prisma = {
        shift: { findUnique: jest.fn().mockResolvedValue(shift), update: jest.fn(({ data }: any) => Promise.resolve({ id: 1, ...data })) },
        rate: rateMock([{ currency: 'USD', buy: 41, sell: 41.5 }]),
        transfer: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const service = build(prisma);
      const res: any = await service.closeShift(1, { UAH: 41500, USD: 100 });
      // Гривня за базою (fallback 41.5): 41500/41.5 = 1000 $; USD як є.
      expect(res.tillUsd.total).toBeCloseTo(1100, 2);
      expect(res.tillUsd.byCurrency.UAH).toBeCloseTo(1000, 2);
      expect(res.tillUsd.byCurrency.USD).toBe(100);
      expect(res.tillUsd.usdSellRate).toBeCloseTo(41.5, 4);
    });

    it('НЕ дає закрити зміну з непідтвердженою передачею (інакше — фантомна нестача)', async () => {
      // Гроші фізично пішли з каси при створенні передачі, але ledger рахує лише
      // CONFIRMED — закриття показало б хибну нестачу у відправника.
      const shift = {
        id: 1, status: 'OPEN', cashDeskId: 7, openedAt: new Date(),
        cashDesk: { exchangePointId: 1 }, startBalance: { USD: 1000 }, operations: [],
      };
      const prisma = {
        shift: { findUnique: jest.fn().mockResolvedValue(shift), update: jest.fn() },
        rate: { findMany: jest.fn().mockResolvedValue([]) },
        transfer: {
          findMany: jest.fn(({ where }: any) =>
            Promise.resolve(where?.status === 'PENDING'
              ? [{ number: 'TR-20260714-0001', currency: 'USD', amount: 500 }]
              : []),
          ),
        },
      };
      const service = build(prisma);
      await expect(service.closeShift(1, { USD: 500 })).rejects.toThrow(/непідтверджені передачі/);
      expect(prisma.shift.update).not.toHaveBeenCalled();
    });

    it('кидає BadRequestException, якщо зміна вже закрита', async () => {
      const prisma = {
        shift: {
          findUnique: jest.fn().mockResolvedValue({ id: 1, status: 'CLOSED', startBalance: {}, operations: [] }),
          update: jest.fn(),
        },
        rate: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const service = build(prisma);
      await expect(service.closeShift(1, {})).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('adjustBalance()', () => {
    it('перераховує startBalance так, щоб поточний збігся з введеним', async () => {
      // Поточний = start + opsDelta. Якщо касир каже "по факту 600 USD",
      // а операції дали +100 USD, то новий start = 600 − 100 = 500.
      const shift = {
        id: 1,
        status: 'OPEN',
        cashDeskId: 7,
        openedAt: new Date(),
        cashDesk: { exchangePointId: 1 },
        startBalance: { UAH: 10000, USD: 500 },
        operations: [
          { type: 'BUY', currency: 'USD', amount: 100, totalUah: 4100, cancelled: false },
        ],
      };
      const prisma = {
        shift: {
          findUnique: jest.fn().mockResolvedValue(shift),
          update: jest.fn(({ data }: any) => Promise.resolve({ id: 1, ...data })),
        },
        transfer: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const service = build(prisma);

      const res: any = await service.adjustBalance(1, { USD: 600, UAH: 5900 });

      // USD: 600 − (+100) = 500 ; UAH: 5900 − (−4100) = 10000
      expect(res.startBalance).toEqual({ UAH: 10000, USD: 500 });
    });

    it('враховує USDT-готівку і передачі (раніше коригування їх ігнорувало)', async () => {
      const shift = {
        id: 1,
        status: 'OPEN',
        cashDeskId: 7,
        openedAt: new Date(),
        cashDesk: { exchangePointId: 1 },
        startBalance: { UAH: 1000 },
        operations: [],
        cashMovements: [],
        // Продаж USDT приніс у касу 5000 UAH фізичної готівки.
        usdtOperations: [{ side: 'SELL', settleCurrency: 'UAH', settleAmount: 5000 }],
      };
      const prisma = {
        shift: {
          findUnique: jest.fn().mockResolvedValue(shift),
          update: jest.fn(({ data }: any) => Promise.resolve({ id: 1, ...data })),
        },
        // Отримана передача +200 USD.
        transfer: {
          findMany: jest.fn(({ where }: any) =>
            Promise.resolve(where?.status === 'PENDING' ? [] : [
              { currency: 'USD', amount: 200, fromDeskId: 9, toDeskId: 7, counterCurrency: null, counterAmount: null },
            ])),
        },
      };
      const service = build(prisma);

      // Касир каже: по факту UAH 6100, USD 250.
      const res: any = await service.adjustBalance(1, { UAH: 6100, USD: 250 });

      // UAH: 6100 − 5000 (USDT) = 1100 ; USD: 250 − 200 (передача) = 50
      expect(res.startBalance).toEqual({ UAH: 1100, USD: 50 });
    });
  });

  describe('updateCostBasis()', () => {
    // Собівартість каси зі станом: setBasis(upsert) пише, getBasis(findMany) читає —
    // щоб перевірити РЕАЛЬНИЙ перерахунок прибутку, а не лише виклик моків.
    function statefulBasis(init: Record<string, number> = {}) {
      const m = new Map<string, number>(Object.entries(init));
      return {
        _map: m,
        findMany: jest.fn(async () => [...m].map(([currency, avgCost]) => ({ currency, avgCost }))),
        upsert: jest.fn(async ({ create }: any) => { m.set(create.currency, Number(create.avgCost)); return {}; }),
      };
    }

    it('змінює сер. курс гривні і перераховує прибуток відкупу (база — вхід прибутку)', async () => {
      const shift = {
        id: 1, status: 'OPEN', cashDeskId: 7, openedAt: new Date(0), openedById: 5,
        cashDesk: { exchangePointId: 1 },
        startBalance: { UAH: 4200 },
        // Відкуп 100 USD по 41.00.
        operations: [{ id: 10, type: 'BUY', currency: 'USD', amount: 100, totalUah: 4100, cancelled: false }],
        cashMovements: [],
      };
      const basis = statefulBasis({ UAH: 42 }); // сер. курс був 42 → прибуток відкупу 100 ₴
      const updated: Record<number, number> = {};
      const prisma: any = {
        shift: { findUnique: jest.fn().mockResolvedValue(shift) },
        deskCostBasis: basis,
        rate: rateMock([{ currency: 'USD', buy: 41, sell: 42 }]),
        operation: { update: jest.fn(async ({ where, data }: any) => { updated[where.id] = data.profit; return {}; }) },
        transfer: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const service = build(prisma);

      // Знижуємо сер. курс до 41.5 → прибуток відкупу = 100 − 4100/41.5 ≈ 1.2048 $;
      // ₴-знімок за курсом МОМЕНТУ операції (S=42): ≈ 50.60 ₴.
      const res: any = await service.updateCostBasis(1, { UAH: 41.5 }, { sub: 5, role: 'CASHIER' });

      expect(basis._map.get('UAH')).toBe(41.5);        // сер. курс перезаписано
      expect(updated[10]).toBeCloseTo((100 - 4100 / 41.5) * 42, 2); // прибуток перераховано (₴-знімок)
      expect(res.costBasis).toEqual({ UAH: 41.5 });
    });

    it('касир не може правити сер. курс закритої зміни — це переписує збережений звіт', async () => {
      const prisma: any = {
        shift: {
          findUnique: jest.fn().mockResolvedValue({
            id: 1, status: 'CLOSED', cashDeskId: 7, openedById: 5,
            cashDesk: { exchangePointId: 1 }, operations: [], cashMovements: [], usdtOperations: [],
          }),
        },
      };
      const service = build(prisma);
      await expect(
        service.updateCostBasis(1, { UAH: 41 }, { sub: 5, role: 'CASHIER' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('адмін перераховує ЗАКРИТУ зміну під новий сер. курс, не чіпаючи собівартість каси', async () => {
      // Зміна закрилась із базою 42 (прибуток відкупу 100 ₴). Виявилось, що
      // реальний сер. курс був 41.5 — прибуток мав бути іншим. Перерахунок має
      // переписати ПІДСУМКИ ЦІЄЇ зміни, але не базу каси: вона задана власником
      // і є базою сьогоднішньої роботи, а не вчорашньої.
      const shift = {
        id: 1, status: 'CLOSED', cashDeskId: 7, openedById: 5,
        cashDesk: { exchangePointId: 1 },
        openedAt: new Date(0), closedAt: new Date(1),
        startBalance: { UAH: 4200 },
        endBalance: { USD: 100 },
        costBasis: { UAH: 42 },
        usdSellAtClose: 42,
        profit: 100, profitUsd: 100 / 42, factualProfit: 100,
        operations: [{ id: 10, type: 'BUY', currency: 'USD', amount: 100, totalUah: 4100, cancelled: false }],
        cashMovements: [], usdtOperations: [],
      };
      const basis = statefulBasis({ UAH: 42 });
      const shiftUpdate = jest.fn(({ data }: any) => Promise.resolve({ id: 1, ...data }));
      const opUpdate = jest.fn().mockResolvedValue({});
      const prisma: any = {
        shift: { findUnique: jest.fn().mockResolvedValue(shift), update: shiftUpdate },
        deskCostBasis: basis,
        rate: rateMock([{ currency: 'USD', buy: 41, sell: 42 }]),
        operation: { update: opUpdate },
        transfer: { findMany: jest.fn().mockResolvedValue([]) },
      };
      prisma.$transaction = (arg: any) =>
        typeof arg === 'function' ? arg(prisma) : Promise.all(arg);
      const service = build(prisma);

      const res: any = await service.updateCostBasis(1, { UAH: 41.5 }, { sub: 1, role: 'ADMIN' });

      // Відкуп 100 USD за 4100 ₴ проти бази 41.5 → 100 − 4100/41.5 ≈ 1.2048 $;
      // ₴-знімок за курсом моменту операції (S=42) ≈ 50.60 ₴.
      expect(res.after.profitUsd).toBeCloseTo(100 - 4100 / 41.5, 4);
      expect(res.after.profit).toBeCloseTo((100 - 4100 / 41.5) * 42, 2);
      expect(res.before).toEqual({ profit: 100, profitUsd: 100 / 42 });
      // Собівартість КАСИ лишилась недоторканою — правка стосується лише зміни.
      expect(basis._map.get('UAH')).toBe(42);
      expect(shiftUpdate).toHaveBeenCalled();
      expect(shiftUpdate.mock.calls[0][0].data.costBasis).toEqual({ UAH: 41.5 });
      // Прибуток самої операції теж переписано — фінанси рахують по операціях.
      expect(opUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 10 } }),
      );
    });

    it('касир не може редагувати чужу зміну', async () => {
      const prisma: any = {
        shift: { findUnique: jest.fn().mockResolvedValue({ id: 1, status: 'OPEN', cashDeskId: 7, openedById: 5 }) },
      };
      const service = build(prisma);
      await expect(
        service.updateCostBasis(1, { UAH: 41 }, { sub: 99, role: 'CASHIER' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('closeShift() — власність зміни', () => {
    function makePrisma(shift: any) {
      return {
        shift: {
          findUnique: jest.fn().mockResolvedValue(shift),
          update: jest.fn(({ data }: any) => Promise.resolve({ id: 1, ...data })),
        },
        rate: { findMany: jest.fn().mockResolvedValue([]) },
        transfer: { findMany: jest.fn().mockResolvedValue([]) },
      };
    }
    const baseShift = {
      id: 1, status: 'OPEN', cashDeskId: 7, openedAt: new Date(), openedById: 5,
      startBalance: {}, operations: [], cashDesk: { exchangePointId: 1 },
    };

    it('касир НЕ може закрити чужу зміну', async () => {
      const service = build(makePrisma(baseShift));
      await expect(
        service.closeShift(1, {}, { sub: 99, role: 'CASHIER' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('касир закриває СВОЮ зміну; адмін — будь-чию', async () => {
      const own = build(makePrisma(baseShift));
      await expect(own.closeShift(1, {}, { sub: 5, role: 'CASHIER' })).resolves.toBeDefined();

      const admin = build(makePrisma(baseShift));
      await expect(admin.closeShift(1, {}, { sub: 99, role: 'ADMIN' })).resolves.toBeDefined();
    });
  });
});
