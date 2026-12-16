import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Flag from './Flag';

const MENU_MAX_H = 320;

// Випадаючий список валют із прапорами/значками. Нативний <select> не вміє
// показувати картинки в <option>, тому список власний. Меню рендериться в body,
// щоб його не обрізали модалки з overflow.
export default function CurrencySelect({
  value, onChange, currencies, empty, suffix, className = '', title,
}: {
  value: string;
  onChange: (v: string) => void;
  currencies: string[];
  empty?: { value: string; label: string }; // пункт без валюти: «—», «Усі валюти»
  suffix?: (c: string) => string;           // текст після коду, напр. залишок у касі
  className?: string;
  title?: string;
}) {
  const options = empty ? [empty.value, ...currencies] : currencies;
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const [pos, setPos] = useState<React.CSSProperties | null>(null); // null = закрито
  const [active, setActive] = useState(0);
  const open = pos !== null;

  const close = () => setPos(null);
  const openMenu = () => {
    const r = btnRef.current!.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    const up = below < Math.min(MENU_MAX_H, options.length * 40) && above > below;
    setPos({
      left: r.left,
      minWidth: r.width,
      maxHeight: Math.min(MENU_MAX_H, up ? above : below),
      ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
    });
    setActive(Math.max(0, options.indexOf(value)));
  };
  const pick = (v: string) => {
    close();
    if (v !== value) onChange(v);
  };

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !btnRef.current?.contains(t)) close();
    };
    document.addEventListener('mousedown', outside);
    window.addEventListener('scroll', outside, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', outside);
      window.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  useEffect(() => {
    if (open) menuRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { openMenu(); return; }
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((a) => Math.min(options.length - 1, Math.max(0, a + step)));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!open) openMenu();
      else if (options[active] !== undefined) pick(options[active]);
    } else if (/^Key[A-Z]$/.test(e.code)) {
      // Пошук набором коду; e.code — щоб працювало й на українській розкладці
      const now = Date.now();
      const text = (now - typed.current.at < 800 ? typed.current.text : '') + e.code[3];
      typed.current = { text, at: now };
      if (!open) openMenu();
      const i = options.findIndex((o) => o !== empty?.value && o.startsWith(text));
      if (i >= 0) setActive(i);
    }
  };

  const content = (v: string) =>
    empty && v === empty.value ? (
      <span className="truncate">{empty.label}</span>
    ) : v ? (
      <>
        <Flag currency={v} className="shrink-0 ring-1 ring-black/15" />
        <span className="truncate">{v}{suffix?.(v)}</span>
      </>
    ) : null;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        title={title}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => { btnRef.current?.focus(); if (open) close(); else openMenu(); }}
        onKeyDown={onKeyDown}
        onBlur={close}
        className={`inline-flex items-center gap-1.5 text-left bg-white ${className}`}
      >
        {content(value)}
        <svg className="ml-auto w-3 h-3 shrink-0 text-gray-500" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M2 4l4 4 4-4" />
        </svg>
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          role="listbox"
          style={pos!}
          onMouseDown={(e) => e.preventDefault()} // не забирати фокус з кнопки
          onClick={(e) => e.stopPropagation()}
          className="fixed z-[100] overflow-y-auto bg-white border border-gray-200 rounded-lg shadow-xl"
        >
          {options.map((o, i) => (
            <div
              key={o}
              role="option"
              aria-selected={o === value}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(o)}
              className={`flex items-center gap-2.5 px-3 py-2 touch:py-3 text-base whitespace-nowrap cursor-pointer ${
                i === active ? 'bg-blue-50' : ''
              } ${o === value ? 'font-bold text-blue-700' : 'font-medium text-gray-800'}`}
            >
              {content(o)}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
