import { balanceLine, clientFlows, operationMessage } from './bonus-message';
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

  it('усі блоки: імʼя, операція, бонус, час за Києвом (Railway в UTC)', () => {
    const m = operationMessage(ALL, 'Миколай', SELL, 1, { balance: 8, opsSincePayout: 8 }, 10);
    expect(m).toContain('👤 Миколай');
    expect(m).toContain('Ви віддали 4 500,00 ₴ → отримали 100,00 USD · курс 45');
    expect(m).toContain('+1,00 ₴ · бонусів <b>8,00 ₴</b> · операцій 8 з 10, ще 2 до видачі');
    expect(m).toContain('🕐 28.12.2026 10:45'); // 08:45 UTC = 10:45 Київ
  });

  it('вимкнені блоки не потрапляють у повідомлення', () => {
    const m = operationMessage({ ...ALL, showName: false, showOperation: false, showTime: false }, 'Миколай', SELL, 1,
      { balance: 8, opsSincePayout: 8 }, 0);
    expect(m).not.toContain('Миколай');
    expect(m).not.toContain('USD');
    expect(m).not.toContain('🕐');
    expect(m).toContain('бонусів <b>8,00 ₴</b>');
  });

  it('імʼя екранується (HTML-режим Telegram)', () => {
    expect(operationMessage(ALL, '<b>x</b>', SELL, 1, { balance: 1, opsSincePayout: 1 }, 0)).toContain('&lt;b&gt;x&lt;/b&gt;');
  });

  it('поріг досягнуто → «можна отримати в касі»', () => {
    expect(balanceLine({ balance: 10, opsSincePayout: 12 }, 10)).toContain('операцій 10 з 10 — можна отримати в касі');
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
      getBonusConfig: jest.fn().mockResolvedValue({ enabled: true, mode: 'FIXED', value: 1, minOps: 0 }),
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
