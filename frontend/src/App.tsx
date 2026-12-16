import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ShiftHeaderProvider } from './context/ShiftHeaderContext';
import { NumberFormatProvider } from './context/NumberFormatContext';
import LoginPage from './pages/LoginPage';
import CashierPage from './pages/CashierPage';
import AdminPage from './pages/AdminPage';
import ProfilePage from './pages/ProfilePage';
import ForcePasswordChange from './pages/ForcePasswordChange';
import Layout from './components/Layout';

function ProtectedRoute({ children, roles }: { children: React.ReactNode; roles?: string[] }) {
  const { user, isLoading } = useAuth();
  if (isLoading) return <div className="flex items-center justify-center h-screen">Завантаження...</div>;
  if (!user) return <Navigate to="/login" replace />;
  // Поки пароль не змінено — не пускаємо нікуди, крім екрана зміни пароля.
  if (user.mustChangePassword) return <ForcePasswordChange />;
  if (roles && !roles.includes(user.role)) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function HomeRedirect() {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (user.role === 'ADMIN') return <Navigate to="/admin" replace />;
  return <Navigate to="/cashier" replace />;
}

export default function App() {
  return (
    <AuthProvider>
      <NumberFormatProvider>
        <ShiftHeaderProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/" element={<ProtectedRoute><Layout /></ProtectedRoute>}>
                <Route index element={<HomeRedirect />} />
                <Route path="cashier" element={
                  <ProtectedRoute roles={['CASHIER', 'ADMIN']}>
                    <CashierPage />
                  </ProtectedRoute>
                } />
                <Route path="admin/*" element={
                  <ProtectedRoute roles={['ADMIN']}>
                    <AdminPage />
                  </ProtectedRoute>
                } />
                <Route path="profile" element={<ProfilePage />} />
              </Route>
            </Routes>
          </BrowserRouter>
        </ShiftHeaderProvider>
      </NumberFormatProvider>
    </AuthProvider>
  );
}
