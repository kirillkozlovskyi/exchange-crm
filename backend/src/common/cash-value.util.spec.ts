import { valueCash } from './cash-value.util';

// Витрата/дохід у валюті потрапляє в прибуток і Фінанси як ₴/$ — оцінка має
// збігатися з тим, як система оцінює нестачу каси (курс ПРОДАЖУ точки),
// а долари всіх видів — числовник 1:1 (інакше повторився б фантом USDG).
describe('valueCash', () => {
  const rates = [
    { currency: 'USD', sell: 41.5 },
    { currency: 'EUR', sell: 48.0 },
  ];

  it('гривня — як є, $ через продаж USD', () => {
    expect(valueCash('UAH', 830, rates)).toEqual({ uah: 830, usd: 20 });
  });

  it('долари всіх видів — 1:1 у $, без власного курсу', () => {
    expect(valueCash('USD', 100, rates)).toEqual({ uah: 4150, usd: 100 });
    expect(valueCash('USDT', 10, rates)).toEqual({ uah: 415, usd: 10 });
  });

  it('інша валюта — за курсом продажу цієї валюти', () => {
    const v = valueCash('EUR', 100, rates)!;
    expect(v.uah).toBe(4800);
    expect(v.usd).toBeCloseTo(4800 / 41.5, 6);
  });

  it('без курсу валюти — оцінити не можна (а не 0, що сховав би витрату)', () => {
    expect(valueCash('PLN', 100, rates)).toBeNull();
    expect(valueCash('EUR', 100, [{ currency: 'EUR', sell: 48 }])).toBeNull();
  });
});
