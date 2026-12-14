import { useEffect, useState } from 'react';
import api from '../../api/axios';
import CloseShiftForm from '../cashier/CloseShiftForm';

// Закриття чужої зміни адміном (касир забув / не може): та сама форма
// перерахунку готівки, що й на касі. Бекенд дозволяє ADMIN закривати будь-яку зміну.
export default function AdminCloseShift({ shiftId, onDone, onCancel }: {
  shiftId: number;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [data, setData] = useState<{ shift: any; rates: any[]; transfers: any[] } | null>(null);
  const [error, setError] = useState('');

  const load = async () => {
    try {
      const { data: shift } = await api.get(`/shifts/${shiftId}`);
      if (shift.status !== 'OPEN') { setError('Зміна вже закрита'); return; }
      const [ratesRes, orderRes, trRes] = await Promise.all([
        api.get(`/rates/point/${shift.cashDesk.exchangePointId}`),
        api.get('/settings/currency-order').catch(() => ({ data: [] })),
        api.get(`/transfers/confirmed?deskId=${shift.cashDeskId}&since=${encodeURIComponent(shift.openedAt)}`)
          .catch(() => ({ data: [] })),
      ]);
      // Порядок валют — як на касі.
      const order: string[] = orderRes.data ?? [];
      const pos = (c: string) => (order.indexOf(c) === -1 ? Infinity : order.indexOf(c));
      const rates = [...ratesRes.data].sort((a: any, b: any) => pos(a.currency) - pos(b.currency));
      setData({ shift, rates, transfers: trRes.data });
    } catch (e: any) {
      setError(e.response?.data?.message ?? 'Не вдалося завантажити зміну');
    }
  };

  useEffect(() => { load(); }, [shiftId]);

  return (
    <div className="fixed inset-0 z-50 bg-gray-50 overflow-y-auto">
      <div className="max-w-3xl mx-auto p-4 space-y-3">
        <div className="bg-amber-50 border border-amber-300 text-amber-800 rounded-lg px-4 py-2 text-sm">
          Закриття зміни адміністратором
          {data && <> · <b>#{data.shift.number}</b> · {data.shift.cashDesk?.exchangePoint?.name} · {data.shift.cashDesk?.name} · касир <b>{data.shift.openedBy?.name}</b></>}
        </div>
        {error ? (
          <div className="bg-white rounded-xl shadow p-6 text-center space-y-3">
            <p className="text-red-600 text-sm">{error}</p>
            <button onClick={onCancel} className="text-sm text-blue-600 hover:underline">← Назад</button>
          </div>
        ) : !data ? (
          <div className="text-center py-10 text-gray-400">Завантаження...</div>
        ) : (
          <CloseShiftForm
            shift={data.shift}
            rates={data.rates}
            deskId={data.shift.cashDeskId}
            transfers={data.transfers}
            cashMovements={data.shift.cashMovements ?? []}
            usdtOperations={data.shift.usdtOperations ?? []}
            showProfit
            onClose={async (endBalance) => {
              await api.patch(`/shifts/${shiftId}/close`, { endBalance });
              onDone();
            }}
            onCancel={onCancel}
            onRecalcBasis={async (basis) => {
              await api.patch(`/shifts/${shiftId}/cost-basis`, { costBasis: basis });
              await load();
            }}
          />
        )}
      </div>
    </div>
  );
}
