import { useState, useRef, useEffect } from 'react';
import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useShiftHeader } from '../context/ShiftHeaderContext';
import { format } from 'date-fns';
import NotificationBell from './NotificationBell';
import InstallPWA from './InstallPWA';

export default function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { info, actions } = useShiftHeader();

  const [cashOpen, setCashOpen] = useState(false);
  const cashRef = useRef<HTMLDivElement>(null);

  // Закриваємо дропдаун при кліку поза ним
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (cashRef.current && !cashRef.current.contains(e.target as Node)) setCashOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  const roleLabel: Record<string, string> = {
    CASHIER: 'Касир',
    ADMIN: 'Адміністратор',
  };

  return (
    <div className="h-full flex flex-col">
      <header className="bg-blue-700 text-white pl-[7px] pr-4 xl:pr-6 py-3 touch:py-2 flex flex-wrap hdr:flex-nowrap items-center gap-x-3 gap-y-2 shadow">
        <div className="flex items-center gap-4 lg:gap-2 xl:gap-4 min-w-0 hdr:flex-shrink-0 mr-auto">
          {user?.role === 'ADMIN' && (
            /* Іконка замість тексту на всіх ширинах (підпис — у тултіпі), щоб
               звільнити місце в шапці каси; відступ від краю вікна — 15px (7 + 8). */
            <NavLink to="/admin" title="Адмін панель" aria-label="Адмін панель" className={({ isActive }) =>
              `text-sm px-2 py-1 touch:py-2 rounded flex-shrink-0 flex items-center ${isActive ? 'bg-blue-900' : 'hover:bg-blue-600'}`
            }>
              <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
                <rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" />
                <rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" />
              </svg>
            </NavLink>
          )}
          {/* Адмін теж може працювати за касою: з адмінки — посилання «Каса»,
              на самій касі — той самий бейдж, що й у касира. */}
          {user?.role === 'ADMIN' && pathname !== '/cashier' ? (
            <NavLink to="/cashier" className="text-sm px-3 py-1 touch:py-2 rounded flex-shrink-0 hover:bg-blue-600">
              Каса
            </NavLink>
          ) : (
            /* Бейдж «Каса» — клік відкриває дропдаун з інформацією про касу */
            /* На планшеті (lg–2xl) звужено, щоб у рядок шапки влазив пошук клієнта. */
            <div className="relative min-w-0 max-w-[220px] hdr:max-w-[170px]" ref={cashRef}>
              <button
                onClick={() => setCashOpen((o) => !o)}
                title={[info?.pointName, info?.deskName].filter(Boolean).join(' · ') || 'Робоче місце'}
                aria-label="Робоче місце"
                className={`text-sm lg:text-[13px] 2xl:text-sm px-2 py-1 touch:py-2 rounded flex items-center gap-1.5 transition max-w-full ${cashOpen ? 'bg-blue-900' : 'hover:bg-blue-600'}`}
              >
                {/* Назва точки буває задовгою для шапки — лише іконка;
                    повна інформація (точка, каса, касир, зміна) — у дропдауні. */}
                <svg className="w-5 h-5 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 9.5 4.5 4h15L21 9.5" /><path d="M3 9.5h18a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0Z" />
                  <path d="M5 12v8h14v-8" /><path d="M10 20v-5h4v5" />
                </svg>
                <span className={`text-[10px] opacity-80 transition-transform flex-shrink-0 ${cashOpen ? 'rotate-180' : ''}`}>▾</span>
              </button>

              {cashOpen && (
                <div className="absolute left-0 top-full mt-1 w-64 bg-white text-gray-800 rounded-lg shadow-xl border border-gray-100 p-3 z-50">
                  {info ? (
                    <div className="space-y-1.5">
                      <div className="font-bold text-gray-900">
                        {info.pointName && <span className="text-gray-400 font-normal">{info.pointName} · </span>}
                        {info.deskName}
                      </div>
                      <div className="text-sm text-gray-600">
                        {roleLabel[user?.role || ''] || 'Касир'}: <span className="font-medium text-gray-800">{user?.name}</span>
                      </div>
                      <div className="text-sm text-gray-600">
                        Зміна{info.shiftNumber ? <> <span className="font-medium text-gray-800">{info.shiftNumber}</span></> : null} відкрита {format(new Date(info.openedAt), 'HH:mm dd.MM.yyyy')}
                      </div>
                    </div>
                  ) : (
                    <div className="text-sm text-gray-500">
                      Немає активної зміни
                      <NavLink
                        to="/cashier"
                        onClick={() => setCashOpen(false)}
                        className="block pt-1.5 mt-1 border-t border-gray-100 text-blue-600 hover:underline"
                      >
                        → Перейти до каси
                      </NavLink>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Кнопки каси (з пошуком клієнта): до 1150px (телефон, планшет вертикально,
            iPad 1024) окремим рядком на всю ширину; від 1150px — в одному рядку з
            назвою каси, а до xl компактніші, щоб усе влазило. */}
        {actions && (
          <div className="order-last w-full flex flex-wrap items-center gap-2 [&>button]:whitespace-nowrap [&>button]:flex-1 touch:[&>button]:min-h-[42px] lg:touch:[&>button]:min-h-[35px] hdr:order-none hdr:w-auto hdr:min-w-0 hdr:flex-1 hdr:justify-end hdr:flex-nowrap lg:gap-1.5 hdr:[&>button]:flex-none lg:[&>button]:px-2 lg:[&>button]:text-[13px] xl:gap-2 xl:[&>button]:px-2.5 xl:[&>button]:text-sm">
            {actions}
          </div>
        )}

        <div className="flex items-center gap-3 text-sm flex-shrink-0">
          <span className="hidden md:inline-flex"><InstallPWA variant="icon" /></span>
          {/* Дзвіночок для ВСІХ ролей: касири теж отримують сповіщення
              (передачі, зміна курсу), і раніше їм не було де їх подивитись. */}
          {user && <NotificationBell />}
          <NavLink
            to="/profile"
            title={user?.name}
            className={({ isActive }) =>
              `sm:hidden opacity-80 hover:opacity-100 hover:bg-blue-600 px-3 py-1 rounded transition ${isActive ? 'bg-blue-900 opacity-100' : ''}`
            }
          >
            👤 {user?.name}
          </NavLink>
          <button onClick={handleLogout} className="bg-blue-900 hover:bg-blue-800 px-3 py-1 touch:py-2 rounded">
            Вийти
          </button>
        </div>
      </header>
      <main className="flex-1 min-h-0 overflow-y-auto flex flex-col">
        <Outlet />
      </main>
    </div>
  );
}
