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
const esc = (v: string) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const BALANCE_BTN = '💰 Мій баланс';
const RATE_BTN = '✏️ Змінити курс';
// Скільки бот чекає на введення курсу після вибору валюти.
const RATE_INPUT_TTL_MS = 10 * 60 * 1000;

/** «44.50 45.10», «44,5 / 45,1» → { buy, sell }; null — не схоже на пару курсів. */
export function parseRatePair(text: string): { buy: number; sell: number } | null {
  const m = text.trim().match(/^(\d+(?:[.,]\d+)?)\s*(?:[\s\/;|-]\s*)(\d+(?:[.,]\d+)?)$/);
  if (!m) return null;
  const buy = Number(m[1].replace(',', '.'));
  const sell = Number(m[2].replace(',', '.'));
  return buy > 0 && sell > 0 ? { buy, sell } : null;
}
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
  // Покрокова зміна курсу: чат адміна → що саме він зараз вводить (після
  // вибору точки й валюти кнопками). У памʼяті: рестарт сервера просто скидає крок.
  private rateInput = new Map<number, { target: number | 'all'; currency: string; userId: number; until: number }>();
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
        if (upd.callback_query) await this.handleCallback(upd.callback_query).catch((e) => this.logger.error('callback:', e));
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
      return admin ? this.reply(chatId, this.helpText(), await this.adminKeyboard(chatId)) : this.clientWelcome(chatId);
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

    if (text === RATE_BTN || /^\/rate\b/i.test(text)) {
      this.rateInput.delete(chatId);
      return this.showPointPicker(chatId);
    }
    // Чекаємо курс після вибору валюти кнопками — «купівля продаж».
    const pending = this.rateInput.get(chatId);
    if (pending && pending.until > Date.now() && !text.includes('\n')) {
      const pair = parseRatePair(text);
      if (!pair) return this.reply(chatId, 'Надішліть два числа: <b>купівля продаж</b>, напр. <code>44.50 45.10</code>', this.cancelMarkup());
      this.rateInput.delete(chatId);
      return this.applyPickedRate(chatId, pending, pair);
    }

    await this.handleRateCommand(chatId, text, admin.userId);
  }

  // ── Зміна курсу кнопками: точка (або всі) → валюта → курс ────────────────

  private cancelMarkup() {
    return { inline_keyboard: [[{ text: '✖️ Скасувати', callback_data: 'rx' }]] };
  }

  /** Валюти з активними курсами: точка → [{currency, buy, sell}] (лише активні валюти довідника). */
  private async activeRates(pointIds: number[]) {
    const codes = (await this.prisma.currency.findMany({ where: { active: true }, select: { code: true } })).map((c) => c.code);
    return this.prisma.rate.findMany({
      where: { exchangePointId: { in: pointIds }, status: 'ACTIVE', currency: { in: codes } },
      select: { exchangePointId: true, currency: true, buy: true, sell: true },
      orderBy: { currency: 'asc' },
    });
  }

  private async showPointPicker(chatId: number, messageId?: number) {
    const points = await this.prisma.exchangePoint.findMany({ select: { id: true, code: true, name: true }, orderBy: { code: 'asc' } });
    const rows = points.map((p) => [{ text: `${p.code} · ${p.name}`, callback_data: `rp:${p.id}` }]);
    if (points.length > 1) rows.unshift([{ text: '🌐 Усі точки', callback_data: 'rp:all' }]);
    rows.push([{ text: '✖️ Скасувати', callback_data: 'rx' }]);
    return this.show(chatId, messageId, '✏️ <b>Зміна курсу</b>\n\nОберіть точку:', { inline_keyboard: rows });
  }

  private async showCurrencyPicker(chatId: number, messageId: number | undefined, target: number | 'all') {
    const points = await this.prisma.exchangePoint.findMany({
      where: target === 'all' ? {} : { id: target }, select: { id: true, name: true },
    });
    if (!points.length) return this.show(chatId, messageId, 'Точку не знайдено.');
    const rates = await this.activeRates(points.map((p) => p.id));
    const currencies = [...new Set(rates.map((r) => r.currency))];
    if (!currencies.length) return this.show(chatId, messageId, 'У точки немає активних курсів — валюту додають в адмінці.');
    const label = (cur: string) => {
      if (target === 'all') return cur;
      const r = rates.find((x) => x.currency === cur)!;
      return `${cur} ${Number(r.buy)} / ${Number(r.sell)}`;
    };
    const buttons = currencies.map((c) => ({ text: label(c), callback_data: `rc:${target}:${c}` }));
    const rows: any[] = [];
    const perRow = target === 'all' ? 3 : 2;
    for (let i = 0; i < buttons.length; i += perRow) rows.push(buttons.slice(i, i + perRow));
    rows.push([{ text: '⬅️ Інша точка', callback_data: 'rs' }, { text: '✖️ Скасувати', callback_data: 'rx' }]);
    const title = target === 'all' ? 'Усі точки' : points[0].name;
    return this.show(chatId, messageId, `✏️ <b>${esc(title)}</b>\n\nОберіть валюту:`, { inline_keyboard: rows });
  }

  private async askRate(chatId: number, messageId: number | undefined, target: number | 'all', currency: string, userId: number) {
    const points = await this.prisma.exchangePoint.findMany({
      where: target === 'all' ? {} : { id: target }, select: { id: true, name: true }, orderBy: { code: 'asc' },
    });
    const rates = (await this.activeRates(points.map((p) => p.id))).filter((r) => r.currency === currency);
    const now = rates.map((r) => {
      const p = points.find((x) => x.id === r.exchangePointId);
      return `${esc(p?.name ?? '')}: ${Number(r.buy)} / ${Number(r.sell)}`;
    });
    this.rateInput.set(chatId, { target, currency, userId, until: Date.now() + RATE_INPUT_TTL_MS });
    return this.show(chatId, messageId,
      `✏️ <b>${currency}</b> — ${target === 'all' ? `усі точки з цією валютою (${rates.length})` : esc(points[0]?.name ?? '')}\n\n` +
      `Зараз (купівля / продаж):\n${now.join('\n')}\n\n` +
      `Надішліть новий курс: <b>купівля продаж</b>\nнапр. <code>44.50 45.10</code>`,
      this.cancelMarkup());
  }

  private async applyPickedRate(
    chatId: number, st: { target: number | 'all'; currency: string; userId: number }, pair: { buy: number; sell: number },
  ) {
    const points = await this.prisma.exchangePoint.findMany({
      where: st.target === 'all' ? {} : { id: st.target }, select: { id: true, name: true }, orderBy: { code: 'asc' },
    });
    // «Усі точки» — лише ті, де ця валюта вже торгується: не додаємо її туди, де її немає.
    const has = new Set((await this.activeRates(points.map((p) => p.id))).filter((r) => r.currency === st.currency).map((r) => r.exchangePointId));
    const targets = st.target === 'all' ? points.filter((p) => has.has(p.id)) : points;
    const ok: string[] = [];
    const errors: string[] = [];
    for (const p of targets) {
      try {
        await this.rates.upsert({ exchangePointId: p.id, currency: st.currency, buy: pair.buy, sell: pair.sell }, st.userId);
        ok.push(esc(p.name));
      } catch (e: any) {
        errors.push(`${esc(p.name)} — ${esc(e?.message ?? 'помилка')}`);
      }
    }
    let out = ok.length
      ? `✅ <b>${st.currency}</b> ${pair.buy.toFixed(2)} / ${pair.sell.toFixed(2)}\n${ok.join(', ')}`
      : '⚠️ Курс не змінено.';
    if (errors.length) out += `\n\n⚠️ Помилки:\n${errors.join('\n')}`;
    return this.reply(chatId, out, { inline_keyboard: [[
      { text: '✏️ Ще валюта', callback_data: `rp:${st.target}` },
      { text: '🏪 Інша точка', callback_data: 'rs' },
    ]] });
  }

  /** Нове повідомлення або редагування того, під яким натиснули кнопку (без «смітника» в чаті). */
  private async show(chatId: number, messageId: number | undefined, text: string, reply_markup?: any) {
    if (!messageId) return this.reply(chatId, text, reply_markup);
    try {
      await this.api('editMessageText', { chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML', ...(reply_markup ? { reply_markup } : {}) });
    } catch {
      await this.reply(chatId, text, reply_markup);
    }
  }

  private async handleCallback(cq: any) {
    const chatId = cq.message?.chat?.id;
    const messageId = cq.message?.message_id;
    const data: string = cq.data ?? '';
    void this.api('answerCallbackQuery', { callback_query_id: cq.id }).catch(() => {});
    if (!chatId || !/^r[psxc]/.test(data)) return;
    // Ті самі права, що й для текстових команд: лише адміни бота.
    const admin = (await this.settings.getBotAdmins()).find((a) => a.tgId === cq.from?.id);
    if (!admin) return this.reply(chatId, `⛔ Немає доступу. Ваш Telegram ID: <code>${cq.from?.id}</code>`);
    this.rateInput.delete(chatId);
    if (data === 'rx') return this.show(chatId, messageId, 'Зміну курсу скасовано.');
    if (data === 'rs') return this.showPointPicker(chatId, messageId);
    const t = (v: string): number | 'all' => (v === 'all' ? 'all' : Number(v));
    let m = data.match(/^rp:(all|\d+)$/);
    if (m) return this.showCurrencyPicker(chatId, messageId, t(m[1]));
    m = data.match(/^rc:(all|\d+):([A-Z0-9]{2,10})$/);
    if (m) return this.askRate(chatId, messageId, t(m[1]), m[2], admin.userId);
  }

  /** Клавіатура адміна: «Змінити курс» + (якщо програма діє) кнопка бонусів. */
  private async adminKeyboard(chatId: number) {
    const client = await this.clientKeyboard(chatId);
    return { ...(client ?? { resize_keyboard: true }), keyboard: [[{ text: RATE_BTN }], ...(client?.keyboard ?? [])], one_time_keyboard: false };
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
    const isAdmin = (await this.settings.getBotAdmins()).some((a) => a.tgId === chatId);
    return this.reply(chatId, balanceMessage(notify.showName ? customer.name : null, bal, cfg.minOps),
      { keyboard: [...(isAdmin ? [[{ text: RATE_BTN }]] : []), [{ text: BALANCE_BTN }]], resize_keyboard: true });
  }

  private helpText(): string {
    return (
      '🤖 <b>Бот зміни курсів</b>\n\n' +
      'Надішліть код точки й курси, кожна валюта з нового рядка:\n\n' +
      '<code>Т2\nUSD 44.50 45.10\nEUR 51.00 51.80</code>\n\n' +
      'Формат рядка: <b>ВАЛЮТА купівля продаж</b>.\n' +
      'Або натисніть <b>✏️ Змінити курс</b> — точка (або всі), валюта й курс кнопками.\n\n' +
      'Курси одразу оновляться в точці. Публікація в канали — кнопкою «Опублікувати» в адмінці.\n\n' +
      '/id — показати ваш Telegram ID.'
    );
  }
}
