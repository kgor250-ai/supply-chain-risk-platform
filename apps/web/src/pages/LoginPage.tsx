import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react';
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

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function LoginPage({ onSuccess }: { onSuccess: (user: SessionUser) => void }) {
  const [authTab, setAuthTab] = useState<'otp' | 'password'>('otp');
  const [otpStep, setOtpStep] = useState<'email' | 'code' | 'mfa'>('email');

  const [email, setEmail] = useState('');
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [mfaChallengeToken, setMfaChallengeToken] = useState('');
  const [mfaCode, setMfaCode] = useState('');

  // Demo / Password sign-in fields
  const [demoEmail, setDemoEmail] = useState('buyer@apex-pilot.local');
  const [demoPassword, setDemoPassword] = useState('PilotDemo!2026');
  const [demoMfaRequired, setDemoMfaRequired] = useState(false);

  const [expiresLeft, setExpiresLeft] = useState(0);
  const [resendLeft, setResendLeft] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([]);
  const [dbWarning, setDbWarning] = useState<string | null>(null);

  const digitRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    apiRequest<{ status: string; code?: string; message?: string }>('/health')
      .then((h) => {
        if (h.status !== 'ok') {
          setDbWarning(h.message ?? 'Database dependency is not configured yet.');
        }
      })
      .catch((err) => {
        if (err instanceof ApiError && err.code === 'DATABASE_NOT_CONFIGURED') {
          setDbWarning(err.message);
        }
      });

    apiRequest<{ enabled: boolean; accounts: DemoAccount[] }>('/auth/demo-accounts')
      .then((res) => {
        if (res.enabled && res.accounts.length > 0) setDemoAccounts(res.accounts);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (otpStep !== 'code') return;
    const t = setInterval(() => {
      setExpiresLeft((prev) => Math.max(0, prev - 1));
      setResendLeft((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(t);
  }, [otpStep]);

  useEffect(() => {
    if (authTab === 'otp' && otpStep === 'code') {
      digitRefs.current[0]?.focus();
    }
  }, [authTab, otpStep]);

  const switchTab = (next: 'otp' | 'password') => {
    setAuthTab(next);
    setError(null);
    setInfoMsg(null);
  };

  const requestOtp = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    setInfoMsg(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail)) {
      setError(new Error('Please enter a valid work email address.'));
      return;
    }

    setLoading(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        email: string;
        expiresInSeconds: number;
        resendCooldownSeconds: number;
        message: string;
      }>('/auth/otp/request', {
        method: 'POST',
        body: JSON.stringify({ email: cleanEmail }),
      });
      setEmail(res.email);
      setOtpDigits(['', '', '', '', '', '']);
      setExpiresLeft(res.expiresInSeconds);
      setResendLeft(res.resendCooldownSeconds);
      setOtpStep('code');
      setInfoMsg(res.message);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const handleDigitChange = (index: number, raw: string) => {
    const clean = raw.replace(/\D/g, '');
    if (!clean) {
      const next = [...otpDigits];
      next[index] = '';
      setOtpDigits(next);
      return;
    }
    const next = [...otpDigits];
    if (clean.length > 1) {
      for (let i = 0; i < 6 && i + index < 6; i++) {
        next[index + i] = clean[i] ?? '';
      }
      setOtpDigits(next);
      digitRefs.current[Math.min(5, index + clean.length)]?.focus();
      return;
    }
    next[index] = clean.slice(-1);
    setOtpDigits(next);
    if (index < 5) {
      digitRefs.current[index + 1]?.focus();
    }
  };

  const handleDigitKeyDown = (index: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !otpDigits[index] && index > 0) {
      digitRefs.current[index - 1]?.focus();
    }
  };

  const handleOtpPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (pasted.length > 0) {
      e.preventDefault();
      const next = ['', '', '', '', '', ''];
      for (let i = 0; i < pasted.length; i++) next[i] = pasted[i];
      setOtpDigits(next);
      digitRefs.current[Math.min(5, pasted.length)]?.focus();
    }
  };

  const submitOtp = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    const code = otpDigits.join('');
    if (!/^\d{6}$/.test(code)) {
      setError(new Error('Enter the complete 6-digit verification code sent to your email.'));
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{
        user?: SessionUser;
        mfaRequired?: boolean;
        challengeToken?: string;
        message?: string;
      }>('/auth/otp/verify', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim().toLowerCase(), otp: code }),
      });

      if (res.mfaRequired && res.challengeToken) {
        setMfaChallengeToken(res.challengeToken);
        setMfaCode('');
        setOtpStep('mfa');
        setInfoMsg(res.message ?? 'Privileged account requires second-factor authenticator verification.');
        return;
      }

      if (res.user) {
        onSuccess(res.user);
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const submitMfa = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!mfaCode.trim()) {
      setError(new Error('Enter your 6-digit authenticator code.'));
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ user: SessionUser }>('/auth/mfa/verify', {
        method: 'POST',
        body: JSON.stringify({ challengeToken: mfaChallengeToken, mfaCode: mfaCode.trim() }),
      });
      onSuccess(res.user);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const submitPasswordLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    if (!demoEmail.trim() || !demoPassword) {
      setError(new Error('Enter both email and password.'));
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ user: SessionUser }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: demoEmail.trim(),
          password: demoPassword,
          mfaCode: demoMfaRequired ? mfaCode.trim() : '123456',
        }),
      });
      onSuccess(res.user);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'MFA_REQUIRED') {
        setDemoMfaRequired(true);
      }
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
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
            <span className="badge badge-teal">V3.0 Enterprise Supply Chain &amp; Risk Platform</span>
            <h1 style={{ margin: '10px 0 4px 0', fontSize: 22 }}>Apex Supply Chain Control Tower</h1>
            <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13 }}>
              Sign in with Email OTP to access your isolated enterprise workspace or register a new organization via 7-step onboarding.
            </p>
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`btn btn-sm ${authTab === 'otp' ? 'btn-primary' : ''}`}
              onClick={() => switchTab('otp')}
            >
              Sign In / Register (Email OTP)
            </button>
            <button
              type="button"
              className={`btn btn-sm ${authTab === 'password' ? 'btn-primary' : ''}`}
              onClick={() => switchTab('password')}
            >
              Demo Sandbox Login
            </button>
          </div>

          {dbWarning && (
            <div className="banner banner-warn">
              <div>
                <strong>Setup Pending:</strong> {dbWarning}
              </div>
            </div>
          )}

          <ErrorBanner error={error} />
          {infoMsg && <div className="banner banner-ok">{infoMsg}</div>}

          {authTab === 'otp' && otpStep === 'email' && (
            <form onSubmit={requestOtp} className="form-grid" noValidate>
              <div className="field">
                <label htmlFor="login-email">Work Email Address *</label>
                <input
                  id="login-email"
                  type="email"
                  className="input"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@company.com"
                  autoComplete="email"
                  autoFocus
                  required
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Enter your email to receive a 6-digit single-use OTP in your inbox (new verified emails continue to Enterprise Onboarding).
                </span>
              </div>

              <button type="submit" className="btn btn-primary" disabled={loading}>
                {loading ? 'Sending OTP to Email...' : 'Send OTP to Email'}
              </button>
            </form>
          )}

          {authTab === 'otp' && otpStep === 'code' && (
            <form onSubmit={submitOtp} className="form-grid">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5 }}>
                <span>
                  OTP sent to <strong className="mono">{email}</strong>
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setOtpStep('email');
                    setError(null);
                    setInfoMsg(null);
                  }}
                >
                  Change email
                </button>
              </div>

              <div className="field">
                <label htmlFor="otp-digit-0">Enter 6-Digit Email OTP *</label>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between' }}>
                  {otpDigits.map((d, idx) => (
                    <input
                      key={idx}
                      id={`otp-digit-${idx}`}
                      ref={(el) => {
                        digitRefs.current[idx] = el;
                      }}
                      type="text"
                      inputMode="numeric"
                      maxLength={1}
                      className="input mono"
                      style={{
                        width: 46,
                        height: 46,
                        textAlign: 'center',
                        fontSize: 19,
                        fontWeight: 700,
                        padding: 0,
                      }}
                      value={d}
                      onChange={(e) => handleDigitChange(idx, e.target.value)}
                      onKeyDown={(e) => handleDigitKeyDown(idx, e)}
                      onPaste={handleOtpPaste}
                      aria-label={`OTP digit ${idx + 1}`}
                    />
                  ))}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>
                  <span>{expiresLeft > 0 ? `Expires in ${formatTimer(expiresLeft)}` : 'OTP expired — request a new code'}</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={resendLeft > 0 || loading}
                    onClick={() => void requestOtp()}
                  >
                    {resendLeft > 0 ? `Resend in ${resendLeft}s` : 'Resend OTP'}
                  </button>
                </div>
              </div>

              <button type="submit" className="btn btn-primary" disabled={loading || expiresLeft === 0}>
                {loading ? 'Verifying OTP...' : 'Verify OTP & Sign In'}
              </button>
            </form>
          )}

          {authTab === 'otp' && otpStep === 'mfa' && (
            <form onSubmit={submitMfa} className="form-grid">
              <div className="field">
                <label htmlFor="mfa-code">Privileged Account Second-Factor Code</label>
                <input
                  id="mfa-code"
                  type="text"
                  inputMode="numeric"
                  className="input mono"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="Enter 6-digit authenticator code"
                  autoFocus
                  required
                />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setOtpStep('email');
                    setError(null);
                  }}
                >
                  Back
                </button>
                <button type="submit" className="btn btn-primary" disabled={loading} style={{ flex: 1 }}>
                  {loading ? 'Verifying...' : 'Complete Sign In'}
                </button>
              </div>
            </form>
          )}

          {authTab === 'password' && (
            <form onSubmit={submitPasswordLogin} className="form-grid">
              <div className="field">
                <label htmlFor="demo-email">Demo Account Email *</label>
                <input
                  id="demo-email"
                  type="email"
                  className="input"
                  value={demoEmail}
                  onChange={(e) => setDemoEmail(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="demo-password">Password *</label>
                <input
                  id="demo-password"
                  type="password"
                  className="input"
                  value={demoPassword}
                  onChange={(e) => setDemoPassword(e.target.value)}
                  required
                />
              </div>
              {demoMfaRequired && (
                <div className="field">
                  <label htmlFor="demo-mfa">MFA Code</label>
                  <input
                    id="demo-mfa"
                    className="input mono"
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                    placeholder="Enter 6-digit authenticator code"
                    required
                  />
                </div>
              )}
              <button type="submit" className="btn btn-primary" disabled={loading}>
                {loading ? 'Signing in...' : 'Sign In (Demo Persona)'}
              </button>
            </form>
          )}

          <div style={{ fontSize: 12, color: 'var(--text-muted)', borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}>
            Standard users sign in via <strong>Passwordless Email OTP</strong> (no password required). Demo personas use <span className="mono">PilotDemo!2026</span> when sandbox demo login is enabled.
          </div>
        </div>

        <div className="card" style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 15 }}>Seeded V1.0 &amp; Pilot Personas (Demo Only)</h2>
            <p style={{ margin: '2px 0 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
              Click any seeded persona to load its role &amp; site scope in Demo Sandbox Login. Registered enterprise users stay isolated in their own organizations.
            </p>
          </div>
          {demoAccounts.length > 0 ? (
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
                    background: demoEmail === acc.email && authTab === 'password' ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    borderColor: demoEmail === acc.email && authTab === 'password' ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  }}
                  onClick={() => {
                    setDemoEmail(acc.email);
                    setDemoPassword('PilotDemo!2026');
                    setDemoMfaRequired(false);
                    setAuthTab('password');
                    setError(null);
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
          ) : (
            <div style={{ padding: 14, borderRadius: 8, background: 'var(--bg-canvas)', border: '1px solid var(--border-subtle)', fontSize: 12.5, color: 'var(--text-secondary)' }}>
              {dbWarning
                ? 'Demo personas and live Email OTP registration appear here automatically once Neon PostgreSQL DATABASE_URL is connected in Vercel Environment Variables.'
                : 'Demo quick-login personas are disabled in this environment. Use Email OTP on the left to sign in or onboard your organization.'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
