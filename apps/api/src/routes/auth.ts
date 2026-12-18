import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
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
import { recordAuditEvent } from '../domain/audit.js';
import { AppError } from '../domain/types.js';

const PHONE_REGEX = /^[+0-9\-\s()]{7,20}$/;

function setSessionCookie(reply: { setCookie: (name: string, val: string, opts: Record<string, unknown>) => unknown }, token: string) {
  reply.setCookie(SESSION_COOKIE_NAME, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: 60 * 60 * 12,
  });
}

export function registerAuthRoutes(app: FastifyInstance, db: DbClient) {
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

  // Phase 3.2 - 3.4: Request single-use 6-digit Passwordless Email OTP
  app.post('/api/v1/auth/otp/request', async (req) => {
    const body = (req.body ?? {}) as { email?: string };
    const result = await requestEmailOtp(db, {
      email: body.email ?? '',
      ipAddress: req.ip ?? 'local',
      userAgent: String(req.headers['user-agent'] ?? 'web'),
    });
    return result;
  });

  // Phase 3.5 - 3.8: Verify 6-digit Email OTP -> Login existing user OR start Onboarding for new user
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
    let user = await db.queryOne<{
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
      // Phase 3.7: Verified new email -> create verified user in ONBOARDING state (never auto-assign org-apex-pilot)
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

    if (!user.active || user.approval_status === 'SUSPENDED' || user.approval_status === 'REJECTED') {
      await db.execute(
        `INSERT INTO login_attempts (id, email, ip_address, user_agent, otp_request_status, email_delivery_status, verification_status, outcome, reason, user_id, created_at)
         VALUES (?, ?, ?, ?, 'VERIFIED', 'SENT', 'VERIFIED', 'LOCKED', ?, ?, ?)`,
        [crypto.randomUUID(), email, ip, ua, `Account status: ${user.approval_status}`, user.id, now]
      );
      throw new AppError(403, 'ACCOUNT_SUSPENDED', `Account access is ${user.approval_status.toLowerCase()}. Contact platform administration.`);
    }

    await db.execute('UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?', [now, user.id]);

    // Check membership state
    const mem = await db.queryOne<{ org_id: string; role: string; status: string }>(
      `SELECT org_id, role, status FROM memberships WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`,
      [user.id]
    );

    if (user.approval_status === 'PENDING_APPROVAL' || mem?.status === 'PENDING_APPROVAL') {
      await db.execute(
        `INSERT INTO login_attempts (id, email, ip_address, user_agent, otp_request_status, email_delivery_status, verification_status, outcome, reason, user_id, org_id, created_at)
         VALUES (?, ?, ?, ?, 'VERIFIED', 'SENT', 'VERIFIED', 'PENDING_APPROVAL', 'Awaiting administrator approval', ?, ?, ?)`,
        [crypto.randomUUID(), email, ip, ua, user.id, mem?.org_id ?? null, now]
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

    // Phase 3.8: Privileged account MFA check
    const requiresMfa = Boolean(user.is_privileged || user.mfa_enabled || (mem && ['super_admin', 'government'].includes(mem.role)));
    if (requiresMfa && !body.mfaCode) {
      // Issue a single-use server-side MFA verification challenge token so the user does not have to re-request OTP
      const mfaToken = crypto.randomBytes(24).toString('hex');
      await db.execute(
        `INSERT INTO password_resets (id, user_id, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), user.id, `mfa:${mfaToken}`, new Date(Date.now() + 5 * 60_000).toISOString(), now]
      );
      return {
        mfaRequired: true,
        challengeToken: mfaToken,
        message: 'Privileged / MFA-protected account requires a second verification factor.',
      };
    }

    if (requiresMfa && body.mfaCode !== config.privilegedMfaCode) {
      throw new AppError(401, 'INVALID_MFA', 'Invalid authenticator verification code.');
    }

    const orgId = mem?.status === 'ACTIVE' ? mem.org_id : null;
    const session = await createDbSession(db, { userId: user.id, orgId, ipAddress: ip, userAgent: ua });
    const ctx = await loadSessionContext(db, user.id, orgId, session.csrfToken, session.sessionId);

    await db.execute(
      `INSERT INTO login_attempts (id, email, ip_address, user_agent, otp_request_status, email_delivery_status, verification_status, outcome, reason, user_id, org_id, created_at)
       VALUES (?, ?, ?, ?, 'VERIFIED', 'SENT', 'VERIFIED', 'SUCCESS', ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        email,
        ip,
        ua,
        ctx.onboardingRequired ? 'Verified; resuming onboarding' : 'Signed in via Email OTP',
        user.id,
        orgId,
        now,
      ]
    );

    if (orgId) {
      await recordAuditEvent(db, {
        orgId,
        actorId: user.id,
        action: 'LOGIN_OTP_SUCCESS',
        entityType: 'user',
        entityId: user.id,
        outcome: 'SUCCESS',
        details: { role: ctx.role },
      });
    }

    setSessionCookie(reply, session.token);
    return { user: ctx, onboardingRequired: ctx.onboardingRequired };
  });

  // Complete MFA step for privileged accounts after Email OTP verification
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

  // Demo-only quick sign-in endpoint for seeded local pilot personas (only when ENABLE_DEMO_LOGIN=true)
  app.post('/api/v1/auth/login', async (req, reply) => {
    const body = (req.body ?? {}) as { email?: string; password?: string; mfaCode?: string };
    const email = body.email?.trim().toLowerCase();
    const password = body.password ?? '';

    if (!email || !password) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Email and password are required.');
    }

    const user = await db.queryOne<{
      id: string;
      email: string;
      password_hash: string;
      active: number;
      is_demo: number;
      mfa_enabled: number;
      org_id: string;
      membership_status: string;
    }>(
      `SELECT u.id, u.email, u.password_hash, u.active, u.is_demo, u.mfa_enabled, m.org_id, m.status AS membership_status
       FROM users u
       JOIN memberships m ON m.user_id = u.id
       WHERE LOWER(u.email) = ?
       LIMIT 1`,
      [email]
    );

    if (!user || !user.is_demo || !config.enableDemoLogin) {
      throw new AppError(
        403,
        'OTP_REQUIRED',
        'Standard accounts use passwordless Email OTP sign-in. Enter your email to receive a 6-digit verification code.'
      );
    }

    if (!verifyPassword(password, user.password_hash)) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid demo credentials.');
    }
    if (!user.active || user.membership_status !== 'ACTIVE') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Demo account is inactive.');
    }

    const session = await createDbSession(db, {
      userId: user.id,
      orgId: user.org_id,
      ipAddress: req.ip ?? 'local',
      userAgent: String(req.headers['user-agent'] ?? 'web'),
    });
    const ctx = await loadSessionContext(db, user.id, user.org_id, session.csrfToken, session.sessionId);
    setSessionCookie(reply, session.token);
    return { user: ctx };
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
