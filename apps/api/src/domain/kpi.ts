import type { DatabaseSync } from 'node:sqlite';
import { resolveScopedSiteIds, sqlInPlaceholders } from '../auth/rbac.js';
import { config } from '../config.js';
import type { UserSessionContext } from './types.js';

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(1));
  }
  return Number(sorted[mid].toFixed(1));
}

export function computeDashboardSummary(
  db: DatabaseSync,
  ctx: UserSessionContext,
  query: {
    siteId?: string;
    from?: string;
    to?: string;
    asOf?: string;
  }
) {
  const siteIds = resolveScopedSiteIds(db, ctx, query.siteId, 'dashboard');
  const placeholders = sqlInPlaceholders(siteIds);
  const fromDate = (query.from ?? '2026-11-16').slice(0, 10);
  const toDate = (query.to ?? '2026-12-13').slice(0, 10);
  const asOfIso = query.asOf ?? config.demoAsOf;
  const asOfDate = asOfIso.slice(0, 10);

  // 1. Open risks grouped by severity
  const activeExceptions = db
    .prepare(
      `SELECT id, severity, exception_type, shortage_qty, site_id, product_id, owner_id, first_seen, first_impact_at
       FROM exceptions
       WHERE org_id = ? AND site_id IN (${placeholders})
         AND status IN ('Open', 'Acknowledged', 'Investigating', 'Action Pending')`
    )
    .all(ctx.orgId, ...siteIds) as Array<{
    id: string;
    severity: string;
    exception_type: string;
    shortage_qty: number;
    site_id: string;
    product_id: string | null;
    owner_id: string | null;
    first_seen: string;
    first_impact_at: string | null;
  }>;

  const bySeverity = {
    Critical: activeExceptions.filter((e) => e.severity === 'Critical').length,
    High: activeExceptions.filter((e) => e.severity === 'High').length,
    Medium: activeExceptions.filter((e) => e.severity === 'Medium').length,
    Low: activeExceptions.filter((e) => e.severity === 'Low').length,
  };

  // 2. Shortage exposure across active STOCK_SHORTAGE cases
  const shortageCases = activeExceptions.filter((e) => e.exception_type === 'STOCK_SHORTAGE');
  const totalShortageUnits = shortageCases.reduce((s, e) => s + Number(e.shortage_qty || 0), 0);
  const affectedSkuSites = new Set(
    shortageCases.filter((e) => e.product_id).map((e) => `${e.site_id}:${e.product_id}`)
  ).size;

  // 3. Overdue POs
  const overduePos = db
    .prepare(
      `SELECT DISTINCT po.id
       FROM purchase_orders po
       JOIN purchase_order_lines pol ON pol.po_id = po.id
       WHERE po.org_id = ? AND po.site_id IN (${placeholders})
         AND po.status IN ('Issued', 'Acknowledged', 'Partially Received')
         AND (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) > 0
         AND pol.due_date < ?`
    )
    .all(ctx.orgId, ...siteIds, asOfDate) as Array<{ id: string }>;

  // 4. Pending approvals
  const pendingApprovals = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM decisions
       WHERE org_id = ? AND site_id IN (${placeholders}) AND status = 'Submitted'`
    )
    .get(ctx.orgId, ...siteIds) as { cnt: number };

  // 5. OTIF (Agreed-Date & Original-Date) over [fromDate, toDate]
  const eligiblePos = db
    .prepare(
      `SELECT po.id, po.po_number, po.status
       FROM purchase_orders po
       WHERE po.org_id = ? AND po.site_id IN (${placeholders})
         AND po.status != 'Cancelled'
         AND EXISTS (
           SELECT 1 FROM purchase_order_lines pol
           WHERE pol.po_id = po.id AND pol.due_date >= ? AND pol.due_date <= ?
         )`
    )
    .all(ctx.orgId, ...siteIds, fromDate, toDate) as Array<{
    id: string;
    po_number: string;
    status: string;
  }>;

  const lineStmt = db.prepare(
    `SELECT ordered_qty, cancelled_qty, received_accepted_qty, due_date, original_due_date, completed_at
     FROM purchase_order_lines WHERE po_id = ?`
  );

  let agreedPass = 0;
  let originalPass = 0;
  const failedPoIds: string[] = [];

  for (const po of eligiblePos) {
    const lines = lineStmt.all(po.id) as Array<{
      ordered_qty: number;
      cancelled_qty: number;
      received_accepted_qty: number;
      due_date: string;
      original_due_date: string;
      completed_at: string | null;
    }>;
    const agreedOk =
      lines.length > 0 &&
      lines.every(
        (l) =>
          l.completed_at !== null &&
          l.completed_at.slice(0, 10) <= l.due_date &&
          l.received_accepted_qty >= l.ordered_qty - l.cancelled_qty
      );
    const originalOk =
      lines.length > 0 &&
      lines.every(
        (l) =>
          l.completed_at !== null &&
          l.completed_at.slice(0, 10) <= l.original_due_date &&
          l.received_accepted_qty >= l.ordered_qty - l.cancelled_qty
      );

    if (agreedOk) agreedPass++;
    else failedPoIds.push(po.id);
    if (originalOk) originalPass++;
  }

  const otifPct =
    eligiblePos.length > 0 ? Number(((agreedPass / eligiblePos.length) * 100).toFixed(1)) : null;
  const originalOtifPct =
    eligiblePos.length > 0 ? Number(((originalPass / eligiblePos.length) * 100).toFixed(1)) : null;

  // 6. Inventory Days
  const stockValueRow = db
    .prepare(
      `SELECT COALESCE(SUM(sb.usable_qty * p.unit_cost), 0) AS total_val
       FROM stock_balances sb
       JOIN products p ON p.id = sb.product_id
       WHERE sb.org_id = ? AND sb.site_id IN (${placeholders})`
    )
    .get(ctx.orgId, ...siteIds) as { total_val: number };

  const cogsRow = db
    .prepare(
      `SELECT COALESCE(SUM(d.quantity * p.unit_cost), 0) AS period_cogs
       FROM demand_observations d
       JOIN products p ON p.id = d.product_id
       WHERE d.org_id = ? AND d.site_id IN (${placeholders})
         AND d.committed_flag = 0 AND d.period_start >= ? AND d.period_start <= ?`
    )
    .get(ctx.orgId, ...siteIds, fromDate, toDate) as { period_cogs: number };

  const daysWindow = Math.max(
    1,
    Math.round((Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86400000) + 1
  );
  const inventoryDays =
    cogsRow.period_cogs > 0
      ? Number(((stockValueRow.total_val / cogsRow.period_cogs) * daysWindow).toFixed(1))
      : null;

  // 7. Detection Lead Time & Resolution Time
  const detectionHours: number[] = [];
  for (const e of activeExceptions) {
    if (e.first_impact_at) {
      const diffH = (Date.parse(e.first_impact_at) - Date.parse(e.first_seen)) / 3600000;
      detectionHours.push(Number(diffH.toFixed(1)));
    }
  }

  const closedCases = db
    .prepare(
      `SELECT first_seen, closed_at
       FROM exceptions
       WHERE org_id = ? AND site_id IN (${placeholders})
         AND status IN ('Resolved', 'Closed') AND closed_at IS NOT NULL`
    )
    .all(ctx.orgId, ...siteIds) as Array<{ first_seen: string; closed_at: string }>;

  const resolutionHours = closedCases.map((c) =>
    Number(((Date.parse(c.closed_at) - Date.parse(c.first_seen)) / 3600000).toFixed(1))
  );

  // 8. Source Freshness
  const feeds = db
    .prepare(
      `SELECT sf.*, s.code AS site_code
       FROM source_feeds sf
       JOIN sites s ON s.id = sf.site_id
       WHERE sf.org_id = ? AND sf.site_id IN (${placeholders})
       ORDER BY sf.feed_code ASC`
    )
    .all(ctx.orgId, ...siteIds) as Array<Record<string, unknown>>;

  const staleFeedCount = feeds.filter((f) => f.status === 'STALE').length;

  return {
    asOf: asOfIso,
    scope: { siteIds, from: fromDate, to: toDate },
    kpis: {
      openCriticalHigh: {
        value: bySeverity.Critical + bySeverity.High,
        critical: bySeverity.Critical,
        high: bySeverity.High,
        medium: bySeverity.Medium,
        low: bySeverity.Low,
        totalOpen: activeExceptions.length,
        definition: 'Distinct active exceptions (Open, Acknowledged, Investigating, Action Pending) by severity.',
        drilldownPath: '/exceptions?severity=Critical,High&status=active',
      },
      overduePos: {
        value: overduePos.length,
        definition: 'Issued, Acknowledged, or Partially Received POs with open line quantity due before as-of date.',
        drilldownPath: '/procurement?overdue=true',
      },
      shortageExposure: {
        value: totalShortageUnits,
        affectedSkuSites,
        definition: 'Peak projected unit deficit across SKU/site pairs over the 7-day horizon.',
        drilldownPath: '/exceptions?type=STOCK_SHORTAGE&status=active',
      },
      pendingApprovals: {
        value: pendingApprovals.cnt,
        definition: 'Submitted decision revisions awaiting independent operations approver review.',
        drilldownPath: '/approvals?status=Submitted',
      },
      otif: {
        value: otifPct,
        displayValue: otifPct !== null ? `${otifPct}%` : 'Unavailable',
        agreedPass,
        eligibleCount: eligiblePos.length,
        originalOtifPct,
        originalPass,
        failedPoIds,
        definition: `Eligible non-cancelled POs due ${fromDate}..${toDate} completed by agreed due date with full accepted qty.`,
        drilldownPath: `/procurement?otif=true&from=${fromDate}&to=${toDate}`,
      },
      inventoryDays: {
        value: inventoryDays,
        displayValue: inventoryDays !== null ? `${inventoryDays} d` : 'Unavailable',
        stockValueInr: Math.round(stockValueRow.total_val),
        periodCogsInr: Math.round(cogsRow.period_cogs),
        definition: 'Average usable stock value divided by period demand cost multiplied by period days.',
        drilldownPath: '/inventory',
      },
      detectionLeadTimeHours: {
        value: median(detectionHours),
        sampleSize: detectionHours.length,
        definition: 'Median hours between first risk detection and first projected impact timestamp.',
      },
      resolutionTimeHours: {
        value: median(resolutionHours),
        sampleSize: resolutionHours.length,
        definition: 'Median hours from first detection to closure for closed exceptions.',
      },
    },
    freshness: {
      asOf: asOfIso,
      staleFeedCount,
      feeds,
      dataMode: ctx.dataMode,
    },
  };
}
