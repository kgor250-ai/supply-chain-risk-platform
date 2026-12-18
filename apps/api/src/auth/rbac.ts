import type { FastifyRequest } from 'fastify';
import type { DbClient } from '../db/client.js';
import { recordAuditEvent } from '../domain/audit.js';
import { AppError, type Capability, type UserSessionContext } from '../domain/types.js';
import { loadSessionContext, SESSION_COOKIE_NAME, validateSessionToken } from './session.js';

declare module 'fastify' {
  interface FastifyRequest {
    sessionUser?: UserSessionContext;
    correlationId: string;
  }
}

export async function authenticateSessionOnly(db: DbClient, req: FastifyRequest): Promise<UserSessionContext> {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  const payload = await validateSessionToken(db, token);
  if (!payload) {
    throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required. Please sign in.');
  }
  const ctx = await loadSessionContext(db, payload.userId, payload.orgId, payload.csrfToken, payload.sid);
  req.sessionUser = ctx;
  return ctx;
}

export async function authenticateRequest(db: DbClient, req: FastifyRequest): Promise<UserSessionContext> {
  const ctx = await authenticateSessionOnly(db, req);
  if (ctx.onboardingRequired || !ctx.orgId) {
    if (ctx.onboardingStatus === 'PENDING_APPROVAL') {
      throw new AppError(
        403,
        'ACCOUNT_PENDING_APPROVAL',
        'Your organization membership or privileged account is awaiting administrator approval.'
      );
    }
    throw new AppError(403, 'ONBOARDING_REQUIRED', 'Complete organization onboarding before accessing workspace data.');
  }
  return ctx;
}

export function requireCsrf(req: FastifyRequest, ctx: UserSessionContext): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
  const headerToken = req.headers['x-csrf-token'];
  if (typeof headerToken !== 'string' || headerToken !== ctx.csrfToken) {
    throw new AppError(403, 'CSRF_INVALID', 'Missing or invalid X-CSRF-Token header.');
  }
}

export async function requireCapability(
  db: DbClient,
  ctx: UserSessionContext,
  capability: Capability,
  entityType: string,
  entityId?: string | null,
  siteId?: string | null
): Promise<void> {
  if (!ctx.capabilities.includes(capability)) {
    if (ctx.orgId) {
      await recordAuditEvent(db, {
        orgId: ctx.orgId,
        siteId,
        actorId: ctx.userId,
        action: `CAPABILITY_DENIED:${capability}`,
        entityType,
        entityId,
        outcome: 'DENIED',
        details: { role: ctx.role, requiredCapability: capability },
      });
    }
    throw new AppError(
      403,
      'FORBIDDEN_ACTION',
      `Role ${ctx.role} is not permitted to perform ${capability}.`
    );
  }
}

export async function resolveScopedSiteIds(
  db: DbClient,
  ctx: UserSessionContext,
  requestedSiteId?: string | null,
  entityType = 'site_scope',
  entityId?: string | null
): Promise<string[]> {
  if (ctx.grantedSiteIds.length === 0) {
    if (ctx.orgId) {
      await recordAuditEvent(db, {
        orgId: ctx.orgId,
        siteId: requestedSiteId ?? null,
        actorId: ctx.userId,
        action: 'SITE_ACCESS_DENIED',
        entityType,
        entityId,
        outcome: 'DENIED',
        details: { reason: 'NO_SITE_GRANTS' },
      });
    }
    throw new AppError(403, 'NO_SITE_GRANTS', 'User has no permitted site grants.');
  }

  if (!requestedSiteId || requestedSiteId === 'all') {
    return ctx.grantedSiteIds;
  }

  if (!ctx.grantedSiteIds.includes(requestedSiteId)) {
    await recordAuditEvent(db, {
      orgId: ctx.orgId,
      siteId: requestedSiteId,
      actorId: ctx.userId,
      action: 'SITE_ACCESS_DENIED',
      entityType,
      entityId,
      outcome: 'DENIED',
      details: { requestedSiteId, grantedSiteIds: ctx.grantedSiteIds },
    });
    throw new AppError(403, 'SITE_ACCESS_DENIED', 'You do not have access to the requested site.');
  }

  return [requestedSiteId];
}

export async function assertRecordSiteAccess(
  db: DbClient,
  ctx: UserSessionContext,
  recordOrgId: string,
  recordSiteId: string | null,
  entityType: string,
  entityId: string
): Promise<void> {
  if (recordOrgId !== ctx.orgId) {
    throw new AppError(404, 'NOT_FOUND', `${entityType} not found.`);
  }
  if (recordSiteId && !ctx.grantedSiteIds.includes(recordSiteId)) {
    await recordAuditEvent(db, {
      orgId: ctx.orgId,
      siteId: recordSiteId,
      actorId: ctx.userId,
      action: 'CROSS_SITE_READ_DENIED',
      entityType,
      entityId,
      outcome: 'DENIED',
      details: { recordSiteId, grantedSiteIds: ctx.grantedSiteIds },
    });
    throw new AppError(404, 'NOT_FOUND', `${entityType} not found in your permitted sites.`);
  }
}

export function sqlInPlaceholders(values: string[]): string {
  return values.map(() => '?').join(', ');
}
