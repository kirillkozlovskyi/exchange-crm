import { useEffect, useState } from 'react';
import api from '../../api/axios';

/**
 * Картка курсів для Telegram-каналу: вибір стилю, живе прев'ю (PNG рендериться
 * на сервері — рівно те, що піде в канал), редагування статичних текстів і
 * перемикач «постити картинкою замість тексту».
 */

type Cfg = {
  brand: string; brandSuffix: string; tagline: string;
  address: string; addressNote: string;
  hoursWeek: string; hoursWeekend: string;
  phones: string[]; bot: string; channel: string;
  services: string[]; footer: string;
};

const PREVIEW_THEMES = [
  { key: 'classic', label: 'Класика' },
  { key: 'dark', label: 'Преміум' },
  { key: 'minimal', label: 'Мінімалізм' },
  { key: 'board', label: 'Табло' },
  { key: 'editorial', label: 'Журнал' },
  { key: 'grid', label: 'Плитки' },
  { key: 'story', label: 'Сторіз 9:16' },
];

export default function RateCardAdmin() {
  const [points, setPoints] = useState<any[]>([]);
  const [pointId, setPointId] = useState<number | null>(null);
  // Стиль лише для ПЕРЕГЛЯДУ прев'ю (публікація — per-channel на «Сповіщеннях»).
  const [previewTheme, setPreviewTheme] = useState('classic');
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [preview, setPreview] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [publishing, setPublishing] = useState(false);

  // Вміст глобальний чи по точці: перемикач нижче. Тема й asImage — глобальні.
  const [scope, setScope] = useState<'global' | 'point'>('global');

  useEffect(() => {
    api.get('/exchange-points').then(({ data }) => {
      setPoints(data);
      if (data.length) setPointId(data[0].id);
    });
  }, []);

  // Вміст картки: глобальний або точки (scope + pointId). Тему НЕ чіпаємо тут —
  // дропдаун стилю на цій сторінці лише для перегляду (не зберігається).
  const loadConfig = (sc = scope, p = pointId) => {
    const q = sc === 'point' && p ? `?pointId=${p}` : '';
    api.get(`/settings/rate-card${q}`).then(({ data }) => {
      setCfg(data.config);
    }).catch(() => {});
  };
  useEffect(() => {
    loadConfig();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, pointId]);


  // Прев'ю — PNG із сервера: вміст точки у вибраному стилі-перегляді.
  const loadPreview = async (p = pointId, t = previewTheme) => {
    if (!p) return;
    setLoading(true);
    setError('');
    try {
      const { data } = await api.get(`/rates/card/${p}?theme=${t}`, { responseType: 'blob' });
      setPreview((old) => {
        if (old) URL.revokeObjectURL(old);
        return URL.createObjectURL(data);
      });
    } catch {
      setError('Немає активних курсів для цієї точки — картку нема з чого зібрати');
      setPreview('');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (pointId) loadPreview(pointId, previewTheme);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pointId, previewTheme]);

  const save = async () => {
    setSaved(false);
    // Зберігаємо лише ВМІСТ (глобальний або точки). Тему не шлемо — вона
    // задається per-channel на «Сповіщеннях», а дропдаун тут лише для перегляду.
    const body: any = { config: cfg };
    if (scope === 'point' && pointId) body.pointId = pointId;
    await api.put('/settings/rate-card', body);
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
    loadPreview();
  };

  const publish = async () => {
    if (!pointId) return;
    setPublishing(true);
    try {
      const { data } = await api.post(`/rates/publish/${pointId}`);
      alert(`Надіслано в ${data.sent} з ${data.total} каналів${data.errors?.length ? `\n\nПричина:\n${data.errors.join('\n')}` : ''}`);
    } catch (e: any) {
      alert(e.response?.data?.message ?? 'Не вдалося опублікувати');
    } finally {
      setPublishing(false);
    }
  };

  const field = (label: string, value: string, onChange: (v: string) => void) => (
    <div>
      <label className="text-xs text-gray-500 block mb-1">{label}</label>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
      />
    </div>
  );

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_420px] gap-6 items-start">
      {/* Ліворуч: стиль + тексти */}
      <div className="space-y-6">
        <div className="bg-white rounded-xl shadow p-6 space-y-4">
          <div>
            <h3 className="font-semibold text-gray-800 text-base">🖼 Картка курсів для Telegram</h3>
            <p className="text-xs text-gray-400 mt-0.5">
              Картинка рендериться на сервері й публікується в канали замість тексту.
              Курси, дата/час і стрілки тренду підставляються автоматично.
            </p>
          </div>

          <p className="text-xs text-gray-400 border-t border-gray-100 pt-4 mt-1">
            Публікація в канали — вручну кнопкою «Опублікувати» (праворуч), окремо по кожній точці.
          </p>
        </div>

        {/* Тексти картки */}
        {cfg && (
          <div className="bg-white rounded-xl shadow p-6 space-y-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="font-semibold text-gray-800 text-base">Вміст картки</h3>
              {/* Глобальний вміст або перекриття по точці (адреси точок різні). */}
              <div className="flex items-center gap-1 text-sm">
                <button
                  onClick={() => setScope('global')}
                  className={`px-3 py-1 rounded-lg ${scope === 'global' ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                >
                  Загальний
                </button>
                <button
                  onClick={() => setScope('point')}
                  className={`px-3 py-1 rounded-lg ${scope === 'point' ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                >
                  По точці
                </button>
                {/* Яку саме точку редагуємо — видно й змінюється тут. */}
                {scope === 'point' && (
                  <select
                    value={pointId ?? ''}
                    onChange={(e) => setPointId(Number(e.target.value))}
                    className="border border-gray-300 rounded-lg px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
                  >
                    {points.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                )}
              </div>
            </div>
            <p className="text-xs text-gray-400">
              {scope === 'global'
                ? 'Спільний вміст для всіх точок (бренд, слоган, послуги…).'
                : `Редагуєте вміст точки «${points.find((p) => p.id === pointId)?.name ?? ''}» — свій повний набір полів (адреса, телефони, графік…). Він використовується для цієї точки замість загального.`}
            </p>
            <div className="grid grid-cols-2 gap-3">
              {field('Бренд', cfg.brand, (v) => setCfg({ ...cfg, brand: v }))}
              {field('Підпис бренду', cfg.brandSuffix, (v) => setCfg({ ...cfg, brandSuffix: v }))}
              {field('Слоган', cfg.tagline, (v) => setCfg({ ...cfg, tagline: v }))}
              {field('Адреса', cfg.address, (v) => setCfg({ ...cfg, address: v }))}
              {field('Уточнення адреси', cfg.addressNote, (v) => setCfg({ ...cfg, addressNote: v }))}
              {field('Графік Пн–Пт', cfg.hoursWeek, (v) => setCfg({ ...cfg, hoursWeek: v }))}
              {field('Графік Сб–Нд', cfg.hoursWeekend, (v) => setCfg({ ...cfg, hoursWeekend: v }))}
              {field('Бот', cfg.bot, (v) => setCfg({ ...cfg, bot: v }))}
              {field('Канал', cfg.channel, (v) => setCfg({ ...cfg, channel: v }))}
              {field('Нижній рядок', cfg.footer, (v) => setCfg({ ...cfg, footer: v }))}
            </div>
            {field('Телефони (через кому)', cfg.phones.join(', '), (v) =>
              setCfg({ ...cfg, phones: v.split(',').map((s) => s.trim()).filter(Boolean) }),
            )}
            <div>
              <label className="text-xs text-gray-500 block mb-1">Послуги (кожна з нового рядка)</label>
              <textarea
                value={cfg.services.join('\n')}
                onChange={(e) => setCfg({ ...cfg, services: e.target.value.split('\n').filter((s) => s.trim()) })}
                rows={5}
                className="w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
              />
            </div>

            <div className="flex items-center gap-3 pt-1">
              <button
                onClick={save}
                className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium rounded-lg transition"
              >
                Зберегти
              </button>
              {saved && <p className="text-green-600 text-sm">✓ Збережено</p>}
            </div>
          </div>
        )}
      </div>

      {/* Праворуч: прев'ю. Стиль тут — лише для перегляду; точка — з блоку зліва. */}
      <div className="bg-white rounded-xl shadow p-4 space-y-3 xl:sticky xl:top-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold text-gray-800 text-sm">Прев'ю</h3>
          <select
            value={previewTheme}
            onChange={(e) => setPreviewTheme(e.target.value)}
            title="Стиль для перегляду"
            className="border border-gray-300 rounded-lg px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-blue-400"
          >
            {PREVIEW_THEMES.map((t) => (
              <option key={t.key} value={t.key}>{t.label}</option>
            ))}
          </select>
        </div>

        <p className="text-[11px] text-gray-400">
          {scope === 'point'
            ? `Точка «${points.find((p) => p.id === pointId)?.name ?? ''}» (обирається зліва). Стиль — лише для перегляду; публікація в стилі каналу («Сповіщення»).`
            : 'Стиль — лише для перегляду. Публікація йде в стилі каналу («Сповіщення»).'}
        </p>

        <div className="rounded-lg overflow-hidden border border-gray-200 bg-gray-50 min-h-[300px] flex items-center justify-center">
          {loading ? (
            <span className="text-gray-400 text-sm py-16">Рендер...</span>
          ) : error ? (
            <span className="text-gray-400 text-sm text-center px-6 py-16">{error}</span>
          ) : preview ? (
            <img src={preview} alt="Картка курсів" className="w-full" />
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => loadPreview()}
            className="flex-1 px-3 py-2 border border-gray-300 text-gray-700 text-sm rounded-lg hover:bg-gray-50"
          >
            ↻ Оновити
          </button>
          <button
            onClick={publish}
            disabled={publishing || !preview}
            className="flex-1 px-3 py-2 bg-green-600 hover:bg-green-700 text-white text-sm font-medium rounded-lg disabled:opacity-50"
          >
            {publishing ? 'Публікація...' : '📤 Опублікувати'}
          </button>
        </div>
        <p className="text-[11px] text-gray-400">
          Це точна копія того, що піде в канал. Стрілки: ↑ курс продажу виріс, ↓ впав, — без змін.
        </p>
      </div>
    </div>
  );
}
