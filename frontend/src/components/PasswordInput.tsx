import { useState, type InputHTMLAttributes } from 'react';

// Поле пароля з кнопкою «Показати/Сховати пароль» (іконка-око праворуч).
export default function PasswordInput({ className = '', ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [show, setShow] = useState(false);
  const label = show ? 'Сховати пароль' : 'Показати пароль';
  return (
    <div className="relative">
      <input {...props} type={show ? 'text' : 'password'} className={`${className} pr-10`} />
      <button type="button" onClick={() => setShow((v) => !v)} title={label} aria-label={label} tabIndex={-1}
        className="absolute inset-y-0 right-0 px-3 flex items-center text-gray-400 hover:text-gray-600">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-5 h-5">
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
          <circle cx="12" cy="12" r="3" />
          {show && <line x1="3" y1="3" x2="21" y2="21" />}
        </svg>
      </button>
    </div>
  );
}
