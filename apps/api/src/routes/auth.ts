import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  consumeOAuthState,
  createGoogleAuthorizationUrl,
  exchangeGoogleAuthorizationCode,
  isGoogleOAuthConfigured,
  resolveGoogleAuthenticatedUser,
  verifyGoogleIdToken,
} from '../auth/google.js';
import { requestEmailOtp, verifyEmailOtp } from '../auth/otp.js';
import {
  authenticateRequest,
  authenticateSessionOnly,
  requireCapability,
  requireCsrf,
} from '../auth/rbac.js';
import {
  createDbSession,
  hashPassword,
  loadSessionContext,
  revokeAllUserSessions,
  revokeSession,
  SESSION_COOKIE_NAME,
  verifyPassword,
} from '../auth/session.js';
import { config } from '../config.js';
import type { DbClient } from '../db/client.js';
import { provisionIsolatedOrganization } from '../db/provisionOrg.js';
import { recordAuditEvent } from '../domain/audit.js';
import { AppError } from '../domain/types.js';
import {
  getActiveEmailProvider,
  isAnyEmailProviderConfigured,
  sendSecurityNotificationEmail,
} from '../services/email.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^[+0-9\-\s()]{7,20}$/;
const OAUTH_STATE_COOKIE = 'sc_oauth_state';

function resolveGoogleRedirectUri(req: { headers: Record<string, unknown> }): string {
  if (process.env.GOOGLE_REDIRECT_URI?.trim()) {
    return process.env.GOOGLE_REDIRECT_URI.trim();
  }
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '');
  const proto = String(req.headers['x-forwarded-proto'] ?? (config.cookieSecure ? 'https' : 'http')).split(',')[0].trim();
  if (host && !config.appUrl.includes(host) && host.includes('localhost')) {
    return `${proto}://${host}/api/v1/auth/google/callback`;
  }
  return config.googleRedirectUri;
}

function setSessionCookie(
  reply: { setCookie: (name: string, val: string, opts: Record<string, unknown>) => unknown },
  token: string
) {
  reply.setCookie(SESSION_COOKIE_NAME, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: 60 * 60 * 12,
  });
}

export function registerAuthRoutes(app: FastifyInstance, db: DbClient) {
  app.get('/api/v1/auth/providers', async () => ({
    googleEnabled: isGoogleOAuthConfigured(),
    emailOtpEnabled: isAnyEmailProviderConfigured(),
    emailOtpRequired: config.requireEmailOtp,
    emailProvider: getActiveEmailProvider(),
    demoLoginEnabled: config.enableDemoLogin,
  }));

  // Google OAuth 2.0 + OIDC + PKCE Authorization Redirect
  app.get('/api/v1/auth/google/start', async (req, reply) => {
    const redirectUri = resolveGoogleRedirectUri(req);
    const { url, stateCookieValue } = await createGoogleAuthorizationUrl(db, {
      redirectUri,
      ipAddress: req.ip ?? 'local',
      userAgent: String(req.headers['user-agent'] ?? 'web'),
      redirectAfter: '/',
    });
    reply.setCookie(OAUTH_STATE_COOKIE, stateCookieValue, {
      path: '/api/v1/auth/google',
      httpOnly: true,
      sameSite: 'lax',
      secure: config.cookieSecure,
      maxAge: 600,
    });
    reply.redirect(url, 302);
  });

  // Google OAuth 2.0 Callback -> exchanges code, verifies OIDC ID token & nonce, resolves tenant-isolated user
  app.get('/api/v1/auth/google/callback', async (req, reply) => {
    const query = (req.query ?? {}) as { code?: string; state?: string; error?: string; error_description?: string };
    const ip = req.ip ?? 'local';
    const ua = String(req.headers['user-agent'] ?? 'web');
    const clearOAuthCookie = () =>
      reply.clearCookie(OAUTH_STATE_COOKIE, { path: '/api/v1/auth/google' });

    if (query.error) {
      clearOAuthCookie();
      const reason = query.error === 'access_denied' ? 'Google sign-in was cancelled.' : query.error_description || query.error;
      return reply.redirect(`/login?auth_error=${encodeURIComponent(reason)}`, 302);
    }

    if (!query.code || !query.state) {
      clearOAuthCookie();
      return reply.redirect('/login?auth_error=Invalid+Google+OAuth+callback+parameters.', 302);
    }

    try {
      const stateCookieHash = (req.cookies as Record<string, string | undefined> | undefined)?.[OAUTH_STATE_COOKIE];
      const { nonce, codeVerifier } = await consumeOAuthState(db, {
        state: query.state,
        stateCookieHash,
      });

      const redirectUri = resolveGoogleRedirectUri(req);
      const tokens = await exchangeGoogleAuthorizationCode({
        code: query.code,
        codeVerifier,
        redirectUri,
      });
      const claims = await verifyGoogleIdToken({
        idToken: tokens.id_token,
        expectedNonce: nonce,
      });

      const { user } = await resolveGoogleAuthenticatedUser(db, claims, { ip, ua });
      const result = (await completeUserSession(db, reply, req, user, {
        ip,
        ua,
        now: new Date().toISOString(),
        loginReason: 'Signed in via Google OAuth 2.0',
      })) as {
        user?: { onboardingRequired?: boolean };
        mfaRequired?: boolean;
        challengeToken?: string;
      };

      clearOAuthCookie();
      if (result.mfaRequired && result.challengeToken) {
        return reply.redirect(
          `/login?mfa_challenge=${encodeURIComponent(result.challengeToken)}&email=${encodeURIComponent(user.email)}`,
          302
        );
      }

      const target = result.user?.onboardingRequired ? '/onboarding' : '/';
      return reply.redirect(target, 302);
    } catch (err) {
      clearOAuthCookie();
      const msg = err instanceof AppError ? err.message : 'Google sign-in failed. Please try again.';
      return reply.redirect(`/login?auth_error=${encodeURIComponent(msg)}`, 302);
    }
  });

  // Direct backend Google ID token verification endpoint
  app.post('/api/v1/auth/google/token', async (req, reply) => {
    const body = (req.body ?? {}) as { idToken?: string; nonce?: string; mfaCode?: string };
    if (!body.idToken?.trim()) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Google idToken is required.');
    }
    const ip = req.ip ?? 'local';
    const ua = String(req.headers['user-agent'] ?? 'web');
    const claims = await verifyGoogleIdToken({
      idToken: body.idToken.trim(),
      expectedNonce: body.nonce,
    });
    const { user } = await resolveGoogleAuthenticatedUser(db, claims, { ip, ua });
    return completeUserSession(db, reply, req, user, {
      ip,
      ua,
      now: new Date().toISOString(),
      mfaCode: body.mfaCode,
      loginReason: 'Signed in via Google ID Token',
    });
  });

  app.get('/api/v1/auth/demo-accounts', async () => {
    if (!config.enableDemoLogin) {
      return { enabled: false, accounts: [] };
    }
    const users = await db.queryAll<Record<string, unknown>>(
      `SELECT u.id, u.email, u.display_name, m.id AS membership_id, m.role, m.can_approve, m.approval_limit_inr
       FROM users u
       JOIN memberships m ON m.user_id = u.id
       WHERE u.active = 1 AND m.status = 'ACTIVE' AND u.is_demo = 1
       ORDER BY
         CASE m.role
           WHEN 'super_admin' THEN 1
           WHEN 'government' THEN 2
           WHEN 'contractor' THEN 3
           WHEN 'supplier' THEN 4
           WHEN 'logistics_manager' THEN 5
           WHEN 'analyst' THEN 6
           ELSE 10
         END ASC,
         u.email ASC`
    );
    const grants = await db.queryAll<{ membership_id: string; code: string }>(
      `SELECT sg.membership_id, s.code FROM site_grants sg JOIN sites s ON s.id = sg.site_id`
    );
    const accounts = users.map((u) => ({
      ...u,
      site_codes: grants
        .filter((g) => g.membership_id === u.membership_id)
        .map((g) => g.code)
        .join(', '),
    }));
    return { enabled: true, accounts };
  });

  // Request single-use 6-digit Email OTP
  app.post('/api/v1/auth/otp/request', async (req) => {
    const body = (req.body ?? {}) as { email?: string; purpose?: 'AUTH' | 'REGISTER' | 'LOGIN_2FA' | 'PASSWORD_RESET' };
    return requestEmailOtp(db, {
      email: body.email ?? '',
      ipAddress: req.ip ?? 'local',
      userAgent: String(req.headers['user-agent'] ?? 'web'),
      purpose: body.purpose ?? 'AUTH',
    });
  });

  // Passwordless Email OTP verify -> Sign in existing user OR start onboarding for new verified email
  app.post('/api/v1/auth/otp/verify', async (req, reply) => {
    const body = (req.body ?? {}) as { email?: string; otp?: string; mfaCode?: string };
    const ip = req.ip ?? 'local';
    const ua = String(req.headers['user-agent'] ?? 'web');

    const { email } = await verifyEmailOtp(db, {
      email: body.email ?? '',
      otp: body.otp ?? '',
      ipAddress: ip,
      userAgent: ua,
    });

    const now = new Date().toISOString();
    const user = await db.queryOne<{
      id: string;
      email: string;
      display_name: string;
      active: number;
      is_demo: number;
      is_privileged: number;
      mfa_enabled: number;
      onboarding_status: string;
      approval_status: string;
    }>(
      `SELECT id, email, display_name, active, is_demo, is_privileged, mfa_enabled, onboarding_status, approval_status
       FROM users WHERE LOWER(email) = ?`,
      [email]
    );

    if (!user) {
      const userId = crypto.randomUUID();
      await db.execute(
        `INSERT INTO users (
          id, email, display_name, password_hash, identity_subject, active, email_verified, is_demo,
          is_privileged, onboarding_status, approval_status, created_at, updated_at
        ) VALUES (?, ?, ?, '', ?, 1, 1, 0, 0, 'INCOMPLETE', 'ONBOARDING', ?, ?)`,
        [userId, email, email.split('@')[0], `otp:${email}`, now, now]
      );

      await db.execute(
        `INSERT INTO login_attempts (id, email, ip_address, user_agent, otp_request_status, email_delivery_status, verification_status, outcome, reason, user_id, created_at)
         VALUES (?, ?, ?, ?, 'VERIFIED', 'SENT', 'VERIFIED', 'SUCCESS', 'New user verified; starting onboarding', ?, ?)`,
        [crypto.randomUUID(), email, ip, ua, userId, now]
      );

      const session = await createDbSession(db, { userId, orgId: null, ipAddress: ip, userAgent: ua });
      const ctx = await loadSessionContext(db, userId, null, session.csrfToken, session.sessionId);
      setSessionCookie(reply, session.token);
      return { user: ctx, onboardingRequired: true };
    }

    return completeUserSession(db, reply, req, user, {
      ip,
      ua,
      now,
      mfaCode: body.mfaCode,
      loginReason: 'Signed in via Email OTP',
    });
  });

  // Register new user with Email + Password -> sends 6-digit OTP to email (must verify before signing in / onboarding)
  app.post('/api/v1/auth/register', async (req, reply) => {
    const body = (req.body ?? {}) as {
      email?: string;
      displayName?: string;
      password?: string;
      phone?: string;
      jobTitle?: string;
      department?: string;
      companyName?: string;
      workspaceMode?: 'CLEAN' | 'SAMPLE_PACK';
    };
    const email = body.email?.trim().toLowerCase() ?? '';
    const displayName = body.displayName?.trim() ?? '';
    const password = body.password ?? '';
    const phone = body.phone?.trim() ?? '';
    const jobTitle = body.jobTitle?.trim() ?? '';
    const department = body.department?.trim() ?? '';
    const companyName = body.companyName?.trim() ?? '';

    const fieldErrors: Record<string, string> = {};
    if (!displayName || displayName.length < 2) {
      fieldErrors.displayName = 'Full name must be at least 2 characters.';
    }
    if (!email || !EMAIL_REGEX.test(email)) {
      fieldErrors.email = 'Enter a valid email address.';
    }
    if (!password || password.length < 8) {
      fieldErrors.password = 'Password must be at least 8 characters.';
    }
    if (phone && !PHONE_REGEX.test(phone)) {
      fieldErrors.phone = 'Enter a valid phone number (7-20 digits/symbols).';
    }
    if (Object.keys(fieldErrors).length > 0) {
      throw new AppError(422, 'VALIDATION_ERROR', Object.values(fieldErrors)[0], fieldErrors);
    }

    const existing = await db.queryOne<{
      id: string;
      email_verified: number;
      onboarding_status: string;
    }>('SELECT id, email_verified, onboarding_status FROM users WHERE LOWER(email) = ?', [email]);

    if (existing && (existing.email_verified === 1 || !config.requireEmailOtp)) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists. Please Sign In.');
    }

    const now = new Date().toISOString();
    const pwHash = hashPassword(password);
    let userId = existing?.id ?? crypto.randomUUID();

    if (existing && existing.email_verified === 0) {
      await db.execute(
        `UPDATE users
         SET display_name = ?, password_hash = ?, phone = ?, job_title = ?, department = ?, company_name = ?, updated_at = ?
         WHERE id = ?`,
        [displayName, pwHash, phone || null, jobTitle || null, department || null, companyName || null, now, existing.id]
      );
    } else {
      await db.execute(
        `INSERT INTO users (
          id, email, display_name, password_hash, identity_subject, auth_provider, active, email_verified, is_demo,
          is_privileged, onboarding_status, approval_status, phone, job_title, department, company_name, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'LOCAL', 1, 0, 0, 0, 'INCOMPLETE', 'ONBOARDING', ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          email,
          displayName,
          pwHash,
          `local:${email}`,
          phone || null,
          jobTitle || null,
          department || null,
          companyName || null,
          now,
          now,
        ]
      );
    }

    if (!config.requireEmailOtp) {
      const ip = req.ip ?? 'local';
      const ua = String(req.headers['user-agent'] ?? 'web');
      const provisioned = await provisionIsolatedOrganization(db, {
        userId,
        email,
        fullName: displayName,
        phone: phone || null,
        jobTitle: jobTitle || null,
        department: department || null,
        companyName: companyName || `${displayName} Workspace`,
        workspaceMode: body.workspaceMode === 'SAMPLE_PACK' ? 'SAMPLE_PACK' : 'CLEAN',
      });
      await db.execute(
        `INSERT INTO login_attempts (id, email, ip_address, user_agent, otp_request_status, email_delivery_status, verification_status, outcome, reason, user_id, org_id, created_at)
         VALUES (?, ?, ?, ?, 'SKIPPED', 'SKIPPED', 'PASSWORD_REGISTERED', 'SUCCESS', 'Registered via Email + Password', ?, ?, ?)`,
        [crypto.randomUUID(), email, ip, ua, userId, provisioned.orgId, now]
      );
      const session = await createDbSession(db, {
        userId,
        orgId: provisioned.orgId,
        ipAddress: ip,
        userAgent: ua,
      });
      const ctx = await loadSessionContext(db, userId, provisioned.orgId, session.csrfToken, session.sessionId);
      setSessionCookie(reply, session.token);
      reply.code(201);
      return {
        otpRequired: false,
        user: ctx,
        onboardingRequired: ctx.onboardingRequired,
        message: 'Account created and workspace initialized.',
      };
    }

    const otpMeta = await requestEmailOtp(db, {
      email,
      ipAddress: req.ip ?? 'local',
      userAgent: String(req.headers['user-agent'] ?? 'web'),
      purpose: 'REGISTER',
    });

    reply.code(201);
    return {
      otpRequired: true,
      email,
      expiresInSeconds: otpMeta.expiresInSeconds,
      resendCooldownSeconds: otpMeta.resendCooldownSeconds,
      message: `Registration saved. Enter the 6-digit OTP sent to ${email} to verify your email.`,
    };
  });

  // Verify Email OTP for newly registered user -> marks email_verified = 1 and starts onboarding session
  app.post('/api/v1/auth/register/verify-otp', async (req, reply) => {
    const body = (req.body ?? {}) as { email?: string; otp?: string };
    const ip = req.ip ?? 'local';
    const ua = String(req.headers['user-agent'] ?? 'web');

    const { email } = await verifyEmailOtp(db, {
      email: body.email ?? '',
      otp: body.otp ?? '',
      ipAddress: ip,
      userAgent: ua,
    });

    const user = await db.queryOne<{
      id: string;
      email: string;
      display_name: string;
      active: number;
      is_privileged: number;
      mfa_enabled: number;
      onboarding_status: string;
      approval_status: string;
    }>(
      `SELECT id, email, display_name, active, is_privileged, mfa_enabled, onboarding_status, approval_status
       FROM users WHERE LOWER(email) = ?`,
      [email]
    );
    if (!user) throw new AppError(404, 'NOT_FOUND', 'Registration record not found.');

    const now = new Date().toISOString();
    await db.execute('UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?', [now, user.id]);

    return completeUserSession(db, reply, req, user, {
      ip,
      ua,
      now,
      loginReason: 'Email verified on registration',
    });
  });

  // Email + Password Sign In:
  // - Demo accounts (is_demo = 1) sign in directly when ENABLE_DEMO_LOGIN=true
  // - Registered standard users verify password AND send 6-digit Email OTP to their inbox!
  app.post('/api/v1/auth/login', async (req, reply) => {
    const body = (req.body ?? {}) as { email?: string; password?: string; mfaCode?: string };
    const email = body.email?.trim().toLowerCase();
    const password = body.password ?? '';
    const ip = req.ip ?? 'local';
    const ua = String(req.headers['user-agent'] ?? 'web');

    if (!email || !password) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Email and password are required.');
    }

    const user = await db.queryOne<{
      id: string;
      email: string;
      display_name: string;
      password_hash: string;
      active: number;
      is_demo: number;
      is_privileged: number;
      mfa_enabled: number;
      onboarding_status: string;
      approval_status: string;
    }>(
      `SELECT id, email, display_name, password_hash, active, is_demo, is_privileged, mfa_enabled, onboarding_status, approval_status
       FROM users
       WHERE LOWER(email) = ?
       LIMIT 1`,
      [email]
    );

    if (!user) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    if (user.is_demo === 1 && config.enableDemoLogin) {
      if (!verifyPassword(password, user.password_hash)) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid demo credentials.');
      }
      return completeUserSession(db, reply, req, user, {
        ip,
        ua,
        now: new Date().toISOString(),
        mfaCode: body.mfaCode,
        skipPrivilegedMfa: true,
        loginReason: 'Signed in via Demo Sandbox',
      });
    }

    if (!user.password_hash) {
      throw new AppError(
        403,
        'OTP_ONLY_ACCOUNT',
        'This account uses passwordless Email OTP. Use "Send OTP to Email" or reset password.'
      );
    }

    if (!verifyPassword(password, user.password_hash)) {
      await db.execute(
        `INSERT INTO login_attempts (id, email, ip_address, user_agent, otp_request_status, email_delivery_status, verification_status, outcome, reason, user_id, created_at)
         VALUES (?, ?, ?, ?, 'PASSWORD', 'SKIPPED', 'FAILED', 'FAILED', 'Invalid password', ?, ?)`,
        [crypto.randomUUID(), email, ip, ua, user.id, new Date().toISOString()]
      );
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    if (!user.active || user.approval_status === 'SUSPENDED' || user.approval_status === 'REJECTED') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', `Account access is ${user.approval_status.toLowerCase()}.`);
    }

    if (!config.requireEmailOtp) {
      return completeUserSession(db, reply, req, user, {
        ip,
        ua,
        now: new Date().toISOString(),
        mfaCode: body.mfaCode,
        skipEmailVerifyUpdate: true,
        autoProvisionIncompleteOrg: true,
        loginReason: 'Signed in via Email + Password',
      });
    }

    // Password is valid -> now issue Email OTP challenge and send 6-digit OTP to their email!
    const otpMeta = await requestEmailOtp(db, {
      email,
      ipAddress: ip,
      userAgent: ua,
      purpose: 'LOGIN_2FA',
    });

    const challengeToken = crypto.randomBytes(24).toString('hex');
    await db.execute(
      `INSERT INTO password_resets (id, user_id, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        user.id,
        `login2fa:${challengeToken}`,
        new Date(Date.now() + 10 * 60_000).toISOString(),
        new Date().toISOString(),
      ]
    );

    return {
      otpRequired: true,
      challengeToken,
      email,
      expiresInSeconds: otpMeta.expiresInSeconds,
      resendCooldownSeconds: otpMeta.resendCooldownSeconds,
      message: `Password verified. Enter the 6-digit OTP sent to ${email}.`,
    };
  });

  // Complete Email + Password Sign In by verifying the 6-digit Email OTP sent to inbox
  app.post('/api/v1/auth/login/verify-otp', async (req, reply) => {
    const body = (req.body ?? {}) as { email?: string; challengeToken?: string; otp?: string; mfaCode?: string };
    const ip = req.ip ?? 'local';
    const ua = String(req.headers['user-agent'] ?? 'web');
    const now = new Date().toISOString();

    if (!body.challengeToken?.trim()) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Login challenge token is required. Please sign in again.');
    }

    const chRow = await db.queryOne<{ id: string; user_id: string; expires_at: string }>(
      `SELECT id, user_id, expires_at FROM password_resets WHERE token = ? AND used_at IS NULL`,
      [`login2fa:${body.challengeToken.trim()}`]
    );
    if (!chRow || chRow.expires_at < now) {
      throw new AppError(401, 'INVALID_LOGIN_CHALLENGE', 'Sign-in verification expired. Re-enter email and password.');
    }

    const { email } = await verifyEmailOtp(db, {
      email: body.email ?? '',
      otp: body.otp ?? '',
      ipAddress: ip,
      userAgent: ua,
    });

    const user = await db.queryOne<{
      id: string;
      email: string;
      display_name: string;
      active: number;
      is_privileged: number;
      mfa_enabled: number;
      onboarding_status: string;
      approval_status: string;
    }>(
      `SELECT id, email, display_name, active, is_privileged, mfa_enabled, onboarding_status, approval_status
       FROM users WHERE id = ? AND LOWER(email) = ?`,
      [chRow.user_id, email]
    );
    if (!user) throw new AppError(401, 'INVALID_LOGIN_CHALLENGE', 'User challenge mismatch.');

    await db.execute('UPDATE password_resets SET used_at = ? WHERE id = ?', [now, chRow.id]);
    await db.execute('UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?', [now, user.id]);

    return completeUserSession(db, reply, req, user, {
      ip,
      ua,
      now,
      mfaCode: body.mfaCode,
      loginReason: 'Signed in via Password + Email OTP',
    });
  });

  // Reset password via Email OTP
  app.post('/api/v1/auth/reset-password-otp', async (req) => {
    const body = (req.body ?? {}) as { email?: string; otp?: string; newPassword?: string };
    if (!body.newPassword || body.newPassword.length < 8) {
      throw new AppError(422, 'VALIDATION_ERROR', 'New password must be at least 8 characters.');
    }
    const { email } = await verifyEmailOtp(db, {
      email: body.email ?? '',
      otp: body.otp ?? '',
      ipAddress: req.ip ?? 'local',
      userAgent: String(req.headers['user-agent'] ?? 'web'),
    });
    const user = await db.queryOne<{ id: string; email: string }>('SELECT id, email FROM users WHERE LOWER(email) = ?', [email]);
    if (!user) throw new AppError(404, 'NOT_FOUND', 'No account found for this email.');
    const now = new Date().toISOString();
    await db.execute('UPDATE users SET password_hash = ?, email_verified = 1, updated_at = ? WHERE id = ?', [
      hashPassword(body.newPassword),
      now,
      user.id,
    ]);
    await revokeAllUserSessions(db, user.id);
    void sendSecurityNotificationEmail({
      db,
      to: user.email,
      title: 'Password Reset Confirmation',
      subject: 'Your Apex Supply Chain Password Was Reset',
      bodyHtml: `<p>Your password was updated on <strong>${now}</strong> via verified Email OTP.</p><p>All previous sessions have been revoked. If you did not authorize this change, contact your administrator immediately.</p>`,
      purpose: 'PASSWORD_RESET_CONFIRMATION',
    });
    return { ok: true, message: 'Password updated successfully. You can now sign in.' };
  });

  // Complete MFA step for privileged accounts after OTP verification
  app.post('/api/v1/auth/mfa/verify', async (req, reply) => {
    const body = (req.body ?? {}) as { challengeToken?: string; mfaCode?: string };
    if (!body.challengeToken?.trim() || !body.mfaCode?.trim()) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Challenge token and 6-digit MFA code are required.');
    }
    const now = new Date().toISOString();
    const row = await db.queryOne<{ id: string; user_id: string; expires_at: string }>(
      `SELECT id, user_id, expires_at FROM password_resets WHERE token = ? AND used_at IS NULL`,
      [`mfa:${body.challengeToken.trim()}`]
    );
    if (!row || row.expires_at < now) {
      throw new AppError(401, 'INVALID_MFA_CHALLENGE', 'MFA challenge expired or invalid. Restart sign-in.');
    }
    if (body.mfaCode.trim() !== config.privilegedMfaCode) {
      throw new AppError(401, 'INVALID_MFA', 'Invalid authenticator verification code.');
    }
    await db.execute('UPDATE password_resets SET used_at = ? WHERE id = ?', [now, row.id]);

    const mem = await db.queryOne<{ org_id: string; status: string }>(
      `SELECT org_id, status FROM memberships WHERE user_id = ? AND status = 'ACTIVE' ORDER BY created_at DESC LIMIT 1`,
      [row.user_id]
    );
    const orgId = mem?.org_id ?? null;
    const session = await createDbSession(db, {
      userId: row.user_id,
      orgId,
      ipAddress: req.ip ?? 'local',
      userAgent: String(req.headers['user-agent'] ?? 'web'),
    });
    const ctx = await loadSessionContext(db, row.user_id, orgId, session.csrfToken, session.sessionId);

    if (orgId) {
      await recordAuditEvent(db, {
        orgId,
        actorId: row.user_id,
        action: 'LOGIN_PRIVILEGED_MFA_SUCCESS',
        entityType: 'user',
        entityId: row.user_id,
        outcome: 'SUCCESS',
        details: { role: ctx.role },
      });
    }

    setSessionCookie(reply, session.token);
    return { user: ctx, onboardingRequired: ctx.onboardingRequired };
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    try {
      const ctx = await authenticateSessionOnly(db, req);
      requireCsrf(req, ctx);
      if (ctx.sessionId) {
        await revokeSession(db, ctx.sessionId);
      }
      if (ctx.orgId) {
        await recordAuditEvent(db, {
          orgId: ctx.orgId,
          actorId: ctx.userId,
          action: 'LOGOUT',
          entityType: 'user',
          entityId: ctx.userId,
          outcome: 'SUCCESS',
        });
      }
    } catch {
      // clear cookie even if session already expired
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return { ok: true };
  });

  app.post('/api/v1/auth/logout-all', async (req, reply) => {
    const ctx = await authenticateSessionOnly(db, req);
    requireCsrf(req, ctx);
    await revokeAllUserSessions(db, ctx.userId);
    if (ctx.orgId) {
      await recordAuditEvent(db, {
        orgId: ctx.orgId,
        actorId: ctx.userId,
        action: 'LOGOUT_ALL_DEVICES',
        entityType: 'user',
        entityId: ctx.userId,
        outcome: 'SUCCESS',
      });
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return { ok: true };
  });

  app.get('/api/v1/me', async (req) => {
    const ctx = await authenticateSessionOnly(db, req);
    if (!config.requireEmailOtp && ctx.onboardingRequired && !ctx.orgId && !ctx.isDemo && ctx.onboardingStatus !== 'PENDING_APPROVAL') {
      const provisioned = await provisionIsolatedOrganization(db, {
        userId: ctx.userId,
        email: ctx.email,
        fullName: ctx.displayName || ctx.email.split('@')[0],
        phone: ctx.phone ?? null,
        companyName: ctx.companyName?.trim() || `${ctx.displayName || 'Enterprise'} Workspace`,
        workspaceMode: 'SAMPLE_PACK',
      });
      if (ctx.sessionId) {
        await db.execute('UPDATE sessions SET org_id = ? WHERE id = ?', [provisioned.orgId, ctx.sessionId]);
      }
      return {
        user: await loadSessionContext(db, ctx.userId, provisioned.orgId, ctx.csrfToken, ctx.sessionId),
      };
    }
    return { user: ctx };
  });

  app.patch('/api/v1/auth/profile', async (req) => {
    const ctx = await authenticateSessionOnly(db, req);
    requireCsrf(req, ctx);
    const body = (req.body ?? {}) as {
      displayName?: string;
      phone?: string;
      jobTitle?: string;
      department?: string;
      companyName?: string;
      address?: string;
      city?: string;
      state?: string;
      pinCode?: string;
      profileImageUrl?: string;
      mfaEnabled?: boolean;
    };

    const nextDisplayName = body.displayName !== undefined ? body.displayName.trim() : ctx.displayName;
    if (!nextDisplayName || nextDisplayName.length < 2) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Display name must be at least 2 characters.', {
        displayName: 'Display name must be at least 2 characters.',
      });
    }
    const nextPhone = body.phone !== undefined ? body.phone.trim() || null : ctx.phone;
    if (nextPhone && !PHONE_REGEX.test(nextPhone)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Enter a valid phone number (7-20 digits/symbols).', {
        phone: 'Invalid phone format.',
      });
    }
    const nextPin = body.pinCode !== undefined ? body.pinCode.trim() || null : ctx.pinCode;
    if (nextPin && !/^[0-9]{4,10}$/.test(nextPin)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'PIN / postal code must be 4-10 digits.', {
        pinCode: 'PIN code must be 4-10 digits.',
      });
    }

    const now = new Date().toISOString();
    await db.execute(
      `UPDATE users
       SET display_name = ?,
           phone = ?,
           job_title = ?,
           department = ?,
           company_name = ?,
           address = ?,
           city = ?,
           state = ?,
           pin_code = ?,
           profile_image_url = ?,
           mfa_enabled = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        nextDisplayName,
        nextPhone,
        body.jobTitle !== undefined ? body.jobTitle.trim() || null : ctx.jobTitle,
        body.department !== undefined ? body.department.trim() || null : ctx.department,
        body.companyName !== undefined ? body.companyName.trim() || null : ctx.companyName,
        body.address !== undefined ? body.address.trim() || null : ctx.address,
        body.city !== undefined ? body.city.trim() || null : ctx.city,
        body.state !== undefined ? body.state.trim() || null : ctx.state,
        nextPin,
        body.profileImageUrl !== undefined ? body.profileImageUrl.trim() || null : ctx.profileImageUrl,
        body.mfaEnabled !== undefined ? (body.mfaEnabled ? 1 : 0) : ctx.mfaEnabled ? 1 : 0,
        now,
        ctx.userId,
      ]
    );
    if (ctx.orgId) {
      await recordAuditEvent(db, {
        orgId: ctx.orgId,
        actorId: ctx.userId,
        action: 'PROFILE_UPDATED',
        entityType: 'user',
        entityId: ctx.userId,
        outcome: 'SUCCESS',
      });
    }
    return { user: await loadSessionContext(db, ctx.userId, ctx.orgId || null, ctx.csrfToken, ctx.sessionId) };
  });

  app.get('/api/v1/auth/login-history', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const isAdmin = ctx.capabilities.includes('admin:manage');
    const rows = isAdmin
      ? await db.queryAll('SELECT * FROM login_attempts WHERE org_id = ? OR user_id = ? ORDER BY created_at DESC LIMIT 50', [
          ctx.orgId,
          ctx.userId,
        ])
      : await db.queryAll('SELECT * FROM login_attempts WHERE user_id = ? ORDER BY created_at DESC LIMIT 25', [ctx.userId]);
    return { items: rows };
  });

  app.post('/api/v1/admin/users/:id/status', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'admin:manage', 'user');
    const { id } = req.params as { id: string };
    const body = req.body as { status: 'ACTIVE' | 'SUSPENDED' };
    if (!['ACTIVE', 'SUSPENDED'].includes(body.status)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'status must be ACTIVE or SUSPENDED.');
    }
    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx.execute('UPDATE memberships SET status = ?, updated_at = ? WHERE user_id = ? AND org_id = ?', [
        body.status,
        now,
        id,
        ctx.orgId,
      ]);
      if (body.status === 'SUSPENDED') {
        await tx.execute('UPDATE users SET approval_status = ?, updated_at = ? WHERE id = ?', ['SUSPENDED', now, id]);
        await tx.execute('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND org_id = ? AND revoked_at IS NULL', [
          now,
          id,
          ctx.orgId,
        ]);
      } else {
        await tx.execute('UPDATE users SET approval_status = ?, updated_at = ? WHERE id = ?', ['ACTIVE', now, id]);
      }
      await recordAuditEvent(tx, {
        orgId: ctx.orgId,
        actorId: ctx.userId,
        action: `USER_STATUS_${body.status}`,
        entityType: 'user',
        entityId: id,
        outcome: 'SUCCESS',
      });
    });
    const targetUser = await db.queryOne<{ email: string }>('SELECT email FROM users WHERE id = ?', [id]);
    if (targetUser?.email) {
      void sendSecurityNotificationEmail({
        db,
        to: targetUser.email,
        title: body.status === 'ACTIVE' ? 'Account Activated' : 'Account Access Suspended',
        subject:
          body.status === 'ACTIVE'
            ? 'Your Apex Supply Chain Account Has Been Activated'
            : 'Security Notice: Your Account Access Was Suspended',
        bodyHtml:
          body.status === 'ACTIVE'
            ? `<p>An administrator has activated your Apex Supply Chain Control Tower membership.</p><p>You may now sign in with your verified credentials.</p>`
            : `<p>Your Apex Supply Chain Control Tower access was suspended by an administrator. Contact support for assistance.</p>`,
        purpose: body.status === 'ACTIVE' ? 'ACCOUNT_ACTIVATION' : 'SECURITY_ALERT',
      });
    }
    return { ok: true };
  });

  app.patch('/api/v1/admin/users/:id/membership', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'admin:manage', 'user');
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as {
      role?: string;
      canApprove?: boolean;
      approvalLimitInr?: number;
      siteIds?: string[];
    };
    const mem = await db.queryOne<{ id: string; role: string; can_approve: number; approval_limit_inr: number }>(
      'SELECT * FROM memberships WHERE user_id = ? AND org_id = ?',
      [id, ctx.orgId]
    );
    if (!mem) throw new AppError(404, 'NOT_FOUND', 'Membership not found.');

    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE memberships
         SET role = ?, can_approve = ?, approval_limit_inr = ?, updated_at = ?
         WHERE id = ? AND org_id = ?`,
        [
          body.role ?? mem.role,
          body.canApprove !== undefined ? (body.canApprove ? 1 : 0) : mem.can_approve,
          body.approvalLimitInr !== undefined ? Number(body.approvalLimitInr) : mem.approval_limit_inr,
          now,
          mem.id,
          ctx.orgId,
        ]
      );

      if (Array.isArray(body.siteIds) && body.siteIds.length > 0) {
        await tx.execute('DELETE FROM site_grants WHERE membership_id = ? AND org_id = ?', [mem.id, ctx.orgId]);
        for (const siteId of body.siteIds) {
          await tx.execute(
            `INSERT INTO site_grants (id, org_id, membership_id, site_id, created_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT DO NOTHING`,
            [crypto.randomUUID(), ctx.orgId, mem.id, siteId, now]
          );
        }
      }

      await recordAuditEvent(tx, {
        orgId: ctx.orgId,
        actorId: ctx.userId,
        action: 'MEMBERSHIP_UPDATED',
        entityType: 'user',
        entityId: id,
        outcome: 'SUCCESS',
        details: body as Record<string, unknown>,
      });
    });

    return { ok: true };
  });

  app.get('/api/v1/admin/permissions', async (req) => {
    const ctx = await authenticateRequest(db, req);
    await requireCapability(db, ctx, 'admin:manage', 'role_permissions');
    const rows = await db.queryAll('SELECT * FROM role_permissions ORDER BY role ASC, module ASC');
    return { items: rows };
  });

  app.patch('/api/v1/admin/permissions', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'admin:manage', 'role_permissions');
    const body = req.body as {
      role: string;
      module: string;
      can_view?: boolean;
      can_create?: boolean;
      can_edit?: boolean;
      can_delete?: boolean;
      can_approve?: boolean;
      can_reject?: boolean;
      can_assign?: boolean;
      can_export?: boolean;
    };
    await db.execute(
      `UPDATE role_permissions
       SET can_view = COALESCE(?, can_view),
           can_create = COALESCE(?, can_create),
           can_edit = COALESCE(?, can_edit),
           can_delete = COALESCE(?, can_delete),
           can_approve = COALESCE(?, can_approve),
           can_reject = COALESCE(?, can_reject),
           can_assign = COALESCE(?, can_assign),
           can_export = COALESCE(?, can_export)
       WHERE role = ? AND module = ?`,
      [
        body.can_view !== undefined ? (body.can_view ? 1 : 0) : null,
        body.can_create !== undefined ? (body.can_create ? 1 : 0) : null,
        body.can_edit !== undefined ? (body.can_edit ? 1 : 0) : null,
        body.can_delete !== undefined ? (body.can_delete ? 1 : 0) : null,
        body.can_approve !== undefined ? (body.can_approve ? 1 : 0) : null,
        body.can_reject !== undefined ? (body.can_reject ? 1 : 0) : null,
        body.can_assign !== undefined ? (body.can_assign ? 1 : 0) : null,
        body.can_export !== undefined ? (body.can_export ? 1 : 0) : null,
        body.role,
        body.module,
      ]
    );
    return { ok: true };
  });
}

async function completeUserSession(
  db: DbClient,
  reply: { setCookie: (name: string, val: string, opts: Record<string, unknown>) => unknown },
  req: { ip?: string; headers: Record<string, unknown> },
  user: {
    id: string;
    email: string;
    active: number;
    is_privileged: number;
    mfa_enabled: number;
    approval_status: string;
  },
  meta: {
    ip: string;
    ua: string;
    now: string;
    mfaCode?: string;
    skipPrivilegedMfa?: boolean;
    skipEmailVerifyUpdate?: boolean;
    autoProvisionIncompleteOrg?: boolean;
    loginReason: string;
  }
) {
  if (!user.active || user.approval_status === 'SUSPENDED' || user.approval_status === 'REJECTED') {
    await db.execute(
      `INSERT INTO login_attempts (id, email, ip_address, user_agent, otp_request_status, email_delivery_status, verification_status, outcome, reason, user_id, created_at)
       VALUES (?, ?, ?, ?, 'VERIFIED', 'SENT', 'VERIFIED', 'LOCKED', ?, ?, ?)`,
      [crypto.randomUUID(), user.email, meta.ip, meta.ua, `Account status: ${user.approval_status}`, user.id, meta.now]
    );
    throw new AppError(403, 'ACCOUNT_SUSPENDED', `Account access is ${user.approval_status.toLowerCase()}. Contact platform administration.`);
  }

  if (meta.skipEmailVerifyUpdate) {
    await db.execute('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?', [
      meta.now,
      meta.now,
      user.id,
    ]);
  } else {
    await db.execute('UPDATE users SET email_verified = 1, last_login_at = ?, updated_at = ? WHERE id = ?', [
      meta.now,
      meta.now,
      user.id,
    ]);
  }

  let mem = await db.queryOne<{ org_id: string; role: string; status: string }>(
    `SELECT org_id, role, status FROM memberships WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`,
    [user.id]
  );

  if (!mem && meta.autoProvisionIncompleteOrg && user.approval_status !== 'PENDING_APPROVAL') {
    const profile = await db.queryOne<{ display_name: string; phone: string | null; company_name: string | null }>(
      'SELECT display_name, phone, company_name FROM users WHERE id = ?',
      [user.id]
    );
    const provisioned = await provisionIsolatedOrganization(db, {
      userId: user.id,
      email: user.email,
      fullName: profile?.display_name ?? user.email.split('@')[0],
      phone: profile?.phone ?? null,
      companyName: profile?.company_name?.trim() || `${profile?.display_name ?? 'Enterprise'} Workspace`,
      workspaceMode: 'SAMPLE_PACK',
    });
    mem = { org_id: provisioned.orgId, role: 'platform_admin', status: 'ACTIVE' };
  }

  if (user.approval_status === 'PENDING_APPROVAL' || mem?.status === 'PENDING_APPROVAL') {
    await db.execute(
      `INSERT INTO login_attempts (id, email, ip_address, user_agent, otp_request_status, email_delivery_status, verification_status, outcome, reason, user_id, org_id, created_at)
       VALUES (?, ?, ?, ?, 'VERIFIED', 'SENT', 'VERIFIED', 'PENDING_APPROVAL', 'Awaiting administrator approval', ?, ?, ?)`,
      [crypto.randomUUID(), user.email, meta.ip, meta.ua, user.id, mem?.org_id ?? null, meta.now]
    );
    throw new AppError(
      403,
      'ACCOUNT_PENDING_APPROVAL',
      'Your organization or privileged account is pending administrator verification and approval.'
    );
  }

  if (mem && mem.status === 'SUSPENDED') {
    throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your organization membership is suspended.');
  }

  const requiresMfa =
    !meta.skipPrivilegedMfa &&
    Boolean(user.is_privileged || user.mfa_enabled || (mem && ['super_admin', 'government'].includes(mem.role)));
  if (requiresMfa && !meta.mfaCode) {
    const mfaToken = crypto.randomBytes(24).toString('hex');
    await db.execute(
      `INSERT INTO password_resets (id, user_id, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), user.id, `mfa:${mfaToken}`, new Date(Date.now() + 5 * 60_000).toISOString(), meta.now]
    );
    return {
      mfaRequired: true,
      challengeToken: mfaToken,
      message: 'Privileged / MFA-protected account requires a second verification factor.',
    };
  }

  if (requiresMfa && meta.mfaCode !== config.privilegedMfaCode) {
    throw new AppError(401, 'INVALID_MFA', 'Invalid authenticator verification code.');
  }

  const orgId = mem?.status === 'ACTIVE' ? mem.org_id : null;
  const session = await createDbSession(db, { userId: user.id, orgId, ipAddress: meta.ip, userAgent: meta.ua });
  const ctx = await loadSessionContext(db, user.id, orgId, session.csrfToken, session.sessionId);

  await db.execute(
    `INSERT INTO login_attempts (id, email, ip_address, user_agent, otp_request_status, email_delivery_status, verification_status, outcome, reason, user_id, org_id, created_at)
     VALUES (?, ?, ?, ?, 'VERIFIED', 'SENT', 'VERIFIED', 'SUCCESS', ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      user.email,
      meta.ip,
      meta.ua,
      ctx.onboardingRequired ? 'Verified; onboarding required' : meta.loginReason,
      user.id,
      orgId,
      meta.now,
    ]
  );

  if (orgId) {
    await recordAuditEvent(db, {
      orgId,
      actorId: user.id,
      action: 'LOGIN_SUCCESS',
      entityType: 'user',
      entityId: user.id,
      outcome: 'SUCCESS',
      details: { role: ctx.role, method: meta.loginReason },
    });
  }

  setSessionCookie(reply, session.token);
  return { user: ctx, onboardingRequired: ctx.onboardingRequired };
}
