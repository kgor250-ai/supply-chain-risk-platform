import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { config } from '../config.js';
import type { Capability, PermissionMatrixRow, Role, UserSessionContext } from '../domain/types.js';
import { AppError } from '../domain/types.js';

export const SESSION_COOKIE_NAME = 'sc_session';

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

interface SessionPayload {
  userId: string;
  orgId: string;
  csrfToken: string;
  exp: number;
}

function signPayload(data: string): string {
  return crypto.createHmac('sha256', config.sessionSecret).update(data).digest('base64url');
}

export function createSessionToken(userId: string, orgId: string): {
  token: string;
  csrfToken: string;
} {
  const csrfToken = crypto.randomBytes(16).toString('hex');
  const payload: SessionPayload = {
    userId,
    orgId,
    csrfToken,
    exp: Date.now() + 1000 * 60 * 60 * 12,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(encoded);
  return { token: `${encoded}.${sig}`, csrfToken };
}

export function verifySessionToken(token: string | undefined): SessionPayload | null {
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
    if (!parsed.userId || !parsed.orgId || !parsed.exp || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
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
    'projects:manage',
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
    'signals:write',
    'exceptions:manage',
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

export function loadSessionContext(
  db: DatabaseSync,
  userId: string,
  orgId: string,
  csrfToken: string
): UserSessionContext {
  const row = db
    .prepare(
      `SELECT
        u.id AS user_id,
        u.email,
        u.display_name,
        u.phone,
        u.department,
        u.company_name,
        u.address,
        u.city,
        u.state,
        u.pin_code,
        u.is_demo,
        u.active AS user_active,
        u.email_verified,
        u.mfa_enabled,
        o.id AS org_id,
        o.name AS org_name,
        o.slug AS org_slug,
        o.default_currency,
        o.default_timezone,
        o.data_mode,
        m.id AS membership_id,
        m.role,
        m.can_approve,
        m.approval_limit_inr,
        m.status AS membership_status,
        m.supplier_id,
        m.company_id
      FROM users u
      JOIN memberships m ON m.user_id = u.id AND m.org_id = ?
      JOIN organizations o ON o.id = m.org_id
      WHERE u.id = ?`
    )
    .get(orgId, userId) as
    | {
        user_id: string;
        email: string;
        display_name: string;
        phone: string | null;
        department: string | null;
        company_name: string | null;
        address: string | null;
        city: string | null;
        state: string | null;
        pin_code: string | null;
        is_demo: number;
        user_active: number;
        email_verified: number;
        mfa_enabled: number;
        org_id: string;
        org_name: string;
        org_slug: string;
        default_currency: string;
        default_timezone: string;
        data_mode: string;
        membership_id: string;
        role: Role;
        can_approve: number;
        approval_limit_inr: number;
        membership_status: string;
        supplier_id: string | null;
        company_id: string | null;
      }
    | undefined;

  if (!row || !row.user_active || row.membership_status !== 'ACTIVE') {
    throw new AppError(401, 'SESSION_INVALID', 'Active organization membership not found.');
  }

  const sites = db
    .prepare(
      `SELECT s.id, s.code, s.name, s.timezone, s.site_type
       FROM site_grants sg
       JOIN sites s ON s.id = sg.site_id AND s.org_id = sg.org_id
       WHERE sg.membership_id = ? AND sg.org_id = ? AND s.active = 1
       ORDER BY s.code ASC`
    )
    .all(row.membership_id, row.org_id) as Array<{
    id: string;
    code: string;
    name: string;
    timezone: string;
    site_type: string;
  }>;

  const permRows = db
    .prepare('SELECT * FROM role_permissions WHERE role = ? ORDER BY module ASC')
    .all(row.role) as Array<{
    module: string;
    can_view: number;
    can_create: number;
    can_edit: number;
    can_delete: number;
    can_approve: number;
    can_reject: number;
    can_assign: number;
    can_export: number;
  }>;

  const canApprove =
    Boolean(row.can_approve) ||
    row.role === 'operations_approver' ||
    row.role === 'super_admin' ||
    row.role === 'government';

  return {
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    phone: row.phone ?? null,
    department: row.department ?? null,
    companyName: row.company_name ?? null,
    address: row.address ?? null,
    city: row.city ?? null,
    state: row.state ?? null,
    pinCode: row.pin_code ?? null,
    isDemo: Boolean(row.is_demo),
    orgId: row.org_id,
    orgName: row.org_name,
    orgSlug: row.org_slug,
    defaultCurrency: row.default_currency,
    defaultTimezone: row.default_timezone,
    dataMode: row.data_mode,
    role: row.role,
    canApprove,
    approvalLimitInr: row.approval_limit_inr,
    supplierId: row.supplier_id ?? null,
    companyId: row.company_id ?? null,
    mfaEnabled: Boolean(row.mfa_enabled),
    emailVerified: Boolean(row.email_verified),
    grantedSiteIds: sites.map((s) => s.id),
    grantedSites: sites.map((s) => ({
      id: s.id,
      code: s.code,
      name: s.name,
      timezone: s.timezone,
      siteType: s.site_type,
    })),
    capabilities: resolveCapabilities(row.role, canApprove),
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
