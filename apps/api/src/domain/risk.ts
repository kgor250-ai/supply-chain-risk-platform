import crypto from 'node:crypto';
import type { DbClient } from '../db/client.js';
import { assertRecordSiteAccess, resolveScopedSiteIds, sqlInPlaceholders } from '../auth/rbac.js';
import { recordAuditEvent } from './audit.js';
import { notifySiteRoleUsers } from './notifications.js';
import { AppError, type UserSessionContext } from './types.js';

export type ExceptionSeverity = 'Critical' | 'High' | 'Medium' | 'Low';
export type ExceptionStatus =
  | 'Open'
  | 'Acknowledged'
  | 'Investigating'
  | 'Action Pending'
  | 'Resolved'
  | 'Closed'
  | 'Dismissed';

interface CandidateAlert {
  siteId: string;
  exceptionType:
    | 'STOCK_SHORTAGE'
    | 'LATE_ORDER'
    | 'LOW_STOCK'
    | 'RECEIPT_DISCREPANCY'
    | 'SHIPMENT_DWELL'
    | 'DATA_FRESHNESS'
    | 'PRICE_ANOMALY'
    | 'SUPPLIER_HIGH_RISK'
    | 'WAREHOUSE_CAPACITY'
    | 'WEATHER_DISRUPTION'
    | 'DEMAND_SUPPLY_IMBALANCE'
    | 'REORDER_THRESHOLD';
  subjectType: string;
  subjectId: string;
  productId: string | null;
  dedupeKey: string;
  severity: ExceptionSeverity;
  ownerId: string | null;
  title: string;
  summary: string;
  consequence: string;
  calculationDetail: string;
  recommendedAction?: string;
  riskScore: number;
  shortageQty: number;
  projectedSupply: number | null;
  projectedDemand: number | null;
  firstImpactAt: string | null;
  evidence: Record<string, unknown>;
}

function addDaysIsoDate(dateStr: string, days: number): string {
  const d = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export async function runRiskScan(
  db: DbClient,
  orgId: string,
  asOfIso: string,
  actorId: string
): Promise<{ scanned: number; created: number; updated: number }> {
  const asOfDate = asOfIso.slice(0, 10);
  const thresholds = await db.queryOne<{
    horizon_days: number;
    critical_hours: number;
    dwell_hours: number;
    stale_feed_hours: number;
  }>('SELECT * FROM risk_thresholds WHERE org_id = ?', [orgId]);

  const horizonDays = thresholds?.horizon_days ?? 7;
  const criticalHours = thresholds?.critical_hours ?? 48;
  const dwellHours = thresholds?.dwell_hours ?? 48;
  const defaultStaleHours = thresholds?.stale_feed_hours ?? 24;
  const horizonEnd = addDaysIsoDate(asOfDate, horizonDays);

  const defaultSiteRow = await db.queryOne<{ id: string }>(
    'SELECT id FROM sites WHERE org_id = ? AND active = 1 ORDER BY is_primary DESC, created_at ASC LIMIT 1',
    [orgId]
  );
  const defaultSiteId = defaultSiteRow?.id ?? null;

  const ownerCache = new Map<string, string | null>();
  const getSiteOwner = async (siteId: string, role: string): Promise<string | null> => {
    const key = `${siteId}:${role}`;
    if (ownerCache.has(key)) return ownerCache.get(key) ?? null;
    const r = await db.queryOne<{ user_id: string }>(
      `SELECT m.user_id FROM memberships m
       JOIN site_grants sg ON sg.membership_id = m.id
       WHERE m.org_id = ? AND m.role = ? AND sg.site_id = ? AND m.status = 'ACTIVE'
       LIMIT 1`,
      [orgId, role, siteId]
    );
    const val = r?.user_id ?? null;
    ownerCache.set(key, val);
    return val;
  };

  const candidates: CandidateAlert[] = [];

  // Check stale feeds first so risk alerts can note source freshness
  const feeds = await db.queryAll<{
    id: string;
    site_id: string;
    feed_code: string;
    feed_name: string;
    source_system: string;
    last_event_at: string;
    last_ingested_at: string;
    stale_threshold_hours: number;
  }>('SELECT * FROM source_feeds WHERE org_id = ?', [orgId]);

  const staleSites = new Set<string>();
  const asOfMs = Date.parse(asOfIso);

  for (const feed of feeds) {
    const threshold = feed.stale_threshold_hours || defaultStaleHours;
    const ageHours = (asOfMs - Date.parse(feed.last_event_at)) / 3600000;
    if (ageHours > threshold) {
      staleSites.add(feed.site_id);
      await db.execute("UPDATE source_feeds SET status = 'STALE' WHERE id = ?", [feed.id]);
      candidates.push({
        siteId: feed.site_id,
        exceptionType: 'DATA_FRESHNESS',
        subjectType: 'source_feed',
        subjectId: feed.id,
        productId: null,
        dedupeKey: `DATA_FRESHNESS:${feed.site_id}:${feed.feed_code}`,
        severity: 'Medium',
        ownerId: await getSiteOwner(feed.site_id, 'platform_admin'),
        title: `Stale feed: ${feed.feed_name} (${Math.round(ageHours)}h old)`,
        summary: `${feed.feed_code} (${feed.source_system}) last received an accepted event ${Math.round(ageHours)}h ago, exceeding the ${threshold}h freshness threshold.`,
        consequence: 'Stock positions and inbound projections for this site may reflect unconfirmed warehouse movements; confidence is flagged.',
        calculationDetail: `age_hours (${ageHours.toFixed(1)}h) > threshold (${threshold}h) as of ${asOfIso}`,
        riskScore: 62,
        shortageQty: 0,
        projectedSupply: null,
        projectedDemand: null,
        firstImpactAt: feed.last_event_at,
        evidence: {
          feedCode: feed.feed_code,
          sourceSystem: feed.source_system,
          lastEventAt: feed.last_event_at,
          lastIngestedAt: feed.last_ingested_at,
          ageHours: Number(ageHours.toFixed(1)),
          thresholdHours: threshold,
        },
      });
    } else {
      await db.execute("UPDATE source_feeds SET status = 'HEALTHY' WHERE id = ?", [feed.id]);
    }
  }

  // 1. Stock Shortage & Low Stock across SKU/Site pairs
  const balances = await db.queryAll<{
    site_id: string;
    product_id: string;
    usable_qty: number;
    reserved_qty: number;
    quarantined_qty: number;
    inbound_qty: number;
    safety_stock_qty: number;
    sku: string;
    product_name: string;
    base_uom: string;
    site_code: string;
  }>(
    `SELECT sb.*, p.sku, p.name AS product_name, p.base_uom, s.code AS site_code
     FROM stock_balances sb
     JOIN products p ON p.id = sb.product_id
     JOIN sites s ON s.id = sb.site_id
     WHERE sb.org_id = ? AND p.active = 1 AND s.active = 1`,
    [orgId]
  );

  for (const b of balances) {
    const available = b.usable_qty - b.reserved_qty;
    const inboundLines = await db.queryAll<{
      id: string;
      po_id: string;
      po_number: string;
      due_date: string;
      open_qty: number;
    }>(
      `SELECT pol.id, po.id AS po_id, po.po_number, pol.due_date,
              (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) AS open_qty
       FROM purchase_order_lines pol
       JOIN purchase_orders po ON po.id = pol.po_id
       WHERE po.org_id = ? AND po.site_id = ? AND pol.product_id = ?
         AND po.status IN ('Issued', 'Acknowledged', 'Partially Received')
         AND (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) > 0
         AND pol.due_date <= ?
       ORDER BY pol.due_date ASC`,
      [orgId, b.site_id, b.product_id, horizonEnd]
    );

    const uncertainLines = await db.queryAll<{
      po_number: string;
      due_date: string;
      promised_date: string | null;
      open_qty: number;
    }>(
      `SELECT po.po_number, pol.due_date, pol.promised_date,
              (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) AS open_qty
       FROM purchase_order_lines pol
       JOIN purchase_orders po ON po.id = pol.po_id
       WHERE po.org_id = ? AND po.site_id = ? AND pol.product_id = ?
         AND po.status IN ('Issued', 'Acknowledged', 'Partially Received')
         AND (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) > 0
         AND (pol.due_date > ? OR pol.promised_date IS NULL)`,
      [orgId, b.site_id, b.product_id, horizonEnd]
    );
    const uncertainInboundQty = uncertainLines.reduce((s, l) => s + Number(l.open_qty), 0);

    const committedRows = await db.queryAll<{
      period_start: string;
      quantity: number;
    }>(
      `SELECT period_start, quantity
       FROM demand_observations
       WHERE org_id = ? AND site_id = ? AND product_id = ?
         AND committed_flag = 1 AND period_start >= ? AND period_start < ?
       ORDER BY period_start ASC`,
      [orgId, b.site_id, b.product_id, asOfDate, horizonEnd]
    );

    let running = available;
    let minProjected = available;
    let firstShortageDate: string | null = null;
    let totalInboundHorizon = 0;
    let totalDemandHorizon = 0;

    for (const l of inboundLines) totalInboundHorizon += Number(l.open_qty);
    for (const d of committedRows) totalDemandHorizon += Number(d.quantity);

    for (let dayOffset = 0; dayOffset < horizonDays; dayOffset++) {
      const day = addDaysIsoDate(asOfDate, dayOffset);
      const dayInbound = inboundLines
        .filter((l) => (dayOffset === 0 ? l.due_date <= day : l.due_date === day))
        .reduce((s, l) => s + Number(l.open_qty), 0);
      const dayDemand = committedRows
        .filter((d) => d.period_start === day)
        .reduce((s, d) => s + Number(d.quantity), 0);
      running = running + dayInbound - dayDemand;
      if (running < minProjected) {
        minProjected = running;
      }
      if (running < 0 && !firstShortageDate) {
        firstShortageDate = day;
      }
    }

    const totalSupply = available + totalInboundHorizon;
    const netHorizonBalance = totalSupply - totalDemandHorizon;

    if (minProjected < 0 || netHorizonBalance < 0) {
      const shortageQty = Math.abs(Math.min(minProjected, netHorizonBalance));
      const impactDate = firstShortageDate ?? asOfDate;
      const hoursUntilImpact = (Date.parse(`${impactDate}T23:59:59Z`) - asOfMs) / 3600000;
      const severity: ExceptionSeverity = hoursUntilImpact <= criticalHours ? 'Critical' : 'High';
      const staleNote = staleSites.has(b.site_id)
        ? ' [Source warning: WMS feed stale — verify physical count]'
        : '';

      candidates.push({
        siteId: b.site_id,
        exceptionType: 'STOCK_SHORTAGE',
        subjectType: 'stock_position',
        subjectId: `${b.site_id}:${b.product_id}`,
        productId: b.product_id,
        dedupeKey: `STOCK_SHORTAGE:${b.site_id}:${b.product_id}`,
        severity,
        ownerId: await getSiteOwner(b.site_id, 'buyer'),
        title: `Projected shortage of ${shortageQty} ${b.base_uom} on ${b.sku} at ${b.site_code}`,
        summary: `${b.sku} (${b.product_name}) at ${b.site_code} has ${totalSupply} ${b.base_uom} projected usable supply (${available} available + ${totalInboundHorizon} inbound) against ${totalDemandHorizon} ${b.base_uom} committed demand over the ${horizonDays}-day horizon, creating a ${shortageQty}-unit deficit.${staleNote}`,
        consequence: `Committed production/customer demand starting ${impactDate} cannot be fulfilled without corrective replenishment or inter-site transfer.`,
        calculationDetail: `available (${available}) + dated_inbound (${totalInboundHorizon}) - committed_demand (${totalDemandHorizon}) = ${totalSupply - totalDemandHorizon} (shortage ${shortageQty} units)`,
        riskScore: severity === 'Critical' ? 94 : 82,
        shortageQty,
        projectedSupply: totalSupply,
        projectedDemand: totalDemandHorizon,
        firstImpactAt: `${impactDate}T09:00:00Z`,
        evidence: {
          sku: b.sku,
          productName: b.product_name,
          siteCode: b.site_code,
          usableQty: b.usable_qty,
          reservedQty: b.reserved_qty,
          availableQty: available,
          quarantinedQty: b.quarantined_qty,
          inboundHorizonQty: totalInboundHorizon,
          projectedSupply: totalSupply,
          committedDemandHorizon: totalDemandHorizon,
          shortageQty,
          horizonDays,
          firstShortageDate: impactDate,
          inboundPoRefs: inboundLines.map((l) => ({
            poId: l.po_id,
            poNumber: l.po_number,
            dueDate: l.due_date,
            openQty: l.open_qty,
          })),
          uncertainInboundQty,
          uncertainPoRefs: uncertainLines,
          staleFeedFlag: staleSites.has(b.site_id),
        },
      });
    } else if (available < b.safety_stock_qty) {
      const gap = b.safety_stock_qty - available;
      candidates.push({
        siteId: b.site_id,
        exceptionType: 'LOW_STOCK',
        subjectType: 'stock_position',
        subjectId: `${b.site_id}:${b.product_id}`,
        productId: b.product_id,
        dedupeKey: `LOW_STOCK:${b.site_id}:${b.product_id}`,
        severity: 'Medium',
        ownerId: await getSiteOwner(b.site_id, 'planner'),
        title: `Low stock buffer on ${b.sku} at ${b.site_code} (${available} vs ${b.safety_stock_qty} safety min)`,
        summary: `Available balance (${available} ${b.base_uom}) is ${gap} units below safety stock minimum (${b.safety_stock_qty} ${b.base_uom}).`,
        consequence: 'Buffer erosion increases vulnerability to supplier delay or demand spike.',
        calculationDetail: `available (${available}) < safety_stock (${b.safety_stock_qty})`,
        riskScore: 55,
        shortageQty: gap,
        projectedSupply: totalSupply,
        projectedDemand: totalDemandHorizon,
        firstImpactAt: `${asOfDate}T09:00:00Z`,
        evidence: {
          sku: b.sku,
          siteCode: b.site_code,
          availableQty: available,
          safetyStockQty: b.safety_stock_qty,
          inboundQty: b.inbound_qty,
        },
      });
    }
  }

  // 2. Late Purchase Orders
  const openPoLines = await db.queryAll<{
    id: string;
    po_id: string;
    site_id: string;
    po_number: string;
    product_id: string;
    due_date: string;
    original_due_date: string;
    open_qty: number;
    supplier_name: string;
    supplier_code: string;
    sku: string;
    product_name: string;
    site_code: string;
  }>(
    `SELECT pol.*, po.site_id, po.po_number, po.supplier_id, po.status AS po_status,
            sup.name AS supplier_name, sup.supplier_code, p.sku, p.name AS product_name, s.code AS site_code,
            (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) AS open_qty
     FROM purchase_order_lines pol
     JOIN purchase_orders po ON po.id = pol.po_id
     JOIN suppliers sup ON sup.id = po.supplier_id
     JOIN products p ON p.id = pol.product_id
     JOIN sites s ON s.id = po.site_id
     WHERE po.org_id = ?
       AND po.status IN ('Issued', 'Acknowledged', 'Partially Received')
       AND (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) > 0`,
    [orgId]
  );

  for (const line of openPoLines) {
    const linkedShipment = await db.queryOne<{
      id: string;
      tracking_ref: string;
      eta: string;
      status: string;
      last_milestone_at: string;
    }>(
      'SELECT id, tracking_ref, eta, status, last_milestone_at FROM shipments WHERE po_id = ? ORDER BY eta DESC LIMIT 1',
      [line.po_id]
    );

    const etaDate = linkedShipment ? linkedShipment.eta.slice(0, 10) : null;
    const isPastDue = line.due_date < asOfDate;
    const isEtaAfterDue = Boolean(etaDate && etaDate > line.due_date);

    if (isPastDue || isEtaAfterDue) {
      candidates.push({
        siteId: line.site_id,
        exceptionType: 'LATE_ORDER',
        subjectType: 'purchase_order',
        subjectId: line.po_id,
        productId: line.product_id,
        dedupeKey: `LATE_ORDER:${line.site_id}:${line.po_id}:${line.id}`,
        severity: 'High',
        ownerId: await getSiteOwner(line.site_id, 'buyer'),
        title: `${line.po_number} (${line.sku}) ${isPastDue ? 'overdue' : 'ETA slips past due date'}`,
        summary: `${line.open_qty} units of ${line.sku} from ${line.supplier_name} due ${line.due_date}${etaDate ? ` with shipment ${linkedShipment?.tracking_ref} ETA ${etaDate}` : ''}.`,
        consequence: 'Delayed inbound receipt threatens scheduled replenishment and downstream availability.',
        calculationDetail: isPastDue
          ? `open_qty (${line.open_qty}) > 0 AND due_date (${line.due_date}) < as_of (${asOfDate})`
          : `shipment_eta (${etaDate}) > agreed_due_date (${line.due_date})`,
        riskScore: isPastDue ? 84 : 76,
        shortageQty: line.open_qty,
        projectedSupply: null,
        projectedDemand: null,
        firstImpactAt: `${line.due_date}T17:00:00Z`,
        evidence: {
          poId: line.po_id,
          poNumber: line.po_number,
          poLineId: line.id,
          sku: line.sku,
          supplierName: line.supplier_name,
          openQty: line.open_qty,
          dueDate: line.due_date,
          originalDueDate: line.original_due_date,
          shipmentRef: linkedShipment?.tracking_ref ?? null,
          shipmentEta: linkedShipment?.eta ?? null,
          lastMilestoneAt: linkedShipment?.last_milestone_at ?? null,
        },
      });
    }
  }

  // 3. Shipment Dwell (> 48h without milestone update while Dispatched / In Transit)
  const activeShipments = await db.queryAll<{
    id: string;
    site_id: string;
    po_id: string | null;
    po_number: string | null;
    carrier: string;
    tracking_ref: string;
    eta: string;
    status: string;
    last_milestone_at: string;
    site_code: string;
  }>(
    `SELECT sh.*, s.code AS site_code, po.po_number
     FROM shipments sh
     JOIN sites s ON s.id = sh.site_id
     LEFT JOIN purchase_orders po ON po.id = sh.po_id
     WHERE sh.org_id = ? AND sh.status IN ('Dispatched', 'In Transit')`,
    [orgId]
  );

  for (const sh of activeShipments) {
    const dwellActualHours = (asOfMs - Date.parse(sh.last_milestone_at)) / 3600000;
    if (dwellActualHours > dwellHours) {
      candidates.push({
        siteId: sh.site_id,
        exceptionType: 'SHIPMENT_DWELL',
        subjectType: 'shipment',
        subjectId: sh.id,
        productId: null,
        dedupeKey: `SHIPMENT_DWELL:${sh.site_id}:${sh.id}`,
        severity: 'Medium',
        ownerId: await getSiteOwner(sh.site_id, 'logistics_coordinator'),
        title: `Shipment ${sh.tracking_ref} stalled (${Math.round(dwellActualHours)}h dwell)`,
        summary: `${sh.carrier} shipment ${sh.tracking_ref}${sh.po_number ? ` for ${sh.po_number}` : ''} has no milestone update for ${Math.round(dwellActualHours)} hours since ${sh.last_milestone_at}.`,
        consequence: 'Unmonitored transit dwell risks missed dock schedule and late receipt.',
        calculationDetail: `hours_since_milestone (${dwellActualHours.toFixed(1)}h) > dwell_threshold (${dwellHours}h)`,
        riskScore: 65,
        shortageQty: 0,
        projectedSupply: null,
        projectedDemand: null,
        firstImpactAt: sh.last_milestone_at,
        evidence: {
          shipmentId: sh.id,
          trackingRef: sh.tracking_ref,
          carrier: sh.carrier,
          poId: sh.po_id,
          poNumber: sh.po_number,
          lastMilestoneAt: sh.last_milestone_at,
          dwellHours: Number(dwellActualHours.toFixed(1)),
          thresholdHours: dwellHours,
          eta: sh.eta,
        },
      });
    }
  }

  // 4. Receipt Discrepancy
  const discrepancies = await db.queryAll<{
    id: string;
    site_id: string;
    po_id: string;
    receipt_id: string;
    receipt_ref: string;
    received_at: string;
    po_number: string;
    product_id: string;
    sku: string;
    accepted_qty: number;
    quarantined_qty: number;
    expected_qty: number;
  }>(
    `SELECT rl.*, r.site_id, r.po_id, r.receipt_ref, r.received_at, po.po_number, p.sku
     FROM receipt_lines rl
     JOIN receipts r ON r.id = rl.receipt_id
     JOIN purchase_orders po ON po.id = r.po_id
     JOIN products p ON p.id = rl.product_id
     WHERE rl.org_id = ? AND rl.expected_qty IS NOT NULL AND (rl.accepted_qty + rl.quarantined_qty) != rl.expected_qty AND rl.quarantined_qty > 0`,
    [orgId]
  );

  for (const d of discrepancies) {
    candidates.push({
      siteId: d.site_id,
      exceptionType: 'RECEIPT_DISCREPANCY',
      subjectType: 'receipt',
      subjectId: d.receipt_id,
      productId: d.product_id,
      dedupeKey: `RECEIPT_DISCREPANCY:${d.site_id}:${d.id}`,
      severity: 'Medium',
      ownerId: await getSiteOwner(d.site_id, 'warehouse_operator'),
      title: `Receipt discrepancy on ${d.receipt_ref} (${d.po_number})`,
      summary: `Received ${d.accepted_qty} accepted + ${d.quarantined_qty} quarantined against ${d.expected_qty} expected for ${d.sku}.`,
      consequence: 'Quarantined stock is excluded from available balance pending QA inspection.',
      calculationDetail: `accepted (${d.accepted_qty}) + quarantined (${d.quarantined_qty}) != expected (${d.expected_qty})`,
      riskScore: 58,
      shortageQty: d.quarantined_qty,
      projectedSupply: null,
      projectedDemand: null,
      firstImpactAt: d.received_at,
      evidence: {
        receiptRef: d.receipt_ref,
        poNumber: d.po_number,
        sku: d.sku,
        acceptedQty: d.accepted_qty,
        quarantinedQty: d.quarantined_qty,
        expectedQty: d.expected_qty,
      },
    });
  }

  // 5. Warehouse Capacity (>=80%), Supplier High Risk (<85% OTIF), External Price Anomaly & Weather Disruptions
  const warehouses = await db.queryAll<{
    id: string;
    site_id: string;
    code: string;
    name: string;
    capacity_units: number;
    used_units: number;
  }>('SELECT id, site_id, code, name, capacity_units, used_units FROM warehouses WHERE org_id = ? AND active = 1', [
    orgId,
  ]);

  for (const wh of warehouses) {
    const util = wh.capacity_units > 0 ? wh.used_units / wh.capacity_units : 0;
    if (util >= 0.8) {
      candidates.push({
        siteId: wh.site_id,
        exceptionType: 'WAREHOUSE_CAPACITY',
        subjectType: 'warehouse',
        subjectId: wh.id,
        productId: null,
        dedupeKey: `WAREHOUSE_CAPACITY:${wh.site_id}:${wh.id}`,
        severity: util >= 0.92 ? 'High' : 'Medium',
        ownerId: await getSiteOwner(wh.site_id, 'warehouse_operator'),
        title: `Warehouse capacity pressure at ${wh.code} (${(util * 100).toFixed(1)}% utilized)`,
        summary: `${wh.name} has ${wh.used_units} of ${wh.capacity_units} units occupied (${(util * 100).toFixed(1)}%).`,
        consequence: 'Inward putaway and staging lanes risk congestion if incoming PO receipts arrive simultaneously.',
        calculationDetail: `used_units (${wh.used_units}) / capacity_units (${wh.capacity_units}) = ${(util * 100).toFixed(1)}% >= 80%`,
        recommendedAction: 'Dispatch staged outbound picks or rebalance buffer inventory across active sites.',
        riskScore: Math.round(util * 80),
        shortageQty: 0,
        projectedSupply: null,
        projectedDemand: null,
        firstImpactAt: asOfIso,
        evidence: {
          warehouseCode: wh.code,
          usedUnits: wh.used_units,
          capacityUnits: wh.capacity_units,
          utilizationPct: Number((util * 100).toFixed(1)),
        },
      });
    }
  }

  if (defaultSiteId) {
    const highRiskSuppliers = await db.queryAll<{
      id: string;
      supplier_code: string;
      name: string;
      otif_score: number;
      sample_size: number;
    }>(
      'SELECT id, supplier_code, name, otif_score, sample_size FROM suppliers WHERE org_id = ? AND active = 1 AND otif_score IS NOT NULL AND otif_score < 85',
      [orgId]
    );

    for (const sup of highRiskSuppliers) {
      candidates.push({
        siteId: defaultSiteId,
        exceptionType: 'SUPPLIER_HIGH_RISK',
        subjectType: 'supplier',
        subjectId: sup.id,
        productId: null,
        dedupeKey: `SUPPLIER_HIGH_RISK:${sup.id}`,
        severity: 'Medium',
        ownerId: await getSiteOwner(defaultSiteId, 'buyer'),
        title: `High-risk supplier performance: ${sup.name} (${sup.otif_score}% OTIF)`,
        summary: `${sup.supplier_code} OTIF (${sup.otif_score}%, n=${sup.sample_size}) is below the 85% SLA reliability threshold.`,
        consequence: 'Elevated risk of late deliveries on open replenishment lines.',
        calculationDetail: `otif_score (${sup.otif_score}%) < 85% threshold (sample n=${sup.sample_size})`,
        recommendedAction: 'Qualify and dual-source critical SKUs with higher-OTIF secondary suppliers.',
        riskScore: 68,
        shortageQty: 0,
        projectedSupply: null,
        projectedDemand: null,
        firstImpactAt: asOfIso,
        evidence: { supplierCode: sup.supplier_code, otifScore: sup.otif_score, sampleSize: sup.sample_size },
      });
    }

    const extSignals = await db.queryAll<{
      id: string;
      signal_type: string;
      material_sku: string | null;
      location: string | null;
      title: string;
      severity: ExceptionSeverity;
      value_text: string;
      numeric_delta_pct: number | null;
      source_name: string;
      observed_at: string;
    }>("SELECT * FROM external_signals WHERE org_id = ? AND integration_status != 'UNAVAILABLE'", [orgId]);

    for (const sig of extSignals) {
      if (sig.signal_type === 'MARKET_PRICE' && (sig.numeric_delta_pct ?? 0) >= 10) {
        candidates.push({
          siteId: defaultSiteId,
          exceptionType: 'PRICE_ANOMALY',
          subjectType: 'external_signal',
          subjectId: sig.id,
          productId: null,
          dedupeKey: `PRICE_ANOMALY:${sig.id}`,
          severity: sig.severity,
          ownerId: await getSiteOwner(defaultSiteId, 'buyer'),
          title: sig.title,
          summary: `${sig.value_text} (Source: ${sig.source_name})`,
          consequence: 'Spot procurement costs may exceed budgeted unit cost unless locked via RFQ.',
          calculationDetail: `price_delta_pct (+${sig.numeric_delta_pct}%) >= 10% anomaly threshold`,
          recommendedAction: 'Lock quarterly rate via competitive RFQ or pull forward contracted orders.',
          riskScore: 71,
          shortageQty: 0,
          projectedSupply: null,
          projectedDemand: null,
          firstImpactAt: sig.observed_at,
          evidence: {
            signalId: sig.id,
            materialSku: sig.material_sku,
            deltaPct: sig.numeric_delta_pct,
            source: sig.source_name,
          },
        });
      } else if (sig.signal_type === 'WEATHER' && (sig.severity === 'High' || sig.severity === 'Critical')) {
        candidates.push({
          siteId: defaultSiteId,
          exceptionType: 'WEATHER_DISRUPTION',
          subjectType: 'external_signal',
          subjectId: sig.id,
          productId: null,
          dedupeKey: `WEATHER_DISRUPTION:${sig.id}`,
          severity: sig.severity,
          ownerId: await getSiteOwner(defaultSiteId, 'logistics_coordinator'),
          title: sig.title,
          summary: `${sig.value_text} at ${sig.location ?? 'corridor'} (Source: ${sig.source_name})`,
          consequence: 'Linehaul transit times on corridor may slip by 18–24 hours.',
          calculationDetail: `external_weather_severity = ${sig.severity}`,
          recommendedAction: 'Expedite critical freight or pre-position safety buffer.',
          riskScore: 74,
          shortageQty: 0,
          projectedSupply: null,
          projectedDemand: null,
          firstImpactAt: sig.observed_at,
          evidence: { signalId: sig.id, location: sig.location, source: sig.source_name },
        });
      }
    }
  }

  let created = 0;
  let updated = 0;

  await db.transaction(async (tx) => {
    const now = asOfIso;
    for (const c of candidates) {
      const existingActive = await tx.queryOne<{ id: string; severity: string; revision: number }>(
        `SELECT id, severity, revision FROM exceptions
         WHERE org_id = ? AND dedupe_key = ? AND status IN ('Open', 'Acknowledged', 'Investigating', 'Action Pending')`,
        [orgId, c.dedupeKey]
      );

      if (existingActive) {
        await tx.execute(
          `UPDATE exceptions
           SET severity = ?, title = ?, summary = ?, consequence = ?, calculation_detail = ?,
               risk_score = ?, shortage_qty = ?, projected_supply = ?, projected_demand = ?,
               last_seen = ?, evidence_json = ?, updated_at = ?
           WHERE id = ?`,
          [
            c.severity,
            c.title,
            c.summary,
            c.consequence,
            c.calculationDetail,
            c.riskScore,
            c.shortageQty,
            c.projectedSupply,
            c.projectedDemand,
            now,
            JSON.stringify(c.evidence),
            now,
            existingActive.id,
          ]
        );
        updated++;
      } else {
        const previousResolved = await tx.queryOne<{ id: string }>(
          `SELECT id FROM exceptions
           WHERE org_id = ? AND dedupe_key = ? AND status IN ('Resolved', 'Closed')
           ORDER BY created_at DESC LIMIT 1`,
          [orgId, c.dedupeKey]
        );

        const id = crypto.randomUUID();
        await tx.execute(
          `INSERT INTO exceptions (
            id, org_id, site_id, exception_type, subject_type, subject_id, product_id, dedupe_key,
            severity, status, owner_id, title, summary, consequence, calculation_detail, recommended_action, risk_score,
            shortage_qty, projected_supply, projected_demand, detection_method, model_version, revision,
            first_seen, last_seen, first_impact_at, parent_exception_id, evidence_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'RULE_ENGINE_V01', 'rules-v1.0', 1, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            orgId,
            c.siteId,
            c.exceptionType,
            c.subjectType,
            c.subjectId,
            c.productId,
            c.dedupeKey,
            c.severity,
            c.ownerId,
            c.title,
            c.summary,
            c.consequence,
            c.calculationDetail,
            c.recommendedAction ?? null,
            c.riskScore,
            c.shortageQty,
            c.projectedSupply,
            c.projectedDemand,
            now,
            now,
            c.firstImpactAt,
            previousResolved?.id ?? null,
            JSON.stringify(c.evidence),
            now,
            now,
          ]
        );

        await tx.execute(
          `INSERT INTO exception_events (id, org_id, exception_id, event_type, actor_id, to_status, note, created_at)
           VALUES (?, ?, ?, 'DETECTED', ?, 'Open', ?, ?)`,
          [
            crypto.randomUUID(),
            orgId,
            id,
            actorId,
            previousResolved ? `Recurrence linked to ${previousResolved.id}` : c.calculationDetail,
            now,
          ]
        );

        if (c.severity === 'Critical') {
          await notifySiteRoleUsers(tx, {
            orgId,
            siteId: c.siteId,
            roles: ['buyer', 'operations_approver', 'super_admin'],
            notificationType: 'CRITICAL_EXCEPTION',
            title: `Critical risk: ${c.title}`,
            body: c.summary,
            linkPath: `/exceptions/${id}`,
            dedupeKey: `crit:${id}:${c.severity}`,
          });
        }
        created++;
      }
    }
  });

  return { scanned: candidates.length, created, updated };
}

export async function listExceptions(
  db: DbClient,
  ctx: UserSessionContext,
  query: {
    siteId?: string;
    status?: string;
    severity?: string;
    type?: string;
    ownerId?: string;
    search?: string;
    limit?: number;
  }
) {
  const siteIds = await resolveScopedSiteIds(db, ctx, query.siteId, 'exception');
  const placeholders = sqlInPlaceholders(siteIds);
  const limit = Math.min(Math.max(Number(query.limit ?? 50), 1), 100);
  const params: (string | number)[] = [ctx.orgId, ...siteIds];
  let where = `WHERE e.org_id = ? AND e.site_id IN (${placeholders})`;

  if (query.status === 'active') {
    where += ` AND e.status IN ('Open', 'Acknowledged', 'Investigating', 'Action Pending')`;
  } else if (query.status && query.status !== 'all') {
    where += ` AND e.status = ?`;
    params.push(query.status);
  }
  if (query.severity && query.severity !== 'all') {
    const severities = query.severity.split(',').map((s) => s.trim());
    where += ` AND e.severity IN (${sqlInPlaceholders(severities)})`;
    params.push(...severities);
  }
  if (query.type && query.type !== 'all') {
    where += ` AND e.exception_type = ?`;
    params.push(query.type);
  }
  if (query.ownerId === 'me') {
    where += ` AND e.owner_id = ?`;
    params.push(ctx.userId);
  } else if (query.ownerId === 'unassigned') {
    where += ` AND e.owner_id IS NULL`;
  }
  if (query.search?.trim()) {
    const q = `%${query.search.trim().toLowerCase()}%`;
    where += ` AND (LOWER(e.title) LIKE ? OR LOWER(e.summary) LIKE ? OR LOWER(COALESCE(p.sku, '')) LIKE ?)`;
    params.push(q, q, q);
  }

  params.push(limit);

  const rows = await db.queryAll<Record<string, unknown>>(
    `SELECT e.*, s.code AS site_code, s.name AS site_name, p.sku, p.name AS product_name,
            u.display_name AS owner_name
     FROM exceptions e
     JOIN sites s ON s.id = e.site_id
     LEFT JOIN products p ON p.id = e.product_id
     LEFT JOIN users u ON u.id = e.owner_id
     ${where}
     ORDER BY
       CASE e.severity WHEN 'Critical' THEN 1 WHEN 'High' THEN 2 WHEN 'Medium' THEN 3 ELSE 4 END ASC,
       e.risk_score DESC,
       e.first_seen ASC
     LIMIT ?`,
    params
  );

  return {
    items: rows.map((r) => ({
      ...r,
      evidence: JSON.parse(r.evidence_json as string),
    })),
    scopeSites: siteIds,
  };
}

export async function getExceptionDetail(
  db: DbClient,
  ctx: UserSessionContext,
  exceptionId: string
) {
  const exc = await db.queryOne<Record<string, unknown>>(
    `SELECT e.*, s.code AS site_code, s.name AS site_name, p.sku, p.name AS product_name, p.base_uom,
            u.display_name AS owner_name
     FROM exceptions e
     JOIN sites s ON s.id = e.site_id
     LEFT JOIN products p ON p.id = e.product_id
     LEFT JOIN users u ON u.id = e.owner_id
     WHERE e.id = ?`,
    [exceptionId]
  );

  if (!exc) throw new AppError(404, 'NOT_FOUND', 'Exception not found.');
  await assertRecordSiteAccess(db, ctx, exc.org_id as string, exc.site_id as string, 'exception', exceptionId);

  const timeline = await db.queryAll<Record<string, unknown>>(
    `SELECT ee.*, u.display_name AS actor_name
     FROM exception_events ee
     LEFT JOIN users u ON u.id = ee.actor_id
     WHERE ee.exception_id = ?
     ORDER BY ee.created_at ASC`,
    [exceptionId]
  );

  const decisions = await db.queryAll<Record<string, unknown>>(
    `SELECT d.*, uc.display_name AS created_by_name, us.display_name AS submitted_by_name,
            ue.display_name AS confirmed_by_name
     FROM decisions d
     LEFT JOIN users uc ON uc.id = d.created_by
     LEFT JOIN users us ON us.id = d.submitted_by
     LEFT JOIN users ue ON ue.id = d.execution_confirmed_by
     WHERE d.exception_id = ?
     ORDER BY d.created_at DESC`,
    [exceptionId]
  );

  const enrichedDecisions = await Promise.all(
    decisions.map(async (d) => {
      const reviews = await db.queryAll<Record<string, unknown>>(
        `SELECT dr.*, u.display_name AS reviewer_name
         FROM decision_reviews dr
         LEFT JOIN users u ON u.id = dr.reviewer_id
         WHERE dr.decision_id = ?
         ORDER BY dr.reviewed_at DESC`,
        [d.id as string]
      );
      const executions = await db.queryAll<Record<string, unknown>>(
        `SELECT ex.*, u.display_name AS executor_name
         FROM executions ex
         LEFT JOIN users u ON u.id = ex.executor_id
         WHERE ex.decision_id = ?
         ORDER BY ex.created_at DESC`,
        [d.id as string]
      );
      return {
        ...d,
        optionPayload: JSON.parse(d.option_payload_json as string),
        evidenceSnapshot: JSON.parse(d.evidence_snapshot_json as string),
        reviews,
        executions,
      };
    })
  );

  return {
    exception: {
      ...exc,
      evidence: JSON.parse(exc.evidence_json as string),
    },
    timeline,
    decisions: enrichedDecisions,
  };
}

export async function transitionException(
  db: DbClient,
  ctx: UserSessionContext,
  exceptionId: string,
  input: {
    action: 'acknowledge' | 'investigate' | 'resolve' | 'close' | 'dismiss' | 'assign';
    expectedRevision: number;
    assigneeId?: string;
    note?: string;
    resolutionEvidence?: string;
  }
) {
  await db.transaction(async (tx) => {
    const exc = await tx.queryOne<{
      id: string;
      org_id: string;
      site_id: string;
      status: string;
      revision: number;
      owner_id: string | null;
    }>('SELECT * FROM exceptions WHERE id = ?', [exceptionId]);

    if (!exc) throw new AppError(404, 'NOT_FOUND', 'Exception not found.');
    await assertRecordSiteAccess(tx, ctx, exc.org_id, exc.site_id, 'exception', exceptionId);

    if (exc.revision !== input.expectedRevision) {
      throw new AppError(
        409,
        'STALE_REVISION',
        `Exception was updated (expected revision ${input.expectedRevision}, current ${exc.revision}). Reload and review.`
      );
    }

    const now = new Date().toISOString();
    let nextStatus = exc.status;
    let nextOwner = exc.owner_id;

    if (input.action === 'acknowledge') {
      if (exc.status !== 'Open') {
        throw new AppError(409, 'INVALID_TRANSITION', `Cannot acknowledge exception in status ${exc.status}.`);
      }
      nextStatus = 'Acknowledged';
      nextOwner = exc.owner_id ?? ctx.userId;
    } else if (input.action === 'investigate') {
      if (!['Open', 'Acknowledged'].includes(exc.status)) {
        throw new AppError(409, 'INVALID_TRANSITION', `Cannot start investigation from status ${exc.status}.`);
      }
      nextStatus = 'Investigating';
      nextOwner = exc.owner_id ?? ctx.userId;
    } else if (input.action === 'assign') {
      if (!input.assigneeId) {
        throw new AppError(422, 'VALIDATION_ERROR', 'assigneeId is required.');
      }
      nextOwner = input.assigneeId;
    } else if (input.action === 'resolve') {
      if (!input.resolutionEvidence?.trim() && !input.note?.trim()) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Resolution evidence is required to resolve an exception.');
      }
      nextStatus = 'Resolved';
      await tx.execute('UPDATE exceptions SET resolved_at = ?, resolution_evidence = ? WHERE id = ?', [
        now,
        input.resolutionEvidence?.trim() || input.note?.trim() || '',
        exceptionId,
      ]);
    } else if (input.action === 'close') {
      if (!['Resolved', 'Action Pending', 'Investigating'].includes(exc.status)) {
        throw new AppError(409, 'INVALID_TRANSITION', `Cannot close exception from status ${exc.status}.`);
      }
      if (!input.resolutionEvidence?.trim() && !input.note?.trim()) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Closure evidence or confirmation note is required.');
      }
      nextStatus = 'Closed';
      await tx.execute(
        `UPDATE exceptions
         SET resolved_at = COALESCE(resolved_at, ?), closed_at = ?,
             resolution_evidence = COALESCE(?, resolution_evidence)
         WHERE id = ?`,
        [now, now, input.resolutionEvidence?.trim() || input.note?.trim() || null, exceptionId]
      );
    } else if (input.action === 'dismiss') {
      if (!input.note?.trim()) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Dismissal reason is required.');
      }
      nextStatus = 'Dismissed';
      await tx.execute('UPDATE exceptions SET closed_at = ?, resolution_evidence = ? WHERE id = ?', [
        now,
        `Dismissed: ${input.note.trim()}`,
        exceptionId,
      ]);
    }

    await tx.execute('UPDATE exceptions SET status = ?, owner_id = ?, revision = revision + 1, updated_at = ? WHERE id = ?', [
      nextStatus,
      nextOwner,
      now,
      exceptionId,
    ]);

    await tx.execute(
      `INSERT INTO exception_events (id, org_id, exception_id, event_type, actor_id, from_status, to_status, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        exc.org_id,
        exceptionId,
        `TRANSITION:${input.action.toUpperCase()}`,
        ctx.userId,
        exc.status,
        nextStatus,
        input.resolutionEvidence ?? input.note ?? null,
        now,
      ]
    );

    await recordAuditEvent(tx, {
      orgId: exc.org_id,
      siteId: exc.site_id,
      actorId: ctx.userId,
      action: `EXCEPTION_${input.action.toUpperCase()}`,
      entityType: 'exception',
      entityId: exceptionId,
      outcome: 'SUCCESS',
      details: { fromStatus: exc.status, toStatus: nextStatus },
    });
  });

  return getExceptionDetail(db, ctx, exceptionId);
}
