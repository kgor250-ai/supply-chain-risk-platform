import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react';
import { apiRequest, ApiError, type SessionUser } from '../api/client';
import { ErrorBanner } from '../components/StateViews';

interface AuthProvidersInfo {
  googleEnabled: boolean;
  emailOtpEnabled: boolean;
  emailOtpRequired?: boolean;
  emailProvider: 'GMAIL_API' | 'RESEND' | 'NONE';
  demoLoginEnabled: boolean;
}

interface DemoAccount {
  email: string;
  display_name: string;
  role: string;
  site_codes: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function sanitizePublicAuthError(err: unknown, fallback: string): Error {
  if (err instanceof ApiError) {
    if (err.code === 'DATABASE_NOT_CONFIGURED' || err.code === 'DB_UNAVAILABLE') {
      return new Error('Authentication service is temporarily unavailable. Please try again shortly.');
    }
    if (err.code === 'EMAIL_PROVIDER_NOT_CONFIGURED' || err.code === 'EMAIL_TOKEN_REVOKED') {
      return new Error('Verification email delivery is currently unavailable. Please contact your administrator.');
    }
    return err;
  }
  return err instanceof Error ? err : new Error(fallback);
}

function GoogleLogoSvg() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.29c-.24-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.09c.95-2.85 3.6-4.96 6.72-4.96z"
      />
    </svg>
  );
}

function EyeToggleIcon({ visible }: { visible: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      {visible ? (
        <>
          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
          <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
          <line x1="1" y1="1" x2="23" y2="23" />
        </>
      ) : (
        <>
          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
          <circle cx="12" cy="12" r="3" />
        </>
      )}
    </svg>
  );
}

export function LoginPage({ onSuccess }: { onSuccess: (user: SessionUser) => void }) {
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');

  // Sign In state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loginStage, setLoginStage] = useState<'credentials' | 'otp' | 'otp_only_email' | 'mfa'>('credentials');
  const [loginChallengeToken, setLoginChallengeToken] = useState('');
  const [mfaChallengeToken, setMfaChallengeToken] = useState('');
  const [mfaCode, setMfaCode] = useState('');

  // Register state
  const [regStage, setRegStage] = useState<'form' | 'otp'>('form');
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regCompany, setRegCompany] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [regIncludeSamples, setRegIncludeSamples] = useState(true);
  const [showRegPassword, setShowRegPassword] = useState(false);

  // Forgot password state
  const [resetStage, setResetStage] = useState<'email' | 'verify'>('email');
  const [resetEmail, setResetEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);

  // Shared 6-digit OTP boxes + timer
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [expiresLeft, setExpiresLeft] = useState(0);
  const [resendLeft, setResendLeft] = useState(0);
  const digitRefs = useRef<Array<HTMLInputElement | null>>([]);

  const [loading, setLoading] = useState(false);
  const [googleRedirecting, setGoogleRedirecting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [serviceUnavailable, setServiceUnavailable] = useState(false);
  const [providers, setProviders] = useState<AuthProvidersInfo>({
    googleEnabled: false,
    emailOtpEnabled: false,
    emailOtpRequired: false,
    emailProvider: 'NONE',
    demoLoginEnabled: false,
  });
  const [devSandboxAccounts, setDevSandboxAccounts] = useState<DemoAccount[]>([]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authErr = params.get('auth_error');
    const mfaTok = params.get('mfa_challenge');
    const mfaEmail = params.get('email');

    if (authErr) {
      setError(new Error(authErr));
      window.history.replaceState({}, '', '/login');
    } else if (mfaTok) {
      setMfaChallengeToken(mfaTok);
      if (mfaEmail) setEmail(mfaEmail);
      setLoginStage('mfa');
      setInfoMsg('Privileged account requires second-factor authenticator verification.');
      window.history.replaceState({}, '', '/login');
    }

    apiRequest<{ status: string }>('/health')
      .then((h) => {
        if (h.status !== 'ok') setServiceUnavailable(true);
      })
      .catch(() => {
        setServiceUnavailable(true);
      });

    apiRequest<AuthProvidersInfo>('/auth/providers')
      .then((p) => {
        setProviders(p);
        if (p.demoLoginEnabled) {
          return apiRequest<{ enabled: boolean; accounts: DemoAccount[] }>('/auth/demo-accounts')
            .then((d) => {
              if (d.enabled && d.accounts.length > 0) setDevSandboxAccounts(d.accounts);
            })
            .catch(() => {});
        }
        return undefined;
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (expiresLeft <= 0 && resendLeft <= 0) return;
    const t = setInterval(() => {
      setExpiresLeft((prev) => Math.max(0, prev - 1));
      setResendLeft((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(t);
  }, [expiresLeft, resendLeft]);

  const resetOtpBoxes = (expiresSec = 300, cooldownSec = 60) => {
    setOtpDigits(['', '', '', '', '', '']);
    setExpiresLeft(expiresSec);
    setResendLeft(cooldownSec);
    setTimeout(() => digitRefs.current[0]?.focus(), 30);
  };

  const switchMode = (nextMode: 'login' | 'register' | 'reset') => {
    setMode(nextMode);
    setError(null);
    setInfoMsg(null);
    setLoginStage('credentials');
    setRegStage('form');
    setResetStage('email');
    if (nextMode === 'reset' && !resetEmail && email) {
      setResetEmail(email);
    }
  };

  const handleGoogleSignIn = () => {
    if (!providers.googleEnabled) {
      setError(new Error('Google Sign-In is currently unavailable. Please sign in with your work email.'));
      return;
    }
    setError(null);
    setGoogleRedirecting(true);
    window.location.assign('/api/v1/auth/google/start');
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

  const resendOtpForEmail = async (targetEmail: string, purpose: 'AUTH' | 'REGISTER' | 'LOGIN_2FA' | 'PASSWORD_RESET') => {
    setError(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ expiresInSeconds: number; resendCooldownSeconds: number; message: string }>(
        '/auth/otp/request',
        {
          method: 'POST',
          body: JSON.stringify({ email: targetEmail.trim().toLowerCase(), purpose }),
        }
      );
      resetOtpBoxes(res.expiresInSeconds, res.resendCooldownSeconds);
      setInfoMsg(res.message);
    } catch (err) {
      setError(sanitizePublicAuthError(err, 'Unable to resend verification code.'));
    } finally {
      setLoading(false);
    }
  };

  const submitSignIn = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    if (!EMAIL_RE.test(email.trim())) {
      setError(new Error('Enter a valid work email address.'));
      return;
    }
    if (!password) {
      setError(new Error('Password is required.'));
      return;
    }

    setLoading(true);
    try {
      const res = await apiRequest<{
        user?: SessionUser;
        otpRequired?: boolean;
        challengeToken?: string;
        email?: string;
        expiresInSeconds?: number;
        resendCooldownSeconds?: number;
        mfaRequired?: boolean;
        message?: string;
      }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
      });

      if (res.otpRequired && res.challengeToken) {
        setLoginChallengeToken(res.challengeToken);
        setLoginStage('otp');
        resetOtpBoxes(res.expiresInSeconds ?? 300, res.resendCooldownSeconds ?? 60);
        setInfoMsg(res.message ?? `Enter the 6-digit OTP sent to ${res.email}.`);
        return;
      }

      if (res.mfaRequired && res.challengeToken) {
        setMfaChallengeToken(res.challengeToken);
        setLoginStage('mfa');
        setInfoMsg(res.message ?? 'Authenticator verification required.');
        return;
      }

      if (res.user) {
        onSuccess(res.user);
      }
    } catch (err) {
      setError(sanitizePublicAuthError(err, 'Unable to complete sign in.'));
    } finally {
      setLoading(false);
    }
  };

  const verifySignInOtp = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    const code = otpDigits.join('');
    if (!/^\d{6}$/.test(code)) {
      setError(new Error('Enter the 6-digit verification code sent to your email.'));
      return;
    }

    setLoading(true);
    try {
      const endpoint = loginChallengeToken ? '/auth/login/verify-otp' : '/auth/otp/verify';
      const payload = loginChallengeToken
        ? { email: email.trim().toLowerCase(), challengeToken: loginChallengeToken, otp: code }
        : { email: email.trim().toLowerCase(), otp: code };

      const res = await apiRequest<{
        user?: SessionUser;
        mfaRequired?: boolean;
        challengeToken?: string;
        message?: string;
      }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      if (res.mfaRequired && res.challengeToken) {
        setMfaChallengeToken(res.challengeToken);
        setMfaCode('');
        setLoginStage('mfa');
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

  const requestPasswordlessOtp = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    if (!EMAIL_RE.test(email.trim())) {
      setError(new Error('Enter a valid work email address.'));
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ email: string; expiresInSeconds: number; resendCooldownSeconds: number; message: string }>(
        '/auth/otp/request',
        {
          method: 'POST',
          body: JSON.stringify({ email: email.trim().toLowerCase(), purpose: 'AUTH' }),
        }
      );
      setLoginChallengeToken('');
      setLoginStage('otp');
      resetOtpBoxes(res.expiresInSeconds, res.resendCooldownSeconds);
      setInfoMsg(res.message);
    } catch (err) {
      setError(sanitizePublicAuthError(err, 'Unable to send verification code.'));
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

  const submitRegister = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    if (regName.trim().length < 2) {
      setError(new Error('Full name must be at least 2 characters.'));
      return;
    }
    if (!EMAIL_RE.test(regEmail.trim())) {
      setError(new Error('Enter a valid work email address.'));
      return;
    }
    if (regPassword.length < 8) {
      setError(new Error('Password must be at least 8 characters.'));
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setError(new Error('Passwords do not match.'));
      return;
    }

    setLoading(true);
    try {
      const res = await apiRequest<{
        otpRequired?: boolean;
        user?: SessionUser;
        email?: string;
        expiresInSeconds?: number;
        resendCooldownSeconds?: number;
        message?: string;
      }>('/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          displayName: regName.trim(),
          email: regEmail.trim().toLowerCase(),
          phone: regPhone.trim() || undefined,
          companyName: regCompany.trim() || undefined,
          password: regPassword,
          workspaceMode: regIncludeSamples ? 'SAMPLE_PACK' : 'CLEAN',
        }),
      });
      if (res.user && !res.otpRequired) {
        onSuccess(res.user);
        return;
      }
      setRegEmail(res.email ?? regEmail.trim().toLowerCase());
      setRegStage('otp');
      resetOtpBoxes(res.expiresInSeconds ?? 300, res.resendCooldownSeconds ?? 60);
      setInfoMsg(res.message ?? 'Verification code sent to your email.');
    } catch (err) {
      setError(sanitizePublicAuthError(err, 'Unable to complete account registration right now.'));
    } finally {
      setLoading(false);
    }
  };

  const verifyRegisterOtp = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const code = otpDigits.join('');
    if (!/^\d{6}$/.test(code)) {
      setError(new Error('Enter the 6-digit verification code sent to your email.'));
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ user: SessionUser }>('/auth/register/verify-otp', {
        method: 'POST',
        body: JSON.stringify({ email: regEmail.trim().toLowerCase(), otp: code }),
      });
      onSuccess(res.user);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const sendResetOtp = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    if (!EMAIL_RE.test(resetEmail.trim())) {
      setError(new Error('Enter your registered email address.'));
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ expiresInSeconds: number; resendCooldownSeconds: number; message: string }>(
        '/auth/otp/request',
        {
          method: 'POST',
          body: JSON.stringify({ email: resetEmail.trim().toLowerCase(), purpose: 'PASSWORD_RESET' }),
        }
      );
      setResetStage('verify');
      resetOtpBoxes(res.expiresInSeconds, res.resendCooldownSeconds);
      setInfoMsg(res.message);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const submitResetWithOtp = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const code = otpDigits.join('');
    if (!/^\d{6}$/.test(code)) {
      setError(new Error('Enter the 6-digit verification code sent to your email.'));
      return;
    }
    if (newPassword.length < 8) {
      setError(new Error('New password must be at least 8 characters.'));
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError(new Error('New passwords do not match.'));
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ message: string }>('/auth/reset-password-otp', {
        method: 'POST',
        body: JSON.stringify({
          email: resetEmail.trim().toLowerCase(),
          otp: code,
          newPassword,
        }),
      });
      setNewPassword('');
      setConfirmNewPassword('');
      setEmail(resetEmail.trim().toLowerCase());
      setPassword('');
      switchMode('login');
      setInfoMsg(res.message);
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

  const renderOtpInputBoxes = (targetEmail: string, purpose: 'AUTH' | 'REGISTER' | 'LOGIN_2FA' | 'PASSWORD_RESET') => (
    <div className="field">
      <label htmlFor="otp-digit-0">6-Digit Email Verification Code *</label>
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
            autoComplete="one-time-code"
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
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>
        <span>{expiresLeft > 0 ? `Code expires in ${formatTimer(expiresLeft)}` : 'Code expired — request a new OTP'}</span>
        <button
          type="button"
          className="btn btn-sm"
          disabled={resendLeft > 0 || loading}
          onClick={() => void resendOtpForEmail(targetEmail, purpose)}
        >
          {resendLeft > 0 ? `Resend in ${resendLeft}s` : 'Resend OTP'}
        </button>
      </div>
    </div>
  );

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
      <div style={{ width: 'min(480px, 100%)', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="card" style={{ padding: 28, display: 'flex', flexDirection: 'column', gap: 16, boxShadow: '0 20px 45px rgba(15, 23, 42, 0.35)' }}>
          <div>
            <span className="badge badge-teal">Apex Supply Chain Control Tower</span>
            <h1 style={{ margin: '10px 0 4px 0', fontSize: 22 }}>
              {mode === 'login' ? 'Sign in to your workspace' : mode === 'register' ? 'Create an enterprise account' : 'Reset your password'}
            </h1>
            <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13 }}>
              Multi-tenant supply chain risk intelligence &amp; decision governance.
            </p>
          </div>

          {serviceUnavailable && (
            <div className="banner banner-warn">
              Authentication service is temporarily unavailable. Please try again shortly or contact your administrator.
            </div>
          )}

          <ErrorBanner error={error} />
          {infoMsg && <div className="banner banner-ok">{infoMsg}</div>}

          {/* Primary SSO: Continue with Google (shown when configured) */}
          {providers.googleEnabled && mode !== 'reset' && loginStage !== 'mfa' && loginStage !== 'otp' && regStage !== 'otp' && (
            <>
              <button
                type="button"
                className="btn"
                onClick={handleGoogleSignIn}
                disabled={loading || googleRedirecting}
                style={{
                  width: '100%',
                  justifyContent: 'center',
                  gap: 10,
                  height: 42,
                  fontWeight: 600,
                  background: '#ffffff',
                  color: '#0f172a',
                  borderColor: 'var(--border-strong)',
                }}
              >
                <GoogleLogoSvg />
                <span>
                  {googleRedirecting ? 'Redirecting to Google...' : 'Continue with Google'}
                </span>
              </button>

              <div style={{ display: 'flex', alignItems: 'center', gap: 12, color: 'var(--text-muted)', fontSize: 12 }}>
                <div style={{ flex: 1, height: 1, background: 'var(--border-subtle)' }} />
                <span>or continue with email</span>
                <div style={{ flex: 1, height: 1, background: 'var(--border-subtle)' }} />
              </div>
            </>
          )}

          {/* Mode Tabs */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className={`btn btn-sm ${mode === 'login' ? 'btn-primary' : ''}`} onClick={() => switchMode('login')}>
              Sign In
            </button>
            <button type="button" className={`btn btn-sm ${mode === 'register' ? 'btn-primary' : ''}`} onClick={() => switchMode('register')}>
              Register
            </button>
            <button type="button" className={`btn btn-sm ${mode === 'reset' ? 'btn-primary' : ''}`} onClick={() => switchMode('reset')}>
              Forgot Password
            </button>
          </div>

          {/* SIGN IN: EMAIL + PASSWORD -> EMAIL OTP */}
          {mode === 'login' && loginStage === 'credentials' && (
            <form onSubmit={submitSignIn} className="form-grid" noValidate>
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
                  required
                />
              </div>

              <div className="field">
                <label htmlFor="login-password">Password *</label>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    className="input"
                    style={{ width: '100%', paddingRight: 40 }}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    autoComplete="current-password"
                    required
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((v) => !v)}
                    style={{
                      position: 'absolute',
                      right: 8,
                      background: 'transparent',
                      border: 'none',
                      cursor: 'pointer',
                      color: 'var(--text-muted)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      padding: 4,
                    }}
                  >
                    <EyeToggleIcon visible={showPassword} />
                  </button>
                </div>
                {providers.emailOtpRequired && (
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    A 6-digit verification code will be sent to your inbox after password check.
                  </span>
                )}
              </div>

              <button type="submit" className="btn btn-primary" disabled={loading}>
                {loading ? (providers.emailOtpRequired ? 'Verifying & Sending OTP...' : 'Signing In...') : 'Sign In'}
              </button>

              {providers.emailOtpEnabled && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setError(null);
                    setInfoMsg(null);
                    setLoginStage('otp_only_email');
                  }}
                >
                  Sign In with Email OTP (No Password)
                </button>
              )}
            </form>
          )}

          {/* SIGN IN: PASSWORDLESS EMAIL OTP */}
          {mode === 'login' && loginStage === 'otp_only_email' && (
            <form onSubmit={requestPasswordlessOtp} className="form-grid" noValidate>
              <div className="field">
                <label htmlFor="otp-only-email">Work Email Address *</label>
                <input
                  id="otp-only-email"
                  type="email"
                  className="input"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@company.com"
                  autoFocus
                  required
                />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setLoginStage('credentials')}>
                  Back
                </button>
                <button type="submit" className="btn btn-primary" disabled={loading} style={{ flex: 1 }}>
                  {loading ? 'Sending OTP...' : 'Send 6-Digit Email OTP'}
                </button>
              </div>
            </form>
          )}

          {/* SIGN IN: OTP CHALLENGE */}
          {mode === 'login' && loginStage === 'otp' && (
            <form onSubmit={verifySignInOtp} className="form-grid">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5 }}>
                <span>
                  Code sent to <strong className="mono">{email}</strong>
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setLoginStage('credentials');
                    setError(null);
                    setInfoMsg(null);
                  }}
                >
                  Change email
                </button>
              </div>
              {renderOtpInputBoxes(email, loginChallengeToken ? 'LOGIN_2FA' : 'AUTH')}
              <button type="submit" className="btn btn-primary" disabled={loading || expiresLeft === 0}>
                {loading ? 'Verifying Code...' : 'Verify OTP & Sign In'}
              </button>
            </form>
          )}

          {/* PRIVILEGED ACCOUNT MFA */}
          {mode === 'login' && loginStage === 'mfa' && (
            <form onSubmit={submitMfa} className="form-grid">
              <div className="field">
                <label htmlFor="login-mfa">Privileged Account Authenticator Code *</label>
                <input
                  id="login-mfa"
                  className="input mono"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="Enter 6-digit MFA code"
                  autoFocus
                  required
                />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn" onClick={() => switchMode('login')}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={loading} style={{ flex: 1 }}>
                  {loading ? 'Completing Sign In...' : 'Verify MFA & Sign In'}
                </button>
              </div>
            </form>
          )}

          {/* CREATE ACCOUNT */}
          {mode === 'register' && regStage === 'form' && (
            <form onSubmit={submitRegister} className="form-grid" noValidate>
              <div className="two-col">
                <div className="field">
                  <label htmlFor="reg-name">Full Name *</label>
                  <input id="reg-name" className="input" value={regName} onChange={(e) => setRegName(e.target.value)} required />
                </div>
                <div className="field">
                  <label htmlFor="reg-email">Work Email *</label>
                  <input id="reg-email" type="email" className="input" value={regEmail} onChange={(e) => setRegEmail(e.target.value)} placeholder="name@company.com" required />
                </div>
              </div>
              <div className="two-col">
                <div className="field">
                  <label htmlFor="reg-phone">Phone Number</label>
                  <input id="reg-phone" className="input" value={regPhone} onChange={(e) => setRegPhone(e.target.value)} placeholder="+91-98XXXXXXXX" />
                </div>
                <div className="field">
                  <label htmlFor="reg-comp">Organization Name</label>
                  <input id="reg-comp" className="input" value={regCompany} onChange={(e) => setRegCompany(e.target.value)} placeholder="Company name" />
                </div>
              </div>
              <div className="two-col">
                <div className="field">
                  <label htmlFor="reg-pass">Password (min 8 chars) *</label>
                  <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                    <input
                      id="reg-pass"
                      type={showRegPassword ? 'text' : 'password'}
                      className="input"
                      style={{ width: '100%', paddingRight: 36 }}
                      value={regPassword}
                      onChange={(e) => setRegPassword(e.target.value)}
                      required
                      minLength={8}
                    />
                    <button
                      type="button"
                      aria-label={showRegPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowRegPassword((v) => !v)}
                      style={{ position: 'absolute', right: 6, background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 4 }}
                    >
                      <EyeToggleIcon visible={showRegPassword} />
                    </button>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="reg-pass2">Confirm Password *</label>
                  <input
                    id="reg-pass2"
                    type={showRegPassword ? 'text' : 'password'}
                    className="input"
                    value={regConfirmPassword}
                    onChange={(e) => setRegConfirmPassword(e.target.value)}
                    required
                    minLength={8}
                  />
                </div>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={regIncludeSamples}
                  onChange={(e) => setRegIncludeSamples(e.target.checked)}
                />
                <span>Include starter sample supply chain data in my isolated workspace</span>
              </label>
              <button type="submit" className="btn btn-primary" disabled={loading}>
                {loading
                  ? providers.emailOtpRequired
                    ? 'Sending Verification OTP...'
                    : 'Creating Account...'
                  : providers.emailOtpRequired
                    ? 'Register & Verify Email'
                    : 'Register & Open Dashboard'}
              </button>
            </form>
          )}

          {mode === 'register' && regStage === 'otp' && (
            <form onSubmit={verifyRegisterOtp} className="form-grid">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5 }}>
                <span>
                  Verifying <strong className="mono">{regEmail}</strong>
                </span>
                <button type="button" className="btn btn-sm" onClick={() => setRegStage('form')}>
                  Edit Details
                </button>
              </div>
              {renderOtpInputBoxes(regEmail, 'REGISTER')}
              <button type="submit" className="btn btn-primary" disabled={loading || expiresLeft === 0}>
                {loading ? 'Verifying & Starting Onboarding...' : 'Verify Email & Continue'}
              </button>
            </form>
          )}

          {/* FORGOT PASSWORD & RESET */}
          {mode === 'reset' && !providers.emailOtpEnabled && (
            <div className="form-grid">
              <div className="banner banner-warn">
                Self-service email password reset is unavailable while email verification is disabled. Contact your organization administrator to reset your password or update your credentials.
              </div>
              <button type="button" className="btn" onClick={() => switchMode('login')}>
                Back to Sign In
              </button>
            </div>
          )}

          {mode === 'reset' && providers.emailOtpEnabled && resetStage === 'email' && (
            <form onSubmit={sendResetOtp} className="form-grid">
              <div className="field">
                <label htmlFor="reset-email">Registered Email *</label>
                <input
                  id="reset-email"
                  type="email"
                  className="input"
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                  placeholder="name@company.com"
                  required
                />
              </div>
              <button type="submit" className="btn btn-primary" disabled={loading}>
                {loading ? 'Sending OTP...' : 'Send Password Reset OTP'}
              </button>
            </form>
          )}

          {mode === 'reset' && providers.emailOtpEnabled && resetStage === 'verify' && (
            <form onSubmit={submitResetWithOtp} className="form-grid">
              {renderOtpInputBoxes(resetEmail, 'PASSWORD_RESET')}
              <div className="two-col">
                <div className="field">
                  <label htmlFor="reset-pw">New Password *</label>
                  <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                    <input
                      id="reset-pw"
                      type={showResetPassword ? 'text' : 'password'}
                      className="input"
                      style={{ width: '100%', paddingRight: 36 }}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      required
                      minLength={8}
                    />
                    <button
                      type="button"
                      aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowResetPassword((v) => !v)}
                      style={{ position: 'absolute', right: 6, background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 4 }}
                    >
                      <EyeToggleIcon visible={showResetPassword} />
                    </button>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="reset-pw2">Confirm New Password *</label>
                  <input
                    id="reset-pw2"
                    type={showResetPassword ? 'text' : 'password'}
                    className="input"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    required
                    minLength={8}
                  />
                </div>
              </div>
              <button type="submit" className="btn btn-primary" disabled={loading || expiresLeft === 0}>
                {loading ? 'Updating Password...' : 'Verify OTP & Reset Password'}
              </button>
            </form>
          )}

          <div style={{ fontSize: 11.5, color: 'var(--text-muted)', borderTop: '1px solid var(--border-subtle)', paddingTop: 12, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <span>{providers.emailOtpRequired ? 'Single-use OTP expires in 5 min' : 'Encrypted scrypt password & session security'}</span>
            <span>Organization-isolated RBAC</span>
          </div>
        </div>

        {/* Rendered ONLY in isolated non-production local development when backend explicitly enables demo sandbox */}
        {providers.demoLoginEnabled && devSandboxAccounts.length > 0 && (
          <details className="card" style={{ padding: '12px 18px' }}>
            <summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Local Development Sandbox Personas ({devSandboxAccounts.length})
            </summary>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10, maxHeight: 220, overflowY: 'auto' }}>
              {devSandboxAccounts.map((acc) => (
                <button
                  key={acc.email}
                  type="button"
                  className="btn btn-sm"
                  style={{ justifyContent: 'space-between', textAlign: 'left' }}
                  onClick={() => {
                    setEmail(acc.email);
                    setMode('login');
                    setLoginStage('credentials');
                  }}
                >
                  <span>{acc.display_name} ({acc.email})</span>
                  <span className="badge badge-low">{acc.role}</span>
                </button>
              ))}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
