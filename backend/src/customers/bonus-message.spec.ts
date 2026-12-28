import { balanceMessage, clientFlows, operationMessage, opsWord, payoutAdminMessage, payoutMessage, thresholdLine } from './bonus-message';
import { CashMovementsService } from '../cash-movements/cash-movements.service';
import { OperationsService } from '../operations/operations.service';

// Повідомлення клієнту в Telegram: адмін вирішує, які блоки показувати.
const ALL = { enabled: true, showName: true, showOperation: true, showBonus: true, showTime: true, channelButton: true };
const SELL = { type: 'SELL', currency: 'USD', amount: 100, rate: 45, totalUah: 4500, payCurrency: null, payAmount: null,
  createdAt: new Date('2026-12-28T08:45:00Z') };

describe('Повідомлення клієнту про бонуси', () => {
  it('клієнт купив валюту (SELL каси): віддав гривню, отримав USD — як «прийнято/видано» в чеку навпаки', () => {
    expect(clientFlows(SELL)).toEqual({ gaveAmt: 4500, gaveCur: 'UAH', gotAmt: 100, gotCur: 'USD' });
    expect(clientFlows({ ...SELL, type: 'BUY' })).toEqual({ gaveAmt: 100, gaveCur: 'USD', gotAmt: 4500, gotCur: 'UAH' });
  });

  it('крос: клієнт віддає payCurrency, отримує currency', () => {
    expect(clientFlows({ ...SELL, type: 'EXCHANGE', currency: 'EUR', amount: 90, payCurrency: 'USD', payAmount: 100 }))
      .toEqual({ gaveAmt: 100, gaveCur: 'USD', gotAmt: 90, gotCur: 'EUR' });
  });

  it('усі блоки, кожен пункт з нового рядка; час за Києвом (Railway в UTC)', () => {
    const m = operationMessage(ALL, 'Миколай', SELL, 1, { balance: 8, opsSincePayout: 8 }, 10);
    expect(m.split('\n')).toEqual([
      '<b>Дякуємо за обмін, Миколай!</b>',
      '💱 4 500,00 грн → 100,00 USD',
      '📈 Курс: 45',
      '🎁 Нараховано бонусів: 1,00 грн',
      '💰 Ваш бонусний баланс: <b>8,00 грн</b>',
      '⏳ Зняти бонуси можна через 2 операції (8 з 10)',
      '🕐 28.12.2026 10:45', // 08:45 UTC = 10:45 Київ
    ]);
  });

  it('поріг вимкнено в адмінці → рядка про зняття немає', () => {
    const m = operationMessage(ALL, null, SELL, 1, { balance: 8, opsSincePayout: 8 }, 0);
    expect(m).not.toContain('Зняти');
    expect(m).not.toContain('можна зняти');
  });

  it('вимкнені блоки не потрапляють у повідомлення', () => {
    const m = operationMessage({ ...ALL, showName: false, showOperation: false, showTime: false }, 'Миколай', SELL, 1,
      { balance: 8, opsSincePayout: 8 }, 0);
    expect(m).not.toContain('Миколай');
    expect(m.split('\n')[0]).toBe('<b>Дякуємо за обмін!</b>');
    expect(m).not.toContain('USD');
    expect(m).not.toContain('🕐');
    expect(m).toContain('Ваш бонусний баланс: <b>8,00 грн</b>');
  });

  it('імʼя екранується (HTML-режим Telegram)', () => {
    expect(operationMessage(ALL, '<b>x</b>', SELL, 1, { balance: 1, opsSincePayout: 1 }, 0)).toContain('&lt;b&gt;x&lt;/b&gt;');
  });

  it('поріг досягнуто → «можна зняти в касі»', () => {
    expect(thresholdLine({ balance: 10, opsSincePayout: 12 }, 10)).toBe('✅ Бонуси можна зняти в касі');
  });

  it('відмінювання після «через»: 1 операцію, 3 операції, 5 операцій, 11 операцій, 21 операцію', () => {
    expect([1, 3, 5, 11, 21].map(opsWord)).toEqual(['операцію', 'операції', 'операцій', 'операцій', 'операцію']);
  });

  it('«Мій баланс»: баланс і поріг окремими рядками; без імені — без рядка імені', () => {
    expect(balanceMessage(null, { balance: 5, opsSincePayout: 5 }, 10))
      .toBe('💰 Ваш бонусний баланс: <b>5,00 грн</b>\n⏳ Зняти бонуси можна через 5 операцій (5 з 10)');
  });
});

describe('OperationsService — повідомлення клієнту після операції', () => {
  function setup(opts: { enabled: boolean; chatId: string | null }) {
    const prisma: any = {
      shift: { findUnique: jest.fn().mockResolvedValue({
        id: 1, status: 'OPEN', cashDeskId: 7, openedAt: new Date(), startBalance: { UAH: 1_000_000, USD: 10_000 },
        operations: [], cashMovements: [], usdtOperations: [], cashDesk: { exchangePointId: 1, exchangePoint: { code: 'T1' } },
      }) },
      transfer: { findMany: jest.fn().mockResolvedValue([]) },
      rate: { findFirst: jest.fn().mockResolvedValue({ currency: 'USD', buy: 41, sell: 41.5, status: 'ACTIVE' }) },
      customer: { findUnique: jest.fn(({ select }: any) => Promise.resolve(select?.telegramChatId
        ? { name: 'Іван', telegramChatId: opts.chatId } : { id: 9, phone: '380671234567', initialOps: 0, initialBonus: 0 })) },
      operation: {
        create: jest.fn(({ data }: any) => Promise.resolve({ id: 1, createdAt: new Date(), ...data })),
        aggregate: jest.fn().mockResolvedValue({ _sum: { bonusAmount: 1 } }), count: jest.fn().mockResolvedValue(1),
      },
      cashMovement: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }), findFirst: jest.fn().mockResolvedValue(null) },
      $queryRawUnsafe: jest.fn().mockResolvedValue([{ nextval: 1n }]),
    };
    const settings = {
      getBonusConfig: jest.fn().mockResolvedValue({ enabled: true, value: 1, minOps: 0 }),
      getLargeOpUah: jest.fn().mockResolvedValue(0),
      getBonusNotifyConfig: jest.fn().mockResolvedValue({ ...ALL, enabled: opts.enabled }),
    };
    const telegram = { sendToChat: jest.fn().mockResolvedValue(true), notifyLargeOperation: jest.fn() };
    const s = new OperationsService(prisma, settings as any, { recomputeShiftOps: jest.fn() } as any, telegram as any);
    return { s, telegram };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const OP = { shiftId: 1, currency: 'USD', amount: 100, rate: 41.5, mode: 'SELL' as const, customerId: 9 };

  it('клієнт привʼязаний до бота й повідомлення ввімкнені → лист у його чат', async () => {
    const { s, telegram } = setup({ enabled: true, chatId: '555' });
    await s.create(OP, 7); await flush(); await flush();
    expect(telegram.sendToChat).toHaveBeenCalledWith('555', expect.stringContaining('Іван'));
  });

  it('адмін вимкнув повідомлення → нічого не шлемо', async () => {
    const { s, telegram } = setup({ enabled: false, chatId: '555' });
    await s.create(OP, 7); await flush(); await flush();
    expect(telegram.sendToChat).not.toHaveBeenCalled();
  });

  it('клієнт не ділився номером з ботом → нічого не шлемо', async () => {
    const { s, telegram } = setup({ enabled: true, chatId: null });
    await s.create(OP, 7); await flush(); await flush();
    expect(telegram.sendToChat).not.toHaveBeenCalled();
  });
});

describe('Повідомлення клієнту про видачу кешбеку', () => {
  const at = new Date('2026-12-28T10:05:00Z'); // 12:05 за Києвом

  it('скільки знято, скільки лишилось, поріг і час', () => {
    expect(payoutMessage(ALL, 'Миколай', 30, { balance: 2, opsSincePayout: 0 }, 10, at)).toBe([
      '<b>Бонуси видано, Миколай!</b>',
      '💸 Знято бонусів: <b>30,00 грн</b>',
      '💰 Залишок бонусів: 2,00 грн',
      '⏳ Зняти бонуси можна через 10 операцій (0 з 10)',
      '🕐 28.12.2026 12:05',
    ].join('\n'));
  });

  it('імʼя вимкнене в адмінці — без імені; час вимкнений — без часу', () => {
    const msg = payoutMessage({ ...ALL, showName: false, showTime: false }, 'Миколай', 5, { balance: 0, opsSincePayout: 0 }, 0, at);
    expect(msg).toBe('<b>Бонуси видано!</b>\n💸 Знято бонусів: <b>5,00 грн</b>\n💰 Залишок бонусів: 0,00 грн');
  });

  function payoutSvc(notify: any, chatId: string | null) {
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 9 }]),
      customer: { findUnique: jest.fn().mockResolvedValue({ initialOps: 0, initialBonus: 0 }) },
      operation: { aggregate: jest.fn().mockResolvedValue({ _sum: { bonusAmount: 10 } }), count: jest.fn().mockResolvedValue(0) },
      cashMovement: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(({ data }: any) => Promise.resolve({ id: 1, createdAt: at, ...data })),
      },
      rate: { findMany: jest.fn().mockResolvedValue([{ currency: 'USD', sell: 41.5 }]) },
      expense: { create: jest.fn(({ data }: any) => Promise.resolve({ id: 77, ...data })) },
    };
    const prisma: any = {
      ...tx,
      customer: { findUnique: jest.fn(({ select }: any) => Promise.resolve(select?.telegramChatId
        ? { name: 'Іван', phone: '380671234567', telegramChatId: chatId } : { initialOps: 0, initialBonus: 0 })) },
      shift: { findUnique: jest.fn().mockResolvedValue({
        id: 1, status: 'OPEN', cashDeskId: 7, openedAt: new Date(),
        startBalance: { UAH: 10_000 }, operations: [], cashMovements: [], usdtOperations: [], cashDesk: { exchangePointId: 1 },
      }) },
      transfer: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRawUnsafe: jest.fn().mockResolvedValue([{ nextval: 1n }]),
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    const settings = {
      getCashBankEnabled: jest.fn().mockResolvedValue(false),
      getBonusConfig: jest.fn().mockResolvedValue({ enabled: true, value: 1, minOps: 0 }),
      getBonusNotifyConfig: jest.fn().mockResolvedValue(notify),
    };
    const telegram = { sendToChat: jest.fn().mockResolvedValue(true), send: jest.fn().mockResolvedValue(true) };
    const s = new CashMovementsService(prisma, {} as any, settings as any, {} as any, telegram as any);
    return { s, telegram };
  }
  const payout = { shiftId: 1, direction: 'OUT' as const, currency: 'UAH', amount: 4, source: 'Кешбек', expenseCategory: 'Кешбек', customerId: 9 };
  const flush = () => new Promise((r) => setImmediate(r));

  it('видача кешбеку з привʼязаним Telegram → клієнт отримує повідомлення з сумою', async () => {
    const { s, telegram } = payoutSvc(ALL, '555');
    await s.create(payout, 1);
    await flush();
    expect(telegram.sendToChat).toHaveBeenCalledWith('555', expect.stringContaining('Знято бонусів: <b>4,00 грн</b>'));
  });

  it('сповіщення вимкнені в адмінці або клієнт без Telegram → нічого не шлемо', async () => {
    const off = payoutSvc({ ...ALL, enabled: false }, '555');
    await off.s.create(payout, 1);
    const noChat = payoutSvc(ALL, null);
    await noChat.s.create(payout, 1);
    await flush();
    expect(off.telegram.sendToChat).not.toHaveBeenCalled();
    expect(noChat.telegram.sendToChat).not.toHaveBeenCalled();
  });

  it('адмін отримує повідомлення про КОЖНУ видачу — навіть якщо клієнтські сповіщення вимкнені', async () => {
    const off = payoutSvc({ ...ALL, enabled: false }, null);
    await off.s.create(payout, 1);
    await flush();
    expect(off.telegram.send).toHaveBeenCalledWith(expect.stringContaining('Видано кешбек: 4,00 грн'));
    expect(off.telegram.send.mock.calls[0][0]).toContain('Іван (+380671234567)');
  });

  it('текст адміну: сума, клієнт, залишок, касир, час', () => {
    expect(payoutAdminMessage({ name: null, phone: '380671234567' }, 30, 2, 'Оля', new Date('2026-12-28T10:05:00Z'))).toBe([
      '💸 <b>Видано кешбек: 30,00 грн</b>',
      '👤 Клієнт: +380671234567',
      '💰 Залишок бонусів: 2,00 грн',
      '🧑‍💼 Касир: Оля',
      '🕐 28.12.2026 12:05',
    ].join('\n'));
  });
});
