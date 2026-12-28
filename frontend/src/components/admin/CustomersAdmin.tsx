import { Fragment, useEffect, useState } from 'react';
import api from '../../api/axios';
import { fmtMoney } from '../../lib/format';
import { fmtPhone, resetBonusConfigCache, CustomerEditForm } from '../cashier/CustomerPicker';

interface BonusConfig { enabled: boolean; mode: 'FIXED' | 'PERCENT'; value: number; minOps: number }
interface Row {
  id: number; phone: string; name: string | null; createdAt: string;
  accrued: number; paidOut: number; balance: number; operationsCount: number;
  opsSincePayout: number; initialOps: number; telegramLinked: boolean;
}

// Правило нарахування: фіксовані ₴ за операцію або % від ₴-обороту.
// Увімкнення (і зміна правила ввімкненої програми) — лише через вікно з
// умовами: адмін бачить, що саме і скільки нараховуватиметься, і підтверджує.
function BonusSettings() {
  const [saved, setSaved] = useState<BonusConfig>({ enabled: false, mode: 'FIXED', value: 0, minOps: 0 });
  const [draft, setDraft] = useState<BonusConfig>(saved);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    api.get('/settings/bonus').then(({ data }) => { setSaved(data); setDraft(data); }).catch(() => {});
  }, []);

  const put = async (cfg: BonusConfig, okMsg: string) => {
    setBusy(true); setMsg(''); setError('');
    try {
      const { data } = await api.put('/settings/bonus', cfg);
      setSaved(data); setDraft(data); setConfirm(false); setMsg(okMsg);
      resetBonusConfigCache();
    } catch (e: any) {
      setError(e.response?.data?.message || 'Не вдалося зберегти');
    } finally {
      setBusy(false);
    }
  };

  const changed = draft.mode !== saved.mode || draft.value !== saved.value || draft.minOps !== saved.minOps;
  const unit = draft.mode === 'PERCENT' ? '%' : '₴';
  const example = (uah: number) =>
    fmtMoney(draft.mode === 'PERCENT' ? Math.round(uah * draft.value) / 100 : draft.value);
  const openConfirm = () => {
    setError('');
    if (!(draft.value > 0)) { setError('Вкажіть розмір бонусу більше 0'); return; }
    setConfirm(true);
  };

  return (
    <div className="bg-white rounded-xl shadow p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-lg">Правило нарахування</h3>
        <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${saved.enabled ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
          {saved.enabled
            ? `Увімкнена · ${saved.mode === 'PERCENT' ? `${saved.value}% від суми` : `${fmtMoney(saved.value)} ₴ за операцію`}${saved.minOps ? ` · видача після ${saved.minOps} оп.` : ''}`
            : 'Вимкнена'}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <select value={draft.mode} onChange={(e) => setDraft({ ...draft, mode: e.target.value as BonusConfig['mode'] })}
          className="border border-gray-300 rounded px-2 py-1">
          <option value="FIXED">Фіксовано ₴ за операцію</option>
          {/* Режим «% від суми» тимчасово прихований (рішення власника 2026-12-28):
              не вирішено, як перераховувати бонус при редагуванні суми. Показуємо
              лише якщо він уже збережений — щоб можна було перейти на фіксований. */}
          {saved.mode === 'PERCENT' && <option value="PERCENT">% від суми операції (₴)</option>}
        </select>
        <input type="number" min="0" step={draft.mode === 'PERCENT' ? '0.01' : '1'} value={draft.value}
          onChange={(e) => setDraft({ ...draft, value: Number(e.target.value) })}
          className="w-28 border border-gray-300 rounded px-2 py-1 text-right" />
        <span className="text-gray-500">{unit}</span>
        <span className="text-gray-500 ml-2">видача після</span>
        <input type="number" min="0" step="1" value={draft.minOps}
          onChange={(e) => setDraft({ ...draft, minOps: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
          className="w-20 border border-gray-300 rounded px-2 py-1 text-right" />
        <span className="text-gray-500">операцій</span>
        {!saved.enabled ? (
          <button onClick={openConfirm} className="px-3 py-1 rounded bg-green-600 text-white font-semibold hover:bg-green-700">
            Увімкнути програму…
          </button>
        ) : (
          <>
            <button onClick={openConfirm} disabled={!changed}
              className="px-3 py-1 rounded bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-40">
              Змінити умови…
            </button>
            <button onClick={() => put({ ...saved, enabled: false }, 'Програму вимкнено')} disabled={busy}
              className="px-3 py-1 rounded border border-red-300 text-red-600 hover:bg-red-50 disabled:opacity-50">
              Вимкнути
            </button>
          </>
        )}
        {msg && <span className="text-green-600">✓ {msg}</span>}
        {error && !confirm && <span className="text-red-500">{error}</span>}
      </div>
      <p className="text-xs text-gray-500">
        Вимкнення не стирає баланси: нараховане лишається, касир і далі може видати його через «Кешбек».
      </p>

      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setConfirm(false)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-lg p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="text-center">
              <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">Перевірте умови</div>
              <div className="text-xl font-bold text-gray-800">
                {saved.enabled ? 'Зміна умов бонусної програми' : 'Увімкнення бонусної програми'}
              </div>
            </div>

            <div className="bg-blue-50 rounded-xl p-4 text-center">
              <div className="text-sm text-gray-500">Нарахування клієнту</div>
              <div className="text-2xl font-bold text-blue-700">
                {draft.mode === 'PERCENT' ? `${draft.value}% від суми операції` : `${fmtMoney(draft.value)} ₴ за кожну операцію`}
              </div>
              <div className="text-sm text-gray-700 mt-1">
                {draft.minOps ? `Забрати кешбек — після ${draft.minOps} операцій` : 'Забрати кешбек — будь-коли'}
              </div>
              {saved.enabled && changed && (
                <div className="text-xs text-gray-500 mt-1">
                  було: {saved.mode === 'PERCENT' ? `${saved.value}% від суми` : `${fmtMoney(saved.value)} ₴ за операцію`}
                  {saved.minOps ? `, видача після ${saved.minOps} оп.` : ', без порогу'}
                </div>
              )}
            </div>

            <table className="w-full text-sm">
              <thead>
                <tr className="text-gray-500 text-xs text-left"><th className="pb-1">Приклад: операція на</th><th className="pb-1 text-right">Бонус клієнту</th></tr>
              </thead>
              <tbody>
                {[1_000, 10_000, 100_000].map((u) => (
                  <tr key={u} className="border-t border-gray-100">
                    <td className="py-1">{fmtMoney(u)} ₴</td>
                    <td className="py-1 text-right font-semibold">{example(u)} ₴</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <ul className="text-sm text-gray-700 space-y-1.5 list-disc pl-5">
              <li>Бонус нараховується лише за операцію, у якій касир вибрав клієнта (пошук у шапці каси).</li>
              {draft.minOps > 0 && (
                <li>Видати кешбек можна, коли від останньої видачі зібрано {draft.minOps} операцій; після видачі лічильник починається з нуля. Попередні операції клієнта (до системи; вказує касир) зараховуються в перший цикл{draft.mode === 'FIXED' ? ` і дають ${fmtMoney(draft.value)} ₴ за кожну` : ' (у режимі % — без гривень)'}.</li>
              )}
              <li>Сума фіксується в момент операції: нові умови не змінюють уже нараховане.</li>
              <li>Сторно операції автоматично знімає її бонус.</li>
              <li>Видача — касир, готівкою, лише в гривні, через «Інкасація → Кешбек» з вибраним клієнтом; не більше за баланс.</li>
              <li>Нарахування не зменшує прибуток. Видача — так: створюється витрата «Кешбек» у Фінансах.</li>
            </ul>

            {error && <p className="text-red-500 text-sm text-center">{error}</p>}

            <div className="flex gap-2">
              <button onClick={() => setConfirm(false)}
                className="flex-1 py-2 rounded border border-gray-300 text-gray-700 font-medium hover:bg-gray-50">Скасувати</button>
              <button onClick={() => put({ ...draft, enabled: true }, saved.enabled ? 'Умови змінено' : 'Програму увімкнено')} disabled={busy}
                className="flex-1 py-2 rounded bg-green-600 text-white font-semibold hover:bg-green-700 disabled:opacity-50">
                {busy ? 'Збереження…' : 'Підтверджую'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function History({ id }: { id: number }) {
  const [data, setData] = useState<any>(null);
  useEffect(() => { api.get(`/customers/${id}/history`).then(({ data }) => setData(data)).catch(() => {}); }, [id]);
  if (!data) return <div className="text-xs text-gray-400 p-2">Завантаження…</div>;
  const rows = [
    ...data.operations.map((o: any) => ({ key: `o${o.id}`, at: o.createdAt, number: o.number, text: `${o.type === 'BUY' ? 'Купівля' : o.type === 'SELL' ? 'Продаж' : 'Обмін'} ${fmtMoney(o.amount)} ${o.currency}`, delta: Number(o.bonusAmount), cancelled: o.cancelled })),
    ...data.payouts.map((p: any) => ({ key: `p${p.id}`, at: p.createdAt, number: p.number, text: `Видано готівкою${p.createdBy?.name ? ` · ${p.createdBy.name}` : ''}`, delta: -Number(p.amount), cancelled: p.cancelled })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  if (!rows.length) return <div className="text-xs text-gray-400 p-2">Ще немає операцій</div>;
  return (
    <table className="w-full text-xs">
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className={`border-t border-gray-100 ${r.cancelled ? 'line-through text-gray-400' : ''}`}>
            <td className="py-1 pr-2 whitespace-nowrap">{new Date(r.at).toLocaleString('uk-UA')}</td>
            <td className="py-1 pr-2">{r.number}</td>
            <td className="py-1 pr-2">{r.text}</td>
            <td className={`py-1 text-right font-semibold ${r.delta < 0 ? 'text-red-600' : 'text-green-700'}`}>
              {r.delta > 0 ? '+' : ''}{fmtMoney(r.delta)} ₴
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function CustomersAdmin() {
  const [list, setList] = useState<Row[]>([]);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [editId, setEditId] = useState<number | null>(null);

  const load = () => api.get('/customers').then(({ data }) => setList(data)).catch(() => {});
  // Поріг наліпок — для підсвітки «можна видавати» в списку.
  const [bonusMinOps, setBonusMinOps] = useState(0);
  useEffect(() => { api.get('/settings/bonus').then(({ data }) => setBonusMinOps(data.minOps || 0)).catch(() => {}); }, []);
  useEffect(() => { load(); }, []);


  const text = q.trim().toLowerCase();
  const digits = q.replace(/\D/g, '').replace(/^(380|80|0)/, '');
  const shown = text
    ? list.filter((c) => (c.name ?? '').toLowerCase().includes(text) || (digits.length >= 2 && c.phone.includes(digits)))
    : list;
  const totalBalance = list.reduce((s, c) => s + c.balance, 0);

  return (
    <div className="space-y-4">
      <BonusSettings />
      <NotifySettings />
      <div className="bg-white rounded-xl shadow p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 className="font-semibold text-lg">
            Клієнти <span className="text-gray-400 font-normal text-sm">· {list.length} · до видачі {fmtMoney(totalBalance)} ₴</span>
          </h3>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Пошук: імʼя або телефон"
            className="border border-gray-300 rounded px-2 py-1 text-sm w-64" />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-gray-500 text-xs border-b">
                <th className="py-1 pr-2">Клієнт</th>
                <th className="py-1 pr-2">Телефон</th>
                <th className="py-1 pr-2 text-right">Операцій</th>
                <th className="py-1 pr-2 text-right" title="Операцій від останньої видачі (до першої — разом із попередніми)">З видачі</th>
                <th className="py-1 pr-2 text-right">Нараховано</th>
                <th className="py-1 pr-2 text-right">Видано</th>
                <th className="py-1 text-right">Баланс</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => (
                <Fragment key={c.id}>
                  <tr className="border-b border-gray-100 hover:bg-gray-50 cursor-pointer" onClick={() => setOpen(open === c.id ? null : c.id)}>
                    <td className="py-1.5 pr-2" onClick={(e) => editId === c.id && e.stopPropagation()}>
                      {editId === c.id ? (
                        <div className="w-64">
                          <CustomerEditForm customer={c} onCancel={() => setEditId(null)} onSaved={() => { setEditId(null); load(); }} />
                        </div>
                      ) : (
                        <>
                          {c.name || <span className="text-gray-400">Без імені</span>}
                          <button onClick={(e) => { e.stopPropagation(); setEditId(c.id); }}
                            className="ml-1 text-gray-400 hover:text-blue-600 text-xs">✎</button>
                        </>
                      )}
                    </td>
                    <td className="py-1.5 pr-2 whitespace-nowrap">
                      {fmtPhone(c.phone)}
                      {c.telegramLinked && <span className="ml-1 text-sky-500" title="Підключив Telegram-бота — отримує повідомлення про бонуси">✈</span>}
                    </td>
                    <td className="py-1.5 pr-2 text-right">{c.operationsCount}{c.initialOps > 0 && <span className="text-gray-400 text-xs" title="попередніх операцій (до системи)"> +{c.initialOps}</span>}</td>
                    <td className={`py-1.5 pr-2 text-right font-semibold ${bonusMinOps && c.opsSincePayout >= bonusMinOps ? 'text-green-600' : 'text-gray-600'}`}>
                      {c.opsSincePayout}{bonusMinOps ? ` / ${bonusMinOps}` : ''}
                    </td>
                    <td className="py-1.5 pr-2 text-right">{fmtMoney(c.accrued)} ₴</td>
                    <td className="py-1.5 pr-2 text-right">{fmtMoney(c.paidOut)} ₴</td>
                    <td className="py-1.5 text-right font-semibold text-blue-700">{fmtMoney(c.balance)} ₴</td>
                  </tr>
                  {open === c.id && (
                    <tr><td colSpan={7} className="bg-gray-50 px-2 pb-2"><History id={c.id} /></td></tr>
                  )}
                </Fragment>
              ))}
              {!shown.length && (
                <tr><td colSpan={7} className="py-3 text-center text-gray-400">Клієнтів немає — касир додає їх у формі операції</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// Повідомлення клієнту в Telegram після операції: що саме показувати.
interface NotifyConfig { enabled: boolean; showName: boolean; showOperation: boolean; showBonus: boolean; showTime: boolean; channelButton: boolean }
const NOTIFY_FIELDS: { key: keyof NotifyConfig; label: string }[] = [
  { key: 'showName', label: 'Імʼя клієнта' },
  { key: 'showOperation', label: 'Дані операції' },
  { key: 'showBonus', label: 'Бонуси (нараховано, баланс, операцій до видачі)' },
  { key: 'showTime', label: 'Час операції' },
];

function NotifySettings() {
  // cfg — чернетка (галочки й приклад), saved — те, що на сервері.
  // Зберігається лише кнопкою «Зберегти», щоб було видно, що збереглось.
  const [cfg, setCfg] = useState<NotifyConfig | null>(null);
  const [saved, setSaved] = useState<NotifyConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { api.get('/settings/bonus-notify').then(({ data }) => { setCfg(data); setSaved(data); }).catch(() => {}); }, []);
  // Поріг зняття — рядок «Зняти бонуси можна через…» є лише коли він увімкнений.
  const [bonusMinOps, setBonusMinOps] = useState(0);
  useEffect(() => { api.get('/settings/bonus').then(({ data }) => setBonusMinOps(Math.max(0, data.minOps || 0))).catch(() => {}); }, []);
  if (!cfg || !saved) return null;
  const dirty = (Object.keys(cfg) as (keyof NotifyConfig)[]).some((k) => cfg[k] !== saved[k]);
  const set = (patch: Partial<NotifyConfig>) => { setCfg({ ...cfg, ...patch }); setMsg(''); };
  const save = async () => {
    setBusy(true); setError(''); setMsg('');
    try {
      const { data } = await api.put('/settings/bonus-notify', cfg);
      setCfg(data); setSaved(data); setMsg('✓ Збережено');
    } catch (e: any) {
      setError(e.response?.data?.message || 'Не вдалося зберегти');
    } finally {
      setBusy(false);
    }
  };
  const lines = [
    cfg.showName ? '<b>Дякуємо за обмін, Миколай!</b>' : '<b>Дякуємо за обмін!</b>',
    cfg.showOperation && '💱 20,00 USD → 851,60 грн',
    cfg.showOperation && '📈 Курс: 42.58',
    cfg.showBonus && '🎁 Нараховано бонусів: 1,00 грн',
    cfg.showBonus && '💰 Ваш бонусний баланс: <b>3,00 грн</b>',
    cfg.showBonus && bonusMinOps > 0 && (bonusMinOps > 3 ? `⏳ Зняти бонуси можна через ${bonusMinOps - 3} ${opsWord(bonusMinOps - 3)} (3 з ${bonusMinOps})` : '✅ Бонуси можна зняти в касі'),
    cfg.showTime && '🕐 28.12.2026 12:31',
  ].filter(Boolean) as string[];
  return (
    <div className="bg-white rounded-xl shadow p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-lg">Повідомлення клієнту в Telegram</h3>
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" checked={cfg.enabled} onChange={(e) => set({ enabled: e.target.checked })} className="w-4 h-4" />
          Надсилати після кожної операції
        </label>
      </div>
      <p className="text-sm text-gray-500">
        Клієнт відкриває бота, з якого йде розсилка курсів, і ділиться номером телефону. Після цього бот показує баланс
        за кнопкою «💰 Мій баланс» і, якщо увімкнено, пише після кожної операції.
      </p>
      <div className="grid sm:grid-cols-2 gap-4">
        <div className="space-y-2">
          <div className="text-sm font-medium text-gray-700">Що показувати</div>
          {NOTIFY_FIELDS.map((f) => (
            <label key={f.key} className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={cfg[f.key]} onChange={(e) => set({ [f.key]: e.target.checked })} className="w-4 h-4" />
              {f.label}
            </label>
          ))}
          <div className="text-sm font-medium text-gray-700 pt-2">Канали курсів</div>
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input type="checkbox" checked={cfg.channelButton} onChange={(e) => set({ channelButton: e.target.checked })} className="w-4 h-4" />
            Кнопка «🎁 Мої бонуси» під кожним постом з курсами
          </label>
          <p className="text-xs text-gray-400">Веде клієнта в бота, де він ділиться номером. Показується лише при ввімкненій бонусній програмі.</p>
        </div>
        <div>
          <div className="text-sm font-medium text-gray-700 mb-2">Приклад повідомлення</div>
          <div className={`rounded-xl bg-sky-50 border border-sky-100 p-3 text-sm whitespace-pre-line ${cfg.enabled ? '' : 'opacity-50'}`}>
            {lines.map((l, i) => <div key={i} dangerouslySetInnerHTML={{ __html: l }} />)}
          </div>
          {!cfg.enabled && <p className="text-xs text-gray-400 mt-1">Вимкнено — бот відповідає лише на «Мій баланс».</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t pt-3">
        <button type="button" onClick={save} disabled={busy || !dirty}
          className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium rounded-lg disabled:opacity-50">
          {busy ? 'Збереження…' : 'Зберегти'}
        </button>
        {dirty && (
          <>
            <button type="button" onClick={() => { setCfg(saved); setMsg(''); }} className="text-sm text-gray-500 hover:underline">Скасувати зміни</button>
            <span className="text-sm text-amber-600">Є незбережені зміни</span>
          </>
        )}
        {!dirty && msg && <span className="text-sm text-green-600">{msg}</span>}
        {error && <span className="text-sm text-red-500">{error}</span>}
      </div>
    </div>
  );
}

// Як у боті (bonus-message.ts): після «через» — «1 операцію», «2 операції», «5 операцій».
function opsWord(n: number): string {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'операцію';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'операції';
  return 'операцій';
}
