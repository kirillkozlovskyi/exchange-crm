/**
 * Звірка «як рахує касир» проти моделі прибутку ($-числовник).
 *
 * Касир рахує кожну угоду окремо і одразу: купив дешевше курсу продажу —
 * різниця в кишені. Модель визнає прибуток у момент РЕАЛІЗАЦІЇ позиції, тож
 * денні числа розходяться, і власниця бачить у «Фінансах» менше, ніж
 * порахувала на папері. Гроші не зникають — вони переїжджають у часі, але з
 * самого звіту цього не видно, і різниця читається як «програма бреше».
 *
 * Тут ця різниця рахується явно й розкладається на ПРИЧИНИ:
 *   • sell-numeraire — продаж долара: у касира спред, у моделі 0 (долар —
 *     мірило; прибуток реалізується, коли ці гривні викуплять долар дешевше);
 *   • buy-goods — купівля EUR/PLN/…: у касира спред, у моделі 0 (валюта
 *     заходить за собівартістю, прибуток буде на продажу);
 *   • basis — решта (відкуп долара, продаж EUR): модель порахувала, але проти
 *     перенесеної собівартості, а не проти сьогоднішнього курсу.
 *
 * Це ДІАГНОСТИКА, а не другий прибуток: у фінанси й підсумки зміни не входить.
 * Ручний «Фактичний (адмін)» лишається окремо — там людина вписує реальність,
 * тут програма показує, що дав би арифметично інший метод підрахунку.
 */
import { isNumeraire, NUMERAIRE } from './wac-profit.util';

export type SpreadReason = 'sell-numeraire' | 'buy-goods' | 'basis' | 'skipped';

export interface SpreadOp {
  currency: string;
  type?: string; // BUY | SELL | EXCHANGE
  amount: unknown;
  rate: unknown;
  profit: unknown; // ₴-знімок моделі
  payCurrency?: string | null;
  cancelled?: boolean;
  createdAt?: Date | string;
}

/** Курс точки на момент операції; null — історії курсу немає. */
export type RateAtFn = (
  currency: string,
  at: Date | string | undefined,
) => { buy: number; sell: number } | null;

export interface SpreadBucket {
  count: number;
  spreadUah: number;
  systemUah: number;
  deltaUah: number;
}

export interface SpreadCheck {
  /** Скільки нарахував би спред-метод по звірених операціях. */
  spreadUah: number;
  /** Скільки нарахувала модель по тих самих операціях. */
  systemUah: number;
  /** spreadUah − systemUah: те, що власниця сприймає як «недорахували». */
  deltaUah: number;
  byReason: Record<SpreadReason, SpreadBucket>;
  byCurrency: Record<string, SpreadBucket>;
}

const emptyBucket = (): SpreadBucket => ({ count: 0, spreadUah: 0, systemUah: 0, deltaUah: 0 });

const add = (b: SpreadBucket, spread: number, system: number) => {
  b.count += 1;
  b.spreadUah += spread;
  b.systemUah += system;
  b.deltaUah += spread - system;
};

/**
 * Спред-прибуток однієї операції очима касира.
 * BUY  → (курс продажу точки − курс угоди) × сума
 * SELL → (курс угоди − курс купівлі точки) × сума
 *
 * Долари ВСІХ видів (USDW «білий», USDG «ветошь») міряються курсом USD: касир
 * бачить ветошь як уцінений долар, окремої пари USDW/UAH у голові немає — і
 * модель робить так само (числовник 1:1), інакше порівняння було б нечесним.
 *
 * Крос-обмін пропускається (reason 'skipped'): «спред × сума» для двох
 * товарних плечей не визначений, а вигадувати формулу заради звірки — гірше,
 * ніж чесно показати, що ці операції не звірялись.
 */
export function spreadOfOperation(
  op: SpreadOp,
  rateAt: RateAtFn,
): { reason: SpreadReason; spreadUah: number; systemUah: number } {
  const systemUah = Number(op.profit ?? 0);
  const skip = { reason: 'skipped' as const, spreadUah: 0, systemUah };

  const amount = Number(op.amount);
  const rate = Number(op.rate);
  const cur = op.currency;
  if (op.payCurrency && op.payCurrency !== 'UAH') return skip;
  if (!cur || cur === 'UAH' || !(amount > 0) || !(rate > 0)) return skip;

  const r = rateAt(isNumeraire(cur) ? NUMERAIRE : cur, op.createdAt);
  if (!r || !(r.buy > 0) || !(r.sell > 0)) return skip;

  const isBuy = op.type === 'BUY';
  const spreadUah = isBuy ? (r.sell - rate) * amount : (rate - r.buy) * amount;
  const reason: SpreadReason = isBuy
    ? isNumeraire(cur)
      ? 'basis' // відкуп долара — модель рахує проти сер. курсу гривні
      : 'buy-goods'
    : isNumeraire(cur)
      ? 'sell-numeraire'
      : 'basis'; // продаж EUR/PLN — модель рахує проти перенесеного кросу
  return { reason, spreadUah, systemUah };
}

/** Звірка по списку операцій зміни. Сторновані не рахуються — їх немає ніде. */
export function spreadCheck(ops: SpreadOp[], rateAt: RateAtFn): SpreadCheck {
  const byReason: Record<SpreadReason, SpreadBucket> = {
    'sell-numeraire': emptyBucket(),
    'buy-goods': emptyBucket(),
    basis: emptyBucket(),
    skipped: emptyBucket(),
  };
  const byCurrency: Record<string, SpreadBucket> = {};
  let spreadUah = 0;
  let systemUah = 0;

  for (const op of ops ?? []) {
    if (op.cancelled) continue;
    const r = spreadOfOperation(op, rateAt);
    add(byReason[r.reason], r.spreadUah, r.systemUah);
    // Пропущені операції не мають спреда, тож у підсумок звірки не входять —
    // інакше їх системний прибуток виглядав би як «недостача» спред-методу.
    if (r.reason === 'skipped') continue;
    add((byCurrency[op.currency] ??= emptyBucket()), r.spreadUah, r.systemUah);
    spreadUah += r.spreadUah;
    systemUah += r.systemUah;
  }

  return { spreadUah, systemUah, deltaUah: spreadUah - systemUah, byReason, byCurrency };
}
