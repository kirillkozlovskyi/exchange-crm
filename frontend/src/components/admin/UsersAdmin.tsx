import { useEffect, useState } from 'react';
import api from '../../api/axios';
import PasswordInput from '../PasswordInput';

const ROLES = ['CASHIER', 'ADMIN'];
const ROLE_LABEL: Record<string, string> = {
  CASHIER: 'Касир',
  ADMIN: 'Адміністратор',
};

const EMPTY_FORM = { name: '', login: '', password: '', role: 'CASHIER', exchangePointId: '' };

export default function UsersAdmin() {
  const [users, setUsers] = useState<any[]>([]);
  const [points, setPoints] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editId, setEditId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  // Архів — користувачі з робочою історією, яких «видалили» (active:false, вхід заблоковано).
  const [archive, setArchive] = useState(false);
  const [confirmUser, setConfirmUser] = useState<any | null>(null);

  const notify = (ok: boolean, text: string) => {
    setToast({ ok, text });
    setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 5000);
  };

  const load = async () => {
    const [u, p] = await Promise.all([
      api.get('/users', { params: archive ? { archived: true } : {} }),
      api.get('/exchange-points'),
    ]);
    setUsers(u.data);
    setPoints(p.data);
  };

  useEffect(() => { load(); }, [archive]);

  const handleSubmit = async () => {
    setLoading(true);
    setError('');
    try {
      const payload = {
        ...form,
        exchangePointId: form.exchangePointId ? parseInt(form.exchangePointId) : undefined,
        password: form.password || undefined,
      };
      if (editId) {
        await api.patch(`/users/${editId}`, payload);
      } else {
        await api.post('/users', payload);
      }
      setShowForm(false);
      setForm(EMPTY_FORM);
      setEditId(null);
      load();
    } catch (e: any) {
      setError(e.response?.data?.message || 'Помилка');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!confirmUser) return;
    const { id, name } = confirmUser;
    setConfirmUser(null);
    try {
      const { data } = await api.delete(`/users/${id}`);
      notify(true, data?.archived
        ? `Користувача «${name}» переміщено в архів (має робочу історію)`
        : `Користувача «${name}» видалено`);
      load();
    } catch (e: any) {
      notify(false, e.response?.data?.message || 'Не вдалося видалити користувача');
    }
  };

  const handleRestore = async (u: any) => {
    try {
      await api.patch(`/users/${u.id}`, { active: true });
      notify(true, `Користувача «${u.name}» відновлено`);
      load();
    } catch (e: any) {
      notify(false, e.response?.data?.message || 'Не вдалося відновити користувача');
    }
  };

  const openArchive = (v: boolean) => {
    setShowForm(false);
    setEditId(null);
    setArchive(v);
  };

  const handleEdit = (u: any) => {
    setEditId(u.id);
    setForm({ name: u.name, login: u.login, password: '', role: u.role, exchangePointId: u.exchangePointId ? String(u.exchangePointId) : '' });
   
    setShowForm(true);
  };

  return (
    <div className="space-y-4">
      {toast && (
        <div role="status" onClick={() => setToast(null)}
          className={`fixed top-16 right-4 z-50 w-80 rounded-lg shadow-lg px-4 py-3 text-sm cursor-pointer border ${
            toast.ok ? 'bg-green-50 border-green-300 text-green-800' : 'bg-red-50 border-red-300 text-red-800'}`}>
          {toast.ok ? '✓ ' : '✕ '}{toast.text}
        </div>
      )}
      {confirmUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setConfirmUser(null)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-sm mx-4 p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="text-center">
              <div className="text-xs font-semibold text-gray-900 uppercase tracking-wider mb-1">Видалення користувача</div>
              <div className="text-xl font-bold text-gray-800">{confirmUser.name}</div>
              <div className="text-sm text-gray-500">{confirmUser.login} · {ROLE_LABEL[confirmUser.role]}</div>
            </div>
            <p className="bg-gray-50 rounded-xl p-3 text-sm text-gray-600 text-center">
              Якщо в користувача є робоча історія (зміни, операції тощо) — його буде переміщено в архів, а не видалено.
            </p>
            <div className="flex gap-2 pt-1">
              <button onClick={() => setConfirmUser(null)}
                className="flex-1 py-2 rounded-lg border border-gray-300 text-gray-700 font-medium text-sm hover:bg-gray-50 transition">
                Скасувати
              </button>
              <button onClick={handleDelete} autoFocus
                className="flex-1 py-2 rounded-lg bg-red-600 text-white font-medium text-sm hover:bg-red-700 transition">
                Видалити
              </button>
            </div>
          </div>
        </div>
      )}
      {archive ? (
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">Архів користувачів</h3>
          <button onClick={() => openArchive(false)} className="text-blue-600 text-sm hover:underline">
            ← Користувачі
          </button>
        </div>
      ) : (
      <div className="flex justify-end">
        <button
          onClick={() => { setShowForm(true); setEditId(null); setForm(EMPTY_FORM); }}
          className="bg-blue-700 text-white px-4 py-2 rounded-lg text-sm font-medium"
        >
          + Новий користувач
        </button>
      </div>
      )}

      {showForm && !archive && (
        <div className="bg-white rounded-xl shadow p-5 space-y-3">
          <h3 className="font-semibold">{editId ? 'Редагувати' : 'Новий'} користувач</h3>
          <div className="space-y-3">
            <div>
              <label className="block text-xs text-gray-600 mb-1">ПІБ</label>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400" />
            </div>
            <div>
              <label className="block text-xs text-gray-600 mb-1">Логін</label>
              <input value={form.login} onChange={(e) => setForm({ ...form, login: e.target.value })}
                className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400" />
            </div>
            <div>
              <label className="block text-xs text-gray-600 mb-1">Пароль {editId && '(залишити порожнім = не змінювати)'}</label>
              <PasswordInput key={editId ?? 'new'} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })}
                className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400" />
            </div>
            <div>
              <label className="block text-xs text-gray-600 mb-1">Роль</label>
              <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}
                className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400">
                {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs text-gray-600 mb-1">Точка обміну</label>
              <select value={form.exchangePointId} onChange={(e) => setForm({ ...form, exchangePointId: e.target.value })}
                className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400">
                <option value="">— будь-яка —</option>
                {points.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
          </div>
          {error && <p className="text-red-500 text-sm">{error}</p>}
          <div className="flex gap-2">
            <button onClick={handleSubmit} disabled={loading}
              className="bg-blue-700 text-white px-4 py-2 rounded-lg text-sm font-medium disabled:opacity-50">
              {loading ? '...' : editId ? 'Зберегти' : 'Створити'}
            </button>
            <button onClick={() => setShowForm(false)} className="bg-gray-200 text-gray-700 px-4 py-2 rounded-lg text-sm">
              Скасувати
            </button>
          </div>
        </div>
      )}

      <div className="bg-white rounded-xl shadow p-5">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-gray-500 border-b">
              <th className="pb-2">Ім'я</th>
              <th className="pb-2">Логін</th>
              <th className="pb-2">Роль</th>
              <th className="pb-2">Точка</th>
              <th className="pb-2 w-20"></th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className="border-b last:border-0">
                <td className="py-2 font-medium">{u.name}</td>
                <td className="py-2 text-gray-500">{u.login}</td>
                <td className="py-2">
                  <span className="bg-gray-100 px-2 py-0.5 rounded text-xs">{ROLE_LABEL[u.role]}</span>
                </td>
                <td className="py-2 text-gray-500 text-xs">{u.exchangePoint?.name || '—'}</td>
                <td className="py-2">
                  {archive ? (
                    <button onClick={() => handleRestore(u)} className="text-blue-600 text-xs hover:underline whitespace-nowrap">
                      Відновити
                    </button>
                  ) : (
                  <div className="flex gap-1">
                    <button onClick={() => handleEdit(u)} className="text-blue-600 text-xs touch:text-base touch:p-2 hover:underline">✎</button>
                    <button onClick={() => setConfirmUser(u)} className="text-red-500 text-xs touch:text-base touch:p-2 hover:underline ml-1">✕</button>
                  </div>
                  )}
                </td>
              </tr>
            ))}
            {users.length === 0 && (
              <tr><td colSpan={5} className="py-6 text-center text-gray-400">
                {archive ? 'Архів порожній' : 'Немає користувачів'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {!archive && (
        <div className="flex justify-end">
          <button onClick={() => openArchive(true)} className="text-blue-600 text-sm hover:underline">
            Архів користувачів
          </button>
        </div>
      )}
    </div>
  );
}
