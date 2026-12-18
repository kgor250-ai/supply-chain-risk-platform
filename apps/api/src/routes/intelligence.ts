import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { authenticateRequest, requireCapability, requireCsrf } from '../auth/rbac.js';
import { config } from '../config.js';
import { queryReadOnlyAssistant, SUPPORTED_ASSISTANT_QUERIES } from '../domain/assistant.js';
import { recordAuditEvent } from '../domain/audit.js';
import {
  generateBaselineForecast,
  getForecastRunDetail,
  listForecastRuns,
  publishForecastRun,
  saveForecastOverrides,
} from '../domain/forecasting.js';
import { checkIdempotency, saveIdempotencyResult } from '../domain/idempotency.js';
import {
  commitImportBatch,
  createImportPreview,
  CSV_TEMPLATES,
  getImportBatchDetail,
  listImportBatches,
  type ImportEntityType,
} from '../domain/imports.js';
import { enqueueOutboxJob, getJobStatus, processPendingJobs, processPendingJobsAsync, retryFailedJob } from '../domain/jobs.js';
import { listNotifications, markAllNotificationsRead, markNotificationRead } from '../domain/notifications.js';
import { buildScopedReport, type ReportType } from '../domain/reports.js';
import { AppError } from '../domain/types.js';

export function registerIntelligenceRoutes(app: FastifyInstance, db: DatabaseSync) {
  // Imports
  app.get('/api/v1/imports/templates', async (req) => {
    authenticateRequest(db, req);
    return { templates: CSV_TEMPLATES };
  });

  app.get('/api/v1/imports', async (req) => {
    const ctx = authenticateRequest(db, req);
    return listImportBatches(db, ctx);
  });

  app.get('/api/v1/imports/:id', async (req) => {
    const ctx = authenticateRequest(db, req);
    const { id } = req.params as { id: string };
    return getImportBatchDetail(db, ctx, id);
  });

  app.post('/api/v1/imports', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'imports:write', 'import_batch');
    const body = req.body as {
      entityType: ImportEntityType;
      filename: string;
      source?: string;
      csvText: string;
      predecessorBatchId?: string;
    };
    const res = createImportPreview(db, ctx, {
      entityType: body.entityType,
      filename: body.filename || `${body.entityType}.csv`,
      source: body.source || 'MANUAL_CSV_UPLOAD',
      csvText: body.csvText,
      predecessorBatchId: body.predecessorBatchId,
    });
    reply.code(202);
    return res;
  });

  app.post('/api/v1/imports/:id/commit', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'imports:write', 'import_batch');
    const { id } = req.params as { id: string };
    const body = req.body as { expectedRevision: number };

    const idem = checkIdempotency(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      routeKey: `POST:/api/v1/imports/${id}/commit`,
      idempotencyKey: req.headers['idempotency-key'] as string | undefined,
      payload: body,
    });
    if (idem.hit) {
      reply.code(idem.status);
      return idem.body;
    }

    const res = commitImportBatch(db, ctx, id, body.expectedRevision);
    saveIdempotencyResult(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      routeKey: `POST:/api/v1/imports/${id}/commit`,
      idempotencyKey: idem.key,
      requestHash: idem.hash,
      status: 200,
      body: res,
    });
    return res;
  });

  // Forecasting & Demand Planning
  app.get('/api/v1/forecast-runs', async (req) => {
    const ctx = authenticateRequest(db, req);
    const q = req.query as Record<string, string>;
    return listForecastRuns(db, ctx, { siteId: q.site_id, productId: q.product_id });
  });

  app.get('/api/v1/forecast-runs/:id', async (req) => {
    const ctx = authenticateRequest(db, req);
    const { id } = req.params as { id: string };
    return getForecastRunDetail(db, ctx, id);
  });

  app.post('/api/v1/forecast-runs', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'planning:edit', 'forecast_run');
    const body = req.body as { siteId: string; productId: string; cutoffDate?: string; horizonDays?: number };
    const res = generateBaselineForecast(db, ctx, {
      siteId: body.siteId,
      productId: body.productId,
      cutoffDate: body.cutoffDate ?? config.demoAsOf.slice(0, 10),
      horizonDays: body.horizonDays,
    });
    reply.code(201);
    return res;
  });

  app.post('/api/v1/forecast-runs/:id/versions', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'planning:edit', 'forecast_run');
    const { id } = req.params as { id: string };
    const body = req.body as {
      baseRevision: number;
      reason: string;
      edits: Array<{ horizonDate: string; newValue: number }>;
    };
    const res = saveForecastOverrides(db, ctx, id, body);
    reply.code(201);
    return res;
  });

  app.post('/api/v1/forecast-runs/:id/publish', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'planning:publish', 'forecast_run');
    const { id } = req.params as { id: string };
    const body = req.body as { expectedRevision: number };
    return publishForecastRun(db, ctx, id, body.expectedRevision);
  });

  // Reports & Exports
  app.get('/api/v1/reports/:type', async (req) => {
    const ctx = authenticateRequest(db, req);
    const { type } = req.params as { type: ReportType };
    const q = req.query as Record<string, string>;
    return buildScopedReport(db, ctx, {
      reportType: type,
      siteId: q.site_id,
      severity: q.severity,
      from: q.from,
      to: q.to,
    });
  });

  app.post('/api/v1/reports/exports', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'reports:export', 'report_export');
    const body = req.body as {
      reportType: ReportType;
      format?: 'csv' | 'xlsx' | 'pdf';
      siteId?: string;
      severity?: string;
      from?: string;
      to?: string;
    };

    const { jobId } = enqueueOutboxJob(db, {
      orgId: ctx.orgId,
      jobType: 'REPORT_EXPORT',
      dedupeKey: `export:${ctx.userId}:${body.reportType}:${body.format ?? 'csv'}:${Date.now()}`,
      correlationId: req.correlationId,
      payload: {
        ...body,
        format: body.format ?? 'csv',
        sessionSnapshot: ctx,
      },
      createdBy: ctx.userId,
    });

    // Execute immediately in-band for local responsiveness (worker also handles async jobs)
    await processPendingJobsAsync(db, 5);
    const status = getJobStatus(db, ctx, jobId);
    reply.code(202);
    return status;
  });

  app.get('/api/v1/jobs/:id', async (req) => {
    const ctx = authenticateRequest(db, req);
    const { id } = req.params as { id: string };
    return getJobStatus(db, ctx, id);
  });

  app.get('/api/v1/reports/exports/:jobId/download', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCapability(db, ctx, 'reports:export', 'report_export');
    const { jobId } = req.params as { jobId: string };
    const job = db
      .prepare('SELECT * FROM outbox_jobs WHERE id = ? AND org_id = ?')
      .get(jobId, ctx.orgId) as { payload_json: string; result_json: string | null; created_by: string } | undefined;

    if (!job || !job.result_json) {
      throw new AppError(404, 'NOT_FOUND', 'Export file not found.');
    }
    const payload = JSON.parse(job.payload_json) as { siteId?: string };
    if (payload.siteId && payload.siteId !== 'all' && !ctx.grantedSiteIds.includes(payload.siteId)) {
      throw new AppError(403, 'SITE_ACCESS_DENIED', 'Export scope is outside your permitted sites.');
    }

    const result = JSON.parse(job.result_json) as { fileName: string; format?: string };
    const ext = result.format ?? 'csv';
    const filePath = path.join(config.storageDir, 'exports', `${jobId}.${ext}`);
    if (!fs.existsSync(filePath)) {
      throw new AppError(404, 'NOT_FOUND', 'Export artifact missing from storage.');
    }

    const mime =
      ext === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : ext === 'pdf'
          ? 'application/pdf'
          : 'text/csv; charset=utf-8';
    reply.header('Content-Type', mime);
    reply.header('Content-Disposition', `attachment; filename="${result.fileName}"`);
    return fs.readFileSync(filePath);
  });

  // Notifications
  app.get('/api/v1/notifications', async (req) => {
    const ctx = authenticateRequest(db, req);
    return listNotifications(db, ctx);
  });

  app.post('/api/v1/notifications/:id/read', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    const { id } = req.params as { id: string };
    markNotificationRead(db, ctx, id);
    return { ok: true };
  });

  app.post('/api/v1/notifications/read-all', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    const updated = markAllNotificationsRead(db, ctx);
    return { ok: true, updated };
  });

  // Read-Only Assistant
  app.get('/api/v1/assistant/supported-queries', async (req) => {
    authenticateRequest(db, req);
    return { queries: SUPPORTED_ASSISTANT_QUERIES };
  });

  app.post('/api/v1/assistant/query', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'assistant:query', 'assistant');
    const body = (req.body ?? {}) as { question?: string; siteId?: string };
    return queryReadOnlyAssistant(db, ctx, {
      question: body.question ?? '',
      siteId: body.siteId,
    });
  });

  // Admin
  app.get('/api/v1/admin/overview', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCapability(db, ctx, 'admin:manage', 'admin');

    const memberships = db
      .prepare(
        `SELECT u.id AS user_id, u.email, u.display_name, u.phone, u.company_name, u.is_demo,
                m.id AS membership_id, m.role, m.can_approve, m.approval_limit_inr, m.status,
                GROUP_CONCAT(s.code, ', ') AS site_codes,
                GROUP_CONCAT(s.id, ',') AS site_ids
         FROM users u
         JOIN memberships m ON m.user_id = u.id
         LEFT JOIN site_grants sg ON sg.membership_id = m.id
         LEFT JOIN sites s ON s.id = sg.site_id
         WHERE m.org_id = ?
         GROUP BY u.id
         ORDER BY m.role ASC, u.email ASC`
      )
      .all(ctx.orgId);

    const sites = db.prepare('SELECT * FROM sites WHERE org_id = ? ORDER BY code ASC').all(ctx.orgId);
    const thresholds = db.prepare('SELECT * FROM risk_thresholds WHERE org_id = ?').get(ctx.orgId);
    const jobs = db
      .prepare('SELECT id, job_type, status, attempts, last_error, correlation_id, created_at FROM outbox_jobs WHERE org_id = ? ORDER BY created_at DESC LIMIT 25')
      .all(ctx.orgId);
    const auditEvents = db
      .prepare(
        `SELECT ae.*, u.display_name AS actor_name
         FROM audit_events ae LEFT JOIN users u ON u.id = ae.actor_id
         WHERE ae.org_id = ? ORDER BY ae.created_at DESC LIMIT 50`
      )
      .all(ctx.orgId);

    return { memberships, sites, thresholds, jobs, auditEvents };
  });

  app.patch('/api/v1/admin/thresholds', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'admin:manage', 'risk_thresholds');
    const body = req.body as {
      horizonDays?: number;
      criticalHours?: number;
      dwellHours?: number;
      staleFeedHours?: number;
    };
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE risk_thresholds
       SET horizon_days = COALESCE(?, horizon_days),
           critical_hours = COALESCE(?, critical_hours),
           dwell_hours = COALESCE(?, dwell_hours),
           stale_feed_hours = COALESCE(?, stale_feed_hours),
           updated_by = ?, updated_at = ?
       WHERE org_id = ?`
    ).run(
      body.horizonDays ?? null,
      body.criticalHours ?? null,
      body.dwellHours ?? null,
      body.staleFeedHours ?? null,
      ctx.userId,
      now,
      ctx.orgId
    );
    recordAuditEvent(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: 'RISK_THRESHOLDS_UPDATED',
      entityType: 'risk_thresholds',
      entityId: ctx.orgId,
      outcome: 'SUCCESS',
      details: body as Record<string, unknown>,
    });
    return { thresholds: db.prepare('SELECT * FROM risk_thresholds WHERE org_id = ?').get(ctx.orgId) };
  });

  app.post('/api/v1/admin/jobs/:id/retry', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'admin:manage', 'outbox_job');
    const { id } = req.params as { id: string };
    retryFailedJob(db, ctx, id);
    processPendingJobs(db, 5);
    return getJobStatus(db, ctx, id);
  });
}
