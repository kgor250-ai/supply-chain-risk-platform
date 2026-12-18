import { useEffect, useState, type FormEvent } from 'react';
import { apiRequest, ApiError, type SessionUser } from '../api/client';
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
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState('');

  // Registration fields
  const [displayName, setDisplayName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [regRole, setRegRole] = useState('contractor');
  const [regPhone, setRegPhone] = useState('');
  const [regDepartment, setRegDepartment] = useState('');
  const [regCompany, setRegCompany] = useState('');
  const [regAddress, setRegAddress] = useState('');
  const [regCity, setRegCity] = useState('');
  const [regState, setRegState] = useState('');
  const [regPinCode, setRegPinCode] = useState('');

  // Email verification & password reset
  const [pendingVerifyToken, setPendingVerifyToken] = useState<string | null>(null);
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

  const switchMode = (nextMode: 'login' | 'register' | 'reset') => {
    setMode(nextMode);
    setError(null);
    setInfoMsg(null);
    setMfaRequired(false);
    setMfaCode('');
    if (nextMode === 'register' && email === 'buyer@apex-pilot.local') {
      setRegEmail('');
      setRegPassword('');
      setRegConfirmPassword('');
    }
  };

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
        body: JSON.stringify({
          email: email.trim(),
          password,
          mfaCode: mfaRequired ? mfaCode.trim() : undefined,
        }),
      });
      onSuccess(res.user);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'MFA_REQUIRED') {
        setMfaRequired(true);
      }
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const submitRegister = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    if (regDisplayNameInvalid(displayName)) {
      setError(new Error('Full name must be at least 2 characters.'));
      return;
    }
    if (regPassword.length < 8) {
      setError(new Error('Password must be at least 8 characters.'));
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setError(new Error('Password and confirmation password do not match.'));
      return;
    }
    if (regPinCode.trim() && !/^[0-9]{4,10}$/.test(regPinCode.trim())) {
      setError(new Error('PIN / postal code must be 4-10 digits.'));
      return;
    }

    setLoading(true);
    try {
      const res = await apiRequest<{
        message: string;
        status: string;
        verificationToken: string;
        email: string;
      }>('/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          email: regEmail.trim(),
          displayName: displayName.trim(),
          password: regPassword,
          role: regRole,
          phone: regPhone.trim() || undefined,
          department: regDepartment.trim() || undefined,
          companyName: regCompany.trim() || undefined,
          address: regAddress.trim() || undefined,
          city: regCity.trim() || undefined,
          state: regState.trim() || undefined,
          pinCode: regPinCode.trim() || undefined,
        }),
      });
      setPendingVerifyToken(res.verificationToken);
      setEmail(res.email);
      setPassword('');
      setDisplayName('');
      setRegEmail('');
      setRegPassword('');
      setRegConfirmPassword('');
      setRegPhone('');
      setRegDepartment('');
      setRegCompany('');
      setRegAddress('');
      setRegCity('');
      setRegState('');
      setRegPinCode('');
      setInfoMsg(`${res.message} (Status: ${res.status})`);
      setMode('login');
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const verifyEmailNow = async () => {
    if (!pendingVerifyToken) return;
    setError(null);
    setLoading(true);
    try {
      await apiRequest('/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token: pendingVerifyToken }),
      });
      setPendingVerifyToken(null);
      setInfoMsg('Email verified! You can now sign in with your registered credentials.');
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const requestReset = async () => {
    setError(null);
    setInfoMsg(null);
    if (!email.trim()) {
      setError(new Error('Enter your account email first.'));
      return;
    }
    try {
      const res = await apiRequest<{ message: string; resetToken?: string }>('/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim() }),
      });
      if (res.resetToken) setResetToken(res.resetToken);
      setInfoMsg(`${res.message}${res.resetToken ? ' Token populated below.' : ''}`);
    } catch (err) {
      setError(err);
    }
  };

  const submitReset = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    if (newPassword.length < 8) {
      setError(new Error('New password must be at least 8 characters.'));
      return;
    }
    try {
      const res = await apiRequest<{ message: string }>('/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token: resetToken.trim(), newPassword }),
      });
      setResetToken('');
      setNewPassword('');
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
          width: 'min(1040px, 100%)',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(330px, 1fr))',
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

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className={`btn btn-sm ${mode === 'login' ? 'btn-primary' : ''}`} onClick={() => switchMode('login')}>
              Sign In
            </button>
            <button type="button" className={`btn btn-sm ${mode === 'register' ? 'btn-primary' : ''}`} onClick={() => switchMode('register')}>
              Register
            </button>
            <button type="button" className={`btn btn-sm ${mode === 'reset' ? 'btn-primary' : ''}`} onClick={() => switchMode('reset')}>
              Reset Password
            </button>
          </div>

          <ErrorBanner error={error} />
          {infoMsg && <div className="banner banner-ok">{infoMsg}</div>}

          {pendingVerifyToken && mode === 'login' && (
            <div className="banner banner-info" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <span style={{ fontSize: 12 }}>
                Verification Token: <span className="mono">{pendingVerifyToken}</span>
              </span>
              <button type="button" className="btn btn-primary btn-sm" disabled={loading} onClick={verifyEmailNow}>
                Verify Email Now
              </button>
            </div>
          )}

          {mode === 'login' && (
            <form onSubmit={submitLogin} className="form-grid">
              <div className="field">
                <label htmlFor="login-email">Organization Email</label>
                <input
                  id="login-email"
                  type="email"
                  className="input"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="username"
                />
              </div>
              <div className="field">
                <label htmlFor="login-password">Password</label>
                <input
                  id="login-password"
                  type="password"
                  className="input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                />
              </div>
              {mfaRequired && (
                <div className="field">
                  <label htmlFor="login-mfa">6-Digit MFA Verification Code</label>
                  <input
                    id="login-mfa"
                    className="input mono"
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                    placeholder="Enter 6-digit code (pilot demo: 123456)"
                    required
                  />
                </div>
              )}
              <button type="submit" className="btn btn-primary" disabled={loading} style={{ marginTop: 4 }}>
                {loading ? 'Signing in...' : 'Sign In'}
              </button>
            </form>
          )}

          {mode === 'register' && (
            <form onSubmit={submitRegister} className="form-grid">
              <div className="two-col">
                <div className="field">
                  <label htmlFor="reg-name">Full Name *</label>
                  <input id="reg-name" className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
                </div>
                <div className="field">
                  <label htmlFor="reg-email">Email *</label>
                  <input id="reg-email" type="email" className="input" value={regEmail} onChange={(e) => setRegEmail(e.target.value)} required />
                </div>
              </div>
              <div className="two-col">
                <div className="field">
                  <label htmlFor="reg-phone">Phone Number</label>
                  <input id="reg-phone" className="input" value={regPhone} onChange={(e) => setRegPhone(e.target.value)} placeholder="+91-9800000000" />
                </div>
                <div className="field">
                  <label htmlFor="reg-role">Role *</label>
                  <select id="reg-role" className="select" value={regRole} onChange={(e) => setRegRole(e.target.value)}>
                    <option value="contractor">Contractor</option>
                    <option value="supplier">Supplier</option>
                    <option value="logistics_manager">Logistics Manager</option>
                    <option value="analyst">Analyst</option>
                    <option value="government">Government (Requires Admin Approval)</option>
                  </select>
                </div>
              </div>
              <div className="two-col">
                <div className="field">
                  <label htmlFor="reg-company">Company / Organization</label>
                  <input id="reg-company" className="input" value={regCompany} onChange={(e) => setRegCompany(e.target.value)} placeholder="e.g. Horizon Infra Pvt Ltd" />
                </div>
                <div className="field">
                  <label htmlFor="reg-dept">Department</label>
                  <input id="reg-dept" className="input" value={regDepartment} onChange={(e) => setRegDepartment(e.target.value)} placeholder="e.g. Procurement" />
                </div>
              </div>
              <div className="field">
                <label htmlFor="reg-address">Registered Address</label>
                <input id="reg-address" className="input" value={regAddress} onChange={(e) => setRegAddress(e.target.value)} placeholder="Street / Industrial Park" />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 110px', gap: 10 }}>
                <div className="field">
                  <label htmlFor="reg-city">City</label>
                  <input id="reg-city" className="input" value={regCity} onChange={(e) => setRegCity(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="reg-state">State</label>
                  <input id="reg-state" className="input" value={regState} onChange={(e) => setRegState(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="reg-pin">PIN Code</label>
                  <input id="reg-pin" className="input mono" value={regPinCode} onChange={(e) => setRegPinCode(e.target.value)} />
                </div>
              </div>
              <div className="two-col">
                <div className="field">
                  <label htmlFor="reg-pass">Password (min 8 chars) *</label>
                  <input id="reg-pass" type="password" className="input" value={regPassword} onChange={(e) => setRegPassword(e.target.value)} required minLength={8} />
                </div>
                <div className="field">
                  <label htmlFor="reg-pass-confirm">Confirm Password *</label>
                  <input id="reg-pass-confirm" type="password" className="input" value={regConfirmPassword} onChange={(e) => setRegConfirmPassword(e.target.value)} required minLength={8} />
                </div>
              </div>
              <button type="submit" className="btn btn-primary" disabled={loading}>
                {loading ? 'Registering...' : 'Register Account'}
              </button>
            </form>
          )}

          {mode === 'reset' && (
            <form onSubmit={submitReset} className="form-grid">
              <div className="field">
                <label htmlFor="reset-email">Account Email</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input id="reset-email" type="email" className="input" style={{ flex: 1 }} value={email} onChange={(e) => setEmail(e.target.value)} required />
                  <button type="button" className="btn btn-sm" onClick={requestReset}>Request Token</button>
                </div>
              </div>
              <div className="field">
                <label htmlFor="reset-token">Reset Token</label>
                <input id="reset-token" className="input mono" value={resetToken} onChange={(e) => setResetToken(e.target.value)} required />
              </div>
              <div className="field">
                <label htmlFor="reset-new-pass">New Password (min 8 chars)</label>
                <input id="reset-new-pass" type="password" className="input" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required minLength={8} />
              </div>
              <button type="submit" className="btn btn-primary">Update Password</button>
            </form>
          )}

          <div style={{ fontSize: 12, color: 'var(--text-muted)', borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}>
            Default pilot password for seeded demo accounts: <span className="mono">PilotDemo!2026</span>
          </div>
        </div>

        {demoAccounts.length > 0 && (
          <div className="card" style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 15 }}>Seeded V1.0 &amp; Pilot Personas (Demo Only)</h2>
              <p style={{ margin: '2px 0 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
                Click any seeded persona to populate credentials for role &amp; site-scope testing. Registered users remain separate.
              </p>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 480, overflowY: 'auto' }}>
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
                    setMfaRequired(false);
                    setMfaCode('');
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

function regDisplayNameInvalid(name: string): boolean {
  return name.trim().length < 2;
}
