import { BadRequestException, ConflictException } from '@nestjs/common';
import { computeBonus, getCustomerBalance, normalizePhone, opsLeftToPayout } from './bonus';
import { CustomersService } from './customers.service';
import { OperationsService } from '../operations/operations.service';
import { CashMovementsService } from '../cash-movements/cash-movements.service';

/**
 * Бонусна програма: клієнт отримує ₴ за кожну операцію й забирає їх готівкою.
 * Гроші реальні — тому важливо, щоб (1) нараховувалось рівно за правилом
 * адміна, (2) не можна було видати більше, ніж нараховано, (3) видача йшла
 * як витрата (зменшувала прибуток), а нарахування — ні.
 */

describe('normalizePhone — один клієнт незалежно від формату номера', () => {
  it.each(['067 123 45 67', '+380671234567', '380671234567', '80671234567', '(067) 123-45-67'])(
    '%s → 380671234567',
    (raw) => expect(normalizePhone(raw)).toBe('380671234567'),
  );
  it('сміття не стає «клієнтом»', () => {
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('')).toBeNull();
  });
});

describe('computeBonus — правило адміна', () => {
  it('FIXED: однакова сума за будь-яку операцію', () => {
    const cfg = { enabled: true, mode: 'FIXED' as const, value: 1, minOps: 0 };
    expect(computeBonus(cfg, 100)).toBe(1);
    expect(computeBonus(cfg, 100_000)).toBe(1);
  });
  it('PERCENT: % від ₴-обороту, округлено до копійки', () => {
    expect(computeBonus({ enabled: true, mode: 'PERCENT', value: 0.1, minOps: 0 }, 41_537)).toBe(41.54);
  });
  it('вимкнена програма нічого не нараховує, навіть із заданим значенням', () => {
    expect(computeBonus({ enabled: false, mode: 'FIXED', value: 5, minOps: 0 }, 1000)).toBe(0);
  });
});

describe('getCustomerBalance — баланс = нараховано − видано, без скасованих', () => {
  it('рахує лише не скасовані документи', async () => {
    const db = {
      customer: { findUnique: jest.fn().mockResolvedValue({ initialOps: 0, initialBonus: 0 }) },
      operation: { aggregate: jest.fn().mockResolvedValue({ _sum: { bonusAmount: 3 } }), count: jest.fn().mockResolvedValue(0) },
      cashMovement: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 1 } }), findFirst: jest.fn().mockResolvedValue({ createdAt: new Date() }) },
    };
    expect(await getCustomerBalance(db, 5)).toEqual({ accrued: 3, paidOut: 1, balance: 2, opsSincePayout: 0 });
    // Сторно операції/видачі має автоматично змінювати баланс — тому фільтр cancelled:false.
    expect(db.operation.aggregate.mock.calls[0][0].where).toEqual({ customerId: 5, cancelled: false });
    expect(db.cashMovement.aggregate.mock.calls[0][0].where).toEqual({ customerId: 5, cancelled: false });
  });
});

// ── Нарахування в операції ───────────────────────────────────────────────

function opPrisma() {
  return {
    shift: {
      findUnique: jest.fn().mockResolvedValue({
        id: 1, status: 'OPEN', cashDeskId: 7, openedAt: new Date(),
        startBalance: { UAH: 1_000_000, USD: 10_000 },
        operations: [], cashMovements: [], usdtOperations: [],
        cashDesk: { exchangePointId: 1, exchangePoint: { code: 'T1' } },
      }),
    },
    transfer: { findMany: jest.fn().mockResolvedValue([]) },
    rate: { findFirst: jest.fn().mockResolvedValue({ currency: 'USD', buy: 41, sell: 41.5, status: 'ACTIVE' }) },
    customer: {
      findUnique: jest.fn().mockResolvedValue({ id: 9, phone: '380671234567' }),
      upsert: jest.fn().mockResolvedValue({ id: 10, phone: '380501112233' }),
    },
    operation: {
      create: jest.fn(({ data }: any) => Promise.resolve({ id: 1, ...data })),
      findUnique: jest.fn(),
      update: jest.fn(({ data }: any) => Promise.resolve({ id: 1, ...data })),
    },
    operationEdit: { create: jest.fn().mockResolvedValue({ id: 1 }) },
    $queryRawUnsafe: jest.fn().mockResolvedValue([{ nextval: 1n }]),
    telegramContact: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn().mockResolvedValue({}), deleteMany: jest.fn().mockResolvedValue({}), delete: jest.fn().mockResolvedValue({}) },
  };
}
const profitStub = { recomputeShiftOps: jest.fn().mockResolvedValue(undefined) };
const settingsWith = (cfg: any) => ({ getBonusConfig: jest.fn().mockResolvedValue(cfg), getLargeOpUah: jest.fn().mockResolvedValue(0) });
const SELL_100 = { shiftId: 1, currency: 'USD', amount: 100, rate: 41.5, mode: 'SELL' as const }; // 4 150 ₴

describe('OperationsService — нарахування бонусу', () => {
  it('FIXED 1 ₴: операція з клієнтом отримує 1 ₴ і привʼязку до клієнта', async () => {
    const prisma = opPrisma();
    const s = new OperationsService(prisma as any, settingsWith({ enabled: true, mode: 'FIXED', value: 1 }) as any, profitStub as any);
    const res: any = await s.create({ ...SELL_100, customerId: 9 }, 7);
    expect(res.customerId).toBe(9);
    expect(res.bonusAmount).toBe(1);
  });

  it('PERCENT 0.1%: бонус від ₴-суми операції (4 150 ₴ → 4.15 ₴)', async () => {
    const prisma = opPrisma();
    const s = new OperationsService(prisma as any, settingsWith({ enabled: true, mode: 'PERCENT', value: 0.1 }) as any, profitStub as any);
    const res: any = await s.create({ ...SELL_100, customerId: 9 }, 7);
    expect(res.bonusAmount).toBe(4.15);
  });

  it('без клієнта бонус не нараховується (нікому його потім видати)', async () => {
    const prisma = opPrisma();
    const s = new OperationsService(prisma as any, settingsWith({ enabled: true, mode: 'FIXED', value: 1 }) as any, profitStub as any);
    const res: any = await s.create(SELL_100, 7);
    expect(res.customerId).toBeNull();
    expect(res.bonusAmount).toBe(0);
  });

  it('вимкнена програма: клієнт привʼязується, але бонус 0', async () => {
    const prisma = opPrisma();
    const s = new OperationsService(prisma as any, settingsWith({ enabled: false, mode: 'FIXED', value: 1 }) as any, profitStub as any);
    const res: any = await s.create({ ...SELL_100, customerId: 9 }, 7);
    expect(res.customerId).toBe(9);
    expect(res.bonusAmount).toBe(0);
  });

  it('офлайн-черга: лише телефон → клієнта знайдено/створено за нормалізованим номером', async () => {
    const prisma = opPrisma();
    const s = new OperationsService(prisma as any, settingsWith({ enabled: true, mode: 'FIXED', value: 1 }) as any, profitStub as any);
    const res: any = await s.create({ ...SELL_100, customerPhone: '050 111 22 33' }, 7);
    expect(prisma.customer.upsert.mock.calls[0][0].where).toEqual({ phone: '380501112233' });
    expect(res.customerId).toBe(10);
  });

  it('неіснуючий клієнт — помилка, а не «тихо без бонусу»', async () => {
    const prisma = opPrisma();
    prisma.customer.findUnique.mockResolvedValue(null);
    const s = new OperationsService(prisma as any, settingsWith({ enabled: true, mode: 'FIXED', value: 1 }) as any, profitStub as any);
    await expect(s.create({ ...SELL_100, customerId: 999 }, 7)).rejects.toThrow(BadRequestException);
    expect(prisma.operation.create).not.toHaveBeenCalled();
  });

  function editable(prisma: any, bonusAmount: number) {
    prisma.operation.findUnique.mockResolvedValue({
      id: 1, shiftId: 1, type: 'SELL', currency: 'USD', amount: 100, rate: 41.5, payCurrency: null, payAmount: null,
      cancelled: false, customerId: 9, bonusAmount,
      shift: { status: 'OPEN', cashDesk: { exchangePointId: 1, exchangePoint: { code: 'T1' } } },
    });
  }

  it('PERCENT: виправлення суми перераховує бонус (навіть якщо програму вже вимкнули)', async () => {
    const prisma = opPrisma();
    editable(prisma, 4.15);
    const s = new OperationsService(prisma as any, settingsWith({ enabled: false, mode: 'PERCENT', value: 0.1 }) as any, profitStub as any);
    const res: any = await s.update(1, { amount: 200, rate: 41.5 }, 1);
    expect(res.bonusAmount).toBe(8.3); // 8 300 ₴ × 0.1%
  });

  it('FIXED: виправлення суми не змінює бонус (він за операцію, не за суму)', async () => {
    const prisma = opPrisma();
    editable(prisma, 1);
    const s = new OperationsService(prisma as any, settingsWith({ enabled: true, mode: 'FIXED', value: 5 }) as any, profitStub as any);
    const res: any = await s.update(1, { amount: 200, rate: 41.5 }, 1);
    // Знімок: нове правило (5 ₴) не переписує нараховані раніше 1 ₴.
    expect(res.bonusAmount).toBeUndefined();
  });
});

// ── Клієнт до вже проведеної операції (вікно редагування) ───────────────

describe('OperationsService.update — клієнт заднім числом', () => {
  function setup(op: { customerId: number | null; bonusAmount: number }, balance = { accrued: 0, paidOut: 0 }) {
    const prisma: any = opPrisma();
    prisma.operation.findUnique.mockResolvedValue({
      id: 1, shiftId: 1, type: 'SELL', currency: 'USD', amount: 100, rate: 41.5, payCurrency: null, payAmount: null,
      cancelled: false, ...op,
      shift: { status: 'OPEN', cashDesk: { exchangePointId: 1, exchangePoint: { code: 'T1' } } },
    });
    prisma.customer.findUnique.mockImplementation(({ where }: any) =>
      Promise.resolve({ 9: { id: 9, phone: '380671234567', name: 'Іван' }, 11: { id: 11, phone: '380501112233', name: 'Петро' } }[where.id as 9 | 11] ?? null));
    prisma.operation.aggregate = jest.fn().mockResolvedValue({ _sum: { bonusAmount: balance.accrued } });
    prisma.operation.count = jest.fn().mockResolvedValue(0);
    prisma.cashMovement = {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: balance.paidOut } }),
      findFirst: jest.fn().mockResolvedValue(null),
    };
    return prisma;
  }
  const FIXED_1 = { enabled: true, mode: 'FIXED', value: 1 };
  const edit = { amount: 100, rate: 41.5 };

  it('забули вибрати клієнта → додаємо, бонус нараховується за поточним правилом, зміна в журналі', async () => {
    const prisma = setup({ customerId: null, bonusAmount: 0 });
    const s = new OperationsService(prisma, settingsWith(FIXED_1) as any, profitStub as any);
    const res: any = await s.update(1, { ...edit, customerId: 9 }, 1);
    expect(res).toMatchObject({ customerId: 9, bonusAmount: 1 });
    expect(prisma.operationEdit.create.mock.calls[0][0].data.note).toBe('Клієнт: — → Іван');
  });

  it('не той клієнт → бонус переходить до нового в тій самій сумі (знімок, не нове правило)', async () => {
    const prisma = setup({ customerId: 9, bonusAmount: 1 }, { accrued: 1, paidOut: 0 });
    const s = new OperationsService(prisma, settingsWith({ enabled: true, mode: 'FIXED', value: 5 }) as any, profitStub as any);
    const res: any = await s.update(1, { ...edit, customerId: 11 }, 1);
    expect(res).toMatchObject({ customerId: 11, bonusAmount: 1 });
  });

  it('прибрати клієнта → бонус знімається', async () => {
    const prisma = setup({ customerId: 9, bonusAmount: 1 }, { accrued: 1, paidOut: 0 });
    const s = new OperationsService(prisma, settingsWith(FIXED_1) as any, profitStub as any);
    const res: any = await s.update(1, { ...edit, customerId: null }, 1);
    expect(res).toMatchObject({ customerId: null, bonusAmount: 0 });
  });

  it('бонус уже видано готівкою → змінити клієнта не можна (баланс пішов би в мінус), журнал не пишемо', async () => {
    const prisma = setup({ customerId: 9, bonusAmount: 1 }, { accrued: 1, paidOut: 1 });
    const s = new OperationsService(prisma, settingsWith(FIXED_1) as any, profitStub as any);
    await expect(s.update(1, { ...edit, customerId: null }, 1)).rejects.toThrow(/уже отримав готівкою/);
    expect(prisma.operationEdit.create).not.toHaveBeenCalled();
    expect(prisma.operation.update).not.toHaveBeenCalled();
  });

  it('customerId не передано → клієнта не чіпаємо', async () => {
    const prisma = setup({ customerId: 9, bonusAmount: 1 });
    const s = new OperationsService(prisma, settingsWith(FIXED_1) as any, profitStub as any);
    const res: any = await s.update(1, edit, 1);
    expect(res.customerId).toBeUndefined();
  });
});

describe('OperationsService.setCustomer — касир виправляє лише клієнта', () => {
  function setup(shift: { status: string; openedById: number }) {
    const prisma: any = opPrisma();
    prisma.operation.findUnique.mockResolvedValue({
      id: 1, amount: 100, rate: 41.5, totalUah: 4150, cancelled: false, customerId: null, bonusAmount: 0, shift,
    });
    return prisma;
  }
  const FIXED_1 = { enabled: true, mode: 'FIXED', value: 1 };
  const cashier = { sub: 7, role: 'CASHIER' };

  it('своя відкрита зміна: клієнт додається, бонус нараховано; сума й курс у журналі ті самі', async () => {
    const prisma = setup({ status: 'OPEN', openedById: 7 });
    const s = new OperationsService(prisma, settingsWith(FIXED_1) as any, profitStub as any);
    const res: any = await s.setCustomer(1, 9, cashier);
    expect(res).toMatchObject({ customerId: 9, bonusAmount: 1 });
    // Через цей шлях касир не може змінити гроші операції.
    expect(Object.keys(prisma.operation.update.mock.calls[0][0].data).sort()).toEqual(['bonusAmount', 'customerId']);
    const log = prisma.operationEdit.create.mock.calls[0][0].data;
    expect(log.newAmount).toBe(log.prevAmount);
    expect(log.newRate).toBe(log.prevRate);
  });

  it('чужа зміна → касиру заборонено', async () => {
    const prisma = setup({ status: 'OPEN', openedById: 99 });
    const s = new OperationsService(prisma, settingsWith(FIXED_1) as any, profitStub as any);
    await expect(s.setCustomer(1, 9, cashier)).rejects.toThrow(/своєї зміни/);
    expect(prisma.operation.update).not.toHaveBeenCalled();
  });

  it('адміну — і в чужій зміні', async () => {
    const prisma = setup({ status: 'OPEN', openedById: 99 });
    const s = new OperationsService(prisma, settingsWith(FIXED_1) as any, profitStub as any);
    const res: any = await s.setCustomer(1, 9, { sub: 1, role: 'ADMIN' });
    expect(res.customerId).toBe(9);
  });

  it('закрита зміна → не можна нікому (підсумки вже зафіксовані)', async () => {
    const prisma = setup({ status: 'CLOSED', openedById: 7 });
    const s = new OperationsService(prisma, settingsWith(FIXED_1) as any, profitStub as any);
    await expect(s.setCustomer(1, 9, cashier)).rejects.toThrow(/Зміна закрита/);
  });
});

// ── Видача бонусу (інкасація «Кешбек») ───────────────────────────────────

function cmPrisma(balance: { accrued: number; paidOut: number; opsSince?: number; initialOps?: number; lastPayout?: boolean }) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 9 }]),
    customer: { findUnique: jest.fn().mockResolvedValue({ initialOps: balance.initialOps ?? 0, initialBonus: 0 }) },
    operation: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { bonusAmount: balance.accrued } }),
      count: jest.fn().mockResolvedValue(balance.opsSince ?? 0),
    },
    cashMovement: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: balance.paidOut } }),
      findFirst: jest.fn().mockResolvedValue(balance.lastPayout ? { createdAt: new Date('2026-12-01') } : null),
      create: jest.fn(({ data }: any) => Promise.resolve({ id: 1, ...data })),
    },
    rate: { findMany: jest.fn().mockResolvedValue([{ currency: 'USD', sell: 41.5 }]) },
    expense: { create: jest.fn(({ data }: any) => Promise.resolve({ id: 77, ...data })) },
  };
  const prisma = {
    shift: {
      findUnique: jest.fn().mockResolvedValue({
        id: 1, status: 'OPEN', cashDeskId: 7, openedAt: new Date(),
        startBalance: { UAH: 10_000 }, operations: [], cashMovements: [], usdtOperations: [],
        cashDesk: { exchangePointId: 1 },
      }),
    },
    transfer: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRawUnsafe: jest.fn().mockResolvedValue([{ nextval: 1n }]),
    $transaction: jest.fn((fn: any) => fn(tx)),
  };
  return { prisma, tx };
}
const cmSettingsWith = (minOps: number) => ({
  getCashBankEnabled: jest.fn().mockResolvedValue(false),
  getBonusConfig: jest.fn().mockResolvedValue({ enabled: true, mode: 'FIXED', value: 1, minOps }),
});
const cmSettings = cmSettingsWith(0);
const payout = (amount: number, extra: any = {}) => ({
  shiftId: 1, direction: 'OUT' as const, currency: 'UAH', amount, source: 'Кешбек', expenseCategory: 'Кешбек', customerId: 9, ...extra,
});

describe('CashMovementsService — видача бонусу', () => {
  it('видача в межах балансу: рух привʼязаний до клієнта + витрата «Кешбек» (зменшує прибуток)', async () => {
    const { prisma, tx } = cmPrisma({ accrued: 3, paidOut: 1 });
    const s = new CashMovementsService(prisma as any, {} as any, cmSettings as any, {} as any);
    const res: any = await s.create(payout(2), 1);
    expect(res.customerId).toBe(9);
    expect(tx.expense.create.mock.calls[0][0].data).toMatchObject({ amount: 2, category: 'Кешбек' });
    expect(res.profit).toBe(-2);
  });

  it('не можна видати більше, ніж нараховано', async () => {
    const { prisma, tx } = cmPrisma({ accrued: 3, paidOut: 2 });
    const s = new CashMovementsService(prisma as any, {} as any, cmSettings as any, {} as any);
    await expect(s.create(payout(2), 1)).rejects.toThrow(/Бонусний баланс клієнта 1.00/);
    expect(tx.cashMovement.create).not.toHaveBeenCalled();
    expect(tx.expense.create).not.toHaveBeenCalled();
  });

  it('бонус — лише гривнею і лише через «Кешбек»', async () => {
    const { prisma } = cmPrisma({ accrued: 100, paidOut: 0 });
    const s = new CashMovementsService(prisma as any, {} as any, cmSettings as any, {} as any);
    await expect(s.create(payout(2, { currency: 'USD' }), 1)).rejects.toThrow(/лише в гривні/);
    await expect(s.create(payout(2, { expenseCategory: 'Оренда' }), 1)).rejects.toThrow(/«Кешбек»/);
  });

  it('«Кешбек» без клієнта працює як раніше (без перевірки балансу)', async () => {
    const { prisma, tx } = cmPrisma({ accrued: 0, paidOut: 0 });
    const s = new CashMovementsService(prisma as any, {} as any, cmSettings as any, {} as any);
    const res: any = await s.create(payout(50, { customerId: undefined }), 1);
    expect(res.customerId).toBeNull();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('Поріг «видача після X операцій» (наліпки на картці)', () => {
  it('opsLeftToPayout: 7 з 10 → ще 3; 10 з 10 → 0; без порогу → 0', () => {
    const cfg = (minOps: number) => ({ enabled: true, mode: 'FIXED' as const, value: 1, minOps });
    expect(opsLeftToPayout(cfg(10), 7)).toBe(3);
    expect(opsLeftToPayout(cfg(10), 10)).toBe(0);
    expect(opsLeftToPayout(cfg(0), 0)).toBe(0);
  });

  it('до першої видачі наліпки паперової картки додаються до операцій у системі', async () => {
    const db = {
      customer: { findUnique: jest.fn().mockResolvedValue({ initialOps: 7, initialBonus: 7 }) },
      operation: { aggregate: jest.fn().mockResolvedValue({ _sum: { bonusAmount: 3 } }), count: jest.fn().mockResolvedValue(3) },
      cashMovement: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }), findFirst: jest.fn().mockResolvedValue(null) },
    };
    expect(await getCustomerBalance(db, 5)).toEqual({ accrued: 10, paidOut: 0, balance: 10, opsSincePayout: 10 });
  });

  it('після видачі лічильник з нуля: рахуємо лише операції ПІСЛЯ останньої видачі, без старих наліпок', async () => {
    const paidAt = new Date('2026-12-20');
    const db = {
      customer: { findUnique: jest.fn().mockResolvedValue({ initialOps: 7, initialBonus: 7 }) },
      operation: { aggregate: jest.fn().mockResolvedValue({ _sum: { bonusAmount: 5 } }), count: jest.fn().mockResolvedValue(2) },
      cashMovement: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 10 } }), findFirst: jest.fn().mockResolvedValue({ createdAt: paidAt }) },
    };
    const r = await getCustomerBalance(db, 5);
    expect(r.opsSincePayout).toBe(2);
    expect(db.operation.count.mock.calls[0][0].where).toEqual({ customerId: 5, cancelled: false, createdAt: { gt: paidAt } });
  });

  it('видача до порогу → відмова, без руху каси й витрати', async () => {
    const { prisma, tx } = cmPrisma({ accrued: 10, paidOut: 0, opsSince: 7 });
    const s = new CashMovementsService(prisma as any, {} as any, cmSettingsWith(10) as any, {} as any);
    await expect(s.create(payout(5), 1)).rejects.toThrow(/після 10 операцій: у клієнта 7, ще 3/);
    expect(tx.cashMovement.create).not.toHaveBeenCalled();
    expect(tx.expense.create).not.toHaveBeenCalled();
  });

  it('поріг досягнуто (з урахуванням старих наліпок) → видача проходить', async () => {
    const { prisma } = cmPrisma({ accrued: 10, paidOut: 0, opsSince: 3, initialOps: 7 });
    const s = new CashMovementsService(prisma as any, {} as any, cmSettingsWith(10) as any, {} as any);
    const res: any = await s.create(payout(10), 1);
    expect(res.customerId).toBe(9);
  });
});

// ── Клієнти: пошук і додавання касиром ───────────────────────────────────

describe('CustomersService', () => {
  const balanceStubs = {
    operation: { aggregate: jest.fn().mockResolvedValue({ _sum: { bonusAmount: 0 } }), count: jest.fn().mockResolvedValue(0) },
    cashMovement: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }), findFirst: jest.fn().mockResolvedValue(null) },
    telegramContact: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn().mockResolvedValue({}), deleteMany: jest.fn().mockResolvedValue({}), delete: jest.fn().mockResolvedValue({}) },
  };
  const svcSettings = (cfg: any = { enabled: true, mode: 'FIXED', value: 1, minOps: 0 }) =>
    ({ getBonusConfig: jest.fn().mockResolvedValue(cfg), getBonusNotifyConfig: jest.fn().mockResolvedValue({ showName: true }) }) as any;

  function priorPrisma(payouts: number) {
    return {
      ...balanceStubs,
      customer: {
        findUnique: jest.fn().mockResolvedValue({ id: 5, phone: '380671234567', name: 'Іван', initialOps: 0, initialBonus: 0 }),
        update: jest.fn(({ data }: any) => Promise.resolve({ id: 5, phone: '380671234567', name: 'Іван', ...data })),
      },
      cashMovement: { ...balanceStubs.cashMovement, count: jest.fn().mockResolvedValue(payouts) },
    };
  }

  function editPrisma(other: any) {
    return {
      ...balanceStubs,
      customer: {
        findUnique: jest.fn(({ where }: any) => Promise.resolve(
          where.phone ? other : { id: 5, phone: '380671234567', name: 'Іван', initialOps: 0, initialBonus: 0 })),
        update: jest.fn(({ data }: any) => Promise.resolve({ id: 5, phone: '380671234567', name: 'Іван', ...data })),
      },
    };
  }

  it('редагування: імʼя обрізається, телефон нормалізується до 380…', async () => {
    const prisma = editPrisma(null);
    await new CustomersService(prisma as any, svcSettings()).update(5, { name: ' Іван Петрович ', phone: '+38 (050) 111-22-33' });
    expect(prisma.customer.update.mock.calls[0][0].data).toEqual({ name: 'Іван Петрович', phone: '380501112233', telegramChatId: null });
  });

  it('редагування: номер іншого клієнта → 409, щоб не злити два бонусні баланси', async () => {
    const prisma = editPrisma({ id: 8, phone: '380501112233' });
    await expect(new CustomersService(prisma as any, svcSettings()).update(5, { phone: '0501112233' })).rejects.toThrow(ConflictException);
    expect(prisma.customer.update).not.toHaveBeenCalled();
  });

  it('редагування: некоректний номер → 400', async () => {
    const prisma = editPrisma(null);
    await expect(new CustomersService(prisma as any, svcSettings()).update(5, { phone: '123' })).rejects.toThrow(BadRequestException);
  });

  it('попередні операції вже доданому клієнту: +7 операцій і 7 × 1 ₴ бонусу', async () => {
    const prisma = priorPrisma(0);
    await new CustomersService(prisma as any, svcSettings()).addPriorOps(5, 7);
    expect(prisma.customer.update.mock.calls[0][0].data).toEqual({ initialOps: { increment: 7 }, initialBonus: { increment: 7 } });
  });

  it('після першої видачі додати попередні операції не можна (лічильник уже з нуля)', async () => {
    const prisma = priorPrisma(1);
    await expect(new CustomersService(prisma as any, svcSettings()).addPriorOps(5, 7)).rejects.toThrow(/до першої видачі/);
    expect(prisma.customer.update).not.toHaveBeenCalled();
  });

  it('паперова картка — 12 наліпок: більше 12 попередніх операцій разом не можна (бонус ≤ ставка × 12)', async () => {
    const prisma = priorPrisma(0);
    prisma.customer.findUnique.mockResolvedValue({ id: 5, phone: '380671234567', name: 'Іван', initialOps: 10, initialBonus: 10 });
    await expect(new CustomersService(prisma as any, svcSettings()).addPriorOps(5, 3)).rejects.toThrow(/не більше 12.*уже додано 10, можна ще 2/);
    expect(prisma.customer.update).not.toHaveBeenCalled();
    await new CustomersService(prisma as any, svcSettings()).addPriorOps(5, 2);
    expect(prisma.customer.update).toHaveBeenCalled();
  });

  it('при додаванні клієнта — теж не більше 12 попередніх операцій', async () => {
    const prisma: any = { ...balanceStubs, customer: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn() } };
    await expect(new CustomersService(prisma, svcSettings()).create({ phone: '0671112299', initialOps: 1000 })).rejects.toThrow(/не більше 12/);
    expect(prisma.customer.create).not.toHaveBeenCalled();
  });

  it('0 або дробове число операцій — помилка', async () => {
    const prisma = priorPrisma(0);
    await expect(new CustomersService(prisma as any, svcSettings()).addPriorOps(5, 0)).rejects.toThrow(BadRequestException);
    await expect(new CustomersService(prisma as any, svcSettings()).addPriorOps(5, 2.5)).rejects.toThrow(BadRequestException);
    expect(prisma.customer.update).not.toHaveBeenCalled();
  });

  it('пошук за частиною номера в місцевому форматі знаходить збережений 380…', async () => {
    const prisma = { ...balanceStubs, customer: { findMany: jest.fn().mockResolvedValue([]) } };
    await new CustomersService(prisma as any, svcSettings()).search('067123');
    const or = prisma.customer.findMany.mock.calls[0][0].where.OR;
    expect(or).toContainEqual({ phone: { contains: '67123' } });
    expect(or).toContainEqual({ name: { contains: '067123', mode: 'insensitive' } });
  });

  it('пошук за іменем — без регістру; телефонну умову не додаємо', async () => {
    const prisma = { ...balanceStubs, customer: { findMany: jest.fn().mockResolvedValue([]) } };
    await new CustomersService(prisma as any, svcSettings()).search('іва');
    expect(prisma.customer.findMany.mock.calls[0][0].where.OR).toEqual([{ name: { contains: 'іва', mode: 'insensitive' } }]);
  });

  it('дубль телефону → 409 з наявним клієнтом (касир не плодить двійників)', async () => {
    const prisma = {
      ...balanceStubs,
      customer: { findUnique: jest.fn().mockResolvedValue({ id: 1, phone: '380671234567', name: 'Іван' }), create: jest.fn() },
    };
    await expect(new CustomersService(prisma as any, svcSettings()).create({ name: 'Ваня', phone: '+38 067 123 45 67' })).rejects.toThrow(ConflictException);
    expect(prisma.customer.create).not.toHaveBeenCalled();
  });

  it('новий клієнт зберігається з нормалізованим телефоном', async () => {
    const prisma = {
      ...balanceStubs,
      customer: {
        findUnique: jest.fn(({ where }: any) => Promise.resolve(where.id ? { initialOps: 0, initialBonus: 0 } : null)),
        create: jest.fn(({ data }: any) => Promise.resolve({ id: 2, ...data })),
      },
    };
    const res: any = await new CustomersService(prisma as any, svcSettings()).create({ name: ' Іван ', phone: '067 123 45 67' });
    expect(res).toMatchObject({ phone: '380671234567', name: 'Іван', balance: 0 });
  });

  it('касир додає клієнта, який раніше ділився номером з ботом → чат привʼязується, людину вітає бот', async () => {
    const telegram = { sendToChat: jest.fn().mockResolvedValue(true) };
    const prisma: any = {
      ...balanceStubs,
      customer: {
        findUnique: jest.fn(({ where }: any) => Promise.resolve(where.id ? { initialOps: 0, initialBonus: 0 } : null)),
        create: jest.fn(({ data }: any) => Promise.resolve({ id: 2, telegramChatId: null, ...data })),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        update: jest.fn(({ data }: any) => Promise.resolve({ id: 2, phone: '380671234567', name: 'Іван', ...data })),
      },
      telegramContact: { ...balanceStubs.telegramContact, findFirst: jest.fn().mockResolvedValue({ chatId: '555', phone: '380671234567' }), delete: jest.fn().mockResolvedValue({}) },
    };
    const res: any = await new CustomersService(prisma, svcSettings(), telegram as any).create({ name: 'Іван', phone: '0671234567' });
    expect(prisma.customer.update).toHaveBeenCalledWith({ where: { id: 2 }, data: { telegramChatId: '555' } });
    expect(prisma.telegramContact.delete).toHaveBeenCalledWith({ where: { chatId: '555' } });
    expect(telegram.sendToChat).toHaveBeenCalledWith('555', expect.stringContaining('додано в бонусну програму'));
    expect(res.telegramLinked).toBe(true);
    expect(res.telegramChatId).toBeUndefined(); // chat id назовні не віддаємо
  });

  it('привітання при привʼязці без імені, якщо галочку «Імʼя клієнта» знято', async () => {
    const telegram = { sendToChat: jest.fn().mockResolvedValue(true) };
    const prisma: any = {
      ...balanceStubs,
      customer: {
        findUnique: jest.fn(({ where }: any) => Promise.resolve(where.id ? { initialOps: 0, initialBonus: 0 } : null)),
        create: jest.fn(({ data }: any) => Promise.resolve({ id: 2, telegramChatId: null, ...data })),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        update: jest.fn(({ data }: any) => Promise.resolve({ id: 2, phone: '380671234567', name: 'Іван', ...data })),
      },
      telegramContact: { ...balanceStubs.telegramContact, findFirst: jest.fn().mockResolvedValue({ chatId: '555', phone: '380671234567' }) },
    };
    const settings = { getBonusConfig: jest.fn().mockResolvedValue({ enabled: true, mode: 'FIXED', value: 1, minOps: 0 }),
      getBonusNotifyConfig: jest.fn().mockResolvedValue({ showName: false }) };
    await new CustomersService(prisma, settings as any, telegram as any).create({ name: 'Іван', phone: '0671234567' });
    expect(telegram.sendToChat.mock.calls[0][1]).not.toContain('Іван');
  });

  it('номера в боті не було → нічого не привʼязуємо й не пишемо', async () => {
    const telegram = { sendToChat: jest.fn() };
    const prisma: any = {
      ...balanceStubs,
      customer: {
        findUnique: jest.fn(({ where }: any) => Promise.resolve(where.id ? { initialOps: 0, initialBonus: 0 } : null)),
        create: jest.fn(({ data }: any) => Promise.resolve({ id: 2, telegramChatId: null, ...data })),
        update: jest.fn(),
      },
    };
    const res: any = await new CustomersService(prisma, svcSettings(), telegram as any).create({ phone: '0671234567' });
    expect(prisma.customer.update).not.toHaveBeenCalled();
    expect(telegram.sendToChat).not.toHaveBeenCalled();
    expect(res.telegramLinked).toBe(false);
  });

  it('паперова картка: 7 наліпок × 1 ₴ → бонус 7 ₴ знімком при додаванні', async () => {
    const prisma = {
      ...balanceStubs,
      customer: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn(({ data }: any) => Promise.resolve({ id: 3, ...data })) },
    };
    await new CustomersService(prisma as any, svcSettings()).create({ name: 'Оля', phone: '0671112233', initialOps: 7 }).catch(() => {});
    expect(prisma.customer.create.mock.calls[0][0].data).toMatchObject({ initialOps: 7, initialBonus: 7 });
  });

  it('паперова картка в режимі %: наліпки зараховуються, а гроші — ні (сума старих операцій невідома)', async () => {
    const prisma = {
      ...balanceStubs,
      customer: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn(({ data }: any) => Promise.resolve({ id: 4, ...data })) },
    };
    await new CustomersService(prisma as any, svcSettings({ enabled: true, mode: 'PERCENT', value: 0.1, minOps: 10 }))
      .create({ phone: '0671112244', initialOps: 7 }).catch(() => {});
    expect(prisma.customer.create.mock.calls[0][0].data).toMatchObject({ initialOps: 7, initialBonus: 0 });
  });
});

// ── Знахідки код-ревью ───────────────────────────────────────────────────

describe('Сторно операції з бонусом', () => {
  function stornoPrisma(balance: { accrued: number; paidOut: number }) {
    const prisma: any = {
      operation: {
        findUnique: jest.fn().mockResolvedValue({
          id: 1, customerId: 9, bonusAmount: 10, cancelled: false, createdAt: new Date(), shiftId: 1, shift: { status: 'OPEN' },
        }),
        update: jest.fn(({ data }: any) => Promise.resolve({ id: 1, ...data })),
        aggregate: jest.fn().mockResolvedValue({ _sum: { bonusAmount: balance.accrued } }),
        count: jest.fn().mockResolvedValue(1),
      },
      customer: { findUnique: jest.fn().mockResolvedValue({ initialOps: 0, initialBonus: 0 }) },
      cashMovement: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: balance.paidOut } }),
        findFirst: jest.fn().mockResolvedValue(balance.paidOut ? { createdAt: new Date() } : null),
      },
    };
    const settings = { getStornoWindowMinutes: jest.fn().mockResolvedValue(30) };
    return { s: new OperationsService(prisma, settings as any, profitStub as any), prisma };
  }

  it('бонус уже видано готівкою → сторно заборонено (інакше баланс клієнта в мінус)', async () => {
    const { s, prisma } = stornoPrisma({ accrued: 10, paidOut: 10 });
    await expect(s.storno(1, 7)).rejects.toThrow(/уже отримав готівкою — сторно неможливе/);
    expect(prisma.operation.update).not.toHaveBeenCalled();
  });

  it('бонус ще на балансі → сторно проходить і бонус знімається', async () => {
    const { s, prisma } = stornoPrisma({ accrued: 10, paidOut: 0 });
    await s.storno(1, 7);
    expect(prisma.operation.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ cancelled: true }) }));
  });
});

describe('Зміна телефону клієнта і Telegram', () => {
  function prismaFor(currentPhone: string) {
    return {
      ...{
        operation: { aggregate: jest.fn().mockResolvedValue({ _sum: { bonusAmount: 0 } }), count: jest.fn().mockResolvedValue(0) },
        cashMovement: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }), findFirst: jest.fn().mockResolvedValue(null) },
        telegramContact: { findFirst: jest.fn().mockResolvedValue(null) },
      },
      customer: {
        findUnique: jest.fn(({ where }: any) => Promise.resolve(where.phone ? null
          : { id: 5, phone: currentPhone, name: 'Іван', telegramChatId: '777', initialOps: 0, initialBonus: 0 })),
        update: jest.fn(({ data }: any) => Promise.resolve({ id: 5, phone: currentPhone, name: 'Іван', telegramChatId: '777', ...data })),
      },
    } as any;
  }
  const st = { getBonusConfig: jest.fn(), getBonusNotifyConfig: jest.fn().mockResolvedValue({ showName: true }) } as any;

  it('виправили номер на інший → чат, привʼязаний через старий номер, відвʼязується', async () => {
    const prisma = prismaFor('380671234567');
    await new CustomersService(prisma, st).update(5, { phone: '0501112233' });
    expect(prisma.customer.update.mock.calls[0][0].data).toEqual({ phone: '380501112233', telegramChatId: null });
  });

  it('той самий номер (лише інший формат) → привʼязка лишається', async () => {
    const prisma = prismaFor('380671234567');
    await new CustomersService(prisma, st).update(5, { phone: '+38 067 123 45 67' });
    expect(prisma.customer.update.mock.calls[0][0].data).toEqual({ phone: '380671234567' });
  });
});

describe('Режим «% від суми» тимчасово вимкнено', () => {
  it('увімкнути % не можна — сервер відмовляє', async () => {
    const { SettingsService } = require('../settings/settings.service');
    const prisma: any = { setting: { findUnique: jest.fn().mockResolvedValue({ value: JSON.stringify({ enabled: true, mode: 'FIXED', value: 1 }) }), upsert: jest.fn() } };
    const s = new SettingsService(prisma);
    await expect(s.setBonusConfig({ mode: 'PERCENT', value: 1 })).rejects.toThrow(/тимчасово недоступний/);
    expect(prisma.setting.upsert).not.toHaveBeenCalled();
  });
});
