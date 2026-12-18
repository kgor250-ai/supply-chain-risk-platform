import type { FastifyInstance } from 'fastify';
import { authenticateRequest, requireCapability, requireCsrf } from '../auth/rbac.js';
import { config } from '../config.js';
import type { DbClient } from '../db/client.js';
import {
  createDecisionDraft,
  generateCandidateOptions,
  getDecisionDetail,
  listDecisions,
  transitionDecision,
} from '../domain/decisions.js';
import { checkIdempotency, saveIdempotencyResult } from '../domain/idempotency.js';
import { computeDashboardSummary } from '../domain/kpi.js';
import { getExceptionDetail, listExceptions, runRiskScan, transitionException } from '../domain/risk.js';

export function registerControlTowerRoutes(app: FastifyInstance, db: DbClient) {
  app.get('/api/v1/dashboard/summary', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const q = req.query as Record<string, string>;
    return computeDashboardSummary(db, ctx, {
      siteId: q.site_id,
      from: q.from,
      to: q.to,
      asOf: q.as_of,
    });
  });

  app.get('/api/v1/exceptions', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const q = req.query as Record<string, string>;
    return listExceptions(db, ctx, {
      siteId: q.site_id,
      status: q.status,
      severity: q.severity,
      type: q.type,
      ownerId: q.owner_id,
      search: q.search,
      limit: q.limit ? Number(q.limit) : undefined,
    });
  });

  app.get('/api/v1/exceptions/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const { id } = req.params as { id: string };
    return getExceptionDetail(db, ctx, id);
  });

  app.post('/api/v1/exceptions/scan', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'exceptions:manage', 'exception_scan');
    const body = (req.body ?? {}) as { asOf?: string };
    return runRiskScan(db, ctx.orgId, body.asOf ?? config.demoAsOf, ctx.userId);
  });

  app.post('/api/v1/exceptions/:id/transitions', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'exceptions:manage', 'exception');
    const { id } = req.params as { id: string };
    const body = req.body as {
      action: 'acknowledge' | 'investigate' | 'resolve' | 'close' | 'dismiss' | 'assign';
      expectedRevision: number;
      assigneeId?: string;
      note?: string;
      resolutionEvidence?: string;
    };
    return transitionException(db, ctx, id, body);
  });

  app.get('/api/v1/exceptions/:id/options', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const { id } = req.params as { id: string };
    return generateCandidateOptions(db, ctx, id, config.demoAsOf);
  });

  app.post('/api/v1/exceptions/:id/decisions', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'decisions:propose', 'decision');
    const { id } = req.params as { id: string };
    const body = req.body as {
      optionType: 'TRANSFER_STOCK' | 'EXPEDITE_INBOUND' | 'ALTERNATE_SUPPLIER' | 'REPLENISH' | 'LOGISTICS_RECOVERY';
      optionTitle: string;
      expectedArrival: string;
      qtyCovered: number;
      remainingShortage: number;
      knownCostInr: number;
      assumptions: string;
      rationale: string;
      optionPayload?: Record<string, unknown>;
    };
    const res = await createDecisionDraft(db, ctx, id, body);
    reply.code(201);
    return res;
  });

  app.get('/api/v1/decisions', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const q = req.query as Record<string, string>;
    return listDecisions(db, ctx, { siteId: q.site_id, status: q.status });
  });

  app.get('/api/v1/decisions/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const { id } = req.params as { id: string };
    return getDecisionDetail(db, ctx, id);
  });

  app.post('/api/v1/decisions/:id/transitions', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    const { id } = req.params as { id: string };
    const body = req.body as {
      action: 'submit' | 'approve' | 'reject' | 'execute' | 'confirm' | 'revise';
      expectedRevision: number;
      reason?: string;
      executionRef?: string;
      rationale?: string;
    };

    if (body.action === 'execute' || body.action === 'confirm') {
      const idem = await checkIdempotency(db, {
        orgId: ctx.orgId,
        actorId: ctx.userId,
        routeKey: `POST:/api/v1/decisions/${id}/transitions`,
        idempotencyKey: req.headers['idempotency-key'] as string | undefined,
        payload: body,
      });
      if (idem.hit) {
        reply.code(idem.status);
        return idem.body;
      }
      const res = await transitionDecision(db, ctx, id, body);
      await saveIdempotencyResult(db, {
        orgId: ctx.orgId,
        actorId: ctx.userId,
        routeKey: `POST:/api/v1/decisions/${id}/transitions`,
        idempotencyKey: idem.key,
        requestHash: idem.hash,
        status: 200,
        body: res,
      });
      return res;
    }

    return transitionDecision(db, ctx, id, body);
  });
}
