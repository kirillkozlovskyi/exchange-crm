import { TelegramBotService } from './telegram-bot.service';

// Клієнтська частина бота: привʼязка за номером і баланс.
function setup(customer: any = { id: 9, name: 'Іван', phone: '380671234567' }, admins: any[] = []) {
  const prisma: any = {
    customer: {
      findUnique: jest.fn(({ where }: any) => Promise.resolve(
        where.phone ? (where.phone === customer?.phone ? customer : null)
        : where.telegramChatId ? (customer?.linked ? customer : null)
        : { initialOps: 0, initialBonus: 0 })),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    operation: { aggregate: jest.fn().mockResolvedValue({ _sum: { bonusAmount: 5 } }), count: jest.fn().mockResolvedValue(5) },
    cashMovement: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }), findFirst: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((ops: any[]) => Promise.all(ops)),
  };
  const settings = {
    getBonusConfig: jest.fn().mockResolvedValue({ enabled: true, mode: 'FIXED', value: 1, minOps: 10 }),
    getBotAdmins: jest.fn().mockResolvedValue(admins),
  };
  const bot = new TelegramBotService(prisma, settings as any, {} as any);
  const api = jest.fn().mockResolvedValue({ data: {} });
  (bot as any).api = api;
  const sent = () => api.mock.calls.filter((c) => c[0] === 'sendMessage').map((c) => c[1]);
  return { bot: bot as any, prisma, sent };
}
const contact = (phone: string, userId = 77, fromId = 77) =>
  ({ chat: { id: 500, type: 'private' }, from: { id: fromId }, contact: { phone_number: phone, user_id: userId } });

describe('Telegram-бот — бонуси клієнта', () => {
  it('власний номер, клієнт є → привʼязка чату і баланс', async () => {
    const { bot, prisma, sent } = setup();
    await bot.handle(contact('+380671234567'));
    expect(prisma.customer.update).toHaveBeenCalledWith({ where: { id: 9 }, data: { telegramChatId: '500' } });
    expect(sent()[0].text).toContain('Номер підтверджено');
  });

  it('пересланий чужий контакт → відмова без привʼязки (інакше хтось побачить чужі бонуси)', async () => {
    const { bot, prisma, sent } = setup();
    await bot.handle(contact('+380671234567', 12345, 77));
    expect(prisma.customer.update).not.toHaveBeenCalled();
    expect(sent()[0].text).toContain('власним номером');
  });

  it('номера немає в програмі → підказка назвати його касиру', async () => {
    const { bot, prisma, sent } = setup();
    await bot.handle(contact('+380509999999'));
    expect(prisma.customer.update).not.toHaveBeenCalled();
    expect(sent()[0].text).toContain('Назвіть його касиру');
  });

  it('один чат — один клієнт: з попереднього номера привʼязка знімається', async () => {
    const { bot, prisma } = setup();
    await bot.handle(contact('380671234567'));
    expect(prisma.customer.updateMany).toHaveBeenCalledWith({
      where: { telegramChatId: '500', NOT: { id: 9 } }, data: { telegramChatId: null } });
  });

  it('«Мій баланс» від привʼязаного клієнта → баланс і лічильник операцій', async () => {
    const { bot, sent } = setup({ id: 9, name: 'Іван', phone: '380671234567', linked: true });
    await bot.handle({ chat: { id: 500, type: 'private' }, from: { id: 77 }, text: '💰 Мій баланс' });
    expect(sent()[0].text).toContain('Іван, у вас бонусів <b>5,00 ₴</b> · операцій 5 з 10, ще 5 до видачі');
  });

  it('довільний текст від не-адміна → запрошення поділитися номером (а не «Немає доступу»)', async () => {
    const { bot, sent } = setup(null);
    await bot.handle({ chat: { id: 500, type: 'private' }, from: { id: 77 }, text: 'привіт' });
    expect(sent()[0].text).toContain('поділіться номером');
    expect(sent()[0].reply_markup.keyboard[0][0].request_contact).toBe(true);
  });

  it('команда курсу від не-адміна → як і раніше «Немає доступу»', async () => {
    const { bot, sent } = setup(null);
    await bot.handle({ chat: { id: 500, type: 'private' }, from: { id: 77 }, text: 'Т2\nUSD 44.50 45.10' });
    expect(sent()[0].text).toContain('Немає доступу');
  });

  it('адмін на /start: інструкція з курсами + кнопка «Поділитися номером» (власник теж клієнт)', async () => {
    const { bot, sent } = setup(null, [{ tgId: 77, userId: 1 }]);
    await bot.handle({ chat: { id: 500, type: 'private' }, from: { id: 77 }, text: '/start' });
    expect(sent()[0].text).toContain('Бот зміни курсів');
    expect(sent()[0].reply_markup.keyboard[0][0].request_contact).toBe(true);
  });
});
