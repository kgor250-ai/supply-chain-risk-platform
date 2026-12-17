import { useEffect, useState, type FormEvent } from 'react';
import { apiRequest, type SessionUser } from '../api/client';
import { ErrorBanner } from '../components/StateViews';

interface DemoAccount {
  email: string;
  display_name: string;
  role: string;
  can_approve: number;
  approval_limit_inr: number;
  site_codes: string;
}

export function LoginPage({ onSuccess }: { onSuccess: (user: SessionUser) => void }) {
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');
  const [email, setEmail] = useState('buyer@apex-pilot.local');
  const [password, setPassword] = useState('PilotDemo!2026');
  const [displayName, setDisplayName] = useState('');
  const [regRole, setRegRole] = useState('contractor');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([]);

  useEffect(() => {
    apiRequest<{ enabled: boolean; accounts: DemoAccount[] }>('/auth/demo-accounts')
      .then((res) => {
        if (res.enabled) setDemoAccounts(res.accounts);
      })
      .catch(() => {});
  }, []);

  const submitLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    if (!email.trim() || !password) {
      setError(new Error('Enter both email and password.'));
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ user: SessionUser }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), password }),
      });
      onSuccess(res.user);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const submitRegister = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ message: string; status: string; verificationToken: string }>('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ email, displayName, password, role: regRole }),
      });
      setInfoMsg(`${res.message} (Status: ${res.status})`);
      setMode('login');
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const requestReset = async () => {
    setError(null);
    setInfoMsg(null);
    try {
      const res = await apiRequest<{ message: string; resetToken?: string }>('/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      if (res.resetToken) setResetToken(res.resetToken);
      setInfoMsg(`${res.message}${res.resetToken ? ` Dev token populated below.` : ''}`);
    } catch (err) {
      setError(err);
    }
  };

  const submitReset = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    try {
      const res = await apiRequest<{ message: string }>('/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token: resetToken, newPassword }),
      });
      setInfoMsg(res.message);
      setMode('login');
    } catch (err) {
      setError(err);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 50%, #134e4a 100%)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        style={{
          width: 'min(960px, 100%)',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))',
          gap: 20,
          alignItems: 'stretch',
        }}
      >
        <div className="card" style={{ padding: 28, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div>
            <span className="badge badge-teal">V1.0 Enterprise Supply Chain &amp; Risk Platform</span>
            <h1 style={{ margin: '10px 0 4px 0', fontSize: 22 }}>Apex Supply Chain Control Tower</h1>
            <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13 }}>
              Centralized platform for Government Departments, Contractors, Suppliers, Logistics Managers, Analysts, and Administrators.
            </p>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className={`btn btn-sm ${mode === 'login' ? 'btn-primary' : ''}`} onClick={() => setMode('login')}>
              Sign In
            </button>
            <button type="button" className={`btn btn-sm ${mode === 'register' ? 'btn-primary' : ''}`} onClick={() => setMode('register')}>
              Register
            </button>
            <button type="button" className={`btn btn-sm ${mode === 'reset' ? 'btn-primary' : ''}`} onClick={() => setMode('reset')}>
              Reset Password
            </button>
          </div>

          <ErrorBanner error={error} />
          {infoMsg && <div className="banner banner-ok">{infoMsg}</div>}

          {mode === 'login' && (
            <form onSubmit={submitLogin} className="form-grid">
              <div className="field">
                <label htmlFor="login-email">Organization Email</label>
                <input id="login-email" type="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" />
              </div>
              <div className="field">
                <label htmlFor="login-password">Password</label>
                <input id="login-password" type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
              </div>
              <button type="submit" className="btn btn-primary" disabled={loading} style={{ marginTop: 4 }}>
                {loading ? 'Signing in...' : 'Sign In'}
              </button>
            </form>
          )}

          {mode === 'register' && (
            <form onSubmit={submitRegister} className="form-grid">
              <div className="field">
                <label>Full Name</label>
                <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
              </div>
              <div className="field">
                <label>Email</label>
                <input type="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} required />
              </div>
              <div className="field">
                <label>Role</label>
                <select className="select" value={regRole} onChange={(e) => setRegRole(e.target.value)}>
                  <option value="contractor">Contractor</option>
                  <option value="supplier">Supplier</option>
                  <option value="logistics_manager">Logistics Manager</option>
                  <option value="analyst">Analyst</option>
                  <option value="government">Government (Requires Admin Approval)</option>
                </select>
              </div>
              <div className="field">
                <label>Password (min 8 chars)</label>
                <input type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
              </div>
              <button type="submit" className="btn btn-primary" disabled={loading}>Register Account</button>
            </form>
          )}

          {mode === 'reset' && (
            <form onSubmit={submitReset} className="form-grid">
              <div className="field">
                <label>Account Email</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input type="email" className="input" style={{ flex: 1 }} value={email} onChange={(e) => setEmail(e.target.value)} required />
                  <button type="button" className="btn btn-sm" onClick={requestReset}>Request Token</button>
                </div>
              </div>
              <div className="field">
                <label>Reset Token</label>
                <input className="input mono" value={resetToken} onChange={(e) => setResetToken(e.target.value)} required />
              </div>
              <div className="field">
                <label>New Password (min 8 chars)</label>
                <input type="password" className="input" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required minLength={8} />
              </div>
              <button type="submit" className="btn btn-primary">Update Password</button>
            </form>
          )}

          <div style={{ fontSize: 12, color: 'var(--text-muted)', borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}>
            Default pilot password for all seeded demo accounts: <span className="mono">PilotDemo!2026</span>
          </div>
        </div>

        {demoAccounts.length > 0 && (
          <div className="card" style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 15 }}>Seeded V1.0 &amp; Pilot Personas (Dev Only)</h2>
              <p style={{ margin: '2px 0 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
                Click any persona to populate credentials for role &amp; site-scope verification.
              </p>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 390, overflowY: 'auto' }}>
              {demoAccounts.map((acc) => (
                <button
                  key={acc.email}
                  type="button"
                  className="btn"
                  style={{
                    justifyContent: 'space-between',
                    textAlign: 'left',
                    padding: '8px 10px',
                    background: email === acc.email ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    borderColor: email === acc.email ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  }}
                  onClick={() => {
                    setEmail(acc.email);
                    setPassword('PilotDemo!2026');
                    setMode('login');
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 12.5 }}>{acc.display_name}</div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {acc.email} · Sites: {acc.site_codes || 'None'}
                    </div>
                  </div>
                  <span className="badge badge-low">{acc.role}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
