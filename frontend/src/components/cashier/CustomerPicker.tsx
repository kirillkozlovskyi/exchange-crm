import { useEffect, useState } from 'react';
import api from '../../api/axios';
import { fmtMoney } from '../../lib/format';
import BonusPayoutBox from './BonusPayout';

// Клієнт бонусної програми (баланс рахує сервер: нараховано − видано).
export interface Customer {
  id: number;
  phone: string;
  name: string | null;
  balance: number;
  initialOps?: number;
  accrued?: number;
  paidOut?: number;
  // Операцій («наліпок») від останньої видачі; до першої — з паперовою карткою.
  opsSincePayout?: number;
}

// Вимикає автозаповнення браузера: касир вводить дані КЛІЄНТА, а Chrome за
// словом «телефон» пропонує свої збережені адреси й перекриває підказки.
// autocomplete="off" Chrome для адрес ігнорує — тому невідомий токен.
const NO_AUTOFILL = { autoComplete: 'crm-off', autoCorrect: 'off', spellCheck: false, 'data-lpignore': 'true', 'data-form-type': 'other' } as const;

// value — ₴ за кожні 100 одиниць валюти операції.
export interface BonusConfig { enabled: boolean; value: number; minOps?: number }

// Правило бонусів потрібне кільком екземплярам пікера (поріг наліпок) —
// один запит на сторінку замість запиту на кожен екземпляр.
let bonusCfgPromise: Promise<BonusConfig | null> | null = null;
/** Адмін змінив правило — наступне монтування пікера візьме свіже. */
export function resetBonusConfigCache() { bonusCfgPromise = null; }

// Видача кешбеку (з картки, з редагування операції, з «Інкасації») змінює
// баланс клієнта, а він уже може бути вибраний у шапці чи висіти в підказках.
// Після видачі тягнемо свіжого клієнта з сервера і розсилаємо всім пікерам.
const CUSTOMER_UPDATED = 'crm:customer-updated';
export async function refreshCustomerEverywhere(id: number): Promise<Customer | null> {
  try {
    const { data } = await api.get(`/customers/${id}`);
    window.dispatchEvent(new CustomEvent<Customer>(CUSTOMER_UPDATED, { detail: data }));
    return data;
  } catch {
    return null;
  }
}
export function useBonusConfig(): BonusConfig | null {
  const [cfg, setCfg] = useState<BonusConfig | null>(null);
  useEffect(() => {
    bonusCfgPromise ??= api.get('/settings/bonus').then(({ data }) => data).catch(() => { bonusCfgPromise = null; return null; });
    bonusCfgPromise.then(setCfg);
  }, []);
  return cfg;
}

/** «7/10» — прогрес наліпок до видачі; null, якщо порогу немає. */
export function stickerProgress(c: Customer, cfg: BonusConfig | null): { have: number; need: number; left: number } | null {
  const need = cfg?.minOps ?? 0;
  if (!need) return null;
  const have = c.opsSincePayout ?? 0;
  return { have, need, left: Math.max(0, need - have) };
}

// Маска поля телефону: зберігаємо лише 9 цифр після +380, показуємо
// «+380 (67) 123-45-67». Будь-який вставлений формат (067…, +38067…, 80…)
// зводиться до тих самих 9 цифр.
export function phoneLocalDigits(raw: string): string {
  const d = raw.replace(/\D/g, '');
  const local = d.startsWith('380') ? d.slice(3) : d.startsWith('80') ? d.slice(2) : d.startsWith('0') ? d.slice(1) : d;
  return local.slice(0, 9);
}
export function maskPhone(local: string): string {
  if (!local) return '';
  const p = [local.slice(0, 2), local.slice(2, 5), local.slice(5, 7), local.slice(7, 9)];
  let out = `+380 (${p[0]}`;
  if (local.length >= 2) out += ')';
  if (p[1]) out += ` ${p[1]}`;
  if (p[2]) out += `-${p[2]}`;
  if (p[3]) out += `-${p[3]}`;
  return out;
}

// 380671234567 → +380 67 123 45 67
export const fmtPhone = (p: string) =>
  /^380\d{9}$/.test(p) ? `+380 ${p.slice(3, 5)} ${p.slice(5, 8)} ${p.slice(8, 10)} ${p.slice(10)}` : p;

/**
 * Вибір клієнта: пошук за імʼям або телефоном + «Додати клієнта» прямо з каси.
 * Спільний для форми операції (нарахування) і видачі бонусу «Кешбек».
 */
export default function CustomerPicker(props: {
  value: Customer | null;
  onChange: (c: Customer | null) => void;
  label?: string;
  // header — у синій шапці каси (світлий текст, компактно).
  variant?: 'form' | 'header';
  // Задано — клік по вибраному клієнту відкриває його картку з видачею
  // кешбеку з каси цієї зміни (менше кліків для касира).
  payoutShiftId?: number;
  onPaidOut?: () => void;
}) {
  return <PickerBody {...props} />;
}

function PickerBody({
  value, onChange, label = 'Клієнт (бонус)', variant = 'form', payoutShiftId, onPaidOut,
}: {
  value: Customer | null;
  onChange: (c: Customer | null) => void;
  label?: string;
  // header — у синій шапці каси (світлий текст, компактно).
  variant?: 'form' | 'header';
  // Задано — клік по вибраному клієнту відкриває його картку з видачею
  // кешбеку з каси цієї зміни (менше кліків для касира).
  payoutShiftId?: number;
  onPaidOut?: () => void;
}) {
  const inHeader = variant === 'header';
  const [cardOpen, setCardOpen] = useState(false);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Customer[]>([]);
  // Підсвічений рядок підказок для вибору стрілками (-1 — нічого).
  const [active, setActive] = useState(-1);
  // Свіжий баланс після видачі кешбеку — у вибраного клієнта і в підказках.
  useEffect(() => {
    const on = (e: Event) => {
      const fresh = (e as CustomEvent<Customer>).detail;
      if (value?.id === fresh.id) onChange(fresh);
      setFound((list) => list.map((c) => (c.id === fresh.id ? fresh : c)));
    };
    window.addEventListener(CUSTOMER_UPDATED, on);
    return () => window.removeEventListener(CUSTOMER_UPDATED, on);
  }, [value?.id, onChange]);
  useEffect(() => { setActive(found.length ? 0 : -1); }, [found]);
  const [adding, setAdding] = useState(false);
  const cfg = useBonusConfig();
  // Запит пошуку ще в дорозі — Enter не має сприйняти порожній список як «не знайдено».
  const [searching, setSearching] = useState(false);

  // Пошук із затримкою — не смикаємо сервер на кожну літеру.
  useEffect(() => {
    if (value || q.trim().length < 2) { setFound([]); setSearching(false); return; }
    setSearching(true);
    let alive = true;
    const t = setTimeout(() => {
      api.get('/customers/search', { params: { q: q.trim() } })
        .then(({ data }) => { if (alive) setFound(data); })
        .catch(() => { if (alive) setFound([]); })
        .finally(() => { if (alive) setSearching(false); });
    }, 300);
    return () => { alive = false; clearTimeout(t); };
  }, [q, value]);

  const pick = (c: Customer) => {
    onChange(c);
    setQ(''); setFound([]); setAdding(false);
  };

  // ↓/↑ — рух по підказках, Enter — вибрати (без збігів — «Додати клієнта»),
  // Esc — очистити пошук. preventDefault на Enter: інакше він сабмітить форму.
  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (q.trim().length < 2) return;
    if (e.key === 'ArrowDown' && found.length) {
      e.preventDefault(); setActive((i) => (i + 1) % found.length);
    } else if (e.key === 'ArrowUp' && found.length) {
      e.preventDefault(); setActive((i) => (i <= 0 ? found.length - 1 : i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (searching) return;
      if (found[active]) pick(found[active]); else if (!found.length) startAdd();
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); setQ('');
    }
  };

  const startAdd = () => setAdding(true);
  // Що касир уже ввів у пошук — підставляємо в потрібне поле.
  const qIsPhone = q.replace(/\D/g, '').length >= 7;
  const addModal = adding && (
    <CustomerAddModal initialName={qIsPhone ? '' : q.trim()} initialPhone={qIsPhone ? phoneLocalDigits(q) : ''}
      onClose={() => setAdding(false)} onAdded={pick} onExisting={pick} />
  );

  const addButton = (
    <button type="button" onClick={startAdd}
      title="Додати клієнта"
      className={`shrink-0 px-2 rounded border cursor-pointer whitespace-nowrap ${inHeader ? 'py-1.5 touch:min-h-[42px] lg:touch:min-h-[35px] border-white/60 text-white hover:bg-blue-600 lg:text-[13px] 2xl:text-sm' : 'py-1 border-blue-300 text-blue-700 hover:bg-blue-50'}`}>
      {/* У шапці планшета — коротко, повний текст лише на широкому екрані. */}
      {inHeader ? <>Додати<span className="hidden 2xl:inline"> клієнта</span></> : '+ Додати клієнта'}
    </button>
  );

  // Клієнта вибрано: компактна картка в один рядок + «Додати клієнта» поруч,
  // щоб наступного нового клієнта можна було завести, не знімаючи вибору.
  if (value) {
    const card = cardOpen && payoutShiftId && (
      <CustomerCard customer={value} shiftId={payoutShiftId} onClose={() => setCardOpen(false)}
        onFresh={onChange} onPaid={(c) => { onChange(c); onPaidOut?.(); }} />
    );
    return (
      <div className={`flex items-center gap-1.5 text-sm ${inHeader ? 'flex-1 min-w-[18rem] hdr:min-w-[12rem] hdr:max-w-[26rem] wide:max-w-[32rem]' : ''}`}>
        <div className={`flex-1 min-w-0 flex items-center justify-between gap-2 border rounded px-2 ${inHeader ? 'py-1.5 touch:min-h-[42px] lg:touch:min-h-[35px] border-white/40 bg-white text-gray-800' : 'py-1 border-blue-200 bg-blue-50'}`}>
          <button type="button" disabled={!payoutShiftId} onClick={() => setCardOpen(true)}
            className={`min-w-0 truncate text-left ${payoutShiftId ? 'cursor-pointer hover:underline' : 'cursor-default'}`}
            title={payoutShiftId ? 'Відкрити картку клієнта / видати кешбек' : `${value.name || 'Без імені'} · ${fmtPhone(value.phone)} · баланс ${fmtMoney(value.balance)} ₴`}>
            <span className="font-semibold text-gray-800">{value.name || 'Без імені'}</span>
            <span className="text-gray-500"> · {fmtPhone(value.phone)}</span>
            <span className="text-blue-700 font-semibold"> · {fmtMoney(value.balance)} ₴</span>
            {(() => { const p = stickerProgress(value, cfg); return p && (
              <span className={`font-semibold ${p.left ? 'text-gray-500' : 'text-green-600'}`}> · {p.have}/{p.need}</span>
            ); })()}
          </button>
          <button type="button" onClick={() => onChange(null)} title="Прибрати клієнта"
            className="text-gray-400 hover:text-red-600 text-xs shrink-0">✕</button>
        </div>
        {addButton}
        {addModal}
        {card}
      </div>
    );
  }

  return (
    <div className={`relative text-sm ${inHeader ? 'flex-1 min-w-[18rem] hdr:min-w-[12rem] hdr:max-w-[26rem] wide:max-w-[32rem]' : ''}`}>
      <div className="flex gap-1.5">
        <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onSearchKey} {...NO_AUTOFILL} name="crm-customer-q"
          placeholder={inHeader ? 'Клієнт: телефон або імʼя' : `${label}: імʼя або телефон`}
          className={`flex-1 w-0 min-w-0 border border-gray-300 rounded px-2 ${inHeader ? "py-1.5 touch:min-h-[42px] lg:touch:min-h-[35px]" : 'py-1'} text-gray-800 bg-white focus:outline-none focus:ring-2 focus:ring-blue-400`} />
        {addButton}
      </div>
      {addModal}
      {q.trim().length >= 2 && (
        <div className="absolute z-50 left-0 right-0 mt-1 text-gray-800 bg-white border border-gray-200 rounded shadow-lg max-h-60 overflow-auto">
          {searching && found.length === 0 ? (
            <div className="px-2 py-1.5 text-gray-400 text-xs">Пошук…</div>
          ) : found.length === 0 ? (
            <div className="px-2 py-1.5 text-gray-500 text-xs">Не знайдено — натисніть «+ Додати клієнта»</div>
          ) : found.map((c, i) => (
            <button key={c.id} type="button" onClick={() => pick(c)} onMouseEnter={() => setActive(i)}
              ref={(el) => { if (i === active) el?.scrollIntoView({ block: 'nearest' }); }}
              className={`w-full text-left px-2 py-1.5 flex items-baseline gap-2 ${i === active ? 'bg-blue-100' : 'hover:bg-blue-50'}`}>
              {/* Переноситься лише імʼя; телефон і баланс — завжди в один рядок. */}
              <span className="flex-1 min-w-0 font-medium break-words">{c.name || 'Без імені'}</span>
              <span className="shrink-0 whitespace-nowrap text-gray-500">{fmtPhone(c.phone)}</span>
              <span className="shrink-0 whitespace-nowrap text-blue-700">{fmtMoney(c.balance)} ₴</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Новий клієнт — у спливаючому вікні (у шапці каси для форми немає місця).
 * Спільне для каси й адмінки. onExisting — що робити, коли номер уже є в базі
 * (каса просто вибирає наявного клієнта); не задано — показуємо помилку сервера.
 */
export function CustomerAddModal({ initialName = '', initialPhone = '', onClose, onAdded, onExisting }: {
  initialName?: string; initialPhone?: string; // телефон — 9 цифр після +380
  onClose: () => void;
  onAdded: (c: Customer) => void;
  onExisting?: (c: Customer) => void;
}) {
  const [name, setName] = useState(initialName);
  const [phone, setPhone] = useState(initialPhone);
  // Наліпки з паперової картки (переносяться при додаванні клієнта).
  const [initialOps, setInitialOps] = useState('');
  const cfg = useBonusConfig();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  // Backspace по символу маски («)», «-», пробіл) цифр не змінює — тоді
  // прибираємо останню цифру, інакше курсор «застрягає» на розділювачі.
  const onPhoneInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    let next = phoneLocalDigits(v);
    if (next === phone && v.length < maskPhone(phone).length) next = phone.slice(0, -1);
    setPhone(next);
  };

  const save = async () => {
    setSaving(true); setError('');
    try {
      const { data } = await api.post('/customers', { name, phone: '380' + phone, initialOps: parseInt(initialOps) || 0 });
      onAdded(data);
    } catch (e: any) {
      const existing = e.response?.data?.customer;
      if (e.response?.status === 409 && existing && onExisting) onExisting(existing);
      else setError(e.response?.data?.message || 'Не вдалося додати клієнта');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={() => onClose()}>
      <div className="bg-white text-gray-800 rounded-xl shadow-xl w-full max-w-sm p-5 space-y-3 text-sm" onClick={(e) => e.stopPropagation()}>
        <div className="font-semibold text-base">Новий клієнт</div>
        <div className="flex flex-col gap-2">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Імʼя" autoFocus {...NO_AUTOFILL} name="crm-customer-name"
            className="border border-gray-300 rounded px-2 py-2 focus:outline-none focus:ring-2 focus:ring-blue-400" />
          <input value={maskPhone(phone)} onChange={onPhoneInput} placeholder="+380 (__) ___-__-__" inputMode="tel" {...NO_AUTOFILL} name="crm-customer-phone"
            className="border border-gray-300 rounded px-2 py-2 focus:outline-none focus:ring-2 focus:ring-blue-400" />
          <label className="flex items-center justify-between gap-2 text-gray-600">
            <span>Попередні нарахування <span className="text-gray-400">(кількість)</span></span>
            <input type="number" min="0" step="1" value={initialOps} onChange={(e) => setInitialOps(e.target.value.replace(/\D/g, ''))}
              placeholder="0" inputMode="numeric" {...NO_AUTOFILL} name="crm-customer-stickers"
              className="w-20 border border-gray-300 rounded px-2 py-2 text-right focus:outline-none focus:ring-2 focus:ring-blue-400" />
          </label>
          {(parseInt(initialOps) || 0) > 0 && cfg?.enabled && (
            <p className="text-xs text-gray-500">
              {`На баланс одразу: ${parseInt(initialOps)} × ${fmtMoney(cfg.value)} ₴ = ${fmtMoney(parseInt(initialOps) * cfg.value)} ₴`}
            </p>
          )}
        </div>
        {error && <p className="text-red-500 text-xs">{error}</p>}
        <div className="flex gap-2">
          <button type="button" onClick={() => onClose()}
            className="flex-1 py-2 rounded border border-gray-300 text-gray-700 hover:bg-gray-50">Скасувати</button>
          <button type="button" onClick={save} disabled={saving || phone.length !== 9}
            className="flex-1 py-2 rounded bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-50">
            {saving ? 'Збереження…' : 'Додати'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Картка клієнта: дані + видача кешбеку (з шапки каси — у два кліки). */
function CustomerCard({ customer, shiftId, onClose, onFresh, onPaid }: {
  customer: Customer; shiftId: number; onClose: () => void;
  onFresh: (c: Customer) => void; // свіжий баланс — оновити картку в шапці
  onPaid: (c: Customer) => void;  // видано — оновити ще й касу/операції
}) {
  // Свіжі дані (нараховано / видано / баланс) — баланс у шапці міг застаріти.
  const [c, setC] = useState<Customer>(customer);
  const [editing, setEditing] = useState(false);
  const cfg = useBonusConfig();
  useEffect(() => {
    api.get(`/customers/${customer.id}`).then(({ data }) => { setC(data); onFresh(data); }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer.id]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="bg-white text-gray-800 rounded-xl shadow-xl w-full max-w-sm p-5 space-y-4 text-sm" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Клієнт</div>
            {editing ? (
              <div className="mt-1">
                <CustomerEditForm customer={c} onCancel={() => setEditing(false)}
                  onSaved={(u) => { const next = { ...c, ...u }; setC(next); onFresh(next); setEditing(false); }} />
              </div>
            ) : (
              <>
                <div className="text-lg font-bold break-words">
                  {c.name || 'Без імені'}
                  <button type="button" onClick={() => setEditing(true)} title="Редагувати імʼя і телефон"
                    className="ml-1.5 text-sm font-normal text-gray-400 hover:text-blue-600">✎</button>
                </div>
                <div className="text-gray-500 whitespace-nowrap">{fmtPhone(c.phone)}</div>
              </>
            )}
          </div>
          <button type="button" onClick={onClose} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">×</button>
        </div>
        {(() => { const p = stickerProgress(c, cfg); return p && (
          <div className={`rounded-lg px-3 py-2 text-center ${p.left ? 'bg-amber-50 text-amber-800' : 'bg-green-50 text-green-800'}`}>
            <div className="text-[11px] uppercase tracking-wide opacity-70">Операцій з останньої видачі</div>
            <div className="text-xl font-bold">{p.have} / {p.need}</div>
            <div className="text-xs">{p.left ? `ще ${p.left} — тоді можна видати кешбек` : 'можна видавати кешбек'}</div>
          </div>
        ); })()}
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="bg-gray-50 rounded-lg py-2"><div className="text-[11px] text-gray-500">Нараховано</div><div className="font-semibold">{fmtMoney(c.accrued ?? 0)} ₴</div></div>
          <div className="bg-gray-50 rounded-lg py-2"><div className="text-[11px] text-gray-500">Видано</div><div className="font-semibold">{fmtMoney(c.paidOut ?? 0)} ₴</div></div>
          <div className="bg-blue-50 rounded-lg py-2"><div className="text-[11px] text-gray-500">Баланс</div><div className="font-bold text-blue-700">{fmtMoney(c.balance)} ₴</div></div>
        </div>
        {!(c.paidOut ?? 0) && <PriorOpsBox customer={c} cfg={cfg} onAdded={(u) => { setC(u); onFresh(u); }} />}
        {c.balance > 0 || c.paidOut ? (
          <BonusPayoutBox customer={c} shiftId={shiftId} note="Кешбек клієнту"
            onPaid={(u) => { setC(u); onPaid(u); }} />
        ) : null}
        {!(c.balance > 0) && <p className="text-center text-gray-500">Бонусів до видачі немає</p>}
      </div>
    </div>
  );
}

/**
 * Попередні нарахування (до системи). Зараховуються в перший
 * цикл (лише до першої видачі) і дають бонус за поточною ставкою.
 */
function PriorOpsBox({ customer, cfg, onAdded }: {
  customer: Customer; cfg: BonusConfig | null; onAdded: (c: Customer) => void;
}) {
  const [n, setN] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const num = parseInt(n) || 0;
  const add = async () => {
    if (!(num > 0)) return;
    if (!window.confirm(`Додати попередні нарахування (${num}) клієнту ${customer.name || customer.phone}?`)) return;
    setBusy(true); setError('');
    try {
      const { data } = await api.patch(`/customers/${customer.id}/prior-ops`, { count: num });
      setN(''); onAdded(data);
    } catch (e: any) {
      setError(e.response?.data?.message || 'Не вдалося додати');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="border border-gray-200 rounded-lg p-3 space-y-2">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-gray-700">Попередні нарахування</span>
        <span className="text-xs text-gray-500">враховано: {customer.initialOps ?? 0}</span>
      </div>
      <div className="flex gap-2">
        <input type="number" min="1" step="1" value={n} onChange={(e) => setN(e.target.value.replace(/\D/g, ''))}
          placeholder="скільки" inputMode="numeric" {...NO_AUTOFILL} name="crm-customer-prior"
          className="w-24 border border-gray-300 rounded-lg px-2 py-2 text-right focus:outline-none focus:ring-2 focus:ring-blue-400" />
        <button type="button" onClick={add} disabled={busy || !(num > 0)}
          className="flex-1 py-2 rounded-lg border border-blue-300 text-blue-700 font-semibold hover:bg-blue-50 disabled:opacity-50">
          {busy ? 'Збереження…' : 'Додати'}
        </button>
      </div>
      {num > 0 && cfg?.enabled && (
        <p className="text-xs text-gray-500">
          {`На баланс: ${num} × ${fmtMoney(cfg.value)} ₴ = ${fmtMoney(num * cfg.value)} ₴`}
        </p>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
      <p className="text-[11px] text-gray-400">Кожне нарахування — ставка бонусу і +1 до лічильника видачі. Можна додати лише до першої видачі кешбеку.</p>
    </div>
  );
}

/**
 * Редагування імені й телефону клієнта (картка клієнта в касі й адмінка).
 * Телефон — з тією ж маскою, що й при додаванні; дубль номера → помилка сервера.
 */
export function CustomerEditForm({ customer, onSaved, onCancel }: {
  customer: Customer; onSaved: (c: Customer) => void; onCancel: () => void;
}) {
  const [name, setName] = useState(customer.name ?? '');
  const [phone, setPhone] = useState(phoneLocalDigits(customer.phone));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const onPhoneInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    let next = phoneLocalDigits(v);
    if (next === phone && v.length < maskPhone(phone).length) next = phone.slice(0, -1);
    setPhone(next);
  };
  const save = async () => {
    setSaving(true); setError('');
    try {
      const { data } = await api.patch(`/customers/${customer.id}`, { name, phone: '380' + phone });
      onSaved(data);
    } catch (e: any) {
      setError(e.response?.data?.message || 'Не вдалося зберегти');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-2 text-sm">
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Імʼя" autoFocus {...NO_AUTOFILL} name="crm-customer-edit-name"
        className="w-full border border-gray-300 rounded px-2 py-2 text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-400" />
      <input value={maskPhone(phone)} onChange={onPhoneInput} placeholder="+380 (__) ___-__-__" inputMode="tel" {...NO_AUTOFILL} name="crm-customer-edit-phone"
        className="w-full border border-gray-300 rounded px-2 py-2 text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-400" />
      {error && <p className="text-red-500 text-xs">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={onCancel}
          className="flex-1 py-2 rounded border border-gray-300 text-gray-700 hover:bg-gray-50">Скасувати</button>
        <button type="button" onClick={save} disabled={saving || phone.length !== 9}
          className="flex-1 py-2 rounded bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-50">
          {saving ? 'Збереження…' : 'Зберегти'}
        </button>
      </div>
    </div>
  );
}
