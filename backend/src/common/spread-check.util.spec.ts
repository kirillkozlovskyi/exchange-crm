import { spreadCheck, spreadOfOperation, RateAtFn } from './spread-check.util';

// Курси точки на 30.08.2026, на яких стався розбір «чому у фінансах менше».
const rates: RateAtFn = (cur) =>
  ({
    USD: { buy: 44.75, sell: 45.05 },
    EUR: { buy: 52.05, sell: 52.35 },
    PLN: { buy: 11.9, sell: 12.05 },
  })[cur] ?? null;

describe('spread-check.util', () => {
  it('продаж долара: касир бачить спред, модель — нуль (причина sell-numeraire)', () => {
    // Це ~80% розриву, на який скаржилась власниця: SELL USD 7000 @45.05 —
    // у неї 2100 ₴, у системі 0, бо долар це мірило, а не товар. Якщо колись
    // модель почне визнавати прибуток на продажу долара — цей тест має впасти,
    // бо тоді вся звірка втрачає сенс.
    const r = spreadOfOperation(
      { currency: 'USD', type: 'SELL', amount: 7000, rate: 45.05, profit: 0 },
      rates,
    );
    expect(r.reason).toBe('sell-numeraire');
    expect(r.spreadUah).toBeCloseTo(2100, 2); // (45.05 − 44.75) × 7000
    expect(r.systemUah).toBe(0);
  });

  it('купівля EUR: касир бачить спред, модель — нуль (причина buy-goods)', () => {
    // Куплені 900 € дають моделі 0 сьогодні й весь прибуток у день продажу.
    const r = spreadOfOperation(
      { currency: 'EUR', type: 'BUY', amount: 900, rate: 51.7, profit: 0 },
      rates,
    );
    expect(r.reason).toBe('buy-goods');
    expect(r.spreadUah).toBeCloseTo(585, 2); // (52.35 − 51.70) × 900
  });

  it('ветошь USDG міряється курсом ДОЛАРА, а не власною парою', () => {
    // Власна пара USDG у довіднику стоїть мертва (38.00/44.80 з 14.08), і
    // звірка по ній дала б безглуздий спред. Касир бачить ветошь як уцінений
    // долар — модель теж (числовник 1:1), тож і еталон має бути курс USD.
    const r = spreadOfOperation(
      { currency: 'USDG', type: 'BUY', amount: 400, rate: 42, profit: 1212.54 },
      rates,
    );
    expect(r.spreadUah).toBeCloseTo(1220, 2); // (45.05 − 42) × 400, а не по 44.80
    expect(r.reason).toBe('basis');
  });

  it('крос-обмін не звіряється — краще чесно пропустити, ніж вигадати спред', () => {
    const r = spreadOfOperation(
      { currency: 'EUR', type: 'EXCHANGE', amount: 100, rate: 1.155, profit: 12, payCurrency: 'USD' },
      rates,
    );
    expect(r.reason).toBe('skipped');
    expect(r.spreadUah).toBe(0);
  });

  it('валюта без історії курсу не звіряється (нуль дав би фантомний розрив)', () => {
    const r = spreadOfOperation(
      { currency: 'CZK', type: 'BUY', amount: 1800, rate: 1.7, profit: 0 },
      rates,
    );
    expect(r.reason).toBe('skipped');
  });

  it('підсумок розкладає розрив на причини, а пропущені не псують баланс', () => {
    const check = spreadCheck(
      [
        { currency: 'USD', type: 'SELL', amount: 7000, rate: 45.05, profit: 0 },
        { currency: 'EUR', type: 'BUY', amount: 900, rate: 51.7, profit: 0 },
        { currency: 'USD', type: 'BUY', amount: 2000, rate: 44.82, profit: 420.96 },
        // Сторновану операцію не рахуємо ніде — її не існує.
        { currency: 'USD', type: 'SELL', amount: 5000, rate: 45.05, profit: 0, cancelled: true },
        // Крос лишається поза звіркою, але його системний прибуток не має
        // перетікати в delta — інакше розрив був би завищений.
        { currency: 'EUR', type: 'EXCHANGE', amount: 100, rate: 1.155, profit: 99, payCurrency: 'USD' },
      ],
      rates,
    );

    expect(check.byReason['sell-numeraire'].deltaUah).toBeCloseTo(2100, 2);
    expect(check.byReason['buy-goods'].deltaUah).toBeCloseTo(585, 2);
    // Відкуп 2000 $ по 44.82: касир 460 ₴, модель 420.96 ₴ — різниця через
    // сер. курс гривні, а не через момент визнання.
    expect(check.byReason.basis.deltaUah).toBeCloseTo(460 - 420.96, 2);
    expect(check.byReason.skipped.count).toBe(1);

    expect(check.spreadUah).toBeCloseTo(2100 + 585 + 460, 2);
    expect(check.systemUah).toBeCloseTo(420.96, 2);
    expect(check.deltaUah).toBeCloseTo(2100 + 585 + 460 - 420.96, 2);
    // Сума причин = загальний розрив: звірка не має «губити» рядки.
    const sum = (['sell-numeraire', 'buy-goods', 'basis'] as const).reduce(
      (s, k) => s + check.byReason[k].deltaUah,
      0,
    );
    expect(sum).toBeCloseTo(check.deltaUah, 6);
  });
});
