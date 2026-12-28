import { useState, useMemo, useCallback, useEffect } from 'react';
import api from '../../api/axios';
import { fmtNum, fmtMoney } from '../../lib/format';
import { printReceipt, type ReceiptInfo } from './OperationsList';
import CurrencySelect from '../CurrencySelect';
import { offlineQueue, isNetworkError } from '../../lib/offline-queue';
import CustomerPicker, { type Customer, type BonusConfig } from './CustomerPicker';

type OpMode = 'BUY' | 'SELL';

// Курси >=10 (валюта/UAH) — 2 знаки; крос-курси <10 (напр. 0.8561) — 4 знаки для точності
const fmtRate = (r: number) => (r >= 10 ? r.toFixed(2) : r.toFixed(4));

function CurSelect({
  value, onChange, currencies, placeholder = false, className = '',
}: {
  value: string; onChange: (v: string) => void;
  currencies: string[]; placeholder?: boolean; className?: string;
}) {
  return (
    <CurrencySelect value={value} onChange={onChange} currencies={currencies}
      empty={placeholder ? { value: '', label: '—' } : undefined}
      className={`shrink-0 border border-gray-300 rounded px-1.5 py-1 font-bold focus:outline-none focus:ring-2 focus:ring-blue-400 ${className}`} />
  );
}

export default function OperationForm({
  shiftId, rates, balance, quickAmounts = [], activeCur, onCreated, receipt = {},
  bonusCfg = null, customer = null, onCustomerUsed, onCustomerChange,
}: {
  shiftId: number;
  rates: any[];
  balance: Record<string, number>;
  quickAmounts?: number[];
  activeCur?: string;
  onCreated: () => void;
  receipt?: ReceiptInfo;
  // Бонусна програма: клієнта вибирають у шапці каси (CashierPage).
  bonusCfg?: BonusConfig | null;
  customer?: Customer | null;
  onCustomerUsed?: () => void;
  onCustomerChange?: (c: Customer | null) => void;
}) {
  // USDT торгується лише через вікно ₮ USDT — в основній формі його немає.
  const foreignCurrencies = rates.map((r) => r.currency).filter((c) => c !== 'USDT');
  const allCurrencies = ['UAH', ...foreignCurrencies];
  // Валюта за замовчуванням — долар (якщо є серед курсів), інакше перша зі списку
  const defForeign = foreignCurrencies.includes('USD') ? 'USD' : (foreignCurrencies[0] ?? 'USD');

  // ── Mode ──────────────────────────────────────────────────────────────────
  const [mode, setMode] = useState<OpMode>('BUY');

  // В режимі BUY клієнт завжди приносить іноземну валюту → UAH виключено
  const clientCurrencies = mode === 'BUY' ? foreignCurrencies : allCurrencies;

  // ── Row 1: Курс + Клієнт приніс ───────────────────────────────────────────
  const [rateRaw, setRateRaw] = useState('');
  const [rateManual, setRateManual] = useState(false);
  const [clientCur, setClientCur] = useState(defForeign);
  const [clientAmt, setClientAmt] = useState('');

  // ── Row 2: Helpers ────────────────────────────────────────────────────────
  const [hSumCur, setHSumCur] = useState(defForeign);
  const [hSumAmt, setHSumAmt] = useState('');
  const [hConvCur, setHConvCur] = useState('UAH'); // BUY за замовч.: конвертація в гривні
  const [hConvAmt, setHConvAmt] = useState('');    // manually typed conv
  const [hConvManual, setHConvManual] = useState(false); // true = cashier typed in conv

  // ── Row 3: Кількість | Отримує | Решта ────────────────────────────────────
  const [qtyCur, setQtyCur] = useState(defForeign);
  const [qtyAmt, setQtyAmt] = useState('');
  const [rcvCur, setRcvCur] = useState('UAH');    // BUY за замовч.: отримує гривні
  const [rcvAmt, setRcvAmt] = useState('');
  const [rcvCurSeeded, setRcvCurSeeded] = useState(false); // set once from hConvCur
  const [chgCur, setChgCur] = useState('UAH');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showConfirm, setShowConfirm] = useState(false);
  const [lastOp, setLastOp] = useState<any>(null);

  // ── Rate helpers ──────────────────────────────────────────────────────────
  const getBuyRate = useCallback((cur: string) => {
    if (cur === 'UAH') return 1;
    return Number(rates.find((x) => x.currency === cur)?.buy ?? 0);
  }, [rates]);

  const getSellRate = useCallback((cur: string) => {
    if (cur === 'UAH') return 1;
    return Number(rates.find((x) => x.currency === cur)?.sell ?? 0);
  }, [rates]);

  // Курс для блоку «Допоміжний розрахунок»: один курс на валюту відповідно до
  // режиму (BUY → купівля, SELL → продаж). Робить конвертацію оборотною й узгодженою
  // з курсом операції (а не buy в один бік / sell в інший, як було).
  const convRate = useCallback((cur: string) => {
    if (cur === 'UAH') return 1;
    return mode === 'BUY' ? getBuyRate(cur) : getSellRate(cur);
  }, [mode, getBuyRate, getSellRate]);

  // Ринковий курс операції: "скільки rcvCur за 1 qtyCur".
  // qtyCur — валюта, що обмінюється: «Кількість» (Купівля) / «Сума продажу» (Продаж).
  const marketRate = useMemo(() => {
    const from = qtyCur;
    const to = rcvCur || 'UAH';
    if (!from || from === to) return 0;
    if (mode === 'BUY') {
      // Каса купує іноземну `from`, видає `to`
      if (to === 'UAH') return getBuyRate(from);
      return getBuyRate(from) / getSellRate(to) || 0; // крос
    } else {
      // Продаж: каса продає іноземну `from`, отримує `to` (курс продажу)
      if (to === 'UAH') return getSellRate(from);
      return getBuyRate(from) / getSellRate(to) || 0; // крос
    }
  }, [mode, qtyCur, rcvCur, getBuyRate, getSellRate]);

  const rateNum = parseFloat(rateRaw) || 0;

  // Якщо курси підвантажились ПІСЛЯ монтування, а валюта операції лишилась з
  // дефолту (fallback 'USD') і її немає серед курсів точки — пере-ініціалізуємо
  // на фактичний дефолт, інакше курс ніколи не підтягнеться (порожні rates).
  useEffect(() => {
    if (foreignCurrencies.length === 0) return;
    if (foreignCurrencies.includes(qtyCur)) return;
    const def = foreignCurrencies.includes('USD') ? 'USD' : foreignCurrencies[0];
    setQtyCur(def);
    setHSumCur(def);
    if (mode === 'BUY') setClientCur(def);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [foreignCurrencies]);

  // Підтягуємо ринковий курс у поле, коли він доступний і поле не редаговане
  // вручну. Залежність від `rates`/`rateRaw` гарантує повтор після async-завантаження
  // курсів (перше завантаження інколи не встигало заповнити поле).
  useEffect(() => {
    if (rateManual) return;
    if (rateRaw !== '' ) return;
    if (marketRate > 0) setRateRaw(fmtRate(marketRate));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rates, marketRate, rateManual, rateRaw]);

  // При зміні marketRate → оновити рядок курсу (якщо не ручний)
  useEffect(() => {
    if (marketRate > 0 && !rateManual) {
      setRateRaw(fmtRate(marketRate));
    }
  }, [marketRate, rateManual]);

  // Функція розрахунку "Отримує" з qty та rate
  const calcRcv = useCallback((qty: number, rate: number): string => {
    if (!qty || !rate || !rcvCur) return '';
    // SELL (clientCur=UAH → rcvCur=foreign): foreign = UAH / rate
    if (clientCur === 'UAH' && rcvCur !== 'UAH') return (qty / rate).toFixed(2);
    // BUY (clientCur=foreign → rcvCur=UAH) або крос: rcv = qty * rate
    return (qty * rate).toFixed(2);
  }, [clientCur, rcvCur]);

  // ── Авто-перерахунок "Отримує" при зміні qty або rate ─────────────────────
  // (не при прямому редагуванні rcvAmt)
  const recalcRcv = useCallback(() => {
    const qty = parseFloat(qtyAmt) || 0;
    const rate = parseFloat(rateRaw) || 0;
    if (qty > 0 && rate > 0 && rcvCur) {
      setRcvAmt(calcRcv(qty, rate));
    } else {
      setRcvAmt('');
    }
  }, [qtyAmt, rateRaw, rcvCur, calcRcv]);

  // ── Helper конвертація (авто-розрахунок) ──────────────────────────────────
  // Скільки `to` за 1 `from`. Якщо пара помічника збігається з парою операції —
  // рахуємо за КУРСОМ ОПЕРАЦІЇ (включно з кастомним), щоб помічник і операція
  // не розходились. Інакше: UAH↔валюта — оборотний робочий курс; крос — buy/sell.
  const hConvFactor = useCallback((from: string, to: string): number => {
    if (clientCur && rcvCur && rateNum > 0) {
      const opRcvPerClient = clientCur === 'UAH' ? 1 / rateNum : rateNum;
      if (from === clientCur && to === rcvCur) return opRcvPerClient;
      if (from === rcvCur && to === clientCur) return 1 / opRcvPerClient;
    }
    const crossPair = from !== 'UAH' && to !== 'UAH';
    const rFrom = crossPair ? getBuyRate(from) : convRate(from);
    const rTo = crossPair ? getSellRate(to) : convRate(to);
    return rFrom && rTo ? rFrom / rTo : 0;
  }, [clientCur, rcvCur, rateNum, convRate, getBuyRate, getSellRate]);

  const hConvCalc = useMemo(() => {
    const sum = parseFloat(hSumAmt) || 0;
    if (!sum || !hConvCur || !hSumCur || hConvCur === hSumCur) return '';
    const factor = hConvFactor(hSumCur, hConvCur);
    return factor ? (sum * factor).toFixed(2) : '';
  }, [hSumAmt, hSumCur, hConvCur, hConvFactor]);

  // Відображення helper конвертації: ручне або авто
  const hConvDisplay = hConvManual ? hConvAmt : hConvCalc;

  // ── Решта ─────────────────────────────────────────────────────────────────
  // Решта (здача) = недоотримане клієнтом, переведене у валюту здачі.
  // Базується на КУРСІ ОПЕРАЦІЇ: повна конвертація «Кількості» дає рівно 0,
  // а коли касир видає менше («Отримує» < повного) — залишок іде здачею.
  const changeAmt = useMemo(() => {
    const rcv = parseFloat(rcvAmt) || 0;

    // Продаж за гривні (Сума продажу = валюта, Отримує = UAH): клієнт платить
    // готівкою (Клієнт приніс), решта = приніс − гривнева вартість угоди.
    // Валюта в «Клієнт приніс» — довідкова: оцінюємо її в гривні за курсом купівлі.
    if (mode === 'SELL' && rcvCur === 'UAH' && qtyCur !== 'UAH') {
      const paid = (parseFloat(clientAmt) || 0) * getBuyRate(clientCur);
      if (!paid || !rcv) return null;
      const diff = paid - rcv; // у гривні
      if (Math.abs(diff) < 0.005) return 0;
      const chgRate = chgCur === 'UAH' ? 1 : getSellRate(chgCur);
      return chgRate ? diff / chgRate : null;
    }

    const qty = parseFloat(qtyAmt) || 0;
    if (!qty || !rcv || !qtyCur || !rcvCur || rateNum <= 0) return null;

    // Скільки клієнт мав би отримати при повній конвертації за курсом операції.
    // Без проміжного округлення (.toFixed) — інакше втрата точності спотворює здачу:
    // напр. 4520/45.10 = 100.2217 → округлення до 100.22 дає здачу 9.92 замість 10.00.
    const fullRcv = clientCur === 'UAH' && rcvCur !== 'UAH' ? qty / rateNum : qty * rateNum;
    const shortfall = fullRcv - rcv; // >0 → винні клієнту здачу (у валюті «Отримує»)
    if (Math.abs(shortfall) < 0.005) return 0;

    // Переводимо недоотримане у валюту здачі (каса продає валюту → курс продажу/операції)
    const cross = clientCur !== 'UAH' && rcvCur !== 'UAH' && clientCur !== rcvCur;
    const operFx = clientCur !== 'UAH' ? clientCur : rcvCur;
    const sellRateOf = (cur: string) =>
      cur === 'UAH' ? 1 : (!cross && cur === operFx && rateNum > 0 ? rateNum : getSellRate(cur));

    const uah = shortfall * sellRateOf(rcvCur);
    const chgRate = sellRateOf(chgCur);
    return chgRate ? uah / chgRate : null;
  }, [qtyAmt, rcvAmt, qtyCur, rcvCur, chgCur, clientCur, clientAmt, mode, rateNum, getBuyRate, getSellRate]);

  // ── Balance warning ───────────────────────────────────────────────────────
  const rcvAmtNum = parseFloat(rcvAmt) || 0;
  const qtyAmtNum = parseFloat(qtyAmt) || 0;
  // Продаж за гривні: каса видає клієнту валюту «Сума продажу» (qtyCur), а не UAH.
  const sellNewFx = mode === 'SELL' && rcvCur === 'UAH' && qtyCur !== 'UAH';
  const payoutCur = sellNewFx ? qtyCur : rcvCur;
  const payoutAmt = sellNewFx ? qtyAmtNum : rcvAmtNum;
  const balanceWarning = useMemo(() => {
    if (!payoutAmt || !payoutCur) return '';
    const have = balance[payoutCur] ?? 0;
    return have < payoutAmt
      ? `В касі ${fmtMoney(have)} ${payoutCur} · не вистачає ${fmtMoney(payoutAmt - have)}`
      : '';
  }, [payoutAmt, payoutCur, balance]);

  // ── Handlers ──────────────────────────────────────────────────────────────

  const handleModeChange = (m: OpMode) => {
    setMode(m);
    setRateManual(false);
    setError('');
    // «Клієнт приніс»: Купівля → іноземна валюта; Продаж → гривні (клієнт платить UAH).
    setClientCur(m === 'BUY' ? defForeign : 'UAH');
    // «Кількість»/«Сума продажу» — завжди іноземна валюта операції (за замовч. долар).
    setQtyCur(defForeign); setHSumCur(defForeign);
    // «Отримує» — завжди гривні (Купівля: клієнт отримує UAH; Продаж: гривнева вартість).
    setRcvCur('UAH'); setHConvCur('UAH'); setRcvCurSeeded(true);
    setClientAmt(''); setHSumAmt(''); setHConvAmt(''); setHConvManual(false);
    setQtyAmt(''); setRcvAmt(''); setChgCur('UAH');
    setRateRaw('');
  };

  // Клієнт приніс: currency. «Сума продажу»/«Кількість» — завжди іноземна, тож
  // синхронізуємо лише коли клієнт приносить валюту (Купівля, крос).
  // Продаж за гривні: поле довідкове — угоду (валюту продажу, курс) не чіпаємо.
  const handleClientCurChange = (cur: string) => {
    setClientCur(cur);
    if (sellNewFx) return;
    if (cur !== 'UAH') { setHSumCur(cur); setQtyCur(cur); }
    setRateManual(false); // refresh rate for new currency
  };

  // Клік на валюту в блоці курсів — обирає іноземну валюту операції:
  //  BUY  → «Клієнт приніс» (валюта, яку клієнт здає);
  //  SELL → «Сума продажу» (валюта, яку каса продає).
  useEffect(() => {
    if (!activeCur || !foreignCurrencies.includes(activeCur)) return;
    if (mode === 'BUY') handleClientCurChange(activeCur);
    else handleQtyCurChange(activeCur);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCur]);

  // Клієнт приніс: amount.
  //  • Купівля/крос (Клієнт приніс = валюта операції) → синхронізує «Кількість» і
  //    перераховує «Отримує».
  //  • Продаж за гривні → незалежне поле лише для розрахунку решти,
  //    нічого не перераховує («Сума продажу» вводиться окремо).
  const handleClientAmtChange = (val: string) => {
    setClientAmt(val);
    if (sellNewFx || clientCur !== qtyCur) return; // Продаж за гривні: тільки готівка для решти
    setHSumAmt(val);
    setHConvManual(false); // reset conv to auto-calc
    setQtyAmt(val);
    const qty = parseFloat(val) || 0;
    const rate = parseFloat(rateRaw) || 0;
    if (qty > 0 && rate > 0 && rcvCur) {
      setRcvAmt(calcRcv(qty, rate));
    } else {
      setRcvAmt('');
    }
  };

  // Кількість: amount → перераховуємо Отримує (зміна суми обміну балансує угоду,
  // Решта = 0). Здача виникає лише коли касир далі вручну заокруглює «Отримує».
  const handleQtyAmtChange = (val: string) => {
    setQtyAmt(val);
    const qty = parseFloat(val) || 0;
    const rate = parseFloat(rateRaw) || 0;
    if (qty > 0 && rate > 0 && rcvCur) {
      setRcvAmt(calcRcv(qty, rate));
    } else {
      setRcvAmt('');
    }
  };

  // Кількість/Сума продажу: currency.
  //  • Купівля — це валюта, яку приніс клієнт, тож синхронізуємо з «Клієнт приніс».
  //  • Продаж — це валюта, яку каса продає (незалежна від UAH-готівки клієнта).
  const handleQtyCurChange = (cur: string) => {
    if (mode === 'BUY') { handleClientCurChange(cur); return; }
    // Зберігаємо введену суму продажу; «Отримує» перерахується під новий курс
    // (через ефект marketRate → rateRaw → recalcRcv).
    setQtyCur(cur); setHSumCur(cur);
    setRateManual(false);
    setRcvAmt('');
  };

  // Курс: ручне редагування
  const handleRateChange = (val: string) => {
    setRateRaw(val);
    setRateManual(true);
    const rate = parseFloat(val) || 0;
    const qty = parseFloat(qtyAmt) || 0;
    if (rate > 0 && qty > 0 && rcvCur) {
      setRcvAmt(calcRcv(qty, rate));
    }
  };

  const handleRateReset = () => {
    setRateManual(false);
    if (marketRate > 0) {
      setRateRaw(fmtRate(marketRate));
      const qty = parseFloat(qtyAmt) || 0;
      if (qty > 0 && rcvCur) setRcvAmt(calcRcv(qty, marketRate));
    }
  };

  // Отримує: currency → reset rate (нова валюта = новий курс)
  const handleRcvCurChange = (cur: string) => {
    setRcvCur(cur);
    // Продаж → крос: «Клієнт приніс» перестає бути довідковим і знову задає валюту угоди
    if (sellNewFx && cur && cur !== 'UAH' && clientCur !== 'UAH') { setHSumCur(clientCur); setQtyCur(clientCur); }
    setRateManual(false); // дозволяємо ринковому курсу оновитись через useEffect
    setRcvAmt('');        // очищаємо — буде перераховано після оновлення rateRaw
  };

  // Після оновлення rateRaw (через marketRate useEffect) → перерахувати rcvAmt
  useEffect(() => {
    if (rateManual) return;
    recalcRcv();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rateRaw]);

  // Отримує: ручне редагування суми (не перераховує нічого)
  const handleRcvAmtChange = (val: string) => {
    setRcvAmt(val);
  };

  // Helper Сума: ручне редагування
  const handleHSumAmtChange = (val: string) => {
    setHSumAmt(val);
    setHConvManual(false); // reset conv to auto-calc
  };

  // Helper Конвертація: currency → перший раз встановлює rcvCur
  const handleHConvCurChange = (cur: string) => {
    setHConvCur(cur);
    setHConvManual(false);
    if (!rcvCurSeeded && cur) {
      setRcvCur(cur);
      setRcvCurSeeded(true);
      setRateManual(false);
    }
  };

  // Helper Конвертація: ручне введення → зворотня конвертація в Сума
  const handleHConvAmtChange = (val: string) => {
    setHConvAmt(val);
    setHConvManual(true);
    const conv = parseFloat(val) || 0;
    if (!conv || !hConvCur || !hSumCur || hConvCur === hSumCur) return;
    // Інверс прямої: sum = conv / factor(from → to)
    const factor = hConvFactor(hSumCur, hConvCur);
    if (factor) setHSumAmt((conv / factor).toFixed(2));
  };

  // Довідково (Продаж): скільки «Клієнт приніс» становить у валюті «Сума продажу»,
  // тобто скільки валюти можна видати на принесене. Завжди за курсом угоди
  // (з ручною правкою касира). Інша валюта клієнта спершу оцінюється у валюті
  // «Отримує» за ринком (купівля її / продаж «Отримує») — як у розрахунку решти.
  const clientConv = (() => {
    const amt = parseFloat(clientAmt) || 0;
    if (!amt || !qtyCur) return null;
    if (clientCur === qtyCur) return amt;
    if (rateNum <= 0) return null;
    if (clientCur === rcvCur) return amt / rateNum;
    const from = getBuyRate(clientCur);
    const to = getSellRate(rcvCur);
    return from && to ? (amt * from) / to / rateNum : null;
  })();

  // ── Submit ────────────────────────────────────────────────────────────────
  const qtyNum = parseFloat(qtyAmt) || 0;
  const isCross = clientCur !== 'UAH' && rcvCur !== 'UAH' && clientCur !== rcvCur;
  const isRateEdited = rateManual && Math.abs(rateNum - marketRate) > 0.005 && marketRate > 0;

  // Суми операції для підсумку: «з» = Сума продажу/Кількість (валюта), «у» = Отримує.
  //  Купівля: USD → UAH;  Продаж: USD → UAH (гривнева вартість);  Крос: F1 → F2.
  const summary = isCross
    ? { fromAmt: qtyNum, fromCur: clientCur, toAmt: rcvAmtNum, toCur: rcvCur }
    : { fromAmt: qtyNum, fromCur: qtyCur, toAmt: rcvAmtNum, toCur: rcvCur };

  // Орієнтовний бонус для підтвердження (точну суму рахує сервер від totalUah):
  // FIXED — відома завжди; PERCENT — лише коли одна зі сторін у гривні.
  const uahSide = summary.fromCur === 'UAH' ? summary.fromAmt : summary.toCur === 'UAH' ? summary.toAmt : 0;
  const bonusEstimate = !customer || !bonusCfg?.enabled ? 0
    : bonusCfg.mode === 'FIXED' ? bonusCfg.value
    : Math.round(uahSide * bonusCfg.value) / 100;

  const handleSubmit = async () => {
    if (!qtyNum || !rcvAmtNum || !rcvCur || !!balanceWarning) return;
    setLoading(true);
    setError('');
    try {
      let currency: string;
      let amount: number;
      let rate = rateNum;
      let payC: string | undefined;
      let payA: number | undefined;

      if (isCross) {
        // Крос: clientCur → rcvCur
        currency = rcvCur; amount = rcvAmtNum;
        payC = clientCur; payA = qtyNum;
      } else {
        // Купівля та Продаж: валюта операції = іноземна «Кількість»/«Сума продажу».
        // Тип (BUY/SELL) визначає напрямок на бекенді; курс = операційний.
        currency = qtyCur; amount = qtyNum;
      }

      const resetForm = () => {
        setShowConfirm(false);
        setClientAmt(''); setHSumAmt(''); setHConvAmt(''); setHConvManual(false);
        setQtyAmt(''); setRcvAmt('');
        // Кастомний курс діє лише на одну операцію → повертаємо до ринкового
        setRateManual(false);
        setError('');
        onCustomerUsed?.();
      };
      const customerFields = customer ? { customerId: customer.id, customerPhone: customer.phone } : {};

      try {
        const { data } = await api.post('/operations', {
          shiftId, currency, amount, rate, payCurrency: payC, payAmount: payA, mode, ...customerFields,
        });
        setLastOp(data);
        resetForm();
        onCreated();
      } catch (e: any) {
        // Мережа впала → операція обміну зберігається в офлайн-чергу і піде на
        // сервер автоматично після відновлення зв'язку (крос — лише онлайн).
        if (isNetworkError(e) && !isCross) {
          await offlineQueue.add({
            clientId: crypto.randomUUID(),
            shiftId, currency, amount, rate, mode, ...customerFields,
            createdAt: new Date().toISOString(),
          });
          resetForm();
          onCreated(); // оновить баланс (черга входить у ledger каси)
        } else if (isNetworkError(e)) {
          setError('Офлайн: крос-обмін недоступний без звʼязку');
        } else {
          setError(e.response?.data?.message || 'Помилка');
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const modeColor = mode === 'BUY';
  const submitColor = modeColor ? 'bg-green-600 hover:bg-green-700' : 'bg-red-600 hover:bg-red-700';
  // Курс завжди "1 (валюта операції) = X (отримує)": qtyCur → rcvCur.
  const rateLabelCur = qtyCur;
  const rateValCur   = rcvCur || 'UAH';
  // Чи показувати «Решту»: крос/Продаж за валюту (rcvCur≠UAH) або Продаж за гривні.
  const showChange = (rcvCur && rcvCur !== 'UAH') || sellNewFx;

  // ── Render ────────────────────────────────────────────────────────────────
  // Попередження балансу: у Продажі за гривні каса видає валюту (qtyCur) → підсвічуємо
  // «Суму продажу»; інакше (Купівля/крос) каса видає «Отримує» (rcvCur).
  const qtyWarn = sellNewFx ? balanceWarning : '';
  const rcvWarn = sellNewFx ? '' : balanceWarning;

  // Швидкі суми — заповнюють вказане поле. Окремий ряд на всю ширину форми:
  // рівні колонки, кнопки ділять ряд порівну (18 сум → 2 ряди по 9, на телефоні
  // 3 по 6). Колонок не більше 10/6 — щоб «5000» влазило на планшеті й телефоні.
  const quickKeys = (current: string, onPick: (v: string) => void) =>
    quickAmounts.length > 0 ? (
      <div
        className="grid gap-1 pt-0.5 grid-cols-[repeat(var(--qk-xs),minmax(0,1fr))] sm:grid-cols-[repeat(var(--qk),minmax(0,1fr))]"
        style={{
          '--qk': Math.min(10, Math.ceil(quickAmounts.length / 2)),
          '--qk-xs': Math.min(6, Math.ceil(quickAmounts.length / 3)),
        } as React.CSSProperties}
      >
        {quickAmounts.map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => onPick(String(v))}
            className={`px-1 py-1 touch:py-1.5 rounded text-base font-semibold border transition ${
              Number(current) === v
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-white text-gray-700 border-gray-300 hover:border-blue-400 hover:text-blue-700'
            }`}
          >
            {v}
          </button>
        ))}
      </div>
    ) : null;

  // ── Поля (фрагменти, переставляються залежно від режиму) ──
  const clientField = (
    <div className="flex-1 min-w-0 sm:min-w-[240px] space-y-1">
      <div className="text-xs font-semibold text-gray-900 uppercase tracking-wider">Клієнт приніс</div>
      <div className="flex gap-1">
        <CurSelect value={clientCur} onChange={handleClientCurChange} currencies={clientCurrencies} className="w-32 text-base" />
        <input
          type="number" min="0" step="1" value={clientAmt}
          onChange={(e) => handleClientAmtChange(e.target.value)}
          className="flex-1 min-w-0 w-full border border-gray-300 rounded px-2 py-1 text-right text-xl font-bold focus:outline-none focus:ring-2 focus:ring-blue-400"
          placeholder="0" autoFocus={mode === 'BUY'}
        />
      </div>
    </div>
  );

  const clientConvField = (
    <div className="sm:w-44 shrink-0 space-y-1">
      <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
        {qtyCur ? `Це в ${qtyCur}` : 'Перерахунок'}
      </div>
      <div className={`flex items-center justify-end rounded px-2 py-1 font-bold text-xl border border-transparent bg-gray-100 ${
        clientConv === null ? 'text-gray-300' : 'text-gray-700'
      }`}>
        {clientConv === null ? '—' : `≈ ${fmtMoney(clientConv)}`}
      </div>
    </div>
  );

  const rateField = (
    <div className="space-y-1 shrink-0">
      <div className="text-xs font-semibold text-gray-900 uppercase tracking-wider">Курс</div>
      <div className="flex items-center gap-1.5">
        {rateLabelCur && (
          <span className="text-sm font-semibold text-gray-600 whitespace-nowrap">1 {rateLabelCur} =</span>
        )}
        <input
          type="number" min="0" step="0.01" value={rateRaw}
          onChange={(e) => handleRateChange(e.target.value)}
          className={`w-24 border rounded px-2 py-1 text-right text-lg font-bold focus:outline-none focus:ring-2 focus:ring-blue-400 transition ${
            isRateEdited ? 'border-amber-400 bg-amber-50 text-amber-800' : 'border-gray-300'
          }`}
          placeholder="0.00"
        />
        {rateValCur && <span className="text-sm text-gray-500">{rateValCur}</span>}
        {isRateEdited && (
          <button onClick={handleRateReset} className="text-xs text-blue-500 hover:underline whitespace-nowrap" title="Скинути до ринкового">↺</button>
        )}
      </div>
    </div>
  );

  const qtyField = (
    <div className="flex-1 min-w-0 sm:min-w-[240px] space-y-1">
      <div className="text-xs font-semibold text-gray-900 uppercase tracking-wide">
        {mode === 'SELL' ? 'Сума продажу' : 'Кількість'}
      </div>
      <div className="flex gap-1">
        <CurSelect value={qtyCur} onChange={handleQtyCurChange} currencies={foreignCurrencies} className={`w-32 text-base ${qtyWarn ? 'border-red-400' : ''}`} />
        <input
          type="number" min="0" step="1" value={qtyAmt}
          onChange={(e) => handleQtyAmtChange(e.target.value)}
          className={`flex-1 min-w-0 w-full border rounded px-2 py-1 text-right text-xl font-bold focus:outline-none focus:ring-2 focus:ring-blue-400 ${qtyWarn ? 'border-red-400 bg-red-50' : 'border-gray-300'}`}
          placeholder="0" autoFocus={mode === 'SELL'}
        />
      </div>
      {qtyWarn && <p className="text-xs text-red-500 leading-tight">{qtyWarn}</p>}
    </div>
  );

  const rcvField = (
    <div className="flex-1 min-w-0 sm:min-w-[240px] space-y-1">
      <div className="text-xs font-semibold text-gray-900 uppercase tracking-wide">Отримує</div>
      <div className="flex gap-1">
        <CurSelect value={rcvCur} onChange={handleRcvCurChange} currencies={allCurrencies} placeholder className={`w-32 text-base ${rcvWarn ? 'border-red-400' : ''}`} />
        <div className={`flex-1 min-w-0 flex border rounded ${rcvWarn ? 'border-red-400 bg-red-50' : 'border-dashed border-gray-300 bg-gray-50'}`}>
          <input
            type="number" min="0" step="1" value={rcvAmt}
            onChange={(e) => handleRcvAmtChange(e.target.value)}
            className="flex-1 min-w-0 w-full px-2 py-1 text-right text-xl font-bold bg-transparent focus:outline-none rounded"
            placeholder="0"
          />
        </div>
      </div>
      {rcvWarn && <p className="text-xs text-red-500 leading-tight">{rcvWarn}</p>}
    </div>
  );

  const changeField = showChange ? (
    <div className="flex-1 min-w-0 sm:min-w-[240px] space-y-1">
      <div className="text-xs font-semibold text-gray-900 uppercase tracking-wide">Решта</div>
      <div className="flex gap-1">
        <CurSelect value={chgCur} onChange={setChgCur} currencies={allCurrencies} className="w-32 text-base" />
        <div className={`flex-1 min-w-0 flex items-center justify-end rounded px-2 py-1 font-bold text-xl border ${
          changeAmt === null ? 'border-gray-200 bg-gray-50 text-gray-300' :
          changeAmt < -0.005 ? 'border-red-300 bg-red-50 text-red-700' :
          'border-green-200 bg-green-50 text-green-700'
        }`}>
          {changeAmt === null ? '—' :
           changeAmt < -0.005 ? `⚠ ${fmtMoney(Math.abs(changeAmt))}` :
           fmtMoney(changeAmt)}
        </div>
      </div>
      {changeAmt !== null && changeAmt < -0.005 && (
        <p className="text-xs text-red-500 leading-tight">клієнт повинен</p>
      )}
    </div>
  ) : (
    <div className="flex-1" />
  );

  const helpersBlock = (
    <div className="bg-gray-50 rounded-xl p-3 space-y-2">
      <div className="text-xs font-semibold text-gray-900 uppercase tracking-wider">Допоміжний розрахунок</div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex-1 flex gap-1">
          <CurSelect value={hSumCur} onChange={(c) => { setHSumCur(c); setHConvManual(false); }} currencies={allCurrencies} className="w-24 text-sm" />
          <input
            type="number" min="0" step="1" value={hSumAmt}
            onChange={(e) => handleHSumAmtChange(e.target.value)}
            className="flex-1 border border-gray-200 rounded px-3 py-1 text-right text-sm font-semibold bg-white focus:outline-none"
            placeholder="Сума"
          />
        </div>
        <button
          type="button"
          onClick={() => {
            const prevSumCur = hSumCur;
            const prevSumAmt = hSumAmt;
            const prevConvCur = hConvCur;
            const prevConvAmt = hConvDisplay;
            setHSumCur(prevConvCur);
            setHSumAmt(prevConvAmt);
            setHConvCur(prevSumCur);
            setHConvAmt(prevSumAmt);
            setHConvManual(!!prevSumAmt);
          }}
          className="text-black font-black text-2xl px-2 hover:text-blue-700 transition leading-none"
          title="Змінити напрямок конвертації"
        >⇄</button>
        <div className="flex-1 flex gap-1">
          <CurSelect value={hConvCur} onChange={handleHConvCurChange} currencies={allCurrencies} placeholder className="w-24 text-sm" />
          <input
            type="number" min="0" step="1"
            value={hConvDisplay}
            onChange={(e) => handleHConvAmtChange(e.target.value)}
            className="flex-1 border border-dashed border-gray-300 rounded px-3 py-1 text-right text-sm font-semibold bg-gray-50 focus:outline-none focus:bg-white"
            placeholder="Конвертація"
          />
        </div>
      </div>
    </div>
  );

  return (
    <div className="bg-white shadow p-3 space-y-2.5">
      <div className="hidden desk:block text-xs font-semibold text-gray-900 uppercase tracking-wider">Нова операція</div>

      {/* Mode tabs */}
      <div className="flex gap-2">
        {(['BUY', 'SELL'] as OpMode[]).map((m) => (
          <button key={m} onClick={() => handleModeChange(m)}
            className={`flex-1 py-1 touch:py-2 rounded text-lg font-bold border transition ${
              mode === m
                ? (m === 'BUY' ? 'bg-green-600 text-white border-green-600' : 'bg-red-600 text-white border-red-600')
                : m === 'BUY' ? 'border-green-200 text-green-700 hover:bg-green-50' : 'border-red-200 text-red-700 hover:bg-red-50'
            }`}>
            {m === 'BUY' ? '🟢 Купівля' : '🔴 Продаж'}
          </button>
        ))}
      </div>

      {mode === 'SELL' ? (
        /* ── ПРОДАЖ ── */
        <>
          {/* Ряд 1: Сума продажу | Отримує */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2 items-stretch sm:items-start">
            {qtyField}
            {rcvField}
          </div>

          {/* Ряд 2: швидкі суми → заповнюють «Сума продажу» */}
          {quickKeys(qtyAmt, handleQtyAmtChange)}

          {/* Ряд 3: Курс | Клієнт приніс | Перерахунок | Решта */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2 items-stretch sm:items-start">
            {rateField}
            {clientField}
            {clientConvField}
            {changeField}
          </div>

          {/* Допоміжний розрахунок — приховано (display:none) */}
          <div className="hidden">{helpersBlock}</div>
        </>
      ) : (
        /* ── КУПІВЛЯ ── */
        <>
          {/* Ряд 1: Клієнт приніс + Курс */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3 items-stretch sm:items-start">
            {clientField}
            {rateField}
          </div>

          {/* Ряд 2: швидкі суми → заповнюють «Клієнт приніс» */}
          {quickKeys(clientAmt, handleClientAmtChange)}

          {/* Допоміжний розрахунок — приховано (display:none) */}
          <div className="hidden">{helpersBlock}</div>

          {/* Ряд 3: Кількість | Отримує | Решта */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2 items-stretch sm:items-start">
            {qtyField}
            {rcvField}
            {changeField}
          </div>
        </>
      )}

      {error && <p className="text-red-500 text-sm">{error}</p>}

      {/* Submit button */}
      <button
        onClick={() => setShowConfirm(true)}
        disabled={!qtyNum || !rcvAmtNum || !rcvCur || !!balanceWarning}
        className={`w-full font-bold py-1 touch:py-3 rounded disabled:opacity-50 transition text-base text-white ${submitColor}`}>
        {qtyNum && rcvAmtNum && rcvCur
          ? `${mode === 'BUY' ? 'Купівля' : 'Продаж'}: ${fmtNum(summary.fromAmt)} ${summary.fromCur} → ${fmtNum(summary.toAmt)} ${summary.toCur}`
          : mode === 'BUY' ? 'Провести купівлю' : 'Провести продаж'
        }
      </button>

      {/* Confirm modal */}
      {showConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setShowConfirm(false)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-sm mx-4 p-6 space-y-4" onClick={(e) => e.stopPropagation()}>

            <div className="text-center">
              <div className="text-xs font-semibold text-gray-900 uppercase tracking-wider mb-1">Підтвердження операції</div>
              <div className={`text-xl font-bold ${mode === 'BUY' ? 'text-green-700' : 'text-red-600'}`}>
                {mode === 'BUY' ? '🟢 Купівля' : '🔴 Продаж'}
              </div>
            </div>

            <div className="bg-gray-50 rounded-xl p-4 text-center space-y-1">
              <div className="text-2xl font-bold text-gray-800">
                {fmtNum(summary.fromAmt)} <span className="text-gray-500 text-lg">{summary.fromCur}</span>
              </div>
              <div className="text-gray-400 text-lg">↓</div>
              <div className="text-2xl font-bold text-gray-800">
                {fmtNum(summary.toAmt)} <span className="text-gray-500 text-lg">{summary.toCur}</span>
              </div>
            </div>

            <div className="space-y-2 text-sm">
              {rateRaw && rateLabelCur && (
                <div className="flex justify-between">
                  <span className="text-gray-500">Курс</span>
                  <span className="font-semibold text-gray-800">
                    1 {rateLabelCur} = {rateNum.toFixed(2)} {rateValCur}
                    {isRateEdited && <span className="text-amber-600 ml-1 text-xs">✱ інд.</span>}
                  </span>
                </div>
              )}
              {bonusCfg?.enabled && onCustomerChange && (
                <div className="space-y-1">
                  <CustomerPicker value={customer} onChange={onCustomerChange} label="Клієнт" />
                  {customer && bonusEstimate > 0 && (
                    <div className="text-right text-xs text-blue-700 font-semibold">+{fmtMoney(bonusEstimate)} ₴ бонус клієнту</div>
                  )}
                </div>
              )}
              {changeAmt !== null && showChange && (
                <div className="flex justify-between">
                  <span className="text-gray-500">Решта клієнту</span>
                  <span className={`font-semibold ${changeAmt < 0 ? 'text-red-600' : 'text-green-700'}`}>
                    {changeAmt < 0 ? '⚠ ' : ''}{fmtNum(Math.abs(changeAmt))} {chgCur}
                  </span>
                </div>
              )}
            </div>

            {error && <p className="text-red-500 text-sm text-center">{error}</p>}

            <div className="flex gap-2 pt-1">
              <button onClick={() => setShowConfirm(false)}
                className="flex-1 py-1 touch:py-3 rounded border border-gray-300 text-gray-700 font-medium text-sm hover:bg-gray-50 transition">
                Скасувати
              </button>
              <button onClick={handleSubmit} disabled={loading}
                className={`flex-1 py-1 touch:py-3 rounded text-white font-semibold text-sm disabled:opacity-50 transition ${submitColor}`}>
                {loading ? 'Збереження...' : 'Підтвердити'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Last op confirmation */}
      {lastOp && (
        <div className="border border-green-200 bg-green-50 rounded p-3 text-sm">
          <div className="flex justify-between items-center">
            <div>
              <div className="font-semibold text-green-700">
                ✓ Операція #{lastOp.number}
                {Number(lastOp.bonusAmount) > 0 && <span className="text-blue-700 font-normal"> · бонус +{fmtMoney(lastOp.bonusAmount)} ₴</span>}
              </div>
              <div className="text-gray-600 text-xs mt-0.5">
                {lastOp.payCurrency
                  ? `${fmtMoney(lastOp.payAmount ?? 0)} ${lastOp.payCurrency} → ${fmtMoney(lastOp.amount)} ${lastOp.currency}`
                  : lastOp.type === 'BUY'
                    ? `${fmtMoney(lastOp.amount)} ${lastOp.currency} → ${fmtMoney(lastOp.totalUah)} UAH`
                    : `${fmtMoney(lastOp.totalUah)} UAH → ${fmtMoney(lastOp.amount)} ${lastOp.currency}`
                }
              </div>
            </div>
            <button onClick={() => printReceipt(lastOp, receipt)} className="text-blue-600 hover:underline text-xs">🖨 Друк</button>
          </div>
        </div>
      )}
    </div>
  );
}
