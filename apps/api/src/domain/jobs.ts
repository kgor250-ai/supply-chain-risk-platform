import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DbClient } from '../db/client.js';
import { config } from '../config.js';
import { runMigrations, withTransaction } from '../db/connection.js';
import { recordAuditEvent } from './audit.js';
import { buildScopedReport, reportToCsv, reportToPdfBuffer, reportToXlsxBuffer, type ReportType } from './reports.js';
import { runRiskScan } from './risk.js';
import { AppError, type UserSessionContext } from './types.js';

export async function enqueueOutboxJob(
  db: DbClient,
  params: {
    orgId: string;
    jobType: 'RISK_SCAN' | 'REPORT_EXPORT';
    dedupeKey: string;
    correlationId: string;
    payload: Record<string, unknown>;
    createdBy: string;
  }
): Promise<{ jobId: string; duplicate: boolean }> {
  const existing = await db.queryOne<{ id: string }>(
    'SELECT id FROM outbox_jobs WHERE org_id = ? AND dedupe_key = ?',
    [params.orgId, params.dedupeKey]
  );

  if (existing) {
    return { jobId: existing.id, duplicate: true };
  }

  const jobId = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.execute(
    `INSERT INTO outbox_jobs (
      id, org_id, job_type, dedupe_key, correlation_id, payload_json, status, attempts, max_attempts, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING', 0, 3, ?, ?, ?)`,
    [
      jobId,
      params.orgId,
      params.jobType,
      params.dedupeKey,
      params.correlationId,
      JSON.stringify(params.payload),
      params.createdBy,
      now,
      now,
    ]
  );

  return { jobId, duplicate: false };
}

export async function processPendingJobsAsync(db: DbClient, maxJobs = 10): Promise<number> {
  const pending = await db.queryAll<{
    id: string;
    org_id: string;
    job_type: string;
    correlation_id: string;
    payload_json: string;
    attempts: number;
    max_attempts: number;
    created_by: string;
  }>(
    `SELECT * FROM outbox_jobs
     WHERE status = 'PENDING'
     ORDER BY created_at ASC
     LIMIT ?`,
    [maxJobs]
  );

  let processed = 0;
  for (const job of pending) {
    const now = new Date().toISOString();
    const attempts = Number(job.attempts) + 1;
    await db.execute("UPDATE outbox_jobs SET status = 'RUNNING', attempts = ?, updated_at = ? WHERE id = ?", [
      attempts,
      now,
      job.id,
    ]);

    try {
      const payload = JSON.parse(job.payload_json) as Record<string, unknown>;
      let result: Record<string, unknown> = {};

      if (job.job_type === 'RISK_SCAN') {
        result = await runRiskScan(db, job.org_id, (payload.asOf as string) || config.demoAsOf, job.created_by);
      } else if (job.job_type === 'REPORT_EXPORT') {
        const ctx = payload.sessionSnapshot as UserSessionContext;
        const format = (payload.format as string) || 'csv';
        const report = await buildScopedReport(db, ctx, {
          reportType: payload.reportType as ReportType,
          siteId: payload.siteId as string | undefined,
          severity: payload.severity as string | undefined,
          from: payload.from as string | undefined,
          to: payload.to as string | undefined,
        });
        fs.mkdirSync(path.join(config.storageDir, 'exports'), { recursive: true });
        const ext = format === 'xlsx' ? 'xlsx' : format === 'pdf' ? 'pdf' : 'csv';
        const filePath = path.join(config.storageDir, 'exports', `${job.id}.${ext}`);

        if (ext === 'xlsx') {
          const buf = await reportToXlsxBuffer(report);
          fs.writeFileSync(filePath, buf);
        } else if (ext === 'pdf') {
          const buf = await reportToPdfBuffer(report);
          fs.writeFileSync(filePath, buf);
        } else {
          fs.writeFileSync(filePath, reportToCsv(report), 'utf8');
        }

        result = {
          reportType: report.reportType,
          format: ext,
          rowCount: report.rows.length,
          filters: report.filters,
          downloadUrl: `/api/v1/reports/exports/${job.id}/download`,
          fileName: `${report.reportType}_${new Date().toISOString().slice(0, 10)}.${ext}`,
        };
      } else {
        throw new Error(`Unsupported job type ${job.job_type}`);
      }

      await db.execute(
        "UPDATE outbox_jobs SET status = 'COMPLETED', result_json = ?, last_error = NULL, updated_at = ? WHERE id = ?",
        [JSON.stringify(result), new Date().toISOString(), job.id]
      );
      processed++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const nextStatus = attempts >= Number(job.max_attempts) ? 'DEAD_LETTER' : 'FAILED';
      await db.execute(
        'UPDATE outbox_jobs SET status = ?, last_error = ?, updated_at = ? WHERE id = ?',
        [nextStatus, msg, new Date().toISOString(), job.id]
      );
      await recordAuditEvent(db, {
        orgId: job.org_id,
        actorId: job.created_by,
        action: 'OUTBOX_JOB_FAILED',
        entityType: 'outbox_job',
        entityId: job.id,
        outcome: 'FAILED',
        correlationId: job.correlation_id,
        details: { error: msg, attempts, nextStatus },
      });
    }
  }
  return processed;
}

export async function processPendingJobs(db: DbClient, maxJobs = 10): Promise<number> {
  return processPendingJobsAsync(db, maxJobs);
}

export async function getJobStatus(db: DbClient, ctx: UserSessionContext, jobId: string) {
  const job = await db.queryOne<Record<string, unknown>>(
    'SELECT * FROM outbox_jobs WHERE id = ? AND org_id = ?',
    [jobId, ctx.orgId]
  );
  if (!job) throw new AppError(404, 'NOT_FOUND', 'Job not found.');
  return {
    id: job.id,
    jobType: job.job_type,
    status: job.status,
    attempts: job.attempts,
    lastError: job.last_error,
    correlationId: job.correlation_id,
    result: job.result_json ? JSON.parse(job.result_json as string) : null,
    createdAt: job.created_at,
    updatedAt: job.updated_at,
  };
}

export async function retryFailedJob(db: DbClient, ctx: UserSessionContext, jobId: string) {
  return withTransaction(db, async (tx) => {
    const job = await tx.queryOne<{ id: string; status: string }>(
      'SELECT * FROM outbox_jobs WHERE id = ? AND org_id = ?',
      [jobId, ctx.orgId]
    );
    if (!job) throw new AppError(404, 'NOT_FOUND', 'Job not found.');
    await tx.execute(
      "UPDATE outbox_jobs SET status = 'PENDING', attempts = 0, last_error = NULL, updated_at = ? WHERE id = ?",
      [new Date().toISOString(), jobId]
    );
    await recordAuditEvent(tx, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: 'OUTBOX_JOB_RETRIED',
      entityType: 'outbox_job',
      entityId: jobId,
      outcome: 'SUCCESS',
      details: { previousStatus: job.status },
    });
  });
}

export { runMigrations };
