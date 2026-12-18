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
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');

  // Sign In state (Email + Password -> Email OTP -> Optional MFA)
  const [email, setEmail] = useState('buyer@apex-pilot.local');
  const [password, setPassword] = useState('PilotDemo!2026');
  const [loginStage, setLoginStage] = useState<'credentials' | 'otp' | 'otp_only_email' | 'mfa'>('credentials');
  const [loginChallengeToken, setLoginChallengeToken] = useState('');
  const [mfaChallengeToken, setMfaChallengeToken] = useState('');
  const [mfaCode, setMfaCode] = useState('');

  // Register state (Details + Password -> Email OTP verification)
  const [regStage, setRegStage] = useState<'form' | 'otp'>('form');
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regCompany, setRegCompany] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');

  // Forgot password state (Email -> Email OTP + New Password)
  const [resetStage, setResetStage] = useState<'email' | 'verify'>('email');
  const [resetEmail, setResetEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  // Shared 6-digit OTP boxes + timer
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [expiresLeft, setExpiresLeft] = useState(0);
  const [resendLeft, setResendLeft] = useState(0);
  const digitRefs = useRef<Array<HTMLInputElement | null>>([]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([]);
  const [dbWarning, setDbWarning] = useState<string | null>(null);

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
    if (nextMode === 'reset' && !resetEmail && email && !email.endsWith('@apex-pilot.local')) {
      setResetEmail(email);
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
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  // Sign In Step 1: Email + Password -> sends OTP to email (or logs in directly for synthetic demo personas)
  const submitSignIn = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    if (!EMAIL_RE.test(email.trim())) {
      setError(new Error('Enter a valid email address.'));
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
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  // Sign In Step 2: Verify Email OTP sent after Email+Password check
  const verifySignInOtp = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    const code = otpDigits.join('');
    if (!/^\d{6}$/.test(code)) {
      setError(new Error('Enter the 6-digit OTP sent to your email.'));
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
      setError(new Error('Enter a valid email address.'));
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

  // Register Step 1: Details + Password -> sends OTP to Email
  const submitRegister = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    if (regName.trim().length < 2) {
      setError(new Error('Full name must be at least 2 characters.'));
      return;
    }
    if (!EMAIL_RE.test(regEmail.trim())) {
      setError(new Error('Enter a valid email address.'));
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

    setLoading(true);
    try {
      const res = await apiRequest<{
        email: string;
        expiresInSeconds: number;
        resendCooldownSeconds: number;
        message: string;
      }>('/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          displayName: regName.trim(),
          email: regEmail.trim().toLowerCase(),
          phone: regPhone.trim() || undefined,
          companyName: regCompany.trim() || undefined,
          password: regPassword,
        }),
      });
      setRegEmail(res.email);
      setRegStage('otp');
      resetOtpBoxes(res.expiresInSeconds, res.resendCooldownSeconds);
      setInfoMsg(res.message);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  // Register Step 2: Verify Email OTP -> enters 7-Step Onboarding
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

  // Forgot Password Step 1 & Step 2 via Email OTP
  const sendResetOtp = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    if (!EMAIL_RE.test(resetEmail.trim())) {
      setError(new Error('Enter your account email address.'));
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
      setError(new Error('Enter the 6-digit OTP sent to your email.'));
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
      <label htmlFor="otp-digit-0">6-Digit Email Verification OTP *</label>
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
        <span>{expiresLeft > 0 ? `Expires in ${formatTimer(expiresLeft)}` : 'OTP expired — resend below'}</span>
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
              Centralized multi-tenant platform with Email + Password verification &amp; 6-digit Email OTP security.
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
              Forgot Password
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

          {/* TAB 1: SIGN IN */}
          {mode === 'login' && loginStage === 'credentials' && (
            <form onSubmit={submitSignIn} className="form-grid" noValidate>
              <div className="field">
                <label htmlFor="login-email">Email Address *</label>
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
                <input
                  id="login-password"
                  type="password"
                  className="input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  For registered accounts, a 6-digit OTP will be sent to your email after password verification.
                </span>
              </div>
              <button type="submit" className="btn btn-primary" disabled={loading}>
                {loading ? 'Verifying & Sending OTP...' : 'Sign In'}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setError(null);
                  setInfoMsg(null);
                  if (email === 'buyer@apex-pilot.local') setEmail('');
                  setLoginStage('otp_only_email');
                }}
              >
                Or Sign In with Email OTP Only (No Password)
              </button>
            </form>
          )}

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
                  {loading ? 'Sending OTP...' : 'Send OTP to Email'}
                </button>
              </div>
            </form>
          )}

          {mode === 'login' && loginStage === 'otp' && (
            <form onSubmit={verifySignInOtp} className="form-grid">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5 }}>
                <span>
                  OTP sent to <strong className="mono">{email}</strong>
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
                {loading ? 'Verifying OTP...' : 'Verify OTP & Sign In'}
              </button>
            </form>
          )}

          {mode === 'login' && loginStage === 'mfa' && (
            <form onSubmit={submitMfa} className="form-grid">
              <div className="field">
                <label htmlFor="login-mfa">Privileged Account Authenticator Code</label>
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
              <button type="submit" className="btn btn-primary" disabled={loading}>
                {loading ? 'Completing Sign In...' : 'Complete Sign In'}
              </button>
            </form>
          )}

          {/* TAB 2: REGISTER (Sends OTP to Email) */}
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
                  <label htmlFor="reg-comp">Company / Organization</label>
                  <input id="reg-comp" className="input" value={regCompany} onChange={(e) => setRegCompany(e.target.value)} placeholder="Company name" />
                </div>
              </div>
              <div className="two-col">
                <div className="field">
                  <label htmlFor="reg-pass">Password (min 8 chars) *</label>
                  <input id="reg-pass" type="password" className="input" value={regPassword} onChange={(e) => setRegPassword(e.target.value)} required minLength={8} />
                </div>
                <div className="field">
                  <label htmlFor="reg-pass2">Confirm Password *</label>
                  <input id="reg-pass2" type="password" className="input" value={regConfirmPassword} onChange={(e) => setRegConfirmPassword(e.target.value)} required minLength={8} />
                </div>
              </div>
              <button type="submit" className="btn btn-primary" disabled={loading}>
                {loading ? 'Sending Verification OTP...' : 'Register & Send Email OTP'}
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
                {loading ? 'Verifying & Launching Onboarding...' : 'Verify Email & Continue'}
              </button>
            </form>
          )}

          {/* TAB 3: FORGOT PASSWORD (VIA EMAIL OTP) */}
          {mode === 'reset' && resetStage === 'email' && (
            <form onSubmit={sendResetOtp} className="form-grid">
              <div className="field">
                <label htmlFor="reset-email">Account Email *</label>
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
                {loading ? 'Sending OTP...' : 'Send Reset OTP to Email'}
              </button>
            </form>
          )}

          {mode === 'reset' && resetStage === 'verify' && (
            <form onSubmit={submitResetWithOtp} className="form-grid">
              {renderOtpInputBoxes(resetEmail, 'PASSWORD_RESET')}
              <div className="two-col">
                <div className="field">
                  <label htmlFor="reset-pw">New Password *</label>
                  <input id="reset-pw" type="password" className="input" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required minLength={8} />
                </div>
                <div className="field">
                  <label htmlFor="reset-pw2">Confirm New Password *</label>
                  <input id="reset-pw2" type="password" className="input" value={confirmNewPassword} onChange={(e) => setConfirmNewPassword(e.target.value)} required minLength={8} />
                </div>
              </div>
              <button type="submit" className="btn btn-primary" disabled={loading || expiresLeft === 0}>
                {loading ? 'Updating Password...' : 'Verify OTP & Reset Password'}
              </button>
            </form>
          )}

          <div style={{ fontSize: 12, color: 'var(--text-muted)', borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}>
            Default pilot password for seeded demo accounts: <span className="mono">PilotDemo!2026</span>
          </div>
        </div>

        <div className="card" style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 15 }}>Seeded V1.0 &amp; Pilot Personas (Demo Only)</h2>
            <p style={{ margin: '2px 0 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
              Click any seeded persona to populate credentials for role &amp; site-scope testing. Registered users stay isolated in their own organizations.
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
                    background: email === acc.email ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    borderColor: email === acc.email ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  }}
                  onClick={() => {
                    setEmail(acc.email);
                    setPassword('PilotDemo!2026');
                    setLoginStage('credentials');
                    setMode('login');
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
                ? 'Demo personas and Email OTP authentication activate automatically once Neon PostgreSQL DATABASE_URL is connected in Vercel Environment Variables.'
                : 'Demo quick-login personas are disabled in this environment.'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
