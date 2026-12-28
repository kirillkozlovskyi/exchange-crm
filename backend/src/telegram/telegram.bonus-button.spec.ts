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
