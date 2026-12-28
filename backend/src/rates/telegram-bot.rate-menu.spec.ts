import { TelegramBotService, parseRatePair } from './telegram-bot.service';

// Зміна курсу кнопками: «✏️ Змінити курс» → точка або всі → валюта → «купівля продаж».
const ADMIN = { tgId: 100, userId: 1 };
const POINTS = [{ id: 1, code: 'T1', name: 'Центр' }, { id: 2, code: 'T2', name: 'Вокзал' }];

function setup() {
  const rates = [
    { exchangePointId: 1, currency: 'USD', buy: 44.5, sell: 45 },
    { exchangePointId: 1, currency: 'EUR', buy: 51, sell: 52 },
    { exchangePointId: 2, currency: 'USD', buy: 44.4, sell: 45.1 },
  ];
  const prisma: any = {
    exchangePoint: { findMany: jest.fn(({ where }: any = {}) => Promise.resolve(where?.id ? POINTS.filter((p) => p.id === where.id) : POINTS)) },
    currency: { findMany: jest.fn().mockResolvedValue([{ code: 'USD' }, { code: 'EUR' }]) },
    rate: { findMany: jest.fn(({ where }: any) => Promise.resolve(rates.filter((r) => where.exchangePointId.in.includes(r.exchangePointId)))) },
  };
  const settings = { getBotAdmins: jest.fn().mockResolvedValue([ADMIN]), getBonusConfig: jest.fn().mockResolvedValue({ enabled: false }) };
  const ratesSvc = { upsert: jest.fn().mockResolvedValue({}) };
  const bot: any = new TelegramBotService(prisma, settings as any, ratesSvc as any);
  const api = jest.fn().mockResolvedValue({ data: {} });
  bot.api = api;
  const out = () => api.mock.calls.filter((c) => c[0] === 'sendMessage' || c[0] === 'editMessageText').map((c) => c[1]);
  const last = () => { const o = out(); return o[o.length - 1]; };
  const text = (t: string, from = ADMIN.tgId) => bot.handle({ chat: { id: from, type: 'private' }, from: { id: from }, text: t });
  const press = (data: string, from = ADMIN.tgId) => bot.handleCallback({ id: 'q', data, from: { id: from }, message: { chat: { id: from }, message_id: 7 } });
  return { bot, ratesSvc, last, text, press };
}

describe('parseRatePair', () => {
  it('приймає пробіл, кому, слеш', () => {
    expect(parseRatePair('44.50 45.10')).toEqual({ buy: 44.5, sell: 45.1 });
    expect(parseRatePair('44,5 / 45,1')).toEqual({ buy: 44.5, sell: 45.1 });
  });
  it('одне число, текст або нуль — не курс', () => {
    expect(parseRatePair('44.5')).toBeNull();
    expect(parseRatePair('USD 44 45')).toBeNull();
    expect(parseRatePair('0 45')).toBeNull();
  });
});

describe('Telegram-бот — зміна курсу кнопками', () => {
  it('кнопка меню → список точок і «Усі точки»', async () => {
    const { text, last } = setup();
    await text('✏️ Змінити курс');
    const kb = last().reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
    expect(kb).toEqual(['rp:all', 'rp:1', 'rp:2', 'rx']);
  });

  it('одна точка: валюта → курс → upsert лише в цій точці', async () => {
    const { press, text, ratesSvc, last } = setup();
    await press('rp:1');
    expect(last().reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data)).toContain('rc:1:EUR');
    await press('rc:1:EUR');
    expect(last().text).toContain('Центр: 51 / 52');
    await text('51.20 52.30');
    expect(ratesSvc.upsert).toHaveBeenCalledTimes(1);
    expect(ratesSvc.upsert).toHaveBeenCalledWith({ exchangePointId: 1, currency: 'EUR', buy: 51.2, sell: 52.3 }, 1);
    expect(last().text).toContain('✅');
  });

  it('усі точки: курс ставиться лише туди, де валюта вже є (EUR — тільки в Центрі)', async () => {
    const { press, text, ratesSvc } = setup();
    await press('rc:all:EUR');
    await text('51 52');
    expect(ratesSvc.upsert.mock.calls.map((c: any) => c[0].exchangePointId)).toEqual([1]);
  });

  it('усі точки, USD — обидві точки', async () => {
    const { press, text, ratesSvc } = setup();
    await press('rc:all:USD');
    await text('44.6 45.2');
    expect(ratesSvc.upsert.mock.calls.map((c: any) => c[0].exchangePointId)).toEqual([1, 2]);
  });

  it('неправильне введення — підказка, курс не змінюється, крок лишається', async () => {
    const { press, text, ratesSvc, last } = setup();
    await press('rc:1:USD');
    await text('сорок');
    expect(last().text).toContain('купівля продаж');
    await text('44 45');
    expect(ratesSvc.upsert).toHaveBeenCalledTimes(1);
  });

  it('«Скасувати» — наступне число вже не міняє курс', async () => {
    const { press, text, ratesSvc } = setup();
    await press('rc:1:USD');
    await press('rx');
    await text('44 45');
    expect(ratesSvc.upsert).not.toHaveBeenCalled();
  });

  it('кнопки від не-адміна — відмова, нічого не змінюється', async () => {
    const { press, last, ratesSvc } = setup();
    await press('rc:1:USD', 555);
    expect(last().text).toContain('Немає доступу');
    expect(ratesSvc.upsert).not.toHaveBeenCalled();
  });
});
