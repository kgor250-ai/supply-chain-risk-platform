import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../db/connection.js';
import { assertRecordSiteAccess, resolveScopedSiteIds, sqlInPlaceholders } from '../auth/rbac.js';
import { recordAuditEvent } from './audit.js';
import { AppError, type UserSessionContext } from './types.js';

function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function listForecastRuns(
  db: DatabaseSync,
  ctx: UserSessionContext,
  query: { siteId?: string; productId?: string }
) {
  const siteIds = resolveScopedSiteIds(db, ctx, query.siteId, 'forecast_run');
  const placeholders = sqlInPlaceholders(siteIds);
  const params: string[] = [ctx.orgId, ...siteIds];
  let where = `WHERE fr.org_id = ? AND fr.site_id IN (${placeholders})`;
  if (query.productId) {
    where += ` AND fr.product_id = ?`;
    params.push(query.productId);
  }

  const runs = db
    .prepare(
      `SELECT fr.*, s.code AS site_code, s.name AS site_name, p.sku, p.name AS product_name, p.base_uom,
              uc.display_name AS created_by_name, ua.display_name AS approved_by_name
       FROM forecast_runs fr
       JOIN sites s ON s.id = fr.site_id
       JOIN products p ON p.id = fr.product_id
       LEFT JOIN users uc ON uc.id = fr.created_by
       LEFT JOIN users ua ON ua.id = fr.approved_by
       ${where}
       ORDER BY fr.updated_at DESC, fr.version DESC`
    )
    .all(...params) as Array<Record<string, unknown>>;

  return { items: runs, scopeSites: siteIds };
}

export function getForecastRunDetail(
  db: DatabaseSync,
  ctx: UserSessionContext,
  runId: string
) {
  const run = db
    .prepare(
      `SELECT fr.*, s.code AS site_code, s.name AS site_name, p.sku, p.name AS product_name, p.base_uom,
              uc.display_name AS created_by_name, ua.display_name AS approved_by_name
       FROM forecast_runs fr
       JOIN sites s ON s.id = fr.site_id
       JOIN products p ON p.id = fr.product_id
       LEFT JOIN users uc ON uc.id = fr.created_by
       LEFT JOIN users ua ON ua.id = fr.approved_by
       WHERE fr.id = ?`
    )
    .get(runId) as Record<string, unknown> | undefined;

  if (!run) throw new AppError(404, 'NOT_FOUND', 'Forecast run not found.');
  assertRecordSiteAccess(db, ctx, run.org_id as string, run.site_id as string, 'forecast_run', runId);

  const points = db
    .prepare('SELECT * FROM forecast_points WHERE forecast_run_id = ? ORDER BY horizon_date ASC')
    .all(runId);

  const history = db
    .prepare(
      `SELECT period_start, quantity, stockout_flag, as_of
       FROM demand_observations
       WHERE org_id = ? AND site_id = ? AND product_id = ? AND committed_flag = 0 AND period_start <= ?
       ORDER BY period_start ASC`
    )
    .all(run.org_id as string, run.site_id as string, run.product_id as string, run.data_cutoff as string);

  const overrides = db
    .prepare(
      `SELECT fo.*, u.display_name AS editor_name
       FROM forecast_overrides fo
       LEFT JOIN users u ON u.id = fo.editor_id
       WHERE fo.forecast_run_id = ?
       ORDER BY fo.created_at DESC`
    )
    .all(runId);

  return { run, points, history, overrides };
}

export function generateBaselineForecast(
  db: DatabaseSync,
  ctx: UserSessionContext,
  input: {
    siteId: string;
    productId: string;
    cutoffDate: string;
    horizonDays?: number;
  }
) {
  assertRecordSiteAccess(db, ctx, ctx.orgId, input.siteId, 'forecast_run', `${input.siteId}:${input.productId}`);
  const horizonDays = Math.min(Math.max(Number(input.horizonDays ?? 30), 7), 90);
  const cutoff = input.cutoffDate.slice(0, 10);

  const obs = db
    .prepare(
      `SELECT period_start, quantity, stockout_flag
       FROM demand_observations
       WHERE org_id = ? AND site_id = ? AND product_id = ? AND committed_flag = 0 AND period_start <= ?
       ORDER BY period_start ASC`
    )
    .all(ctx.orgId, input.siteId, input.productId, cutoff) as Array<{
    period_start: string;
    quantity: number;
    stockout_flag: number;
  }>;

  const sampleDays = obs.length;
  const stockoutCount = obs.filter((o) => o.stockout_flag === 1).length;

  let method = 'INSUFFICIENT_DATA';
  let confidenceLevel = 'UNAVAILABLE';
  let dataGaps: string | null = null;
  let wape: number | null = null;
  let mae: number | null = null;
  let bias: number | null = null;

  const points: Array<{
    horizonDate: string;
    baselineQty: number;
    lowerBound: number | null;
    upperBound: number | null;
  }> = [];

  if (sampleDays >= 28) {
    method = 'SEASONAL_NAIVE_7D';
    confidenceLevel = 'HIGH';
    if (stockoutCount > 0) {
      dataGaps = `${stockoutCount} historical day(s) flagged with stockouts; observed sales may understate true demand.`;
    }
    const last7 = obs.slice(-7).map((o) => o.quantity);

    // Rolling-origin 7-day backtest on days [n-7 .. n-1] comparing 7d seasonal naive vs SES (alpha=0.3)
    const testWindow = obs.slice(-7);
    const prevWeek = obs.slice(-14, -7);
    let absErrSum = 0;
    let actualSum = 0;
    let signedErrSum = 0;
    for (let i = 0; i < testWindow.length; i++) {
      const actual = testWindow[i].quantity;
      const pred = prevWeek[i]?.quantity ?? actual;
      absErrSum += Math.abs(actual - pred);
      actualSum += Math.abs(actual);
      signedErrSum += pred - actual;
    }
    mae = Number((absErrSum / testWindow.length).toFixed(2));
    wape = actualSum > 0 ? Number((absErrSum / actualSum).toFixed(4)) : null;
    bias = Number((signedErrSum / testWindow.length).toFixed(2));

    // SES comparison stored in dataGaps note for transparency
    let ses = obs[0].quantity;
    for (let i = 1; i < obs.length - 7; i++) {
      ses = 0.3 * obs[i].quantity + 0.7 * ses;
    }
    const sesAbsErr = testWindow.reduce((acc, row) => acc + Math.abs(row.quantity - ses), 0);
    const sesWape = actualSum > 0 ? (sesAbsErr / actualSum).toFixed(3) : 'N/A';
    dataGaps = `${dataGaps ? `${dataGaps} ` : ''}Backtest 7d: Seasonal-Naive WAPE=${wape ?? 'N/A'}, SES(0.3) WAPE=${sesWape}.`;

    for (let d = 1; d <= horizonDays; d++) {
      const baseVal = Number(last7[(d - 1) % 7].toFixed(1));
      const spread = Math.max(mae * 1.28, baseVal * 0.15);
      points.push({
        horizonDate: addDays(cutoff, d),
        baselineQty: baseVal,
        lowerBound: Number(Math.max(0, baseVal - spread).toFixed(1)),
        upperBound: Number((baseVal + spread).toFixed(1)),
      });
    }
  } else if (sampleDays >= 7) {
    method = 'RECENT_AVERAGE_FALLBACK';
    confidenceLevel = 'LOW';
    dataGaps = `Sparse history (${sampleDays} valid days < 28 required for seasonal naive). Using recent observed mean fallback without prediction intervals.`;
    const avg = Number((obs.reduce((s, o) => s + o.quantity, 0) / sampleDays).toFixed(1));
    const recentMean = obs.slice(-7).reduce((s, o) => s + o.quantity, 0) / 7;
    mae = Number(
      (obs.reduce((s, o) => s + Math.abs(o.quantity - recentMean), 0) / sampleDays).toFixed(2)
    );
    const actualSum = obs.reduce((s, o) => s + Math.abs(o.quantity), 0);
    wape = actualSum > 0 ? Number(((mae * sampleDays) / actualSum).toFixed(4)) : null;
    bias = 0;

    for (let d = 1; d <= horizonDays; d++) {
      points.push({
        horizonDate: addDays(cutoff, d),
        baselineQty: avg,
        lowerBound: null,
        upperBound: null,
      });
    }
  } else {
    method = 'INSUFFICIENT_DATA';
    confidenceLevel = 'UNAVAILABLE';
    dataGaps = `Only ${sampleDays} valid observation day(s) before ${cutoff}; minimum 7 days required for baseline fallback and 28 days for seasonal-naive.`;
    for (let d = 1; d <= horizonDays; d++) {
      points.push({
        horizonDate: addDays(cutoff, d),
        baselineQty: 0,
        lowerBound: null,
        upperBound: null,
      });
    }
  }

  return withTransaction(db, () => {
    const existingMax = db
      .prepare('SELECT MAX(version) AS max_v FROM forecast_runs WHERE org_id = ? AND site_id = ? AND product_id = ?')
      .get(ctx.orgId, input.siteId, input.productId) as { max_v: number | null };
    const nextVersion = (existingMax?.max_v ?? 0) + 1;
    const runId = crypto.randomUUID();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO forecast_runs (
        id, org_id, site_id, product_id, method, data_cutoff, horizon_days, confidence_level,
        data_gaps, wape, mae, bias, sample_days, status, version, revision, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, 1, ?, ?, ?)`
    ).run(
      runId,
      ctx.orgId,
      input.siteId,
      input.productId,
      method,
      cutoff,
      horizonDays,
      confidenceLevel,
      dataGaps,
      wape,
      mae,
      bias,
      sampleDays,
      nextVersion,
      ctx.userId,
      now,
      now
    );

    const ptStmt = db.prepare(
      `INSERT INTO forecast_points (id, forecast_run_id, horizon_date, baseline_qty, override_qty, final_qty, lower_bound, upper_bound)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`
    );
    for (const pt of points) {
      ptStmt.run(crypto.randomUUID(), runId, pt.horizonDate, pt.baselineQty, pt.baselineQty, pt.lowerBound, pt.upperBound);
    }

    recordAuditEvent(db, {
      orgId: ctx.orgId,
      siteId: input.siteId,
      actorId: ctx.userId,
      action: 'FORECAST_RUN_CREATED',
      entityType: 'forecast_run',
      entityId: runId,
      outcome: 'SUCCESS',
      details: { method, sampleDays, confidenceLevel, version: nextVersion },
    });

    return getForecastRunDetail(db, ctx, runId);
  });
}

export function saveForecastOverrides(
  db: DatabaseSync,
  ctx: UserSessionContext,
  runId: string,
  input: {
    baseRevision: number;
    reason: string;
    edits: Array<{ horizonDate: string; newValue: number }>;
  }
) {
  if (!input.reason?.trim()) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Override reason is required.');
  }
  if (!input.edits || input.edits.length === 0) {
    throw new AppError(422, 'VALIDATION_ERROR', 'At least one horizon override is required.');
  }

  return withTransaction(db, () => {
    const run = db
      .prepare('SELECT * FROM forecast_runs WHERE id = ?')
      .get(runId) as { id: string; org_id: string; site_id: string; status: string; version: number; revision: number } | undefined;

    if (!run) throw new AppError(404, 'NOT_FOUND', 'Forecast run not found.');
    assertRecordSiteAccess(db, ctx, run.org_id, run.site_id, 'forecast_run', runId);

    if (run.revision !== input.baseRevision) {
      throw new AppError(409, 'STALE_REVISION', 'Forecast run changed since last load. Reload and reapply overrides.');
    }
    if (run.status === 'PUBLISHED') {
      throw new AppError(409, 'IMMUTABLE_PUBLISHED_PLAN', 'Published forecast versions are immutable. Generate a new forecast version to edit.');
    }

    const now = new Date().toISOString();
    for (const edit of input.edits) {
      if (!Number.isFinite(edit.newValue) || edit.newValue < 0) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Forecast quantity must be non-negative.');
      }
      const pt = db
        .prepare('SELECT id, final_qty FROM forecast_points WHERE forecast_run_id = ? AND horizon_date = ?')
        .get(runId, edit.horizonDate) as { id: string; final_qty: number } | undefined;
      if (!pt) {
        throw new AppError(404, 'NOT_FOUND', `Forecast horizon date ${edit.horizonDate} not found.`);
      }

      db.prepare('UPDATE forecast_points SET override_qty = ?, final_qty = ? WHERE id = ?').run(
        edit.newValue,
        edit.newValue,
        pt.id
      );
      db.prepare(
        `INSERT INTO forecast_overrides (id, org_id, forecast_run_id, version, horizon_date, old_value, new_value, reason, editor_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        run.org_id,
        runId,
        run.version,
        edit.horizonDate,
        pt.final_qty,
        edit.newValue,
        input.reason.trim(),
        ctx.userId,
        now
      );
    }

    db.prepare(
      `UPDATE forecast_runs SET status = 'SUBMITTED', revision = revision + 1, updated_at = ? WHERE id = ?`
    ).run(now, runId);

    recordAuditEvent(db, {
      orgId: run.org_id,
      siteId: run.site_id,
      actorId: ctx.userId,
      action: 'FORECAST_OVERRIDE_SUBMITTED',
      entityType: 'forecast_run',
      entityId: runId,
      outcome: 'SUCCESS',
      details: { editCount: input.edits.length, reason: input.reason.trim() },
    });

    return getForecastRunDetail(db, ctx, runId);
  });
}

export function publishForecastRun(
  db: DatabaseSync,
  ctx: UserSessionContext,
  runId: string,
  expectedRevision: number
) {
  return withTransaction(db, () => {
    const run = db
      .prepare('SELECT * FROM forecast_runs WHERE id = ?')
      .get(runId) as { id: string; org_id: string; site_id: string; status: string; revision: number } | undefined;

    if (!run) throw new AppError(404, 'NOT_FOUND', 'Forecast run not found.');
    assertRecordSiteAccess(db, ctx, run.org_id, run.site_id, 'forecast_run', runId);

    if (run.revision !== expectedRevision) {
      throw new AppError(409, 'STALE_REVISION', 'Forecast run revision mismatch. Reload and retry.');
    }
    if (!['DRAFT', 'SUBMITTED', 'APPROVED'].includes(run.status)) {
      throw new AppError(409, 'INVALID_TRANSITION', `Forecast run is already ${run.status}.`);
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE forecast_runs SET status = 'PUBLISHED', approved_by = ?, published_at = ?, revision = revision + 1, updated_at = ? WHERE id = ?`
    ).run(ctx.userId, now, now, runId);

    recordAuditEvent(db, {
      orgId: run.org_id,
      siteId: run.site_id,
      actorId: ctx.userId,
      action: 'FORECAST_PUBLISHED',
      entityType: 'forecast_run',
      entityId: runId,
      outcome: 'SUCCESS',
      details: { versionRevision: run.revision },
    });

    return getForecastRunDetail(db, ctx, runId);
  });
}
