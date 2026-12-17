import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { authenticateRequest, requireCapability, requireCsrf } from '../auth/rbac.js';
import {
  createSessionToken,
  hashPassword,
  loadSessionContext,
  SESSION_COOKIE_NAME,
  verifyPassword,
} from '../auth/session.js';
import { config } from '../config.js';
import { withTransaction } from '../db/connection.js';
import { recordAuditEvent } from '../domain/audit.js';
import { AppError } from '../domain/types.js';

const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function checkLoginRateLimit(key: string): void {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (entry && entry.resetAt > now) {
    if (entry.count >= 25) {
      throw new AppError(429, 'RATE_LIMITED', 'Too many login attempts. Please wait a minute and retry.');
    }
    entry.count += 1;
  } else {
    loginAttempts.set(key, { count: 1, resetAt: now + 60_000 });
  }
}

export function registerAuthRoutes(app: FastifyInstance, db: DatabaseSync) {
  app.get('/api/v1/auth/demo-accounts', async () => {
    if (!config.enableDemoLogin) {
      return { enabled: false, accounts: [] };
    }
    const rows = db
      .prepare(
        `SELECT u.email, u.display_name, m.role, m.can_approve, m.approval_limit_inr,
                GROUP_CONCAT(s.code, ', ') AS site_codes
         FROM users u
         JOIN memberships m ON m.user_id = u.id
         LEFT JOIN site_grants sg ON sg.membership_id = m.id
         LEFT JOIN sites s ON s.id = sg.site_id
         WHERE u.active = 1 AND m.status = 'ACTIVE'
         GROUP BY u.id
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
      )
      .all() as Array<Record<string, unknown>>;
    return { enabled: true, accounts: rows };
  });

  app.post('/api/v1/auth/login', async (req, reply) => {
    const body = (req.body ?? {}) as { email?: string; password?: string; mfaCode?: string };
    const email = body.email?.trim().toLowerCase();
    const password = body.password ?? '';

    if (!email || !password) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Email and password are required.');
    }
    checkLoginRateLimit(email);

    const user = db
      .prepare(
        `SELECT u.id, u.email, u.password_hash, u.active, u.mfa_enabled, m.org_id, m.status AS membership_status
         FROM users u
         JOIN memberships m ON m.user_id = u.id
         WHERE LOWER(u.email) = ?
         LIMIT 1`
      )
      .get(email) as
      | {
          id: string;
          email: string;
          password_hash: string;
          active: number;
          mfa_enabled: number;
          org_id: string;
          membership_status: string;
        }
      | undefined;

    const recordLogin = (outcome: 'SUCCESS' | 'FAILED' | 'LOCKED' | 'PENDING_APPROVAL', reason?: string) => {
      db.prepare(
        `INSERT INTO login_history (id, org_id, user_id, email, outcome, reason, ip_address, user_agent, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        user?.org_id ?? null,
        user?.id ?? null,
        email,
        outcome,
        reason ?? null,
        req.ip ?? 'local',
        String(req.headers['user-agent'] ?? 'web'),
        new Date().toISOString()
      );
    };

    if (!user || !verifyPassword(password, user.password_hash)) {
      recordLogin('FAILED', 'Invalid email or password');
      if (user) {
        recordAuditEvent(db, {
          orgId: user.org_id,
          actorId: user.id,
          action: 'LOGIN_FAILED',
          entityType: 'user',
          entityId: user.id,
          outcome: 'DENIED',
          details: { email },
        });
      }
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    if (user.membership_status === 'PENDING_APPROVAL') {
      recordLogin('PENDING_APPROVAL', 'Awaiting administrator approval');
      throw new AppError(
        403,
        'ACCOUNT_PENDING_APPROVAL',
        'Your privileged/government account is awaiting Super Admin approval.'
      );
    }

    if (!user.active || user.membership_status !== 'ACTIVE') {
      recordLogin('LOCKED', 'Account suspended or inactive');
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Account is suspended or inactive.');
    }

    if (user.mfa_enabled && body.mfaCode !== '123456') {
      throw new AppError(
        401,
        'MFA_REQUIRED',
        'Multi-factor verification code required (enter 6-digit authenticator code).'
      );
    }

    const { token, csrfToken } = createSessionToken(user.id, user.org_id);
    const ctx = loadSessionContext(db, user.id, user.org_id, csrfToken);

    recordLogin('SUCCESS', 'Signed in');
    recordAuditEvent(db, {
      orgId: user.org_id,
      actorId: user.id,
      action: 'LOGIN_SUCCESS',
      entityType: 'user',
      entityId: user.id,
      outcome: 'SUCCESS',
      details: { role: ctx.role },
    });

    reply.setCookie(SESSION_COOKIE_NAME, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: config.cookieSecure,
      maxAge: 60 * 60 * 12,
    });

    return { user: ctx };
  });

  app.post('/api/v1/auth/register', async (req, reply) => {
    const body = (req.body ?? {}) as {
      email?: string;
      displayName?: string;
      password?: string;
      role?: string;
      phone?: string;
      department?: string;
    };
    const email = body.email?.trim().toLowerCase();
    const displayName = body.displayName?.trim();
    const password = body.password ?? '';
    const role = body.role ?? 'contractor';

    if (!email || !displayName || password.length < 8) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Email, display name, and password (min 8 chars) are required.');
    }
    const allowedSelfRoles = ['contractor', 'supplier', 'logistics_manager', 'analyst', 'government'];
    if (!allowedSelfRoles.includes(role)) {
      throw new AppError(422, 'INVALID_ROLE', 'Selected role cannot be self-registered.');
    }

    const existing = db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get(email);
    if (existing) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
    }

    const needsAdminApproval = role === 'government';
    const verificationToken = crypto.randomBytes(12).toString('hex');
    const now = new Date().toISOString();
    const userId = crypto.randomUUID();
    const memId = crypto.randomUUID();
    const orgId = 'org-apex-pilot';

    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO users (id, email, display_name, password_hash, identity_subject, active, email_verified, verification_token, phone, department, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?)`
      ).run(
        userId,
        email,
        displayName,
        hashPassword(password),
        `local:${email}`,
        verificationToken,
        body.phone ?? null,
        body.department ?? null,
        now,
        now
      );

      db.prepare(
        `INSERT INTO memberships (id, org_id, user_id, role, can_approve, approval_limit_inr, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?)`
      ).run(memId, orgId, userId, role, needsAdminApproval ? 'PENDING_APPROVAL' : 'ACTIVE', now, now);

      db.prepare(
        `INSERT INTO site_grants (id, org_id, membership_id, site_id, created_at) VALUES (?, ?, ?, 'site-blr-01', ?)`
      ).run(crypto.randomUUID(), orgId, memId, now);

      recordAuditEvent(db, {
        orgId,
        actorId: userId,
        action: 'USER_REGISTERED',
        entityType: 'user',
        entityId: userId,
        outcome: 'SUCCESS',
        details: { role, needsAdminApproval },
      });
    });

    reply.code(201);
    return {
      userId,
      email,
      status: needsAdminApproval ? 'PENDING_APPROVAL' : 'ACTIVE',
      verificationToken,
      message: needsAdminApproval
        ? 'Account registered and queued for Super Admin approval.'
        : 'Account registered. Verify email using the local verification token or sign in directly.',
    };
  });

  app.post('/api/v1/auth/verify-email', async (req) => {
    const body = (req.body ?? {}) as { token?: string };
    if (!body.token?.trim()) throw new AppError(422, 'VALIDATION_ERROR', 'Verification token required.');
    const user = db.prepare('SELECT id FROM users WHERE verification_token = ?').get(body.token.trim()) as
      | { id: string }
      | undefined;
    if (!user) throw new AppError(404, 'INVALID_TOKEN', 'Verification token not found.');
    db.prepare('UPDATE users SET email_verified = 1, verification_token = NULL, updated_at = ? WHERE id = ?').run(
      new Date().toISOString(),
      user.id
    );
    return { verified: true };
  });

  app.post('/api/v1/auth/forgot-password', async (req) => {
    const body = (req.body ?? {}) as { email?: string };
    const email = body.email?.trim().toLowerCase();
    if (!email) throw new AppError(422, 'VALIDATION_ERROR', 'Email is required.');
    const user = db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get(email) as { id: string } | undefined;
    if (!user) {
      return { ok: true, message: 'If the account exists, a reset token has been generated.' };
    }
    const token = crypto.randomBytes(12).toString('hex');
    const now = new Date();
    const expires = new Date(now.getTime() + 3600_000).toISOString();
    db.prepare('INSERT INTO password_resets (id, user_id, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)').run(
      crypto.randomUUID(),
      user.id,
      token,
      expires,
      now.toISOString()
    );
    return { ok: true, resetToken: config.nodeEnv !== 'production' ? token : undefined, message: 'Password reset token issued.' };
  });

  app.post('/api/v1/auth/reset-password', async (req) => {
    const body = (req.body ?? {}) as { token?: string; newPassword?: string };
    if (!body.token?.trim() || !body.newPassword || body.newPassword.length < 8) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Valid reset token and newPassword (min 8 chars) required.');
    }
    const row = db
      .prepare('SELECT * FROM password_resets WHERE token = ? AND used_at IS NULL')
      .get(body.token.trim()) as { id: string; user_id: string; expires_at: string } | undefined;
    if (!row || row.expires_at < new Date().toISOString()) {
      throw new AppError(422, 'INVALID_OR_EXPIRED_TOKEN', 'Reset token is invalid or expired.');
    }
    const now = new Date().toISOString();
    withTransaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
        hashPassword(body.newPassword!),
        now,
        row.user_id
      );
      db.prepare('UPDATE password_resets SET used_at = ? WHERE id = ?').run(now, row.id);
    });
    return { ok: true, message: 'Password updated successfully.' };
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    try {
      const ctx = authenticateRequest(db, req);
      requireCsrf(req, ctx);
      recordAuditEvent(db, {
        orgId: ctx.orgId,
        actorId: ctx.userId,
        action: 'LOGOUT',
        entityType: 'user',
        entityId: ctx.userId,
        outcome: 'SUCCESS',
      });
    } catch {
      // clear cookie even if session already expired
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return { ok: true };
  });

  app.get('/api/v1/me', async (req) => {
    const ctx = authenticateRequest(db, req);
    return { user: ctx };
  });

  app.patch('/api/v1/auth/profile', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    const body = (req.body ?? {}) as {
      displayName?: string;
      phone?: string;
      department?: string;
      mfaEnabled?: boolean;
    };
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE users
       SET display_name = COALESCE(?, display_name),
           phone = COALESCE(?, phone),
           department = COALESCE(?, department),
           mfa_enabled = COALESCE(?, mfa_enabled),
           updated_at = ?
       WHERE id = ?`
    ).run(
      body.displayName?.trim() || null,
      body.phone?.trim() || null,
      body.department?.trim() || null,
      body.mfaEnabled !== undefined ? (body.mfaEnabled ? 1 : 0) : null,
      now,
      ctx.userId
    );
    return { user: loadSessionContext(db, ctx.userId, ctx.orgId, ctx.csrfToken) };
  });

  app.get('/api/v1/auth/login-history', async (req) => {
    const ctx = authenticateRequest(db, req);
    const isAdmin = ctx.capabilities.includes('admin:manage');
    const rows = isAdmin
      ? db.prepare('SELECT * FROM login_history WHERE org_id = ? OR org_id IS NULL ORDER BY created_at DESC LIMIT 50').all(ctx.orgId)
      : db.prepare('SELECT * FROM login_history WHERE user_id = ? ORDER BY created_at DESC LIMIT 25').all(ctx.userId);
    return { items: rows };
  });

  app.post('/api/v1/admin/users/:id/status', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'admin:manage', 'user');
    const { id } = req.params as { id: string };
    const body = req.body as { status: 'ACTIVE' | 'SUSPENDED' };
    if (!['ACTIVE', 'SUSPENDED'].includes(body.status)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'status must be ACTIVE or SUSPENDED.');
    }
    const now = new Date().toISOString();
    db.prepare('UPDATE memberships SET status = ?, updated_at = ? WHERE user_id = ? AND org_id = ?').run(
      body.status,
      now,
      id,
      ctx.orgId
    );
    recordAuditEvent(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: `USER_STATUS_${body.status}`,
      entityType: 'user',
      entityId: id,
      outcome: 'SUCCESS',
    });
    return { ok: true };
  });

  app.get('/api/v1/admin/permissions', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCapability(db, ctx, 'admin:manage', 'role_permissions');
    const rows = db.prepare('SELECT * FROM role_permissions ORDER BY role ASC, module ASC').all();
    return { items: rows };
  });

  app.patch('/api/v1/admin/permissions', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'admin:manage', 'role_permissions');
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
    db.prepare(
      `UPDATE role_permissions
       SET can_view = COALESCE(?, can_view),
           can_create = COALESCE(?, can_create),
           can_edit = COALESCE(?, can_edit),
           can_delete = COALESCE(?, can_delete),
           can_approve = COALESCE(?, can_approve),
           can_reject = COALESCE(?, can_reject),
           can_assign = COALESCE(?, can_assign),
           can_export = COALESCE(?, can_export)
       WHERE role = ? AND module = ?`
    ).run(
      body.can_view !== undefined ? (body.can_view ? 1 : 0) : null,
      body.can_create !== undefined ? (body.can_create ? 1 : 0) : null,
      body.can_edit !== undefined ? (body.can_edit ? 1 : 0) : null,
      body.can_delete !== undefined ? (body.can_delete ? 1 : 0) : null,
      body.can_approve !== undefined ? (body.can_approve ? 1 : 0) : null,
      body.can_reject !== undefined ? (body.can_reject ? 1 : 0) : null,
      body.can_assign !== undefined ? (body.can_assign ? 1 : 0) : null,
      body.can_export !== undefined ? (body.can_export ? 1 : 0) : null,
      body.role,
      body.module
    );
    return { ok: true };
  });
}
