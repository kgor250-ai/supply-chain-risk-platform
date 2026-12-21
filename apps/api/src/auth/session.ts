import crypto from 'node:crypto';
import { config } from '../config.js';
import type { DbClient } from '../db/client.js';
import type { Capability, PermissionMatrixRow, Role, UserSessionContext } from '../domain/types.js';
import { AppError } from '../domain/types.js';

export const SESSION_COOKIE_NAME = 'sc_session';

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  if (!stored || stored.startsWith('!')) return false;
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

interface SessionPayload {
  sid: string;
  userId: string;
  orgId: string;
  csrfToken: string;
  exp: number;
}

function signPayload(data: string): string {
  return crypto.createHmac('sha256', config.sessionSecret).update(data).digest('base64url');
}

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function createDbSession(
  db: DbClient,
  params: {
    userId: string;
    orgId: string | null;
    ipAddress?: string;
    userAgent?: string;
    rotateFromSessionId?: string;
  }
): Promise<{ sessionId: string; token: string; csrfToken: string }> {
  const sessionId = crypto.randomUUID();
  const csrfToken = crypto.randomBytes(16).toString('hex');
  const now = new Date();
  const expMs = now.getTime() + 1000 * 60 * 60 * 12;
  const payload: SessionPayload = {
    sid: sessionId,
    userId: params.userId,
    orgId: params.orgId ?? '',
    csrfToken,
    exp: expMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(encoded);
  const token = `${encoded}.${sig}`;
  const tokenHash = hashSessionToken(token);
  const nowIso = now.toISOString();

  if (params.rotateFromSessionId) {
    await db.execute('UPDATE sessions SET revoked_at = ? WHERE id = ?', [nowIso, params.rotateFromSessionId]);
  }

  await db.execute(
    `INSERT INTO sessions (id, user_id, org_id, token_hash, csrf_token, user_agent, ip_address, expires_at, last_seen_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      sessionId,
      params.userId,
      params.orgId || null,
      tokenHash,
      csrfToken,
      params.userAgent ?? null,
      params.ipAddress ?? null,
      new Date(expMs).toISOString(),
      nowIso,
      nowIso,
    ]
  );

  return { sessionId, token, csrfToken };
}

export function verifySessionSignature(token: string | undefined): SessionPayload | null {
  if (!token) return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = signPayload(encoded);
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.userId || !parsed.exp || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function validateSessionToken(
  db: DbClient,
  token: string | undefined
): Promise<SessionPayload | null> {
  const parsed = verifySessionSignature(token);
  if (!parsed || !token) return null;

  if (parsed.sid) {
    const row = await db.queryOne<{ id: string; org_id: string | null; revoked_at: string | null; expires_at: string }>(
      'SELECT id, org_id, revoked_at, expires_at FROM sessions WHERE id = ? AND token_hash = ?',
      [parsed.sid, hashSessionToken(token)]
    );
    if (!row || row.revoked_at || row.expires_at < new Date().toISOString()) {
      return null;
    }
    if (row.org_id && row.org_id !== parsed.orgId) {
      parsed.orgId = row.org_id;
    }
  }
  return parsed;
}

export async function revokeSession(db: DbClient, sessionId: string): Promise<void> {
  await db.execute('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [
    new Date().toISOString(),
    sessionId,
  ]);
}

export async function revokeAllUserSessions(db: DbClient, userId: string): Promise<void> {
  await db.execute('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', [
    new Date().toISOString(),
    userId,
  ]);
}

const ROLE_CAPABILITIES: Record<Role, Capability[]> = {
  super_admin: [
    'admin:manage',
    'orgs:manage',
    'orgs:verify',
    'projects:manage',
    'imports:write',
    'products:write',
    'suppliers:write',
    'pr:write',
    'rfq:write',
    'po:write',
    'po:approve',
    'po:acknowledge',
    'receipts:post',
    'inventory:adjust',
    'warehouse:manage',
    'shipments:write',
    'fleet:manage',
    'signals:write',
    'planning:edit',
    'planning:publish',
    'exceptions:manage',
    'decisions:propose',
    'decisions:approve',
    'decisions:execute',
    'reports:export',
    'assistant:query',
  ],
  government: [
    'orgs:verify',
    'projects:manage',
    'po:approve',
    'decisions:approve',
    'planning:publish',
    'exceptions:manage',
    'reports:export',
    'assistant:query',
  ],
  contractor: [
    'orgs:manage',
    'projects:manage',
    'imports:write',
    'products:write',
    'suppliers:write',
    'pr:write',
    'rfq:write',
    'po:write',
    'receipts:post',
    'inventory:adjust',
    'warehouse:manage',
    'signals:write',
    'planning:edit',
    'exceptions:manage',
    'decisions:propose',
    'decisions:execute',
    'reports:export',
    'assistant:query',
  ],
  supplier: [
    'quotation:submit',
    'po:acknowledge',
    'reports:export',
    'assistant:query',
  ],
  logistics_manager: [
    'shipments:write',
    'fleet:manage',
    'warehouse:manage',
    'exceptions:manage',
    'decisions:propose',
    'decisions:execute',
    'reports:export',
    'assistant:query',
  ],
  platform_admin: [
    'admin:manage',
    'orgs:manage',
    'orgs:verify',
    'projects:manage',
    'imports:write',
    'products:write',
    'suppliers:write',
    'pr:write',
    'rfq:write',
    'po:write',
    'po:acknowledge',
    'receipts:post',
    'inventory:adjust',
    'warehouse:manage',
    'shipments:write',
    'fleet:manage',
    'signals:write',
    'planning:edit',
    'exceptions:manage',
    'decisions:propose',
    'decisions:execute',
    'reports:export',
    'assistant:query',
  ],
  planner: [
    'planning:edit',
    'signals:write',
    'pr:write',
    'exceptions:manage',
    'decisions:propose',
    'reports:export',
    'assistant:query',
  ],
  buyer: [
    'suppliers:write',
    'pr:write',
    'rfq:write',
    'po:write',
    'po:acknowledge',
    'exceptions:manage',
    'decisions:propose',
    'decisions:execute',
    'reports:export',
    'assistant:query',
  ],
  warehouse_operator: [
    'receipts:post',
    'inventory:adjust',
    'warehouse:manage',
    'exceptions:manage',
    'decisions:execute',
    'reports:export',
    'assistant:query',
  ],
  logistics_coordinator: [
    'shipments:write',
    'fleet:manage',
    'exceptions:manage',
    'decisions:propose',
    'decisions:execute',
    'reports:export',
    'assistant:query',
  ],
  operations_approver: [
    'planning:publish',
    'po:approve',
    'exceptions:manage',
    'decisions:approve',
    'reports:export',
    'assistant:query',
  ],
  analyst: ['reports:export', 'assistant:query'],
};

export function resolveCapabilities(role: Role, canApprove: boolean): Capability[] {
  const caps = new Set<Capability>(ROLE_CAPABILITIES[role] ?? []);
  if (canApprove) {
    caps.add('decisions:approve');
    caps.add('planning:publish');
    caps.add('po:approve');
  }
  if (role === 'platform_admin' && !canApprove) {
    caps.delete('decisions:approve');
    caps.delete('po:approve');
  }
  return Array.from(caps);
}

export async function loadSessionContext(
  db: DbClient,
  userId: string,
  orgId: string | null,
  csrfToken: string,
  sessionId?: string
): Promise<UserSessionContext> {
  const userRow = await db.queryOne<{
    id: string;
    email: string;
    display_name: string;
    phone: string | null;
    department: string | null;
    job_title: string | null;
    profile_image_url: string | null;
    company_name: string | null;
    address: string | null;
    city: string | null;
    state: string | null;
    pin_code: string | null;
    is_demo: number;
    is_privileged: number;
    onboarding_status: string;
    active: number;
    email_verified: number;
    mfa_enabled: number;
  }>('SELECT * FROM users WHERE id = ?', [userId]);

  if (!userRow || !userRow.active) {
    throw new AppError(401, 'SESSION_INVALID', 'User account is inactive or no longer exists.');
  }

  // Find active or pending membership
  const memRow = orgId
    ? await db.queryOne<{
        id: string;
        org_id: string;
        role: Role;
        can_approve: number;
        approval_limit_inr: number;
        status: string;
        supplier_id: string | null;
        company_id: string | null;
      }>('SELECT * FROM memberships WHERE user_id = ? AND org_id = ? LIMIT 1', [userId, orgId])
    : await db.queryOne<{
        id: string;
        org_id: string;
        role: Role;
        can_approve: number;
        approval_limit_inr: number;
        status: string;
        supplier_id: string | null;
        company_id: string | null;
      }>("SELECT * FROM memberships WHERE user_id = ? ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END, created_at DESC LIMIT 1", [userId]);

  // If no organization membership yet, route verified user cleanly into Enterprise Onboarding
  if (!memRow) {
    return {
      sessionId,
      userId: userRow.id,
      email: userRow.email,
      displayName: userRow.display_name,
      phone: userRow.phone ?? null,
      department: userRow.department ?? null,
      jobTitle: userRow.job_title ?? null,
      profileImageUrl: userRow.profile_image_url ?? null,
      companyName: userRow.company_name ?? null,
      address: userRow.address ?? null,
      city: userRow.city ?? null,
      state: userRow.state ?? null,
      pinCode: userRow.pin_code ?? null,
      isDemo: Boolean(userRow.is_demo),
      isPrivileged: Boolean(userRow.is_privileged),
      onboardingStatus: userRow.onboarding_status ?? 'ONBOARDING_INCOMPLETE',
      onboardingRequired: true,
      orgId: '',
      orgName: 'Pending Organization Setup',
      orgSlug: '',
      orgCode: null,
      orgVerificationStatus: 'Pending',
      orgIndustry: null,
      orgWorkspaceMode: 'CLEAN',
      orgInterests: [],
      defaultCurrency: 'INR',
      defaultTimezone: 'Asia/Kolkata',
      dataMode: 'PRODUCTION',
      role: 'contractor',
      canApprove: false,
      approvalLimitInr: 0,
      supplierId: null,
      companyId: null,
      mfaEnabled: Boolean(userRow.mfa_enabled),
      emailVerified: Boolean(userRow.email_verified),
      grantedSiteIds: [],
      grantedSites: [],
      capabilities: [],
      permissions: [],
      csrfToken,
    };
  }

  if (memRow.status === 'SUSPENDED') {
    throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your organization membership has been suspended.');
  }

  const orgRow = await db.queryOne<{
    id: string;
    name: string;
    slug: string;
    org_code: string | null;
    industry: string | null;
    verification_status: string;
    onboarding_completed: number;
    workspace_mode: string;
    default_currency: string;
    default_timezone: string;
    data_mode: string;
  }>('SELECT * FROM organizations WHERE id = ?', [memRow.org_id]);

  if (!orgRow) {
    throw new AppError(401, 'SESSION_INVALID', 'Organization record not found.');
  }

  if (orgRow.verification_status === 'Suspended') {
    throw new AppError(403, 'ORGANIZATION_SUSPENDED', 'This organization has been suspended by a platform administrator.');
  }

  const prefRow = await db.queryOne<{ industry: string | null; interests_json: string }>(
    'SELECT industry, interests_json FROM organization_preferences WHERE org_id = ?',
    [orgRow.id]
  );

  let orgInterests: string[] = [];
  try {
    if (prefRow?.interests_json) orgInterests = JSON.parse(prefRow.interests_json) as string[];
  } catch {
    orgInterests = [];
  }

  // If membership is awaiting admin approval, restrict capabilities until approved
  if (memRow.status === 'PENDING_APPROVAL') {
    return {
      sessionId,
      userId: userRow.id,
      email: userRow.email,
      displayName: userRow.display_name,
      phone: userRow.phone ?? null,
      department: userRow.department ?? null,
      jobTitle: userRow.job_title ?? null,
      profileImageUrl: userRow.profile_image_url ?? null,
      companyName: userRow.company_name ?? null,
      address: userRow.address ?? null,
      city: userRow.city ?? null,
      state: userRow.state ?? null,
      pinCode: userRow.pin_code ?? null,
      isDemo: Boolean(userRow.is_demo),
      isPrivileged: Boolean(userRow.is_privileged),
      onboardingStatus: 'PENDING_APPROVAL',
      onboardingRequired: true,
      orgId: orgRow.id,
      orgName: orgRow.name,
      orgSlug: orgRow.slug,
      orgCode: orgRow.org_code ?? null,
      orgVerificationStatus: orgRow.verification_status,
      orgIndustry: prefRow?.industry ?? orgRow.industry ?? null,
      orgWorkspaceMode: orgRow.workspace_mode ?? 'CLEAN',
      orgInterests,
      defaultCurrency: orgRow.default_currency,
      defaultTimezone: orgRow.default_timezone,
      dataMode: orgRow.data_mode,
      role: memRow.role,
      canApprove: false,
      approvalLimitInr: 0,
      supplierId: memRow.supplier_id ?? null,
      companyId: memRow.company_id ?? null,
      mfaEnabled: Boolean(userRow.mfa_enabled),
      emailVerified: Boolean(userRow.email_verified),
      grantedSiteIds: [],
      grantedSites: [],
      capabilities: [],
      permissions: [],
      csrfToken,
    };
  }

  const sites = await db.queryAll<{
    id: string;
    code: string;
    name: string;
    timezone: string;
    site_type: string;
  }>(
    `SELECT s.id, s.code, s.name, s.timezone, s.site_type
     FROM site_grants sg
     JOIN sites s ON s.id = sg.site_id AND s.org_id = sg.org_id
     WHERE sg.membership_id = ? AND sg.org_id = ? AND s.active = 1
     ORDER BY s.code ASC`,
    [memRow.id, orgRow.id]
  );

  const permRows = await db.queryAll<{
    module: string;
    can_view: number;
    can_create: number;
    can_edit: number;
    can_delete: number;
    can_approve: number;
    can_reject: number;
    can_assign: number;
    can_export: number;
  }>('SELECT * FROM role_permissions WHERE role = ? ORDER BY module ASC', [memRow.role]);

  const canApprove =
    Boolean(memRow.can_approve) ||
    memRow.role === 'operations_approver' ||
    memRow.role === 'super_admin' ||
    memRow.role === 'government';

  const onboardingIncomplete = !orgRow.onboarding_completed && userRow.onboarding_status === 'ONBOARDING_INCOMPLETE';

  return {
    sessionId,
    userId: userRow.id,
    email: userRow.email,
    displayName: userRow.display_name,
    phone: userRow.phone ?? null,
    department: userRow.department ?? null,
    jobTitle: userRow.job_title ?? null,
    profileImageUrl: userRow.profile_image_url ?? null,
    companyName: userRow.company_name ?? null,
    address: userRow.address ?? null,
    city: userRow.city ?? null,
    state: userRow.state ?? null,
    pinCode: userRow.pin_code ?? null,
    isDemo: Boolean(userRow.is_demo),
    isPrivileged: Boolean(userRow.is_privileged),
    onboardingStatus: userRow.onboarding_status ?? 'ACTIVE',
    onboardingRequired: onboardingIncomplete,
    orgId: orgRow.id,
    orgName: orgRow.name,
    orgSlug: orgRow.slug,
    orgCode: orgRow.org_code ?? null,
    orgVerificationStatus: orgRow.verification_status ?? 'Pending',
    orgIndustry: prefRow?.industry ?? orgRow.industry ?? null,
    orgWorkspaceMode: orgRow.workspace_mode ?? 'CLEAN',
    orgInterests,
    defaultCurrency: orgRow.default_currency,
    defaultTimezone: orgRow.default_timezone,
    dataMode: orgRow.data_mode,
    role: memRow.role,
    canApprove,
    approvalLimitInr: memRow.approval_limit_inr,
    supplierId: memRow.supplier_id ?? null,
    companyId: memRow.company_id ?? null,
    mfaEnabled: Boolean(userRow.mfa_enabled),
    emailVerified: Boolean(userRow.email_verified),
    grantedSiteIds: sites.map((s) => s.id),
    grantedSites: sites.map((s) => ({
      id: s.id,
      code: s.code,
      name: s.name,
      timezone: s.timezone,
      siteType: s.site_type,
    })),
    capabilities: resolveCapabilities(memRow.role, canApprove),
    permissions: permRows.map((p): PermissionMatrixRow => ({
      module: p.module,
      canView: Boolean(p.can_view),
      canCreate: Boolean(p.can_create),
      canEdit: Boolean(p.can_edit),
      canDelete: Boolean(p.can_delete),
      canApprove: Boolean(p.can_approve),
      canReject: Boolean(p.can_reject),
      canAssign: Boolean(p.can_assign),
      canExport: Boolean(p.can_export),
    })),
    csrfToken,
  };
}
