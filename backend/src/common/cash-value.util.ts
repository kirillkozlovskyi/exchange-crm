import { isNumeraire } from './wac-profit.util';

/**
 * Оцінка суми готівки у валюті в ₴ і $ — для витрат/доходів (готівка йде з
 * каси / приходить без зустрічного обміну). Курс — ПРОДАЖУ точки, як і оцінка
 * нестачі каси: стільки ця валюта коштувала б клієнту.
 *   • UAH — ₴ як є, $ = ₴ / S;
 *   • долари всіх видів (USD/USDT/…) — $ як є (числовник), ₴ = $ × S;
 *   • інші — ₴ = сума × продаж валюти, $ = ₴ / S.
 * S — курс продажу USD точки. null — немає потрібного курсу (оцінити не можна).
 */
export function valueCash(
  currency: string,
  amount: number,
  rates: { currency: string; sell: unknown }[],
): { uah: number; usd: number } | null {
  const sellOf = (c: string) => Number(rates.find((r) => r.currency === c)?.sell ?? 0);
  const S = sellOf('USD');
  if (currency === 'UAH') return { uah: amount, usd: S > 0 ? amount / S : 0 };
  if (!(S > 0)) return null;
  if (isNumeraire(currency)) return { uah: amount * S, usd: amount };
  const sell = sellOf(currency);
  if (!(sell > 0)) return null;
  const uah = amount * sell;
  return { uah, usd: uah / S };
}
