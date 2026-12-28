import type { BonusNotifyConfig } from '../settings/settings.service';

// Тексти для клієнта в Telegram (чисті функції — тестуються без мережі).

const money = (n: number) =>
  Number(n).toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\u00a0/g, ' ');
const cur = (c: string) => (c === 'UAH' ? '₴' : c);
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

/** «Бонусів 8.00 ₴ · операцій 8 з 10, ще 2 до видачі». */
export function balanceLine(b: BalanceForMessage, minOps: number): string {
  let s = `бонусів <b>${money(b.balance)} ₴</b>`;
  if (minOps > 0) {
    const left = Math.max(0, minOps - b.opsSincePayout);
    s += ` · операцій ${Math.min(b.opsSincePayout, minOps)} з ${minOps}`;
    s += left ? `, ще ${left} до видачі` : ' — можна отримати в касі';
  }
  return s;
}

/** Повідомлення після операції: блоки вмикає адмін у налаштуваннях. */
export function operationMessage(
  cfg: BonusNotifyConfig, name: string | null, op: OpForMessage, bonusAmount: number,
  bal: BalanceForMessage, minOps: number,
): string {
  const lines = ['<b>Дякуємо за обмін!</b>'];
  if (cfg.showName && name?.trim()) lines.push(`👤 ${esc(name.trim())}`);
  if (cfg.showOperation) {
    const f = clientFlows(op);
    lines.push(`💱 Ви віддали ${money(f.gaveAmt)} ${cur(f.gaveCur)} → отримали ${money(f.gotAmt)} ${cur(f.gotCur)} · курс ${Number(op.rate)}`);
  }
  if (cfg.showBonus) lines.push(`🎁 +${money(bonusAmount)} ₴ · ${balanceLine(bal, minOps)}`);
  if (cfg.showTime) lines.push(`🕐 ${kyivTime(op.createdAt)}`);
  return lines.join('\n');
}

/** Відповідь на «Мій баланс». */
export function balanceMessage(name: string | null, bal: BalanceForMessage, minOps: number): string {
  const hi = name?.trim() ? `${esc(name.trim())}, у` : 'У';
  return `${hi} вас ${balanceLine(bal, minOps)}.`;
}
