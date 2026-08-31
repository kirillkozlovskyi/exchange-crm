import { useState, useRef, useEffect, useCallback } from 'react';
import api from '../api/axios';
import { format } from 'date-fns';

type Note = { id: number; message: string; createdAt: string; read?: boolean; kind?: string | null };

// Центр сповіщень: дзвіночок із лічильником непрочитаних + журнал.
// Показує ІСТОРІЮ (прочитані теж), бо тост і банер зникають з екрана, і
// питання «а ти бачила, що курс міняли о 14:20?» не було де перевірити.
// Опитує сервер кожну хвилину; події створюються на бекенді (зміна курсу,
// передачі, закриття зміни, велика операція).
export default function NotificationBell() {
  const [items, setItems] = useState<Note[]>([]);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    api.get('/notifications/all?limit=100').then(({ data }) => setItems(data ?? [])).catch(() => {});
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // Прочитане не ЗНИКАЄ зі списку — лише гасне: у цьому й сенс журналу.
  const markAll = async () => {
    await api.patch('/notifications/read-all').catch(() => {});
    setItems((prev) => prev.map((n) => ({ ...n, read: true })));
  };
  const markOne = async (id: number) => {
    await api.patch(`/notifications/${id}/read`).catch(() => {});
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
  };

  // Бейдж рахує НЕпрочитані, список показує всі.
  const count = items.filter((n) => !n.read).length;

  return (
    <div className="relative flex-shrink-0" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        className={`relative px-2.5 py-1 rounded transition ${open ? 'bg-blue-900' : 'hover:bg-blue-600'}`}
        title="Сповіщення"
      >
        <span className="text-lg leading-none">🔔</span>
        {count > 0 && (
          <span className="absolute -top-1 -right-1 bg-red-500 text-white text-[10px] font-bold rounded-full min-w-[16px] h-4 px-1 flex items-center justify-center">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1 w-80 max-w-[90vw] bg-white text-gray-800 rounded-lg shadow-xl border border-gray-100 z-50">
          <div className="flex items-center justify-between px-3 py-2 border-b">
            <span className="font-semibold text-sm">
              Сповіщення
              {count > 0 && <span className="text-gray-400 font-normal"> · {count} нових</span>}
            </span>
            {count > 0 && (
              <button onClick={markAll} className="text-xs text-blue-600 hover:underline">Прочитати все</button>
            )}
          </div>
          <div className="max-h-96 overflow-y-auto">
            {items.length === 0 ? (
              <div className="px-3 py-6 text-center text-sm text-gray-400">Сповіщень ще не було</div>
            ) : (
              items.map((n) => (
                <div key={n.id} className={`px-3 py-2 border-b last:border-0 hover:bg-gray-50 flex gap-2 ${n.read ? '' : 'bg-blue-50/60'}`}>
                  <span className="text-base leading-none pt-0.5">{n.kind === 'RATE' ? '📢' : '🔔'}</span>
                  <div className="flex-1 min-w-0">
                    <div className={`text-sm ${n.read ? 'text-gray-500' : 'text-gray-900 font-medium'}`}>{n.message}</div>
                    <div className="text-xs text-gray-400 mt-0.5">{format(new Date(n.createdAt), 'dd.MM.yyyy HH:mm')}</div>
                  </div>
                  {!n.read && (
                    <button onClick={() => markOne(n.id)} className="text-gray-300 hover:text-gray-600 text-xs self-start" title="Прочитано">✕</button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
