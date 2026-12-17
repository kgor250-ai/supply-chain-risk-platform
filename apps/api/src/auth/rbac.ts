import type { FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { recordAuditEvent } from '../domain/audit.js';
import { AppError, type Capability, type UserSessionContext } from '../domain/types.js';
import { loadSessionContext, SESSION_COOKIE_NAME, verifySessionToken } from './session.js';

declare module 'fastify' {
  interface FastifyRequest {
    sessionUser?: UserSessionContext;
    correlationId: string;
  }
}

export function authenticateRequest(db: DatabaseSync, req: FastifyRequest): UserSessionContext {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  const payload = verifySessionToken(token);
  if (!payload) {
    throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required. Please sign in.');
  }
  const ctx = loadSessionContext(db, payload.userId, payload.orgId, payload.csrfToken);
  req.sessionUser = ctx;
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

export function requireCapability(
  db: DatabaseSync,
  ctx: UserSessionContext,
  capability: Capability,
  entityType: string,
  entityId?: string | null,
  siteId?: string | null
): void {
  if (!ctx.capabilities.includes(capability)) {
    recordAuditEvent(db, {
      orgId: ctx.orgId,
      siteId,
      actorId: ctx.userId,
      action: `CAPABILITY_DENIED:${capability}`,
      entityType,
      entityId,
      outcome: 'DENIED',
      details: { role: ctx.role, requiredCapability: capability },
    });
    throw new AppError(
      403,
      'FORBIDDEN_ACTION',
      `Role ${ctx.role} is not permitted to perform ${capability}.`
    );
  }
}

export function resolveScopedSiteIds(
  db: DatabaseSync,
  ctx: UserSessionContext,
  requestedSiteId?: string | null,
  entityType = 'site_scope',
  entityId?: string | null
): string[] {
  if (ctx.grantedSiteIds.length === 0) {
    recordAuditEvent(db, {
      orgId: ctx.orgId,
      siteId: requestedSiteId ?? null,
      actorId: ctx.userId,
      action: 'SITE_ACCESS_DENIED',
      entityType,
      entityId,
      outcome: 'DENIED',
      details: { reason: 'NO_SITE_GRANTS' },
    });
    throw new AppError(403, 'NO_SITE_GRANTS', 'User has no permitted site grants.');
  }

  if (!requestedSiteId || requestedSiteId === 'all') {
    return ctx.grantedSiteIds;
  }

  if (!ctx.grantedSiteIds.includes(requestedSiteId)) {
    recordAuditEvent(db, {
      orgId: ctx.orgId,
      siteId: requestedSiteId,
      actorId: ctx.userId,
      action: 'SITE_ACCESS_DENIED',
      entityType,
      entityId,
      outcome: 'DENIED',
      details: { requestedSiteId, grantedSiteIds: ctx.grantedSiteIds },
    });
    throw new AppError(
      403,
      'SITE_ACCESS_DENIED',
      'You do not have access to the requested site.'
    );
  }

  return [requestedSiteId];
}

export function assertRecordSiteAccess(
  db: DatabaseSync,
  ctx: UserSessionContext,
  recordOrgId: string,
  recordSiteId: string | null,
  entityType: string,
  entityId: string
): void {
  if (recordOrgId !== ctx.orgId) {
    throw new AppError(404, 'NOT_FOUND', `${entityType} not found.`);
  }
  if (recordSiteId && !ctx.grantedSiteIds.includes(recordSiteId)) {
    recordAuditEvent(db, {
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
