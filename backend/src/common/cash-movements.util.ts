// Рух готівки каси — підкріплення (IN, +) та інкасація (OUT, −). Це переміщення
// готівки, а не торгівля: змінює залишок каси й сам по собі не дає прибутку
// (як і передачі між касами — див. transfers.util.ts). Виняток — рухи з
// категорією витрати/доходу (кешбек, плата за перевірку валюти): там готівка
// йде/приходить без зустрічного плеча, тож знімок у m.profit(Usd) входить у
// прибуток зміни (див. shifts.service.closeShift).

export interface CashMovementRow {
  direction: string; // 'IN' | 'OUT'
  currency: string;
  amount: unknown; // Prisma.Decimal | number | string
  cancelled?: boolean; // сторно — документ лишається в журналі, але не рахується
}

/** Вплив руху готівки на залишок по кожній валюті: IN → +amount, OUT → −amount. */
export function cashMovementsDelta(
  movements: CashMovementRow[],
): Record<string, number> {
  const delta: Record<string, number> = {};
  for (const m of movements) {
    // Сторнований рух не існує для каси — відсічка тут одна на всі місця
    // (закриття зміни, перевірка інкасації, загальний баланс, фронт).
    if (m.cancelled) continue;
    const sign = m.direction === 'IN' ? 1 : -1;
    delta[m.currency] = (delta[m.currency] ?? 0) + sign * Number(m.amount);
  }
  return delta;
}

/** Застосувати рух готівки до балансу (підкріплення додає, інкасація віднімає). */
export function applyCashMovements(
  balance: Record<string, number>,
  movements: CashMovementRow[],
): Record<string, number> {
  const result: Record<string, number> = { ...balance };
  const delta = cashMovementsDelta(movements);
  for (const [cur, d] of Object.entries(delta)) {
    result[cur] = (result[cur] ?? 0) + d;
  }
  return result;
}
