import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RateCardConfig, DEFAULT_CARD_CONFIG, CardTheme, parseCardTheme } from '../telegram/rate-card';

export interface BonusNotifyConfig {
  enabled: boolean;
  showName: boolean;
  showOperation: boolean;
  showBonus: boolean;
  showTime: boolean;
  // Кнопка «🎁 Мої бонуси» (посилання на бота) під постами курсів у каналах.
  channelButton: boolean;
}

export interface BonusConfig {
  enabled: boolean;
  mode: 'FIXED' | 'PERCENT';
  value: number;
  // Скільки операцій (наліпок) треба зібрати від останньої видачі, щоб
  // забрати кешбек; 0 — без порогу.
  minOps: number;
}

@Injectable()
export class SettingsService {
  constructor(private prisma: PrismaService) {}

  async get(key: string): Promise<string | null> {
    const s = await this.prisma.setting.findUnique({ where: { key } });
    return s?.value ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    await this.prisma.setting.upsert({
      where: { key },
      update: { value },
      create: { key, value },
    });
  }

  async getStornoWindowMinutes(): Promise<number> {
    const v = await this.get('storno_window_minutes');
    return v !== null ? parseInt(v, 10) : 5;
  }

  async setStornoWindowMinutes(minutes: number): Promise<void> {
    await this.set('storno_window_minutes', String(minutes));
  }

  async getNbuRates(): Promise<{ buyPct: number; sellPct: number }> {
    const [buy, sell] = await Promise.all([
      this.get('nbu_buy_pct'),
      this.get('nbu_sell_pct'),
    ]);
    return {
      buyPct: buy !== null ? parseFloat(buy) : -5,
      sellPct: sell !== null ? parseFloat(sell) : 5,
    };
  }

  async setNbuRates(buyPct: number, sellPct: number): Promise<void> {
    await Promise.all([
      this.set('nbu_buy_pct', String(buyPct)),
      this.set('nbu_sell_pct', String(sellPct)),
    ]);
  }

  // Автопідтягування курсів НБУ за розкладом (щодня). Default OFF — щоб не
  // змінювати живі курси без явного дозволу адміна.
  async getNbuAutoUpdate(): Promise<boolean> {
    return (await this.get('nbu_auto_update')) === 'true';
  }

  async setNbuAutoUpdate(enabled: boolean): Promise<void> {
    await this.set('nbu_auto_update', String(enabled));
  }

  async getBalanceEditEnabled(): Promise<boolean> {
    const v = await this.get('cashier_can_edit_balance');
    return v !== 'false'; // default true
  }

  async setBalanceEditEnabled(enabled: boolean): Promise<void> {
    await this.set('cashier_can_edit_balance', String(enabled));
  }

  // ── Telegram (токен зберігається в БД; env — fallback у TelegramService) ──
  async getTelegramMasked(): Promise<{ tokenMasked: string; chatId: string; configured: boolean; channels: { id: string; label: string }[]; rateAutopost: boolean }> {
    const [token, chatId] = await Promise.all([
      this.get('telegram_bot_token'),
      this.get('telegram_chat_id'),
    ]);
    const effToken = token || process.env.TELEGRAM_BOT_TOKEN || '';
    const effChat = chatId || process.env.TELEGRAM_ADMIN_CHAT_ID || '';
    const autopost = await this.get('telegram_rate_autopost');
    return {
      // Показуємо лише хвіст токена — цього досить, щоб упізнати бота.
      tokenMasked: effToken ? `••••${effToken.slice(-6)}` : '',
      chatId: effChat,
      configured: !!(effToken && effChat),
      // Канали для постів про курси (окремо від чату сповіщень) + режим автопостингу.
      channels: await this.getTelegramChannels(),
      rateAutopost: autopost === 'true',
    };
  }

  async setTelegram(dto: {
    token?: string;
    chatId?: string;
    channels?: { id: string; label?: string; theme?: string; pointId?: number | null }[];
    rateAutopost?: boolean;
  }): Promise<void> {
    // Порожній рядок = очистити (повернутись до env-fallback, якщо він є).
    if (dto.token !== undefined) await this.set('telegram_bot_token', dto.token.trim());
    if (dto.chatId !== undefined) await this.set('telegram_chat_id', dto.chatId.trim());
    if (dto.channels !== undefined) {
      const clean = dto.channels
        .map((c) => ({
          id: String(c.id ?? '').trim(),
          label: String(c.label ?? '').trim(),
          // Тема картки цього каналу; порожньо = глобальна тема з налаштувань.
          theme: parseCardTheme(c.theme),
          // Точка каналу: пост іде в канал лише при зміні курсу ЦІЄЇ точки.
          pointId: c.pointId != null && Number.isFinite(Number(c.pointId)) ? Number(c.pointId) : null,
        }))
        .filter((c) => c.id);
      await this.set('telegram_channels', JSON.stringify(clean));
    }
    if (dto.rateAutopost !== undefined) await this.set('telegram_rate_autopost', String(dto.rateAutopost));
  }

  /** Список каналів для постів про курси (окремо від чату адмін-сповіщень). */
  async getTelegramChannels(): Promise<
    { id: string; label: string; theme?: CardTheme; pointId: number | null }[]
  > {
    const raw = await this.get('telegram_channels');
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr)
        ? arr
            .map((c: any) => ({
              id: String(c.id ?? '').trim(),
              label: String(c.label ?? '').trim(),
              theme: parseCardTheme(c.theme),
              pointId: c.pointId != null && Number.isFinite(Number(c.pointId)) ? Number(c.pointId) : null,
            }))
            .filter((c) => c.id)
        : [];
    } catch {
      return [];
    }
  }

  /** Канали конкретної точки (+ канали без точки — «загальні», йдуть завжди). */
  async getChannelsForPoint(pointId: number) {
    const all = await this.getTelegramChannels();
    return all.filter((c) => c.pointId == null || c.pointId === pointId);
  }

  /** Чи публікувати оновлені курси в канали автоматично при зміні. */
  async getRateAutopost(): Promise<boolean> {
    return (await this.get('telegram_rate_autopost')) === 'true';
  }

  /** Стиль картки курсів (classic за замовчуванням). */
  async getRateCardTheme(): Promise<CardTheme> {
    return parseCardTheme(await this.get('rate_card_theme')) ?? 'classic';
  }

  async setRateCardTheme(theme: CardTheme): Promise<void> {
    await this.set('rate_card_theme', parseCardTheme(theme) ?? 'classic');
  }

  /**
   * Адміни бота: telegram user id → системний користувач (від чиєго імені
   * оновлюється курс). Лише вони можуть міняти курс через бота.
   */
  async getBotAdmins(): Promise<{ tgId: number; userId: number; name: string }[]> {
    const raw = await this.get('telegram_bot_admins');
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr)
        ? arr
            .map((a: any) => ({ tgId: Number(a.tgId), userId: Number(a.userId), name: String(a.name ?? '') }))
            .filter((a) => Number.isFinite(a.tgId) && Number.isFinite(a.userId))
        : [];
    } catch {
      return [];
    }
  }

  async setBotAdmins(admins: { tgId: number; userId: number; name?: string }[]): Promise<void> {
    const clean = admins
      .map((a) => ({ tgId: Number(a.tgId), userId: Number(a.userId), name: String(a.name ?? '').trim() }))
      .filter((a) => Number.isFinite(a.tgId) && Number.isFinite(a.userId));
    await this.set('telegram_bot_admins', JSON.stringify(clean));
  }

  /** Постити курси КАРТИНКОЮ (макет каналу) замість тексту. */
  async getRatePostAsImage(): Promise<boolean> {
    return (await this.get('telegram_rate_image')) === 'true'; // default false
  }

  async setRatePostAsImage(enabled: boolean): Promise<void> {
    await this.set('telegram_rate_image', String(enabled));
  }

  /**
   * Статичний вміст картки курсів (бренд, адреса, телефони, графік, послуги).
   * Глобальний (`rate_card`) + перекриття по точці (`rate_card_point_<id>`):
   * адреси/телефони точок різні, а бренд/слоган зазвичай спільні.
   * pointId → повертаємо вміст точки поверх глобального; без нього — глобальний.
   */
  private parseCardConfig(raw: string | null, base: RateCardConfig): RateCardConfig {
    if (!raw) return base;
    try {
      return { ...base, ...(JSON.parse(raw) as Partial<RateCardConfig>) };
    } catch {
      return base;
    }
  }

  async getRateCardConfig(pointId?: number): Promise<RateCardConfig> {
    const global = this.parseCardConfig(await this.get('rate_card'), DEFAULT_CARD_CONFIG);
    if (pointId == null) return global;
    // Вміст точки — поверх глобального (лише задані поля перекривають).
    return this.parseCardConfig(await this.get(`rate_card_point_${pointId}`), global);
  }

  async setRateCardConfig(cfg: Partial<RateCardConfig>, pointId?: number): Promise<RateCardConfig> {
    if (pointId == null) {
      const merged = { ...(await this.getRateCardConfig()), ...cfg };
      await this.set('rate_card', JSON.stringify(merged));
      return merged;
    }
    // Вміст точки — повний знімок (фронт надсилає всі поля). Merge з попереднім
    // збереженим лишаємо для forward-сумісності, якщо додадуться нові поля.
    let prev: Partial<RateCardConfig> = {};
    const prevRaw = await this.get(`rate_card_point_${pointId}`);
    if (prevRaw) {
      try { prev = JSON.parse(prevRaw) as Partial<RateCardConfig>; } catch { prev = {}; }
    }
    const merged = { ...prev, ...cfg };
    await this.set(`rate_card_point_${pointId}`, JSON.stringify(merged));
    return this.getRateCardConfig(pointId);
  }

  // Поріг «великої операції» в грн для Telegram-сповіщення (0 = вимкнено).
  async getLargeOpUah(): Promise<number> {
    const v = await this.get('large_op_uah');
    const n = v !== null ? parseFloat(v) : 0;
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  async setLargeOpUah(amount: number): Promise<void> {
    await this.set('large_op_uah', String(Number(amount) || 0));
  }

  // Бонусна програма клієнтів: FIXED — фіксовані ₴ за операцію, PERCENT — %
  // від ₴-обороту операції. Нарахування — знімок у Operation.bonusAmount.
  async getBonusConfig(): Promise<BonusConfig> {
    const v = await this.get('bonus_config');
    const def: BonusConfig = { enabled: false, mode: 'FIXED', value: 0, minOps: 0 };
    if (!v) return def;
    try {
      const p = JSON.parse(v);
      const value = Number(p.value);
      const minOps = Math.floor(Number(p.minOps));
      return {
        enabled: p.enabled === true,
        mode: p.mode === 'PERCENT' ? 'PERCENT' : 'FIXED',
        value: Number.isFinite(value) && value > 0 ? value : 0,
        minOps: Number.isFinite(minOps) && minOps > 0 ? minOps : 0,
      };
    } catch {
      return def;
    }
  }

  async setBonusConfig(cfg: Partial<BonusConfig>): Promise<BonusConfig> {
    const prev = await this.getBonusConfig();
    const value = cfg.value !== undefined ? Number(cfg.value) : prev.value;
    if (!Number.isFinite(value) || value < 0)
      throw new BadRequestException('Розмір бонусу має бути невідʼємним числом');
    const minOps = cfg.minOps !== undefined ? Math.floor(Number(cfg.minOps)) : prev.minOps;
    if (!Number.isFinite(minOps) || minOps < 0)
      throw new BadRequestException('Кількість операцій для видачі має бути цілим числом ≥ 0');
    // Режим % тимчасово вимкнено (рішення власника 2026-12-28): не вирішено,
    // як перераховувати бонус при редагуванні суми. Код режиму лишається.
    if (cfg.mode === 'PERCENT' && prev.mode !== 'PERCENT')
      throw new BadRequestException('Режим «% від суми» тимчасово недоступний — використовуйте фіксовану суму за операцію');
    const next: BonusConfig = {
      enabled: cfg.enabled !== undefined ? cfg.enabled === true : prev.enabled,
      mode: cfg.mode ? (cfg.mode === 'PERCENT' ? 'PERCENT' : 'FIXED') : prev.mode,
      value,
      minOps,
    };
    await this.set('bonus_config', JSON.stringify(next));
    return next;
  }

  // Повідомлення клієнту в Telegram після операції: що саме показувати.
  async getBonusNotifyConfig(): Promise<BonusNotifyConfig> {
    const def: BonusNotifyConfig = { enabled: false, showName: true, showOperation: true, showBonus: true, showTime: true, channelButton: true };
    const v = await this.get('bonus_notify_config');
    if (!v) return def;
    try {
      const p = JSON.parse(v);
      return {
        enabled: p.enabled === true,
        showName: p.showName !== false,
        showOperation: p.showOperation !== false,
        showBonus: p.showBonus !== false,
        showTime: p.showTime !== false,
        channelButton: p.channelButton !== false,
      };
    } catch {
      return def;
    }
  }

  async setBonusNotifyConfig(cfg: Partial<BonusNotifyConfig>): Promise<BonusNotifyConfig> {
    const prev = await this.getBonusNotifyConfig();
    const next: BonusNotifyConfig = { ...prev };
    for (const k of ['enabled', 'showName', 'showOperation', 'showBonus', 'showTime', 'channelButton'] as const)
      if (cfg[k] !== undefined) next[k] = cfg[k] === true;
    await this.set('bonus_notify_config', JSON.stringify(next));
    return next;
  }

  // Чи бачить касир баланс глобального банку готівки (за замовчуванням — ні).
  async getCashierCanSeeBank(): Promise<boolean> {
    const v = await this.get('cashier_can_see_bank');
    return v === 'true'; // default false
  }

  async setCashierCanSeeBank(enabled: boolean): Promise<void> {
    await this.set('cashier_can_see_bank', String(enabled));
  }

  // Чи бачить касир прибуток каси (живий лічильник на екрані каси і блок
  // «Прибуток за зміну» при закритті). За замовчуванням — так.
  async getCashierCanSeeProfit(): Promise<boolean> {
    const v = await this.get('cashier_can_see_profit');
    return v !== 'false'; // default true
  }

  async setCashierCanSeeProfit(enabled: boolean): Promise<void> {
    await this.set('cashier_can_see_profit', String(enabled));
  }

  // Чи може касир створювати витрати. За замовчуванням — ні (лише адмін).
  async getCashierCanExpenses(): Promise<boolean> {
    return (await this.get('cashier_can_expenses')) === 'true'; // default false
  }

  async setCashierCanExpenses(enabled: boolean): Promise<void> {
    await this.set('cashier_can_expenses', String(enabled));
  }

  /**
   * Чи використовується глобальний банк готівки. Вимкнено → гроші живуть лише
   * по касах: у русі готівки немає джерела «Банк», сторінка «Банк» ховається.
   * За замовчуванням увімкнено (як було до появи налаштування).
   */
  async getCashBankEnabled(): Promise<boolean> {
    const v = await this.get('cash_bank_enabled');
    return v !== 'false'; // default true
  }

  async setCashBankEnabled(enabled: boolean): Promise<void> {
    await this.set('cash_bank_enabled', String(enabled));
  }

  async getCurrencyOrder(): Promise<string[]> {
    const v = await this.get('currency_order');
    if (!v) return [];
    try { return JSON.parse(v); } catch { return []; }
  }

  async setCurrencyOrder(order: string[]): Promise<void> {
    await this.set('currency_order', JSON.stringify(order));
  }

  /**
   * Кастомні призначення інкасації (OUT), які адмін додає поверх вбудованих
   * (Карта/Інше/Кешбек/Витрата/Коригування) — напр. «Сейф», «Начальник».
   * Прості мітки: не рухають банк і не заводять Expense (на відміну від
   * Кешбек/Витрата), лише позначають куди пішла готівка.
   */
  async getCashMovementSources(): Promise<string[]> {
    const v = await this.get('cash_movement_sources');
    if (!v) return [];
    try {
      const arr = JSON.parse(v);
      return Array.isArray(arr) ? arr.map((s) => String(s).trim()).filter(Boolean) : [];
    } catch {
      return [];
    }
  }

  async setCashMovementSources(sources: string[]): Promise<void> {
    // Вбудовані (Карта/Інше/Кешбек/Витрата/Коригування) не дублюємо кастомними —
    // вони вже мають спеціальну поведінку в коді (дзеркало frontend/src/lib/cash-movement-sources.ts).
    const builtin = new Set(['карта', 'інше', 'кешбек', 'витрата', 'коригування']);
    const clean = [
      ...new Set(
        sources
          .map((s) => String(s).trim())
          .filter((s) => s && !builtin.has(s.toLowerCase())),
      ),
    ];
    await this.set('cash_movement_sources', JSON.stringify(clean));
  }

  async getQuickAmounts(): Promise<number[]> {
    const v = await this.get('quick_amounts');
    if (!v) return [10, 20, 50, 100, 500];
    try { return JSON.parse(v); } catch { return [10, 20, 50, 100, 500]; }
  }

  async setQuickAmounts(amounts: number[]): Promise<void> {
    await this.set('quick_amounts', JSON.stringify([...amounts].sort((a, b) => a - b)));
  }

  // Окремий набір швидких сум для USDT-операцій (кнопки −/+ у вікні USDT).
  async getUsdtQuickAmounts(): Promise<number[]> {
    const v = await this.get('usdt_quick_amounts');
    if (!v) return [100, 500, 1000];
    try { return JSON.parse(v); } catch { return [100, 500, 1000]; }
  }

  async setUsdtQuickAmounts(amounts: number[]): Promise<void> {
    await this.set('usdt_quick_amounts', JSON.stringify([...amounts].sort((a, b) => a - b)));
  }

  /**
   * Формат відображення чисел — глобальний, на весь застосунок (каса, адмінка,
   * звіти, Telegram-картки курсів): роздільник тисяч (кома/пробіл) і чи
   * показувати копійки/центи (два знаки після коми) чи округляти до цілих.
   */
  async getNumberFormat(): Promise<{ thousands: 'comma' | 'space'; decimals: boolean }> {
    const [thousands, decimals] = await Promise.all([
      this.get('number_format_thousands'),
      this.get('number_format_decimals'),
    ]);
    return {
      thousands: thousands === 'space' ? 'space' : 'comma',
      decimals: decimals !== 'false', // default true (показувати копійки)
    };
  }

  async setNumberFormat(dto: { thousands?: 'comma' | 'space'; decimals?: boolean }): Promise<void> {
    if (dto.thousands !== undefined)
      await this.set('number_format_thousands', dto.thousands === 'space' ? 'space' : 'comma');
    if (dto.decimals !== undefined)
      await this.set('number_format_decimals', String(!!dto.decimals));
  }

  // Назва організації (для чеків). Порожньо = не друкувати.
  async getOrgName(): Promise<string> {
    return (await this.get('org_name')) ?? '';
  }

  async setOrgName(name: string): Promise<void> {
    await this.set('org_name', name.trim());
  }
}
