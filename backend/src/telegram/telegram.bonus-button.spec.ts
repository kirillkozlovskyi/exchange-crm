import axios from 'axios';
import { TelegramService } from './telegram.service';

jest.mock('axios');
const mocked = axios as jest.Mocked<typeof axios>;

// Кнопка «🎁 Мої бонуси» під постами курсів — щоденна точка входу клієнта в бота.
function svc(settings: Record<string, any>) {
  const prisma: any = {
    setting: {
      findMany: jest.fn().mockResolvedValue(Object.entries(settings).map(([key, v]) => ({ key, value: JSON.stringify(v) }))),
      findUnique: jest.fn().mockResolvedValue({ value: 'TOKEN' }),
    },
  };
  return new TelegramService(prisma);
}

describe('Кнопка бонусів під постами курсів', () => {
  beforeEach(() => {
    mocked.post.mockReset();
    mocked.post.mockImplementation((url: string) =>
      Promise.resolve({ data: url.endsWith('/getMe') ? { result: { username: 'obmin_bot' } } : { ok: true } }));
  });

  it('програма ввімкнена → пост іде з кнопкою-посиланням на бота', async () => {
    await svc({ bonus_config: { enabled: true } }).postToChannels([{ id: '@ch' }], 'курси');
    const body = mocked.post.mock.calls.find((c) => String(c[0]).endsWith('/sendMessage'))![1] as any;
    expect(body.reply_markup.inline_keyboard[0][0]).toEqual({ text: '🎁 Мої бонуси', url: 'https://t.me/obmin_bot?start=bonus' });
  });

  it('адмін вимкнув кнопку → пост без кнопки', async () => {
    await svc({ bonus_config: { enabled: true }, bonus_notify_config: { channelButton: false } }).postToChannels([{ id: '@ch' }], 'курси');
    const body = mocked.post.mock.calls.find((c) => String(c[0]).endsWith('/sendMessage'))![1] as any;
    expect(body.reply_markup).toBeUndefined();
  });

  it('бонусна програма вимкнена → кнопки немає (нема куди вести клієнта)', async () => {
    await svc({ bonus_config: { enabled: false } }).postToChannels([{ id: '@ch' }], 'курси');
    const body = mocked.post.mock.calls.find((c) => String(c[0]).endsWith('/sendMessage'))![1] as any;
    expect(body.reply_markup).toBeUndefined();
  });

  it('getMe впав → курси все одно публікуються, без кнопки', async () => {
    mocked.post.mockImplementation((url: string) =>
      url.endsWith('/getMe') ? Promise.reject(new Error('net')) : Promise.resolve({ data: { ok: true } }));
    const res = await svc({ bonus_config: { enabled: true } }).postToChannels([{ id: '@ch' }], 'курси');
    expect(res.sent).toBe(1);
  });
});

describe('Причина невдалої публікації — адміну, а не лише в логи', () => {
  it('Telegram відмовив → у відповіді зрозуміла причина', async () => {
    mocked.post.mockReset();
    mocked.post.mockImplementation((url: string) => url.endsWith('/getMe')
      ? Promise.resolve({ data: { result: { username: 'b' } } })
      : Promise.reject({ response: { data: { description: 'Bad Request: chat not found' } } }));
    const res = await svc({ bonus_config: { enabled: false } }).postToChannels([{ id: '@kurs_test_123' }], 'x');
    expect(res).toEqual({ sent: 0, total: 1, errors: ['@kurs_test_123: Чат або канал не знайдено — перевірте ID; бот має бути доданий у канал адміном'] });
  });

  it('типові відповіді Telegram перекладено на дії', () => {
    const { explainTelegramError: e } = require('./telegram.service');
    expect(e('Unauthorized')).toContain('Токен бота недійсний');
    expect(e("Forbidden: bots can't send messages to bots")).toContain('ID бота');
    expect(e("Forbidden: bot can't initiate conversation with a user")).toContain('«Старт»');
    expect(e('Bad Request: not enough rights to send photos to the chat')).toContain('не адмін каналу');
  });
});

describe('Помилки відправки не змішуються між викликами', () => {
  it('невдала відправка клієнту не потрапляє в причини публікації в канал', async () => {
    mocked.post.mockReset();
    mocked.post.mockImplementation((url: string, body: any) => url.endsWith('/sendMessage') && body?.chat_id === 'client'
      ? Promise.reject({ response: { data: { description: 'Forbidden: bot was blocked by the user' } } })
      : Promise.resolve({ data: { ok: true, result: { username: 'b' } } }));
    const s = svc({ bonus_config: { enabled: false } });
    await s.sendToChat('client', 'x');
    const res = await s.postToChannels([{ id: '@ch' }], 'x');
    expect(res).toEqual({ sent: 1, total: 1, errors: [] });
  });

  it('тестове повідомлення повертає свою причину', async () => {
    mocked.post.mockReset();
    mocked.post.mockRejectedValue({ response: { data: { description: 'Unauthorized' } } });
    const prisma: any = { setting: { findMany: jest.fn().mockResolvedValue([
      { key: 'telegram_bot_token', value: 'T' }, { key: 'telegram_chat_id', value: '1' }]) } };
    const res = await new TelegramService(prisma).sendWithError('x');
    expect(res.ok).toBe(false);
    expect(res.error).toContain('Токен бота недійсний');
  });
});
