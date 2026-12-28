import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Сповіщення в Telegram. Конфіг: спершу з БД (налаштовується в адмінці —
 * ключі telegram_bot_token / telegram_chat_id), як fallback — змінні оточення
 * TELEGRAM_BOT_TOKEN / TELEGRAM_ADMIN_CHAT_ID. Без конфігу — тихий скіп.
 */
@Injectable()
export class TelegramService {
  private readonly logger = new Logger(TelegramService.name);

  constructor(private prisma: PrismaService) {}

  private async getConfig(): Promise<{ token: string; chatId: string } | null> {
    const rows = await this.prisma.setting.findMany({
      where: { key: { in: ['telegram_bot_token', 'telegram_chat_id'] } },
    });
    const db = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    const token = db.telegram_bot_token || process.env.TELEGRAM_BOT_TOKEN || '';
    const chatId = db.telegram_chat_id || process.env.TELEGRAM_ADMIN_CHAT_ID || '';
    return token && chatId ? { token, chatId } : null;
  }

  /** Надіслати повідомлення власнику. Повертає true/false. */
  async send(message: string): Promise<boolean> {
    return (await this.sendWithError(message)).ok;
  }

  /** Те саме з причиною невдачі — для кнопки «Надіслати тестове». */
  async sendWithError(message: string): Promise<{ ok: boolean; error?: string }> {
    const cfg = await this.getConfig();
    if (!cfg) {
      this.logger.warn('Telegram не налаштовано — пропускаємо сповіщення');
      return { ok: false, error: 'Не задано токен бота або Chat ID' };
    }
    const error = await this.sendTo(cfg.token, cfg.chatId, message);
    return error ? { ok: false, error } : { ok: true };
  }

  /**
   * Низькорівнева відправка в конкретний chat_id заданим токеном.
   * Повертає null при успіху або зрозумілу причину невдачі — кожен виклик
   * свою (спільний стан змішував би помилки паралельних відправок).
   */
  private async sendTo(token: string, chatId: string, message: string, reply_markup?: any): Promise<string | null> {
    try {
      await axios.post(`https://api.telegram.org/bot${token}/sendMessage`, {
        chat_id: chatId,
        text: message,
        parse_mode: 'HTML',
        ...(reply_markup ? { reply_markup } : {}),
      });
      return null;
    } catch (e: any) {
      const desc = e?.response?.data?.description ?? e.message;
      this.logger.error(`Помилка Telegram (${chatId}):`, desc);
      return explainTelegramError(desc);
    }
  }

  /** Особисте повідомлення в чат (клієнту бонусної програми). */
  async sendToChat(chatId: string, message: string): Promise<boolean> {
    const token = await this.getToken();
    if (!token) return false;
    return (await this.sendTo(token, chatId, message)) === null;
  }

  /**
   * Кнопка «🎁 Мої бонуси» під постом курсів — веде клієнта в приват бота
   * (там він ділиться номером). Лише коли бонусна програма ввімкнена і адмін
   * не вимкнув кнопку. Збій getMe — пост іде без кнопки.
   */
  private botUsername: { token: string; name: string } | null = null;
  async bonusButton(token: string): Promise<any | undefined> {
    const rows = await this.prisma.setting.findMany({ where: { key: { in: ['bonus_config', 'bonus_notify_config'] } } });
    const parse = (k: string) => { try { return JSON.parse(rows.find((r) => r.key === k)?.value ?? '{}'); } catch { return {}; } };
    if (parse('bonus_config').enabled !== true || parse('bonus_notify_config').channelButton === false) return undefined;
    try {
      if (this.botUsername?.token !== token) {
        const { data } = await axios.post(`https://api.telegram.org/bot${token}/getMe`);
        this.botUsername = { token, name: data.result.username };
      }
    } catch (e: any) {
      this.logger.warn('getMe:', e?.response?.data?.description ?? e.message);
      return undefined;
    }
    return { inline_keyboard: [[{ text: '🎁 Мої бонуси', url: `https://t.me/${this.botUsername!.name}?start=bonus` }]] };
  }

  /** Токен бота (з БД або env) — для постів у канали курсів. */
  private async getToken(): Promise<string> {
    const row = await this.prisma.setting.findUnique({ where: { key: 'telegram_bot_token' } });
    return row?.value || process.env.TELEGRAM_BOT_TOKEN || '';
  }

  /**
   * Публікація повідомлення в кілька каналів (курси). Повертає, у скільки
   * каналів надіслано успішно / скільки всього.
   */
  async postToChannels(channels: { id: string }[], message: string): Promise<{ sent: number; total: number; errors?: string[] }> {
    const token = await this.getToken();
    const errors: string[] = [];
    if (!token) return { sent: 0, total: channels.length, errors: channels.length ? ['Токен бота не налаштовано'] : [] };
    if (!channels.length) return { sent: 0, total: 0 };
    const markup = await this.bonusButton(token);
    let sent = 0;
    for (const ch of channels) {
      const err = await this.sendTo(token, ch.id, message, markup);
      if (err) errors.push(`${ch.id}: ${err}`); else sent += 1;
    }
    return { sent, total: channels.length, errors };
  }

  /** Відправка КАРТИНКИ (курси) у конкретний канал. */
  private async sendPhotoTo(
    token: string, chatId: string, png: Buffer, caption?: string, reply_markup?: any,
  ): Promise<string | null> {
    try {
      const form = new FormData();
      form.append('chat_id', chatId);
      form.append('photo', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'rates.png');
      if (caption) {
        form.append('caption', caption);
        form.append('parse_mode', 'HTML');
      }
      if (reply_markup) form.append('reply_markup', JSON.stringify(reply_markup));
      await axios.post(`https://api.telegram.org/bot${token}/sendPhoto`, form);
      return null;
    } catch (e: any) {
      const desc = e?.response?.data?.description ?? e.message;
      this.logger.error(`Помилка Telegram sendPhoto (${chatId}):`, desc);
      return explainTelegramError(desc);
    }
  }

  /**
   * Публікація картинок курсів у канали — КОЖНОМУ своя (різні теми/стилі).
   * items: { id: chat_id, png: готова картинка каналу }.
   */
  async postPhotosToChannels(
    items: { id: string; png: Buffer }[], caption?: string,
  ): Promise<{ sent: number; total: number; errors?: string[] }> {
    const token = await this.getToken();
    const errors: string[] = [];
    if (!token) return { sent: 0, total: items.length, errors: items.length ? ['Токен бота не налаштовано'] : [] };
    if (!items.length) return { sent: 0, total: 0 };
    const markup = await this.bonusButton(token);
    let sent = 0;
    for (const it of items) {
      const err = await this.sendPhotoTo(token, it.id, it.png, caption, markup);
      if (err) errors.push(`${it.id}: ${err}`); else sent += 1;
    }
    return { sent, total: items.length, errors };
  }

  /** Публікація ОДНІЄЇ картинки курсів у всі канали (однакова для всіх). */
  async postPhotoToChannels(
    channels: { id: string }[], png: Buffer, caption?: string,
  ): Promise<{ sent: number; total: number; errors?: string[] }> {
    const token = await this.getToken();
    const errors: string[] = [];
    if (!token) return { sent: 0, total: channels.length, errors: channels.length ? ['Токен бота не налаштовано'] : [] };
    if (!channels.length) return { sent: 0, total: 0 };
    const markup = await this.bonusButton(token);
    let sent = 0;
    for (const ch of channels) {
      const err = await this.sendPhotoTo(token, ch.id, png, caption, markup);
      if (err) errors.push(`${ch.id}: ${err}`); else sent += 1;
    }
    return { sent, total: channels.length, errors };
  }

  /** Форматований пост курсів точки для каналу. */
  formatRates(pointName: string, rates: { currency: string; buy: number | string; sell: number | string }[]): string {
    const dt = new Date().toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const lines = rates.map((r) => {
      const cur = r.currency.padEnd(4);
      const buy = Number(r.buy).toFixed(2).padStart(8);
      const sell = Number(r.sell).toFixed(2).padStart(8);
      return `${cur}${buy} / ${sell}`;
    });
    return (
      `📊 <b>Курси валют — ${this.esc(pointName)}</b>\n` +
      `🕐 ${dt}\n\n` +
      `<pre>Валюта  Купівля /  Продаж\n${lines.join('\n')}</pre>`
    );
  }

  private esc(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  async notifyShiftOpened(shiftNumber: string, cashierName: string, pointName: string) {
    await this.send(`🟢 <b>Зміна відкрита</b>\n📍 ${pointName}\n👤 ${cashierName}\n🔢 ${shiftNumber}`);
  }

  async notifyShiftClosed(
    shiftNumber: string,
    cashierName: string,
    profit: number,
    factualProfit?: number,
  ) {
    const lines = [
      `🔴 <b>Зміна закрита</b>`,
      `👤 ${cashierName}`,
      `🔢 ${shiftNumber}`,
      `💰 Торговий прибуток: <b>${profit.toFixed(2)} ₴</b>`,
    ];
    if (factualProfit != null) {
      const diff = factualProfit - profit;
      lines.push(`📊 Фактичний результат: <b>${factualProfit.toFixed(2)} ₴</b>`);
      if (Math.abs(diff) >= 0.01)
        lines.push(`⚠️ Нестача/надлишок каси: <b>${diff >= 0 ? '+' : ''}${diff.toFixed(2)} ₴</b>`);
    }
    await this.send(lines.join('\n'));
  }

  async notifyTransfer(from: string, to: string, currency: string, amount: number) {
    await this.send(`💸 <b>Передача грошей</b>\n📤 ${from} → 📥 ${to}\n${amount} ${currency}`);
  }

  // Розбіжність у проміжній звірці касира.
  async notifyDiscrepancy(pointName: string, cashierName: string, diffs: string[]) {
    await this.send(
      `⚠️ <b>Розбіжність у звірці</b>\n📍 ${pointName}\n👤 ${cashierName}\n` + diffs.join('\n'),
    );
  }

  // Операція понад поріг (налаштування «Поріг великої операції»).
  async notifyLargeOperation(
    pointName: string,
    cashierName: string,
    type: string,
    amount: number,
    currency: string,
    totalUah: number,
    // Курс, за яким проведено операцію: 1 currency = rate payCurrency
    // (для звичайної купівлі/продажу payCurrency = UAH, для крос — інша валюта).
    rate: number,
    payCurrency = 'UAH',
  ) {
    const kind = type === 'BUY' ? 'Купівля' : type === 'SELL' ? 'Продаж' : 'Обмін';
    const rateStr = String(Number(rate.toFixed(4)));
    await this.send(
      `💵 <b>Велика операція</b>\n📍 ${pointName}\n👤 ${cashierName}\n` +
        `${kind} <b>${amount.toFixed(2)} ${currency}</b> ≈ ${totalUah.toFixed(2)} ₴\n` +
        `Курс: 1 ${currency} = ${rateStr} ${payCurrency}`,
    );
  }
}

/**
 * Відповідь Telegram → що зробити адміну. Без цього адмінка бачила лише
 * «0 з 1» і причину доводилось шукати в логах сервера.
 */
export function explainTelegramError(desc: string): string {
  const d = String(desc ?? '').toLowerCase();
  if (d.includes('unauthorized') || d.includes('404') || d.includes('not found') && d.includes('bot'))
    return 'Токен бота недійсний — скопіюйте його ще раз у @BotFather (/mybots → бот → API Token)';
  if (d.includes("bots can't send messages to bots")) return 'Це ID бота, а не людини — візьміть свій Id у @userinfobot';
  if (d.includes("can't initiate conversation") || d.includes('bot was blocked'))
    return 'Людина ще не натиснула «Старт» у цьому боті (або заблокувала його)';
  if (d.includes('chat not found'))
    return 'Чат або канал не знайдено — перевірте ID; бот має бути доданий у канал адміном';
  if (d.includes('not enough rights') || d.includes('administrator') || d.includes('not a member') || d.includes('kicked'))
    return 'Бот не адмін каналу або без права «Публікація повідомлень»';
  return desc;
}
