import { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { apiRequest, setCsrfToken, type SessionUser } from './api/client';
import { AppShell } from './components/AppShell';
import { LoadingState } from './components/StateViews';
import { AdminPage } from './pages/AdminPage';
import { ApprovalsPage } from './pages/ApprovalsPage';
import { DashboardPage } from './pages/DashboardPage';
import { ExceptionDetailPage } from './pages/ExceptionDetailPage';
import { ExceptionsPage } from './pages/ExceptionsPage';
import { ImportsPage } from './pages/ImportsPage';
import { InventoryPage } from './pages/InventoryPage';
import { LoginPage } from './pages/LoginPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { OrganizationsPage } from './pages/OrganizationsPage';
import { PlanningPage } from './pages/PlanningPage';
import { ProcurementPage } from './pages/ProcurementPage';
import { ProfilePage } from './pages/ProfilePage';
import { PurchaseOrderDetailPage } from './pages/PurchaseOrderDetailPage';
import { ReportsPage } from './pages/ReportsPage';
import { ShipmentDetailPage } from './pages/ShipmentDetailPage';
import { ShipmentsPage } from './pages/ShipmentsPage';
import { SupplierDetailPage } from './pages/SupplierDetailPage';
import { SuppliersPage } from './pages/SuppliersPage';
import { WarehousesPage } from './pages/WarehousesPage';

const ROUTE_TITLES: Array<{ prefix: string; title: string }> = [
  { prefix: '/dashboard', title: 'Supply Chain Control Tower' },
  { prefix: '/organizations', title: 'Organizations, Verification & Projects' },
  { prefix: '/exceptions', title: 'Risk Intelligence & Exception Center' },
  { prefix: '/approvals', title: 'Decision Approvals & Execution' },
  { prefix: '/procurement', title: 'Procurement, PRs, RFQs & Receipts' },
  { prefix: '/suppliers', title: 'Suppliers, Comparisons & Catalog' },
  { prefix: '/inventory', title: 'Inventory & Stock Ledger' },
  { prefix: '/warehouses', title: 'Warehouse Management System (WMS)' },
  { prefix: '/shipments', title: 'Transportation & Fleet (TMS)' },
  { prefix: '/planning', title: 'Demand Signals & Forecasting' },
  { prefix: '/imports', title: 'CSV Ingestion & Replay' },
  { prefix: '/reports', title: 'Analytics, Reports & Exports' },
  { prefix: '/profile', title: 'User Profile, MFA & Permissions' },
  { prefix: '/admin', title: 'Super Admin, Thresholds & Auth Monitor' },
];

function getDefaultRouteForRole(role: string): string {
  switch (role) {
    case 'operations_approver':
      return '/approvals';
    case 'planner':
      return '/planning';
    case 'warehouse_operator':
      return '/warehouses';
    case 'logistics_coordinator':
    case 'logistics_manager':
      return '/shipments';
    case 'platform_admin':
    case 'super_admin':
      return '/dashboard';
    case 'supplier':
      return '/procurement';
    case 'government':
      return '/organizations';
    default:
      return '/dashboard';
  }
}

function AuthenticatedApp({
  user,
  onLogout,
  onUserUpdate,
}: {
  user: SessionUser;
  onLogout: () => Promise<void>;
  onUserUpdate: (u: SessionUser) => void;
}) {
  const location = useLocation();
  const title =
    ROUTE_TITLES.find((r) => location.pathname.startsWith(r.prefix))?.title ??
    'Supply Chain Control Tower';
  const defaultRoute = getDefaultRouteForRole(user.role);

  return (
    <AppShell user={user} onLogout={onLogout} title={title}>
      <Routes>
        <Route path="/" element={<Navigate to={defaultRoute} replace />} />
        <Route path="/dashboard" element={<DashboardPage user={user} />} />
        <Route path="/organizations" element={<OrganizationsPage user={user} />} />
        <Route path="/exceptions" element={<ExceptionsPage user={user} />} />
        <Route path="/exceptions/:id" element={<ExceptionDetailPage user={user} />} />
        <Route path="/approvals" element={<ApprovalsPage user={user} />} />
        <Route path="/procurement" element={<ProcurementPage user={user} />} />
        <Route path="/procurement/:id" element={<PurchaseOrderDetailPage user={user} />} />
        <Route path="/suppliers" element={<SuppliersPage user={user} />} />
        <Route path="/suppliers/:id" element={<SupplierDetailPage user={user} />} />
        <Route path="/inventory" element={<InventoryPage user={user} />} />
        <Route path="/warehouses" element={<WarehousesPage user={user} />} />
        <Route path="/shipments" element={<ShipmentsPage user={user} />} />
        <Route path="/shipments/:id" element={<ShipmentDetailPage user={user} />} />
        <Route path="/planning" element={<PlanningPage user={user} />} />
        <Route path="/imports" element={<ImportsPage user={user} />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/profile" element={<ProfilePage user={user} onUserUpdate={onUserUpdate} />} />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="*" element={<Navigate to={defaultRoute} replace />} />
      </Routes>
    </AppShell>
  );
}

export function App() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    apiRequest<{ user: SessionUser }>('/me')
      .then((res) => {
        setCsrfToken(res.user.csrfToken);
        setUser(res.user);
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => setChecking(false));
  }, []);

  const handleLogin = (loggedInUser: SessionUser) => {
    setCsrfToken(loggedInUser.csrfToken);
    setUser(loggedInUser);
  };

  const handleLogout = async () => {
    await apiRequest('/auth/logout', { method: 'POST', body: JSON.stringify({}) }).catch(() => {});
    setCsrfToken('');
    setUser(null);
  };

  if (checking) {
    return (
      <div style={{ padding: 40, maxWidth: 480, margin: '80px auto' }}>
        <LoadingState label="Restoring session..." />
      </div>
    );
  }

  return (
    <BrowserRouter>
      {user ? (
        user.onboardingRequired ? (
          <Routes>
            <Route
              path="/onboarding"
              element={<OnboardingPage user={user} onCompleted={handleLogin} onLogout={handleLogout} />}
            />
            <Route path="*" element={<Navigate to="/onboarding" replace />} />
          </Routes>
        ) : (
          <Routes>
            <Route path="/login" element={<Navigate to={getDefaultRouteForRole(user.role)} replace />} />
            <Route path="/onboarding" element={<Navigate to={getDefaultRouteForRole(user.role)} replace />} />
            <Route path="/*" element={<AuthenticatedApp user={user} onLogout={handleLogout} onUserUpdate={handleLogin} />} />
          </Routes>
        )
      ) : (
        <Routes>
          <Route path="/login" element={<LoginPage onSuccess={handleLogin} />} />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      )}
    </BrowserRouter>
  );
}
export default App;
