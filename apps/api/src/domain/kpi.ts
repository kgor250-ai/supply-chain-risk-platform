import type { DbClient } from '../db/client.js';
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

export async function computeDashboardSummary(
  db: DbClient,
  ctx: UserSessionContext,
  query: {
    siteId?: string;
    from?: string;
    to?: string;
    asOf?: string;
  }
) {
  const siteIds = await resolveScopedSiteIds(db, ctx, query.siteId, 'dashboard');
  const placeholders = sqlInPlaceholders(siteIds);
  const isPilotDemoOrg = ctx.orgId === 'org-apex-pilot';
  const liveTodayIso = new Date().toISOString();
  const liveTodayDate = liveTodayIso.slice(0, 10);
  const liveFromDate = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const fromDate = (query.from ?? (isPilotDemoOrg ? '2026-11-16' : liveFromDate)).slice(0, 10);
  const toDate = (query.to ?? (isPilotDemoOrg ? '2026-12-13' : liveTodayDate)).slice(0, 10);
  const asOfIso = query.asOf ?? (isPilotDemoOrg ? config.demoAsOf : liveTodayIso);
  const asOfDate = asOfIso.slice(0, 10);

  const activeExceptions = await db.queryAll<{
    id: string;
    severity: string;
    exception_type: string;
    shortage_qty: number;
    site_id: string;
    product_id: string | null;
    owner_id: string | null;
    first_seen: string;
    first_impact_at: string | null;
  }>(
    `SELECT id, severity, exception_type, shortage_qty, site_id, product_id, owner_id, first_seen, first_impact_at
     FROM exceptions
     WHERE org_id = ? AND site_id IN (${placeholders})
       AND status IN ('Open', 'Acknowledged', 'Investigating', 'Action Pending')`,
    [ctx.orgId, ...siteIds]
  );

  const bySeverity = {
    Critical: activeExceptions.filter((e) => e.severity === 'Critical').length,
    High: activeExceptions.filter((e) => e.severity === 'High').length,
    Medium: activeExceptions.filter((e) => e.severity === 'Medium').length,
    Low: activeExceptions.filter((e) => e.severity === 'Low').length,
  };

  const shortageCases = activeExceptions.filter((e) => e.exception_type === 'STOCK_SHORTAGE');
  const totalShortageUnits = shortageCases.reduce((s, e) => s + Number(e.shortage_qty || 0), 0);
  const affectedSkuSites = new Set(
    shortageCases.filter((e) => e.product_id).map((e) => `${e.site_id}:${e.product_id}`)
  ).size;

  const overduePos = await db.queryAll<{ id: string }>(
    `SELECT DISTINCT po.id
     FROM purchase_orders po
     JOIN purchase_order_lines pol ON pol.po_id = po.id
     WHERE po.org_id = ? AND po.site_id IN (${placeholders})
       AND po.status IN ('Issued', 'Acknowledged', 'Partially Received')
       AND (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) > 0
       AND pol.due_date < ?`,
    [ctx.orgId, ...siteIds, asOfDate]
  );

  const pendingApprovals = (await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt
     FROM decisions
     WHERE org_id = ? AND site_id IN (${placeholders}) AND status = 'Submitted'`,
    [ctx.orgId, ...siteIds]
  )) ?? { cnt: 0 };

  const eligiblePos = await db.queryAll<{
    id: string;
    po_number: string;
    status: string;
  }>(
    `SELECT po.id, po.po_number, po.status
     FROM purchase_orders po
     WHERE po.org_id = ? AND po.site_id IN (${placeholders})
       AND po.status != 'Cancelled'
       AND EXISTS (
         SELECT 1 FROM purchase_order_lines pol
         WHERE pol.po_id = po.id AND pol.due_date >= ? AND pol.due_date <= ?
       )`,
    [ctx.orgId, ...siteIds, fromDate, toDate]
  );

  let agreedPass = 0;
  let originalPass = 0;
  const failedPoIds: string[] = [];

  for (const po of eligiblePos) {
    const lines = await db.queryAll<{
      ordered_qty: number;
      cancelled_qty: number;
      received_accepted_qty: number;
      due_date: string;
      original_due_date: string;
      completed_at: string | null;
    }>(
      `SELECT ordered_qty, cancelled_qty, received_accepted_qty, due_date, original_due_date, completed_at
       FROM purchase_order_lines WHERE po_id = ?`,
      [po.id]
    );
    const agreedOk =
      lines.length > 0 &&
      lines.every(
        (l) =>
          l.completed_at !== null &&
          l.completed_at.slice(0, 10) <= l.due_date &&
          Number(l.received_accepted_qty) >= Number(l.ordered_qty) - Number(l.cancelled_qty)
      );
    const originalOk =
      lines.length > 0 &&
      lines.every(
        (l) =>
          l.completed_at !== null &&
          l.completed_at.slice(0, 10) <= l.original_due_date &&
          Number(l.received_accepted_qty) >= Number(l.ordered_qty) - Number(l.cancelled_qty)
      );

    if (agreedOk) agreedPass++;
    else failedPoIds.push(po.id);
    if (originalOk) originalPass++;
  }

  const otifPct =
    eligiblePos.length > 0 ? Number(((agreedPass / eligiblePos.length) * 100).toFixed(1)) : null;
  const originalOtifPct =
    eligiblePos.length > 0 ? Number(((originalPass / eligiblePos.length) * 100).toFixed(1)) : null;

  const stockValueRow = (await db.queryOne<{ total_val: number }>(
    `SELECT COALESCE(SUM(sb.usable_qty * p.unit_cost), 0) AS total_val
     FROM stock_balances sb
     JOIN products p ON p.id = sb.product_id
     WHERE sb.org_id = ? AND sb.site_id IN (${placeholders})`,
    [ctx.orgId, ...siteIds]
  )) ?? { total_val: 0 };

  const cogsRow = (await db.queryOne<{ period_cogs: number }>(
    `SELECT COALESCE(SUM(d.quantity * p.unit_cost), 0) AS period_cogs
     FROM demand_observations d
     JOIN products p ON p.id = d.product_id
     WHERE d.org_id = ? AND d.site_id IN (${placeholders})
       AND d.committed_flag = 0 AND d.period_start >= ? AND d.period_start <= ?`,
    [ctx.orgId, ...siteIds, fromDate, toDate]
  )) ?? { period_cogs: 0 };

  const daysWindow = Math.max(
    1,
    Math.round((Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86400000) + 1
  );
  const periodCogs = Number(cogsRow.period_cogs || 0);
  const stockVal = Number(stockValueRow.total_val || 0);
  const inventoryDays =
    periodCogs > 0 ? Number(((stockVal / periodCogs) * daysWindow).toFixed(1)) : null;

  const detectionHours: number[] = [];
  for (const e of activeExceptions) {
    if (e.first_impact_at) {
      const diffH = (Date.parse(e.first_impact_at) - Date.parse(e.first_seen)) / 3600000;
      detectionHours.push(Number(diffH.toFixed(1)));
    }
  }

  const closedCases = await db.queryAll<{ first_seen: string; closed_at: string }>(
    `SELECT first_seen, closed_at
     FROM exceptions
     WHERE org_id = ? AND site_id IN (${placeholders})
       AND status IN ('Resolved', 'Closed') AND closed_at IS NOT NULL`,
    [ctx.orgId, ...siteIds]
  );

  const resolutionHours = closedCases.map((c) =>
    Number(((Date.parse(c.closed_at) - Date.parse(c.first_seen)) / 3600000).toFixed(1))
  );

  const feeds = await db.queryAll<Record<string, unknown>>(
    `SELECT sf.*, s.code AS site_code
     FROM source_feeds sf
     JOIN sites s ON s.id = sf.site_id
     WHERE sf.org_id = ? AND sf.site_id IN (${placeholders})
     ORDER BY sf.feed_code ASC`,
    [ctx.orgId, ...siteIds]
  );

  const staleFeedCount = feeds.filter((f) => f.status === 'STALE').length;

  // Phase 12: Accurate tenant module counts from DB
  const supCounts = (await db.queryOne<{ total: number; qualified: number }>(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN qualification_status = 'QUALIFIED' THEN 1 ELSE 0 END), 0) AS qualified
     FROM suppliers WHERE org_id = ? AND active = 1`,
    [ctx.orgId]
  )) ?? { total: 0, qualified: 0 };

  const poCountRow = (await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM purchase_orders WHERE org_id = ? AND site_id IN (${placeholders})`,
    [ctx.orgId, ...siteIds]
  )) ?? { cnt: 0 };

  const whCountRow = (await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM warehouses WHERE org_id = ? AND site_id IN (${placeholders}) AND active = 1`,
    [ctx.orgId, ...siteIds]
  )) ?? { cnt: 0 };

  const prjCountRow = (await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM projects WHERE org_id = ? AND site_id IN (${placeholders})`,
    [ctx.orgId, ...siteIds]
  )) ?? { cnt: 0 };

  const shpCountRow = (await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM shipments WHERE org_id = ? AND site_id IN (${placeholders}) AND status NOT IN ('Delivered', 'Cancelled', 'Closed')`,
    [ctx.orgId, ...siteIds]
  )) ?? { cnt: 0 };

  const invCountRow = (await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM stock_balances WHERE org_id = ? AND site_id IN (${placeholders})`,
    [ctx.orgId, ...siteIds]
  )) ?? { cnt: 0 };

  const unreadNotifRow = (await db.queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM notifications WHERE org_id = ? AND user_id = ? AND read_at IS NULL`,
    [ctx.orgId, ctx.userId]
  )) ?? { cnt: 0 };

  const recentActivities = await db.queryAll<Record<string, unknown>>(
    `SELECT ae.id, ae.action, ae.entity_type, ae.outcome, ae.created_at, u.display_name AS actor_name
     FROM audit_events ae
     LEFT JOIN users u ON u.id = ae.actor_id
     WHERE ae.org_id = ?
     ORDER BY ae.created_at DESC
     LIMIT 8`,
    [ctx.orgId]
  );

  const sampleBatch = await db.queryOne<{ id: string; industry: string; status: string }>(
    `SELECT id, industry, status FROM sample_data_batches WHERE org_id = ? AND status = 'ACTIVE' ORDER BY created_at DESC LIMIT 1`,
    [ctx.orgId]
  );

  return {
    asOf: asOfIso,
    scope: { siteIds, from: fromDate, to: toDate },
    workspace: {
      orgId: ctx.orgId,
      orgName: ctx.orgName,
      orgVerificationStatus: ctx.orgVerificationStatus,
      industry: ctx.orgIndustry,
      workspaceMode: ctx.orgWorkspaceMode,
      interests: ctx.orgInterests,
      hasActiveSamplePack: Boolean(sampleBatch),
      sampleIndustry: sampleBatch?.industry ?? null,
    },
    modules: {
      totalSuppliers: Number(supCounts.total),
      qualifiedSuppliers: Number(supCounts.qualified),
      totalPurchaseOrders: Number(poCountRow.cnt),
      totalWarehouses: Number(whCountRow.cnt),
      totalProjects: Number(prjCountRow.cnt),
      activeShipments: Number(shpCountRow.cnt),
      totalInventoryItems: Number(invCountRow.cnt),
      unreadNotifications: Number(unreadNotifRow.cnt),
    },
    recentActivities,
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
        value: Number(pendingApprovals.cnt),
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
        stockValueInr: Math.round(stockVal),
        periodCogsInr: Math.round(periodCogs),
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
