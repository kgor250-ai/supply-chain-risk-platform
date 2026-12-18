import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { authenticateRequest, requireCapability, requireCsrf } from '../auth/rbac.js';
import { config } from '../config.js';
import type { DbClient } from '../db/client.js';
import { queryReadOnlyAssistant, SUPPORTED_ASSISTANT_QUERIES } from '../domain/assistant.js';
import { recordAuditEvent } from '../domain/audit.js';
import { sendSecurityNotificationEmail } from '../services/email.js';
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
import { enqueueOutboxJob, getJobStatus, processPendingJobs, retryFailedJob } from '../domain/jobs.js';
import { listNotifications, markAllNotificationsRead, markNotificationRead } from '../domain/notifications.js';
import { buildScopedReport, type ReportType } from '../domain/reports.js';
import { AppError } from '../domain/types.js';

export function registerIntelligenceRoutes(app: FastifyInstance, db: DbClient) {
  app.get('/api/v1/imports/templates', async (req) => {
    await authenticateRequest(db, req);
    return { templates: CSV_TEMPLATES };
  });

  app.get('/api/v1/imports', async (req) => {
    const ctx = await authenticateRequest(db, req);
    return listImportBatches(db, ctx);
  });

  app.get('/api/v1/imports/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const { id } = req.params as { id: string };
    return getImportBatchDetail(db, ctx, id);
  });

  app.post('/api/v1/imports', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'imports:write', 'import_batch');
    const body = req.body as {
      entityType: ImportEntityType;
      filename: string;
      source?: string;
      csvText: string;
      predecessorBatchId?: string;
    };
    const res = await createImportPreview(db, ctx, {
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
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'imports:write', 'import_batch');
    const { id } = req.params as { id: string };
    const body = req.body as { expectedRevision: number };

    const idem = await checkIdempotency(db, {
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

    const res = await commitImportBatch(db, ctx, id, body.expectedRevision);
    await saveIdempotencyResult(db, {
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
    const ctx = await authenticateRequest(db, req);
    const q = req.query as Record<string, string>;
    return listForecastRuns(db, ctx, { siteId: q.site_id, productId: q.product_id });
  });

  app.get('/api/v1/forecast-runs/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const { id } = req.params as { id: string };
    return getForecastRunDetail(db, ctx, id);
  });

  app.post('/api/v1/forecast-runs', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'planning:edit', 'forecast_run');
    const body = req.body as { siteId: string; productId: string; cutoffDate?: string; horizonDays?: number };
    const res = await generateBaselineForecast(db, ctx, {
      siteId: body.siteId,
      productId: body.productId,
      cutoffDate: body.cutoffDate ?? config.demoAsOf.slice(0, 10),
      horizonDays: body.horizonDays,
    });
    reply.code(201);
    return res;
  });

  app.post('/api/v1/forecast-runs/:id/versions', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'planning:edit', 'forecast_run');
    const { id } = req.params as { id: string };
    const body = req.body as {
      baseRevision: number;
      reason: string;
      edits: Array<{ horizonDate: string; newValue: number }>;
    };
    const res = await saveForecastOverrides(db, ctx, id, body);
    reply.code(201);
    return res;
  });

  app.post('/api/v1/forecast-runs/:id/publish', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'planning:publish', 'forecast_run');
    const { id } = req.params as { id: string };
    const body = req.body as { expectedRevision: number };
    return publishForecastRun(db, ctx, id, body.expectedRevision);
  });

  // Reports & Exports
  app.get('/api/v1/reports/:type', async (req) => {
    const ctx = await authenticateRequest(db, req);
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
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'reports:export', 'report_export');
    const body = req.body as {
      reportType: ReportType;
      format?: 'csv' | 'xlsx' | 'pdf';
      siteId?: string;
      severity?: string;
      from?: string;
      to?: string;
    };

    const { jobId } = await enqueueOutboxJob(db, {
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

    await processPendingJobs(db, 5);
    const status = await getJobStatus(db, ctx, jobId);
    reply.code(202);
    return status;
  });

  app.get('/api/v1/jobs/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const { id } = req.params as { id: string };
    return getJobStatus(db, ctx, id);
  });

  app.get('/api/v1/reports/exports/:jobId/download', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    await requireCapability(db, ctx, 'reports:export', 'report_export');
    const { jobId } = req.params as { jobId: string };
    const job = await db.queryOne<{ payload_json: string; result_json: string | null; created_by: string }>(
      'SELECT * FROM outbox_jobs WHERE id = ? AND org_id = ?',
      [jobId, ctx.orgId]
    );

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
    const ctx = await authenticateRequest(db, req);
    return listNotifications(db, ctx);
  });

  app.post('/api/v1/notifications/:id/read', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    const { id } = req.params as { id: string };
    await markNotificationRead(db, ctx, id);
    return { ok: true };
  });

  app.post('/api/v1/notifications/read-all', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    const updated = await markAllNotificationsRead(db, ctx);
    return { ok: true, updated };
  });

  // Read-Only Assistant
  app.get('/api/v1/assistant/supported-queries', async (req) => {
    await authenticateRequest(db, req);
    return { queries: SUPPORTED_ASSISTANT_QUERIES };
  });

  app.post('/api/v1/assistant/query', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'assistant:query', 'assistant');
    const body = (req.body ?? {}) as { question?: string; siteId?: string };
    return queryReadOnlyAssistant(db, ctx, {
      question: body.question ?? '',
      siteId: body.siteId,
    });
  });

  // Admin Overview & Membership Approvals
  app.get('/api/v1/admin/overview', async (req) => {
    const ctx = await authenticateRequest(db, req);
    await requireCapability(db, ctx, 'admin:manage', 'admin');

    const membershipsRaw = await db.queryAll<Record<string, unknown>>(
      `SELECT u.id AS user_id, u.email, u.display_name, u.phone, u.company_name, u.is_demo,
              u.approval_status, u.onboarding_status, u.email_verified, u.mfa_enabled,
              m.id AS membership_id, m.role, m.can_approve, m.approval_limit_inr, m.status
       FROM users u
       JOIN memberships m ON m.user_id = u.id
       WHERE m.org_id = ?
       ORDER BY m.role ASC, u.email ASC`,
      [ctx.orgId]
    );

    const grants = await db.queryAll<{ membership_id: string; site_id: string; code: string }>(
      `SELECT sg.membership_id, s.id AS site_id, s.code
       FROM site_grants sg
       JOIN sites s ON s.id = sg.site_id
       WHERE sg.org_id = ?`,
      [ctx.orgId]
    );

    const memberships = membershipsRaw.map((m) => {
      const myGrants = grants.filter((g) => g.membership_id === m.membership_id);
      return {
        ...m,
        site_codes: myGrants.map((g) => g.code).join(', '),
        site_ids: myGrants.map((g) => g.site_id).join(','),
      };
    });

    const sites = await db.queryAll('SELECT * FROM sites WHERE org_id = ? ORDER BY code ASC', [ctx.orgId]);
    const thresholds = await db.queryOne('SELECT * FROM risk_thresholds WHERE org_id = ?', [ctx.orgId]);
    const jobs = await db.queryAll(
      'SELECT id, job_type, status, attempts, last_error, correlation_id, created_at FROM outbox_jobs WHERE org_id = ? ORDER BY created_at DESC LIMIT 25',
      [ctx.orgId]
    );
    const auditEvents = await db.queryAll(
      `SELECT ae.*, u.display_name AS actor_name
       FROM audit_events ae LEFT JOIN users u ON u.id = ae.actor_id
       WHERE ae.org_id = ? ORDER BY ae.created_at DESC LIMIT 50`,
      [ctx.orgId]
    );

    return { memberships, sites, thresholds, jobs, auditEvents };
  });

  app.post('/api/v1/admin/memberships/:id/decision', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'admin:manage', 'membership');
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { decision?: 'APPROVE' | 'REJECT' | 'SUSPEND'; reason?: string };

    if (!body.decision || !['APPROVE', 'REJECT', 'SUSPEND'].includes(body.decision)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'decision must be APPROVE, REJECT, or SUSPEND.');
    }

    const mem = await db.queryOne<{ id: string; user_id: string; org_id: string; role: string; status: string }>(
      'SELECT id, user_id, org_id, role, status FROM memberships WHERE id = ? AND org_id = ?',
      [id, ctx.orgId]
    );
    if (!mem) throw new AppError(404, 'NOT_FOUND', 'Membership request not found in this organization.');
    if (mem.user_id === ctx.userId) {
      throw new AppError(403, 'SELF_MODIFICATION_FORBIDDEN', 'Administrators cannot modify their own approval status.');
    }

    const nextMemStatus = body.decision === 'APPROVE' ? 'ACTIVE' : 'SUSPENDED';
    const nextUserApproval = body.decision === 'APPROVE' ? 'ACTIVE' : body.decision === 'REJECT' ? 'REJECTED' : 'SUSPENDED';
    const now = new Date().toISOString();

    await db.transaction(async (tx) => {
      await tx.execute('UPDATE memberships SET status = ?, updated_at = ? WHERE id = ? AND org_id = ?', [
        nextMemStatus,
        now,
        id,
        ctx.orgId,
      ]);
      await tx.execute('UPDATE users SET approval_status = ?, updated_at = ? WHERE id = ?', [
        nextUserApproval,
        now,
        mem.user_id,
      ]);
      if (body.decision !== 'APPROVE') {
        await tx.execute('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND org_id = ? AND revoked_at IS NULL', [
          now,
          mem.user_id,
          ctx.orgId,
        ]);
      }
      await recordAuditEvent(tx, {
        orgId: ctx.orgId,
        actorId: ctx.userId,
        action: `MEMBERSHIP_${body.decision}`,
        entityType: 'membership',
        entityId: id,
        outcome: 'SUCCESS',
        details: { targetUserId: mem.user_id, reason: body.reason?.trim() || null },
      });
    });

    const targetUser = await db.queryOne<{ email: string }>('SELECT email FROM users WHERE id = ?', [mem.user_id]);
    if (targetUser?.email) {
      void sendSecurityNotificationEmail({
        db,
        to: targetUser.email,
        title:
          body.decision === 'APPROVE'
            ? 'Account & Organization Membership Activated'
            : `Membership ${body.decision === 'REJECT' ? 'Rejected' : 'Suspended'}`,
        subject:
          body.decision === 'APPROVE'
            ? 'Your Apex Supply Chain Account Is Now Active'
            : 'Security Notice: Organization Membership Status Updated',
        bodyHtml:
          body.decision === 'APPROVE'
            ? `<p>Your organization membership (${mem.role}) has been approved and activated by an administrator.</p><p>You may now sign in to access your authorized workspace.</p>`
            : `<p>Your organization membership request was ${body.decision === 'REJECT' ? 'rejected' : 'suspended'} by an administrator.${body.reason ? ` Reason: <em>${body.reason}</em>` : ''}</p>`,
        purpose: body.decision === 'APPROVE' ? 'ACCOUNT_ACTIVATION' : 'SECURITY_ALERT',
      });
    }

    return { ok: true, membershipId: id, status: nextMemStatus, approvalStatus: nextUserApproval };
  });

  // Phase 13 — Admin Authentication Activity Monitoring (No OTP values or raw tokens returned)
  app.get('/api/v1/admin/auth-activity', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    await requireCapability(db, ctx, 'admin:manage', 'auth_activity');
    const q = (req.query ?? {}) as {
      search?: string;
      outcome?: string;
      from?: string;
      to?: string;
      page?: string;
      pageSize?: string;
      format?: string;
    };

    const page = Math.max(1, Number(q.page ?? 1));
    const pageSize = Math.min(Math.max(Number(q.pageSize ?? 25), 5), 100);
    const offset = (page - 1) * pageSize;

    // Platform Super Admins within verified orgs can inspect org attempts + unattached login attempts matching their domain/requests
    const whereParts: string[] = [];
    const params: (string | number)[] = [];

    if (ctx.role !== 'super_admin') {
      whereParts.push('(la.org_id = ? OR la.org_id IS NULL)');
      params.push(ctx.orgId);
    } else if (ctx.orgId) {
      whereParts.push('(la.org_id = ? OR la.org_id IS NULL)');
      params.push(ctx.orgId);
    }

    if (q.search?.trim()) {
      const term = `%${q.search.trim().toLowerCase()}%`;
      whereParts.push('(LOWER(la.email) LIKE ? OR LOWER(COALESCE(la.reason, \'\')) LIKE ?)');
      params.push(term, term);
    }
    if (q.outcome && q.outcome !== 'all') {
      whereParts.push('(la.outcome = ? OR la.verification_status = ?)');
      params.push(q.outcome, q.outcome);
    }
    if (q.from) {
      whereParts.push('la.created_at >= ?');
      params.push(q.from);
    }
    if (q.to) {
      whereParts.push('la.created_at <= ?');
      params.push(`${q.to.slice(0, 10)}T23:59:59Z`);
    }

    const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
    const countRow = await db.queryOne<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM login_attempts la ${whereClause}`, params);
    const total = Number(countRow?.cnt ?? 0);

    const rows = await db.queryAll<Record<string, unknown>>(
      `SELECT la.id, la.email, la.ip_address, la.user_agent, la.otp_request_status, la.email_delivery_status,
              la.verification_status, la.outcome, la.reason, la.user_id, la.org_id, la.created_at,
              u.approval_status AS account_status, m.status AS membership_status
       FROM login_attempts la
       LEFT JOIN users u ON u.id = la.user_id
       LEFT JOIN memberships m ON m.user_id = la.user_id AND m.org_id = COALESCE(la.org_id, m.org_id)
       ${whereClause}
       ORDER BY la.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, q.format === 'csv' ? 500 : pageSize, q.format === 'csv' ? 0 : offset]
    );

    if (q.format === 'csv') {
      const headers = [
        'created_at',
        'email',
        'otp_request_status',
        'email_delivery_status',
        'verification_status',
        'outcome',
        'account_status',
        'membership_status',
        'ip_address',
        'reason',
      ];
      const csvLines = [
        headers.join(','),
        ...rows.map((r) =>
          headers
            .map((h) => `"${String(r[h] ?? '').replace(/"/g, '""')}"`)
            .join(',')
        ),
      ];
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', 'attachment; filename="auth_activity_report.csv"');
      return csvLines.join('\n');
    }

    const activeSessions = await db.queryAll(
      `SELECT s.id, s.user_id, u.email, u.display_name, s.ip_address, s.user_agent, s.last_seen_at, s.expires_at, s.created_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.org_id = ? AND s.revoked_at IS NULL
       ORDER BY s.last_seen_at DESC
       LIMIT 25`,
      [ctx.orgId]
    );

    return {
      items: rows,
      total,
      page,
      pageSize,
      activeSessions,
    };
  });

  app.patch('/api/v1/admin/thresholds', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'admin:manage', 'risk_thresholds');
    const body = req.body as {
      horizonDays?: number;
      criticalHours?: number;
      dwellHours?: number;
      staleFeedHours?: number;
    };
    const now = new Date().toISOString();
    await db.execute(
      `UPDATE risk_thresholds
       SET horizon_days = COALESCE(?, horizon_days),
           critical_hours = COALESCE(?, critical_hours),
           dwell_hours = COALESCE(?, dwell_hours),
           stale_feed_hours = COALESCE(?, stale_feed_hours),
           updated_by = ?, updated_at = ?
       WHERE org_id = ?`,
      [
        body.horizonDays ?? null,
        body.criticalHours ?? null,
        body.dwellHours ?? null,
        body.staleFeedHours ?? null,
        ctx.userId,
        now,
        ctx.orgId,
      ]
    );
    await recordAuditEvent(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: 'RISK_THRESHOLDS_UPDATED',
      entityType: 'risk_thresholds',
      entityId: ctx.orgId,
      outcome: 'SUCCESS',
      details: body as Record<string, unknown>,
    });
    return { thresholds: await db.queryOne('SELECT * FROM risk_thresholds WHERE org_id = ?', [ctx.orgId]) };
  });

  app.post('/api/v1/admin/jobs/:id/retry', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'admin:manage', 'outbox_job');
    const { id } = req.params as { id: string };
    await retryFailedJob(db, ctx, id);
    await processPendingJobs(db, 5);
    return getJobStatus(db, ctx, id);
  });
}
