import { useEffect, useState } from 'react';
import { format, subDays } from 'date-fns';
import api from '../../api/axios';

// Історія офіційного курсу НБУ (адмінка → Курси → «Історія курсів НБУ»).
// Дані — напряму з НБУ через бекенд, у себе не зберігаємо.
const PRESETS = [7, 30, 90, 365];
const ymd = (d: Date) => format(d, 'yyyy-MM-dd');

export default function NbuHistory({ onBack }: { onBack: () => void }) {
  // НБУ публікує лише «справжні» трилітерні валюти — USDT/USDW/USDG у списку не потрібні.
  const [codes, setCodes] = useState<string[]>(['USD', 'EUR']);
  const [valcode, setValcode] = useState('USD');
  const [end, setEnd] = useState(ymd(new Date()));
  const [start, setStart] = useState(ymd(subDays(new Date(), 30)));
  const [rows, setRows] = useState<{ date: string; rate: number }[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get('/currencies').then(({ data }) => {
      const list = data
        .filter((c: any) => c.active && /^[A-Z]{3}$/.test(c.code) && c.code !== 'UAH')
        .map((c: any) => c.code);
      if (list.length) setCodes(list);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    setLoading(true);
    setError('');
    api.get('/rates/nbu/history', { params: { valcode, start, end } })
      .then(({ data }) => setRows(data))
      .catch((e) => { setRows([]); setError(e.response?.data?.message ?? 'Не вдалося отримати курси НБУ'); })
      .finally(() => setLoading(false));
  }, [valcode, start, end]);

  const preset = (days: number) => { setEnd(ymd(new Date())); setStart(ymd(subDays(new Date(), days))); };
  const rates = rows.map((r) => r.rate);
  const first = rows[rows.length - 1]?.rate;
  const last = rows[0]?.rate;
  const fmt = (n: number) => n.toLocaleString('uk-UA', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  const delta = (d: number) => (
    <span className={d > 0 ? 'text-green-600' : d < 0 ? 'text-red-600' : 'text-gray-400'}>
      {d > 0 ? '+' : d < 0 ? '−' : ''}{fmt(Math.abs(d))}
    </span>
  );
  const inputCls = 'border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400';

  return (
    <div className="bg-white rounded-xl shadow p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-lg">Історія курсів НБУ</h3>
        <button onClick={onBack} className="text-blue-600 text-sm hover:underline">← Курси</button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select value={valcode} onChange={(e) => setValcode(e.target.value)} className={inputCls}>
          {codes.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <input type="date" value={start} max={end} onChange={(e) => setStart(e.target.value)} className={inputCls} />
        <span className="text-gray-400">—</span>
        <input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} className={inputCls} />
        {PRESETS.map((d) => (
          <button key={d} onClick={() => preset(d)}
            className="px-2.5 py-1.5 rounded-lg text-xs border border-gray-300 text-gray-600 hover:bg-gray-50">
            {d === 365 ? 'рік' : `${d} дн`}
          </button>
        ))}
      </div>

      {rows.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
          <div className="bg-gray-50 rounded-lg p-2"><div className="text-xs text-gray-400">Мін</div><b>{fmt(Math.min(...rates))}</b></div>
          <div className="bg-gray-50 rounded-lg p-2"><div className="text-xs text-gray-400">Макс</div><b>{fmt(Math.max(...rates))}</b></div>
          <div className="bg-gray-50 rounded-lg p-2"><div className="text-xs text-gray-400">Середній</div><b>{fmt(rates.reduce((s, r) => s + r, 0) / rates.length)}</b></div>
          <div className="bg-gray-50 rounded-lg p-2"><div className="text-xs text-gray-400">Зміна за період</div><b>{delta(last - first)}</b></div>
        </div>
      )}

      {loading ? (
        <div className="text-center py-8 text-gray-400">Завантаження...</div>
      ) : error ? (
        <p className="text-red-500 text-sm text-center py-6">{error}</p>
      ) : rows.length === 0 ? (
        <p className="text-gray-400 text-sm text-center py-6">НБУ не має курсу {valcode} за цей період</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-gray-500 border-b">
              <th className="pb-2">Дата</th>
              <th className="pb-2 text-right">Курс, ₴ за 1 {valcode}</th>
              <th className="pb-2 text-right">Зміна за день</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.date} className="border-b last:border-0">
                <td className="py-1.5">{format(new Date(r.date), 'dd.MM.yyyy')}</td>
                <td className="py-1.5 text-right font-medium">{fmt(r.rate)}</td>
                <td className="py-1.5 text-right">{rows[i + 1] ? delta(r.rate - rows[i + 1].rate) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
