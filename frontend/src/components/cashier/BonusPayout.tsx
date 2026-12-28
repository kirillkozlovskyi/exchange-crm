import { useEffect, useState } from 'react';
import api from '../../api/axios';
import { fmtMoney } from '../../lib/format';
import { type Customer, useBonusConfig, stickerProgress, refreshCustomerEverywhere, fmtPhone } from './CustomerPicker';

/**
 * Видача кешбеку клієнту — інкасація «Кешбек» (гривня, не більше балансу;
 * сервер перевіряє і баланс клієнта, і готівку в касі) → витрата «Кешбек».
 * Спільний блок для картки клієнта (шапка каси) і вікна редагування операції.
 */
export default function BonusPayoutBox({
  customer, shiftId, note, onPaid,
}: {
  customer: Customer;
  shiftId: number;
  note?: string;
  // Після видачі: оновлений клієнт (з новим балансом).
  onPaid: (updated: Customer) => void;
}) {
  const [amt, setAmt] = useState('');
  const [paying, setPaying] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  // Власне вікно підтвердження замість window.confirm (системне «Повідомлення з localhost»).
  const [confirming, setConfirming] = useState(false);
  // Сума за замовчуванням — весь баланс (найчастіший випадок).
  useEffect(() => { setAmt(customer.balance > 0 ? String(customer.balance) : ''); }, [customer.id, customer.balance]);

  const cfg = useBonusConfig();
  const progress = stickerProgress(customer, cfg);
  const num = parseFloat(amt) || 0;
  // Порог наліпок: до X операцій від останньої видачі — видати не можна.
  const warn = progress?.left
    ? `Ще ${progress.left} операцій до видачі (${progress.have}/${progress.need})`
    : num > customer.balance + 0.004 ? `Бонусний баланс ${fmtMoney(customer.balance)} ₴` : '';

  const askPayout = () => { if (num > 0 && !warn) setConfirming(true); };

  // Enter — підтвердити, Esc — скасувати (поки відкрите вікно).
  useEffect(() => {
    if (!confirming) return;
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setConfirming(false); }
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void payout(); }
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  });

  const payout = async () => {
    if (!(num > 0) || warn || paying) return;
    setConfirming(false);
    setPaying(true); setError(''); setMsg('');
    try {
      await api.post('/cash-movements', {
        shiftId, direction: 'OUT', currency: 'UAH', amount: num,
        source: 'Кешбек', counterparty: 'EXTERNAL', expenseCategory: 'Кешбек',
        customerId: customer.id, note,
      });
      const data = await refreshCustomerEverywhere(customer.id);
      setMsg(`✓ Видано ${fmtMoney(num)} ₴`);
      if (data) onPaid(data);
    } catch (e: any) {
      setError(e.response?.data?.message || 'Не вдалося видати кешбек');
    } finally {
      setPaying(false);
    }
  };

  if (!(customer.balance > 0) && !msg) return null;

  return (
    <div className="border border-green-200 bg-green-50 rounded-lg p-3 space-y-2">
      <div className="flex items-center justify-between text-sm">
        <span className="font-semibold text-green-800">Видати кешбек</span>
        <span className="text-gray-600">баланс {fmtMoney(customer.balance)} ₴</span>
      </div>
      {customer.balance > 0 && (
        <div className="flex gap-2">
          <input type="number" min="0" step="1" value={amt} onChange={(e) => setAmt(e.target.value)}
            className={`w-28 border rounded-lg px-2 py-2 text-right font-semibold focus:outline-none focus:ring-2 ${warn ? 'border-red-300 bg-red-50 focus:ring-red-400' : 'border-gray-300 focus:ring-green-500'}`} />
          <span className="self-center text-gray-500">₴</span>
          <button type="button" onClick={askPayout} disabled={paying || !(num > 0) || !!warn}
            className="flex-1 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white font-semibold text-sm disabled:opacity-50 transition">
            {paying ? 'Видача…' : 'Видати кешбек'}
          </button>
        </div>
      )}
      {warn && <p className="text-xs text-red-600">{warn}</p>}
      {error && <p className="text-xs text-red-600">{error}</p>}
      {msg && <p className="text-xs text-green-700 font-semibold">{msg}</p>}
      <p className="text-[11px] text-gray-500">Готівка з каси цієї зміни; у Фінансах — витрата «Кешбек».</p>

      {confirming && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
          onClick={(e) => { e.stopPropagation(); setConfirming(false); }}>
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="text-center">
              <div className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">Видача кешбеку</div>
              <div className="text-lg font-bold text-gray-800">{customer.name || 'Клієнт без імені'}</div>
              <div className="text-sm text-gray-500">{fmtPhone(customer.phone)}</div>
            </div>
            <div className="bg-green-50 border border-green-200 rounded-xl py-4 text-center">
              <div className="text-sm text-gray-600">Видати готівкою</div>
              <div className="text-3xl font-bold text-green-700">{fmtMoney(num)} ₴</div>
            </div>
            <div className="flex justify-between text-sm text-gray-600 px-1">
              <span>Баланс зараз: <b>{fmtMoney(customer.balance)} ₴</b></span>
              <span>Після: <b>{fmtMoney(Math.max(0, customer.balance - num))} ₴</b></span>
            </div>
            <div className="grid grid-cols-2 gap-3 pt-1">
              <button type="button" onClick={() => setConfirming(false)}
                className="py-2.5 rounded-lg border border-gray-300 text-gray-700 font-semibold hover:bg-gray-50">
                Скасувати
              </button>
              <button type="button" onClick={() => void payout()} autoFocus
                className="py-2.5 rounded-lg bg-green-600 hover:bg-green-700 text-white font-semibold">
                Видати
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
