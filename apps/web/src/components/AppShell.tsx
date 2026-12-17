import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Bell,
  Bot,
  Boxes,
  Building2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Factory,
  FileBarChart,
  FileUp,
  LineChart,
  LogOut,
  Menu,
  Moon,
  Search,
  ShieldCheck,
  Sun,
  Truck,
  UserCog,
  Warehouse,
  X,
} from 'lucide-react';
import { apiRequest, formatDateTimeIst, type SessionUser } from '../api/client';
import { StatusBadge } from './StatusBadge';

interface AppShellProps {
  user: SessionUser;
  onLogout: () => Promise<void>;
  title: string;
  children: ReactNode;
}

interface NotificationItem {
  id: string;
  title: string;
  body: string;
  link_path: string;
  read_at: string | null;
  created_at: string;
}

interface AssistantResponse {
  supported: boolean;
  answer: string;
  asOf: string;
  dataGaps: string[];
  citations: Array<{ label: string; path: string; reason: string }>;
  supportedQueries?: Array<{ intent: string; prompt: string }>;
}

const NAV_ITEMS = [
  { to: '/dashboard', label: 'Control Tower', icon: Activity },
  { to: '/organizations', label: 'Orgs & Projects', icon: Building2 },
  { to: '/exceptions', label: 'Risk Center', icon: AlertTriangle },
  { to: '/approvals', label: 'Approvals', icon: CheckSquare },
  { to: '/procurement', label: 'Procurement & RFQs', icon: ClipboardList },
  { to: '/suppliers', label: 'Suppliers & SKUs', icon: Factory },
  { to: '/inventory', label: 'Inventory', icon: Boxes },
  { to: '/warehouses', label: 'Warehouses (WMS)', icon: Warehouse },
  { to: '/shipments', label: 'Fleet & TMS', icon: Truck },
  { to: '/planning', label: 'Signals & Planning', icon: LineChart },
  { to: '/imports', label: 'CSV Imports', icon: FileUp },
  { to: '/reports', label: 'Reports & Exports', icon: FileBarChart },
  { to: '/profile', label: 'Profile & Security', icon: UserCog },
  { to: '/admin', label: 'Admin & Audit', icon: ShieldCheck, capability: 'admin:manage' },
];

export function AppShell({ user, onLogout, title, children }: AppShellProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [globalSearch, setGlobalSearch] = useState('');
  const [wsConnected, setWsConnected] = useState(false);
  const [lastLiveEvent, setLastLiveEvent] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const [notifOpen, setNotifOpen] = useState(false);
  const [notifs, setNotifs] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantInput, setAssistantInput] = useState('Which POs are likely to miss delivery next week?');
  const [assistantLoading, setAssistantLoading] = useState(false);
  const [assistantRes, setAssistantRes] = useState<AssistantResponse | null>(null);
  const [supportedQueries, setSupportedQueries] = useState<Array<{ intent: string; prompt: string }>>([]);

  const selectedSite = searchParams.get('site_id') ?? 'all';
  const fromDate = searchParams.get('from') ?? '2026-11-16';
  const toDate = searchParams.get('to') ?? '2026-12-13';

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/api/v1/ws`);
    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => setWsConnected(false);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type: string; title?: string };
        if (msg.type !== 'CONNECTED' && msg.title) {
          setLastLiveEvent(`${msg.type}: ${msg.title}`);
        }
      } catch {
        // ignore
      }
    };
    return () => ws.close();
  }, []);

  useEffect(() => {
    apiRequest<{ items: NotificationItem[]; unreadCount: number }>('/notifications')
      .then((res) => {
        setNotifs(res.items);
        setUnreadCount(res.unreadCount);
      })
      .catch(() => {});
  }, [location.pathname]);

  useEffect(() => {
    if (assistantOpen && supportedQueries.length === 0) {
      apiRequest<{ queries: Array<{ intent: string; prompt: string }> }>('/assistant/supported-queries')
        .then((res) => setSupportedQueries(res.queries))
        .catch(() => {});
    }
  }, [assistantOpen, supportedQueries.length]);

  const updateFilter = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (!value || value === 'all') {
      next.delete(key);
    } else {
      next.set(key, value);
    }
    setSearchParams(next, { replace: true });
  };

  const handleMarkRead = async (id: string, linkPath: string) => {
    await apiRequest(`/notifications/${id}/read`, { method: 'POST', body: JSON.stringify({}) }).catch(() => {});
    setNotifs((prev) => prev.map((n) => (n.id === id ? { ...n, read_at: new Date().toISOString() } : n)));
    setUnreadCount((c) => Math.max(0, c - 1));
    setNotifOpen(false);
    navigate(linkPath);
  };

  const runAssistant = async (qText?: string) => {
    const q = (qText ?? assistantInput).trim();
    if (!q) return;
    setAssistantInput(q);
    setAssistantLoading(true);
    try {
      const res = await apiRequest<AssistantResponse>('/assistant/query', {
        method: 'POST',
        body: JSON.stringify({ question: q, siteId: selectedSite }),
      });
      setAssistantRes(res);
    } finally {
      setAssistantLoading(false);
    }
  };

  const submitGlobalSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = globalSearch.trim();
    if (!q) return;
    if (q.toUpperCase().startsWith('PO')) navigate(`/procurement?search=${encodeURIComponent(q)}`);
    else if (q.toUpperCase().startsWith('SKU')) navigate(`/inventory?search=${encodeURIComponent(q)}`);
    else navigate(`/exceptions?search=${encodeURIComponent(q)}`);
  };

  const siteSuffix = searchParams.toString() ? `?${searchParams.toString()}` : '';

  return (
    <div className="app-shell">
      <nav
        className={`nav-rail ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}
        aria-label="Primary Workspace Navigation"
      >
        <div className="nav-brand">
          {!collapsed && (
            <div>
              <div className="nav-brand-title">{user.orgName}</div>
              <div className="nav-brand-sub">V1.0 Enterprise · {user.dataMode}</div>
            </div>
          )}
          <button
            type="button"
            className="btn-icon"
            style={{ color: '#cbd5e1', borderColor: '#334155' }}
            onClick={() => (mobileOpen ? setMobileOpen(false) : setCollapsed((c) => !c))}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {mobileOpen ? <X size={16} /> : collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          </button>
        </div>

        <div className="nav-links">
          {NAV_ITEMS.filter((item) => !item.capability || user.capabilities.includes(item.capability)).map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={`${item.to}${siteSuffix}`}
                className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                title={item.label}
              >
                <Icon size={17} aria-hidden="true" />
                {!collapsed && <span>{item.label}</span>}
              </NavLink>
            );
          })}
        </div>

        {!collapsed && (
          <div className="nav-footer">
            <div style={{ color: '#f8fafc', fontWeight: 600 }}>{user.displayName}</div>
            <div style={{ marginTop: 2 }}>
              Role: <span className="mono">{user.role}</span>
            </div>
            <div>Sites: {user.grantedSites.map((s) => s.code).join(', ')}</div>
            {user.canApprove && (
              <div>Authority: ₹{user.approvalLimitInr.toLocaleString('en-IN')}</div>
            )}
          </div>
        )}
      </nav>

      <div className="main-column">
        <header className="top-bar">
          <div className="top-bar-left">
            <button
              type="button"
              className="btn-icon mobile-menu-btn"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu size={18} />
            </button>
            <div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                Home / {location.pathname.split('/')[1] || 'dashboard'} ·{' '}
                <span style={{ color: wsConnected ? 'var(--ok-text)' : 'var(--text-muted)' }}>
                  {wsConnected ? '● Live WS' : '○ Offline'}
                </span>
              </div>
              <div style={{ fontWeight: 700, fontSize: 16 }}>{title}</div>
            </div>
          </div>

          <div className="top-bar-right">
            <form onSubmit={submitGlobalSearch} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <input
                className="input input-sm"
                style={{ width: 170 }}
                placeholder="Search PO, SKU, risk..."
                aria-label="Global search"
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
              />
              <button type="submit" className="btn btn-sm" aria-label="Search">
                <Search size={14} />
              </button>
            </form>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
              <span style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>Site</span>
              <select
                className="select select-sm"
                aria-label="Site filter"
                value={selectedSite}
                onChange={(e) => updateFilter('site_id', e.target.value)}
              >
                {user.grantedSites.length > 1 && <option value="all">All Permitted Sites</option>}
                {user.grantedSites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
              <span style={{ color: 'var(--text-muted)' }}>From</span>
              <input
                type="date"
                className="input input-sm"
                aria-label="From date"
                value={fromDate}
                onChange={(e) => updateFilter('from', e.target.value)}
              />
            </label>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
              <span style={{ color: 'var(--text-muted)' }}>To</span>
              <input
                type="date"
                className="input input-sm"
                aria-label="To date"
                value={toDate}
                onChange={(e) => updateFilter('to', e.target.value)}
              />
            </label>

            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              aria-label="Toggle light/dark theme"
              title="Toggle light/dark mode"
            >
              {theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
            </button>

            <div style={{ position: 'relative' }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setNotifOpen((o) => !o)}
                aria-label="Notifications"
              >
                <Bell size={15} />
                {unreadCount > 0 && <span className="badge badge-critical">{unreadCount}</span>}
              </button>
              {notifOpen && (
                <div
                  className="card"
                  style={{
                    position: 'absolute',
                    right: 0,
                    top: '110%',
                    width: 340,
                    maxHeight: 380,
                    overflowY: 'auto',
                    zIndex: 40,
                    boxShadow: 'var(--shadow-md)',
                  }}
                >
                  <div className="card-header">
                    <span className="card-title">Notifications</span>
                    <button type="button" className="btn btn-sm" onClick={() => setNotifOpen(false)}>
                      Close
                    </button>
                  </div>
                  {notifs.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>No notifications yet.</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {notifs.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => handleMarkRead(n.id, n.link_path)}
                          style={{
                            textAlign: 'left',
                            padding: 8,
                            borderRadius: 6,
                            border: '1px solid var(--border-subtle)',
                            background: n.read_at ? 'var(--bg-surface)' : 'var(--accent-soft)',
                            color: 'var(--text-primary)',
                            cursor: 'pointer',
                          }}
                        >
                          <div style={{ fontWeight: 600, fontSize: 12.5 }}>{n.title}</div>
                          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>{n.body}</div>
                          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>
                            {formatDateTimeIst(n.created_at)}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <button type="button" className="btn btn-sm" onClick={() => setAssistantOpen(true)}>
              <Bot size={15} />
              <span>Assistant</span>
            </button>

            <button type="button" className="btn btn-sm" onClick={onLogout}>
              <LogOut size={15} />
              <span>Sign out</span>
            </button>
          </div>
        </header>

        {lastLiveEvent && (
          <div className="banner banner-info" style={{ margin: '10px 20px 0 20px' }}>
            <span><strong>Live Event:</strong> {lastLiveEvent}</span>
            <button type="button" className="btn btn-sm" onClick={() => setLastLiveEvent(null)}>Dismiss</button>
          </div>
        )}

        <main className="page-content">{children}</main>
      </div>

      {assistantOpen && (
        <div className="drawer-backdrop" role="dialog" aria-modal="true" aria-label="Read-Only Operational Assistant">
          <div className="drawer-panel">
            <div className="card-header">
              <div>
                <h2 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Bot size={18} /> Operational Assistant (Read-Only)
                </h2>
                <p className="card-subtitle">
                  Evidence-grounded answers filtered to your permitted sites. No write actions.
                </p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setAssistantOpen(false)}>
                Close
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
                Supported Queries
              </div>
              {supportedQueries.map((sq) => (
                <button
                  key={sq.intent}
                  type="button"
                  className="btn btn-sm"
                  style={{ justifyContent: 'flex-start', textAlign: 'left', whiteSpace: 'normal' }}
                  onClick={() => runAssistant(sq.prompt)}
                >
                  {sq.prompt}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                runAssistant();
              }}
              style={{ display: 'flex', gap: 8, marginBottom: 16 }}
            >
              <input
                className="input"
                style={{ flex: 1 }}
                value={assistantInput}
                onChange={(e) => setAssistantInput(e.target.value)}
                placeholder="Ask a supported operational question..."
                aria-label="Assistant question"
              />
              <button type="submit" className="btn btn-primary" disabled={assistantLoading}>
                {assistantLoading ? 'Querying...' : 'Ask'}
              </button>
            </form>

            {assistantRes && (
              <div className="card" style={{ background: 'var(--bg-canvas)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <StatusBadge status={assistantRes.supported ? 'CONFIRMED' : 'STALE'} />
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    As of {formatDateTimeIst(assistantRes.asOf)}
                  </span>
                </div>
                <p style={{ margin: 0, fontSize: 13.5 }}>{assistantRes.answer}</p>

                {assistantRes.dataGaps.length > 0 && (
                  <div className="banner banner-warn">
                    <div>
                      <strong>Data freshness notice:</strong> {assistantRes.dataGaps.join(' ')}
                    </div>
                  </div>
                )}

                {assistantRes.citations.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
                      Linked Source Records
                    </div>
                    {assistantRes.citations.map((c, idx) => (
                      <Link
                        key={idx}
                        to={c.path}
                        onClick={() => setAssistantOpen(false)}
                        style={{
                          padding: 8,
                          background: 'var(--bg-surface)',
                          borderRadius: 6,
                          border: '1px solid var(--border-subtle)',
                          display: 'block',
                        }}
                      >
                        <div style={{ fontWeight: 600, fontSize: 12.5 }}>{c.label}</div>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{c.reason}</div>
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
