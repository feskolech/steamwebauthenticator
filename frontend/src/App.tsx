import { Navigate, Route, Routes } from 'react-router-dom';
import { AdminRoute, ProtectedRoute } from './components/ProtectedRoute';
import { AccountPage } from './features/accounts/AccountPage';
import { AccountsPage } from './features/accounts/AccountsPage';
import { ActivityPage } from './features/activity/ActivityPage';
import { CodesPage } from './features/codes/CodesPage';
import { InboxPage } from './features/inbox/InboxPage';
import { AppLayout } from './layouts/AppLayout';
import { AdminPage } from './pages/AdminPage';
import { LoginPage } from './pages/LoginPage';
import { SettingsPage } from './pages/SettingsPage';

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />

      <Route element={<ProtectedRoute />}>
        <Route element={<AppLayout />}>
          <Route path="/inbox" element={<InboxPage />} />
          <Route path="/codes" element={<CodesPage />} />
          <Route path="/accounts" element={<AccountsPage />} />
          <Route path="/accounts/:id" element={<AccountPage />} />
          <Route path="/logs" element={<ActivityPage />} />
          <Route path="/settings" element={<SettingsPage />} />

          <Route element={<AdminRoute />}>
            <Route path="/admin" element={<AdminPage />} />
          </Route>
        </Route>
      </Route>

      {/* Also covers /dashboard links from older messages and installed shortcuts. */}
      <Route path="*" element={<Navigate to="/inbox" replace />} />
    </Routes>
  );
}
