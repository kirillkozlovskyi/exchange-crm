import type { BonusNotifyConfig } from '../settings/settings.service';

// Тексти для клієнта в Telegram (чисті функції — тестуються без мережі).

const money = (n: number) =>
  Number(n).toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\u00a0/g, ' ');
const cur = (c: string) => (c === 'UAH' ? 'грн' : c);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Railway працює в UTC — час для клієнта завжди за Києвом.
const kyivTime = (d: Date) =>
  new Intl.DateTimeFormat('uk-UA', {
    timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(d).replace(',', '');

export interface OpForMessage {
  type: string; currency: string; amount: number; rate: number; totalUah: number;
  payCurrency: string | null; payAmount: number | null; createdAt: Date;
}
export interface BalanceForMessage { balance: number; opsSincePayout: number }

/**
 * Що клієнт віддав і отримав — дзеркально до «прийнято / видано» в чеку
 * (opFlows у OperationsList): прийняте касою = віддане клієнтом.
 */
export function clientFlows(op: OpForMessage) {
  const isCross = !!op.payCurrency && op.payCurrency !== 'UAH' && op.currency !== 'UAH';
  if (isCross) return { gaveAmt: Number(op.payAmount ?? 0), gaveCur: op.payCurrency!, gotAmt: op.amount, gotCur: op.currency };
  if (op.type === 'SELL') return { gaveAmt: op.totalUah, gaveCur: 'UAH', gotAmt: op.amount, gotCur: op.currency };
  return { gaveAmt: op.amount, gaveCur: op.currency, gotAmt: op.totalUah, gotCur: 'UAH' };
}

// Після «через»: «1 операцію», «2 операції», «5 операцій».
export function opsWord(n: number): string {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'операцію';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'операції';
  return 'операцій';
}

/** Рядок про поріг зняття (лише якщо поріг увімкнено в адмінці). */
export function thresholdLine(b: BalanceForMessage, minOps: number): string | null {
  if (!(minOps > 0)) return null;
  const left = Math.max(0, minOps - b.opsSincePayout);
  return left
    ? `⏳ Зняти бонуси можна через ${left} ${opsWord(left)} (${Math.min(b.opsSincePayout, minOps)} з ${minOps})`
    : '✅ Бонуси можна зняти в касі';
}

/**
 * Повідомлення після операції — кожен пункт з нового рядка; блоки вмикає
 * адмін у налаштуваннях (імʼя, операція, бонуси, час).
 */
export function operationMessage(
  cfg: BonusNotifyConfig, name: string | null, op: OpForMessage, bonusAmount: number,
  bal: BalanceForMessage, minOps: number,
): string {
  // Імʼя — у вітанні, якщо його показ увімкнено в адмінці.
  const who = cfg.showName && name?.trim() ? `, ${esc(name.trim())}` : '';
  const lines = [`<b>Дякуємо за обмін${who}!</b>`];
  if (cfg.showOperation) {
    const f = clientFlows(op);
    lines.push(`💱 ${money(f.gaveAmt)} ${cur(f.gaveCur)} → ${money(f.gotAmt)} ${cur(f.gotCur)}`);
    lines.push(`📈 Курс: ${Number(op.rate)}`);
  }
  if (cfg.showBonus) {
    lines.push(`🎁 Нараховано бонусів: ${money(bonusAmount)} грн`);
    lines.push(`💰 Ваш бонусний баланс: <b>${money(bal.balance)} грн</b>`);
    const t = thresholdLine(bal, minOps);
    if (t) lines.push(t);
  }
  if (cfg.showTime) lines.push(`🕐 ${kyivTime(op.createdAt)}`);
  return lines.join('\n');
}

/** Повідомлення після видачі кешбеку в касі: скільки знято й скільки лишилось. */
export function payoutMessage(
  cfg: BonusNotifyConfig, name: string | null, amount: number, bal: BalanceForMessage, minOps: number, at: Date,
): string {
  const who = cfg.showName && name?.trim() ? `, ${esc(name.trim())}` : '';
  const lines = [
    `<b>Бонуси видано${who}!</b>`,
    `💸 Знято бонусів: <b>${money(amount)} грн</b>`,
    `💰 Залишок бонусів: ${money(bal.balance)} грн`,
  ];
  const t = thresholdLine(bal, minOps);
  if (t) lines.push(t);
  if (cfg.showTime) lines.push(`🕐 ${kyivTime(at)}`);
  return lines.join('\n');
}

/** Те саме для адміна (чат власника): кому, скільки, хто видав, залишок. */
export function payoutAdminMessage(
  customer: { name: string | null; phone: string }, amount: number, balance: number, cashier: string | null, at: Date,
): string {
  const who = customer.name?.trim() ? `${esc(customer.name.trim())} (+${customer.phone})` : `+${customer.phone}`;
  return [
    `💸 <b>Видано кешбек: ${money(amount)} грн</b>`,
    `👤 Клієнт: ${who}`,
    `💰 Залишок бонусів: ${money(balance)} грн`,
    cashier ? `🧑‍💼 Касир: ${esc(cashier)}` : null,
    `🕐 ${kyivTime(at)}`,
  ].filter(Boolean).join('\n');
}

/** Відповідь на «Мій баланс». */
export function balanceMessage(name: string | null, bal: BalanceForMessage, minOps: number): string {
  const lines = [name?.trim() ? `👤 ${esc(name.trim())}` : null, `💰 Ваш бонусний баланс: <b>${money(bal.balance)} грн</b>`, thresholdLine(bal, minOps)];
  return lines.filter(Boolean).join('\n');
}
