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
  const [step, setStep] = useState<'email' | 'otp' | 'mfa'>('email');
  const [email, setEmail] = useState('');
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [mfaChallengeToken, setMfaChallengeToken] = useState('');
  const [mfaCode, setMfaCode] = useState('');

  const [expiresLeft, setExpiresLeft] = useState(0);
  const [resendLeft, setResendLeft] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([]);
  const [showDemo, setShowDemo] = useState(false);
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
    if (step !== 'otp') return;
    const t = setInterval(() => {
      setExpiresLeft((prev) => Math.max(0, prev - 1));
      setResendLeft((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(t);
  }, [step]);

  useEffect(() => {
    if (step === 'otp') {
      digitRefs.current[0]?.focus();
    }
  }, [step]);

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
      setStep('otp');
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
      const focusIdx = Math.min(5, index + clean.length);
      digitRefs.current[focusIdx]?.focus();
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
      const next = ['','','','','',''];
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
        setStep('mfa');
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

  const loginDemoPersona = async (personaEmail: string) => {
    setError(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ user: SessionUser }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: personaEmail, password: 'PilotDemo!2026', mfaCode: '123456' }),
      });
      onSuccess(res.user);
    } catch (err) {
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
    <div className="login-page">
      <div className="login-box">
        <div style={{ marginBottom: 20 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 6 }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 8,
                background: 'var(--nav-bg)',
                color: '#ffffff',
                display: 'grid',
                placeItems: 'center',
                fontWeight: 800,
                fontSize: 14,
                flexShrink: 0,
              }}
            >
              SC
            </div>
            <div>
              <h1 style={{ fontSize: 18, fontWeight: 700, margin: 0, color: 'var(--text-primary)' }}>
                Supply Chain Intelligence Platform
              </h1>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 2 }}>
                Enterprise Multi-Tenant Control Tower · Passwordless Email OTP
              </div>
            </div>
          </div>
        </div>

        {dbWarning && (
          <div className="banner banner-warn" style={{ marginBottom: 14 }}>
            <div>
              <strong>Setup Pending:</strong> {dbWarning}
            </div>
          </div>
        )}

        <ErrorBanner error={error} />
        {infoMsg && (
          <div className="banner banner-ok" style={{ marginBottom: 12 }}>
            {infoMsg}
          </div>
        )}

        {step === 'email' && (
          <form onSubmit={requestOtp} className="form-grid" noValidate>
            <div className="field">
              <label htmlFor="login-email">Work Email Address</label>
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
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Enter your email to sign in or create an isolated enterprise workspace via 6-digit verification code.
              </span>
            </div>

            <button type="submit" className="btn btn-primary" disabled={loading} style={{ width: '100%' }}>
              {loading ? 'Sending Verification Code...' : 'Continue with Email'}
            </button>

            <div
              style={{
                marginTop: 4,
                padding: '10px 12px',
                borderRadius: 6,
                background: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
                fontSize: 12,
                color: 'var(--text-secondary)',
              }}
            >
              Passwordless security: Single-use 6-digit OTP expires in 5 minutes. New verified emails proceed directly to
              the 7-step Enterprise Onboarding wizard with strict organization isolation.
            </div>
          </form>
        )}

        {step === 'otp' && (
          <form onSubmit={submitOtp} className="form-grid">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5 }}>
              <span>
                Code sent to <strong className="mono">{email}</strong>
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setStep('email');
                  setError(null);
                  setInfoMsg(null);
                }}
              >
                Change email
              </button>
            </div>

            <div className="field">
              <label htmlFor="otp-digit-0">6-Digit Verification Code</label>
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
                      width: 48,
                      height: 48,
                      textAlign: 'center',
                      fontSize: 20,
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
                <span>
                  {expiresLeft > 0 ? `Expires in ${formatTimer(expiresLeft)}` : 'OTP expired — request a new code'}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={resendLeft > 0 || loading}
                  onClick={() => requestOtp()}
                >
                  {resendLeft > 0 ? `Resend in ${resendLeft}s` : 'Resend OTP'}
                </button>
              </div>
            </div>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={loading || expiresLeft === 0}
              style={{ width: '100%' }}
            >
              {loading ? 'Verifying Code...' : 'Verify and Continue'}
            </button>
          </form>
        )}

        {step === 'mfa' && (
          <form onSubmit={submitMfa} className="form-grid">
            <div className="field">
              <label htmlFor="mfa-code">Privileged Account Second-Factor Verification</label>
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
                  setStep('email');
                  setError(null);
                }}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={loading} style={{ flex: 1 }}>
                {loading ? 'Verifying...' : 'Complete Sign-in'}
              </button>
            </div>
          </form>
        )}

        {demoAccounts.length > 0 && (
          <div className="demo-grid" style={{ marginTop: 18 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)' }}>
                Seeded Local Pilot Sandbox (Apex Precision Components)
              </span>
              <button type="button" className="btn btn-sm" onClick={() => setShowDemo((v) => !v)}>
                {showDemo ? 'Hide Personas' : 'Inspect Demo Personas'}
              </button>
            </div>
            {showDemo && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 6, marginTop: 8 }}>
                {demoAccounts.map((acc) => (
                  <button
                    key={acc.email}
                    type="button"
                    className="demo-pill"
                    disabled={loading}
                    onClick={() => loginDemoPersona(acc.email)}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong>{acc.role}</strong>
                      <span className="mono" style={{ fontSize: 10 }}>
                        {acc.site_codes}
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{acc.display_name}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
