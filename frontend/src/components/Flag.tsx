// SVG-прапор валюти (flag-icons) — на відміну від емодзі, коректно рендериться
// на Windows. Код валюти → ISO-код країни: перші дві літери майже завжди збігаються
// (USD→us, EUR→eu, UAH→ua, PLN→pl). Винятки — в OVERRIDES.
const OVERRIDES: Record<string, string> = {
  // приклад: XAU/XAG не мають країни — лишимо без прапора (повертаємо '')
};

// Криптовалюти та інші не-країнові коди — символ-бейдж замість прапора країни
// (інакше USDT → "us" дав би прапор США).
const CRYPTO: Record<string, string> = {
  USDT: '₮', USDC: '$', BTC: '₿', ETH: 'Ξ', TRX: '⨯', BNB: 'B', DAI: '◈',
};

// Власні різновиди валют (USDW, USDG, WUSDT…) — код не з 3 літер. Прапор базової
// валюти зробив би їх невідрізними від неї, тож показуємо яскравий значок з
// літерою, якою код відрізняється від бази: USDW → W, GUSDT → G.
const CUSTOM_COLORS = ['bg-violet-600', 'bg-orange-500', 'bg-fuchsia-600', 'bg-black', 'bg-amber-800'];

function customBadge(cur: string): { mark: string; color: string } | null {
  if (!cur || cur.length === 3) return null;
  const mark = cur.replace(/USDT|USD|EUR|UAH/, '') || cur;
  const sum = [...cur].reduce((s, ch) => s + ch.charCodeAt(0), 0);
  return { mark: mark.slice(0, 2), color: CUSTOM_COLORS[sum % CUSTOM_COLORS.length] };
}

function countryOf(currency: string): string | null {
  if (currency in OVERRIDES) return OVERRIDES[currency] || null;
  const cc = currency.slice(0, 2).toLowerCase();
  return /^[a-z]{2}$/.test(cc) ? cc : null;
}

export default function Flag({
  currency,
  className = '',
}: {
  currency: string;
  className?: string;
}) {
  const cur = (currency || '').toUpperCase();
  if (cur in CRYPTO) {
    return (
      <span
        className={`inline-flex items-center justify-center rounded-sm bg-emerald-100 text-emerald-700 font-bold leading-none ${className}`}
        style={{ width: '1.33em', height: '1em', fontSize: '0.85em' }}
        title={cur}
      >
        {CRYPTO[cur]}
      </span>
    );
  }
  const custom = customBadge(cur);
  if (custom) {
    return (
      <span
        className={`inline-flex items-center justify-center rounded-sm text-white font-black leading-none align-middle ${custom.color} ${className}`}
        style={{ width: '1.33em', height: '1em' }}
        title={cur}
      >
        <span style={{ fontSize: custom.mark.length > 1 ? '0.6em' : '0.8em' }}>{custom.mark}</span>
      </span>
    );
  }
  const cc = countryOf(cur);
  if (!cc) return <span className={className} title={cur}>💱</span>;
  // fi масштабується за font-size батьківського елемента (висота 1em)
  return <span className={`fi fi-${cc} rounded-sm ${className}`} title={cur} />;
}
