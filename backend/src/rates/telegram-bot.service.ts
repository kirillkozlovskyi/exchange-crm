import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import axios from 'axios';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { RatesService } from './rates.service';
import { getCustomerBalance, normalizePhone } from '../customers/bonus';
import { balanceMessage } from '../customers/bonus-message';

/**
 * Двосторонній Telegram-бот: приймає команди зміни курсу в приваті.
 *
 * Механізм — long-polling getUpdates (не webhook): працює і локально, і на
 * Railway без публічного URL. Той самий токен, що й для сповіщень.
 *
 * Авторизація: лише telegram-адміни з whitelist (settings.getBotAdmins) можуть
 * міняти курс; від їхнього імені (userId) робиться upsert. Незнайомим бот
 * повертає їхній telegram id, щоб адмін додав його в налаштуваннях.
 *
 * Формат команди (приклад):
 *   Т2
 *   USD 44.50 45.10
 *   EUR 51.00 51.80
 * Перший рядок — код точки; далі рядки «ВАЛЮТА купівля продаж». Зміна курсу
 * тригерить автопост у канали точки (як і зміна в адмінці).
 */
const BALANCE_BTN = '💰 Мій баланс';
const CONTACT_BTN = '📱 Поділитися номером';

export interface ParsedRateCommand {
  code: string; // код точки (перший рядок)
  rows: { currency: string; buy: number; sell: number }[];
  errors: string[]; // рядки, які не вдалося розпарсити
}

/**
 * Парсер команди зміни курсу (чиста функція — тестується без БД/мережі).
 * Перший рядок — код точки; далі «ВАЛЮТА купівля продаж». Кому як десятковий
 * роздільник теж приймаємо.
 */
export function parseRateCommand(text: string): ParsedRateCommand | null {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  const code = lines[0].toUpperCase();
  const rows: ParsedRateCommand['rows'] = [];
  const errors: string[] = [];
  for (const line of lines.slice(1)) {
    const m = line.split(/\s+/);
    if (m.length < 3) { errors.push(`«${line}» — треба: ВАЛЮТА купівля продаж`); continue; }
    const currency = m[0].toUpperCase();
    const buy = Number(m[1].replace(',', '.'));
    const sell = Number(m[2].replace(',', '.'));
    if (!(buy > 0) || !(sell > 0)) { errors.push(`«${line}» — курс має бути > 0`); continue; }
    rows.push({ currency, buy, sell });
  }
  return { code, rows, errors };
}

@Injectable()
export class TelegramBotService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(TelegramBotService.name);
  private offset = 0;
  private running = false;
  private timer?: NodeJS.Timeout;

  constructor(
    private prisma: PrismaService,
    private settings: SettingsService,
    private rates: RatesService,
  ) {}

  async onApplicationBootstrap() {
    this.running = true;
    void this.poll();
  }

  // Токен, з яким зараз працює цикл. Токен вставляють в адмінці вже після
  // старту сервера — без цього бот мовчав до ручного перезапуску бекенду.
  private activeToken = '';
  private warnedNoToken = false;

  onModuleDestroy() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
  }

  private async token(): Promise<string> {
    return (await this.settings.get('telegram_bot_token')) || process.env.TELEGRAM_BOT_TOKEN || '';
  }

  private async api(method: string, body: any) {
    const token = await this.token();
    return axios.post(`https://api.telegram.org/bot${token}/${method}`, body);
  }

  private async reply(chatId: number | string, text: string, reply_markup?: any) {
    try {
      await this.api('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', ...(reply_markup ? { reply_markup } : {}) });
    } catch (e: any) {
      this.logger.error('reply error:', e?.response?.data?.description ?? e.message);
    }
  }

  /** Відкидає старі апдейти на старті (щоб не повторювати команди простою). */
  /** true — старі апдейти пропущено; false — не вдалося (poll повторить, а не прочитає з нуля). */
  private async drainOldUpdates(): Promise<boolean> {
    try {
      const { data } = await this.api('getUpdates', { offset: -1, timeout: 0 });
      const last = (data.result ?? []).at(-1);
      if (last) this.offset = last.update_id + 1;
      return true;
    } catch {
      return false;
    }
  }

  /** Цикл long-poll. Кожна ітерація чекає до 25 с на нові апдейти. */
  private async poll() {
    if (!this.running) return;
    const token = await this.token().catch(() => '');
    if (!token) {
      if (!this.warnedNoToken) this.logger.log('Telegram-бот: токен не налаштовано — команди вимкнено (перевірка щохвилини).');
      this.warnedNoToken = true;
      this.activeToken = '';
      this.timer = setTimeout(() => this.poll(), 60_000);
      return;
    }
    if (token !== this.activeToken) {
      // Новий токен (старт сервера або зміна в адмінці). Пропускаємо накопичені
      // апдейти: інакше бот повторно виконав би старі команди зміни курсу.
      // Для іншого бота offset старого не підходить — тому скидаємо.
      // Якщо пропустити не вдалося — НЕ читаємо апдейти з нуля (там можуть бути
      // старі команди курсу, що перезапишуть поточний): чекаємо й пробуємо знову.
      this.offset = 0;
      if (!(await this.drainOldUpdates())) {
        this.logger.warn('Telegram-бот: не вдалося пропустити старі повідомлення — повтор за 10 с');
        this.timer = setTimeout(() => this.poll(), 10_000);
        return;
      }
      this.activeToken = token;
      this.warnedNoToken = false;
      this.logger.log('Telegram-бот: приймання команд увімкнено (long-polling).');
    }
    try {
      const { data } = await this.api('getUpdates', { offset: this.offset, timeout: 25 });
      for (const upd of data.result ?? []) {
        this.offset = upd.update_id + 1;
        const msg = upd.message;
        if (msg?.text || msg?.contact) await this.handle(msg).catch((e) => this.logger.error('handle:', e));
      }
    } catch (e: any) {
      // Мережеві збої не мають валити цикл — просто чекаємо й пробуємо знову.
      this.logger.warn('getUpdates:', e?.response?.data?.description ?? e.message);
      await new Promise((r) => setTimeout(r, 3000));
    }
    this.timer = setTimeout(() => this.poll(), 300);
  }

  private async handle(msg: any) {
    const chatId = msg.chat.id;
    const tgId = msg.from?.id;
    const isPrivate = msg.chat?.type === 'private';

    // Клієнт бонусної програми поділився номером (лише в приваті).
    if (msg.contact) return isPrivate ? this.handleContact(msg) : undefined;
    const text: string = msg.text.trim();

    if (/^\/id\b/i.test(text)) {
      return this.reply(chatId, `Ваш Telegram ID: <code>${tgId}</code>`);
    }
    if (isPrivate && (text === BALANCE_BTN || /^\/balance\b/i.test(text))) {
      return this.handleBalance(chatId);
    }

    // Авторизація: лише whitelist.
    const admins = await this.settings.getBotAdmins();
    const admin = admins.find((a) => a.tgId === tgId);
    if (/^\/(start|help)\b/i.test(text)) {
      if (!isPrivate) return this.reply(chatId, this.helpText());
      // Адмін теж може бути клієнтом: інструкція з курсами + кнопка бонусів.
      return admin ? this.reply(chatId, this.helpText(), await this.clientKeyboard(chatId)) : this.clientWelcome(chatId);
    }
    if (!admin) {
      // Звичайний текст від клієнта — підказка про бонуси; схоже на команду
      // курсу — як і раніше, відмова з ID (щоб адмін міг додати людину).
      if (isPrivate && !parseRateCommand(text)) return this.clientWelcome(chatId);
      return this.reply(
        chatId,
        `⛔ Немає доступу. Ваш Telegram ID: <code>${tgId}</code>\n` +
          `Попросіть адміністратора додати його в налаштуваннях (Сповіщення → Адміни бота).`,
      );
    }

    await this.handleRateCommand(chatId, text, admin.userId);
  }

  /** Парсить і застосовує зміну курсів. */
  private async handleRateCommand(chatId: number, text: string, userId: number) {
    const parsed = parseRateCommand(text);
    if (!parsed) return this.reply(chatId, this.helpText());

    const point = await this.prisma.exchangePoint.findFirst({
      where: { code: { equals: parsed.code, mode: 'insensitive' } },
      select: { id: true, name: true, code: true },
    });
    if (!point) {
      const all = await this.prisma.exchangePoint.findMany({ select: { code: true, name: true } });
      return this.reply(
        chatId,
        `❓ Точку з кодом <b>${parsed.code}</b> не знайдено.\nДоступні: ` +
          all.map((p) => `<b>${p.code}</b> (${p.name})`).join(', '),
      );
    }

    const applied: string[] = [];
    const errors = [...parsed.errors];
    for (const r of parsed.rows) {
      try {
        await this.rates.upsert(
          { exchangePointId: point.id, currency: r.currency, buy: r.buy, sell: r.sell },
          userId,
        );
        applied.push(`${r.currency}: ${r.buy.toFixed(2)} / ${r.sell.toFixed(2)}`);
      } catch (e: any) {
        errors.push(`${r.currency} — ${e?.message ?? 'помилка'}`);
      }
    }

    let out = applied.length
      ? `✅ Курси <b>${point.name}</b> оновлено:\n${applied.join('\n')}`
      : '⚠️ Жодного курсу не змінено.';
    if (errors.length) out += `\n\n⚠️ Пропущено:\n${errors.join('\n')}`;
    await this.reply(chatId, out);
  }

  // ── Бонусна програма для клієнтів ─────────────────────────────────────

  private async clientWelcome(chatId: number) {
    const cfg = await this.settings.getBonusConfig();
    if (!cfg.enabled) return this.reply(chatId, 'Бонусна програма зараз не діє.');
    const linked = await this.prisma.customer.findUnique({ where: { telegramChatId: String(chatId) } });
    if (linked) return this.handleBalance(chatId);
    const pending = await this.prisma.telegramContact.findUnique({ where: { chatId: String(chatId) } });
    if (pending) return this.reply(chatId, 'Ваш номер збережено. Назвіть його касиру під час обміну — і бонуси з\'являтимуться тут автоматично.');
    return this.reply(
      chatId,
      '🎁 <b>Бонусна програма</b>\n\nЩоб бачити свої бонуси, поділіться номером телефону — тим, який ви називаєте в касі.',
      { keyboard: [[{ text: CONTACT_BTN, request_contact: true }]], resize_keyboard: true, one_time_keyboard: true },
    );
  }

  /** Кнопка під повідомленням: «Мій баланс», якщо номер уже привʼязаний, інакше «Поділитися номером». */
  private async clientKeyboard(chatId: number) {
    if (!(await this.settings.getBonusConfig()).enabled) return undefined;
    const linked = await this.prisma.customer.findUnique({ where: { telegramChatId: String(chatId) } });
    return linked
      ? { keyboard: [[{ text: BALANCE_BTN }]], resize_keyboard: true }
      : { keyboard: [[{ text: CONTACT_BTN, request_contact: true }]], resize_keyboard: true, one_time_keyboard: true };
  }

  private async handleContact(msg: any) {
    const chatId = msg.chat.id;
    // Лише власний номер: чужий контакт можна переслати будь-кому.
    if (msg.contact.user_id !== msg.from?.id) {
      return this.reply(chatId, 'Поділіться, будь ласка, власним номером — кнопкою нижче.',
        { keyboard: [[{ text: CONTACT_BTN, request_contact: true }]], resize_keyboard: true, one_time_keyboard: true });
    }
    const phone = normalizePhone(String(msg.contact.phone_number ?? ''));
    const customer = phone ? await this.prisma.customer.findUnique({ where: { phone } }) : null;
    const chat = String(chatId);
    if (!customer) {
      // Ще не клієнт — запам'ятовуємо номер окремо (не в базі клієнтів): щойно
      // касир додасть клієнта з цим номером, чат привʼяжеться сам.
      if (phone) await this.prisma.telegramContact.upsert({
        where: { chatId: chat }, update: { phone, createdAt: new Date() }, create: { chatId: chat, phone },
      });
      return this.reply(chat,
        'Ваш номер збережено. Назвіть його касиру під час обміну — і бонуси з\'являтимуться тут автоматично.',
        { remove_keyboard: true });
    }
    // Один чат — один клієнт: знімаємо прив'язку з попереднього номера.
    await this.prisma.$transaction([
      this.prisma.customer.updateMany({ where: { telegramChatId: chat, NOT: { id: customer.id } }, data: { telegramChatId: null } }),
      this.prisma.customer.update({ where: { id: customer.id }, data: { telegramChatId: chat } }),
      this.prisma.telegramContact.deleteMany({ where: { chatId: chat } }),
    ]);
    await this.reply(chatId, '✅ Номер підтверджено. Тепер після кожного обміну тут з\'являтимуться ваші бонуси.');
    return this.handleBalance(chatId);
  }

  private async handleBalance(chatId: number) {
    const customer = await this.prisma.customer.findUnique({ where: { telegramChatId: String(chatId) } });
    if (!customer) return this.clientWelcome(chatId);
    const [bal, cfg, notify] = await Promise.all([
      getCustomerBalance(this.prisma, customer.id), this.settings.getBonusConfig(), this.settings.getBonusNotifyConfig(),
    ]);
    // Галочка «Імʼя клієнта» в адмінці діє на ВСІ повідомлення бота.
    return this.reply(chatId, balanceMessage(notify.showName ? customer.name : null, bal, cfg.minOps),
      { keyboard: [[{ text: BALANCE_BTN }]], resize_keyboard: true });
  }

  private helpText(): string {
    return (
      '🤖 <b>Бот зміни курсів</b>\n\n' +
      'Надішліть код точки й курси, кожна валюта з нового рядка:\n\n' +
      '<code>Т2\nUSD 44.50 45.10\nEUR 51.00 51.80</code>\n\n' +
      'Формат рядка: <b>ВАЛЮТА купівля продаж</b>.\n' +
      'Курси одразу оновляться в точці й опублікуються в її канали.\n\n' +
      '/id — показати ваш Telegram ID.'
    );
  }
}
