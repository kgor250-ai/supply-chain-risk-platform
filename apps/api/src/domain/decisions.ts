import crypto from 'node:crypto';
import type { DbClient } from '../db/client.js';
import { assertRecordSiteAccess, resolveScopedSiteIds, sqlInPlaceholders } from '../auth/rbac.js';
import { recordAuditEvent } from './audit.js';
import { applyStockEvent } from './inventory.js';
import { notifySiteRoleUsers, createNotification } from './notifications.js';
import { AppError, type UserSessionContext } from './types.js';

export interface CandidateOption {
  optionKey: string;
  optionType: 'TRANSFER_STOCK' | 'EXPEDITE_INBOUND' | 'ALTERNATE_SUPPLIER' | 'REPLENISH' | 'LOGISTICS_RECOVERY';
  title: string;
  feasible: boolean;
  ineligibleReason: string | null;
  expectedArrival: string;
  arrivalDays: number;
  qtyCovered: number;
  remainingShortage: number;
  knownCostInr: number;
  assumptions: string;
  constraintsChecked: string[];
  payload: Record<string, unknown>;
}

function addDaysIso(baseIso: string, days: number): string {
  const d = new Date(baseIso);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export async function generateCandidateOptions(
  db: DbClient,
  ctx: UserSessionContext,
  exceptionId: string,
  asOfIso: string
): Promise<{ exceptionId: string; options: CandidateOption[]; scenarioNote: string }> {
  const exc = await db.queryOne<{
    id: string;
    org_id: string;
    site_id: string;
    exception_type: string;
    product_id: string | null;
    shortage_qty: number;
    evidence_json: string;
  }>('SELECT * FROM exceptions WHERE id = ?', [exceptionId]);

  if (!exc) throw new AppError(404, 'NOT_FOUND', 'Exception not found.');
  await assertRecordSiteAccess(db, ctx, exc.org_id, exc.site_id, 'exception', exceptionId);

  const evidence = JSON.parse(exc.evidence_json) as Record<string, unknown>;
  const targetQty = Math.max(Number(exc.shortage_qty || 0), 10);
  const options: CandidateOption[] = [];

  if (exc.product_id) {
    // 1. Inter-site Stock Transfer
    const siblingBalances = await db.queryAll<{
      site_id: string;
      site_code: string;
      site_name: string;
      usable_qty: number;
      reserved_qty: number;
      protected_min_qty: number;
    }>(
      `SELECT sb.*, s.code AS site_code, s.name AS site_name
       FROM stock_balances sb
       JOIN sites s ON s.id = sb.site_id
       WHERE sb.org_id = ? AND sb.product_id = ? AND sb.site_id != ? AND s.active = 1`,
      [exc.org_id, exc.product_id, exc.site_id]
    );

    for (const sib of siblingBalances) {
      const hasSourceGrant = ctx.grantedSiteIds.includes(sib.site_id);
      const available = sib.usable_qty - sib.reserved_qty;
      const transferable = Math.max(0, available - sib.protected_min_qty);

      if (!hasSourceGrant) {
        options.push({
          optionKey: `transfer:${sib.site_id}`,
          optionType: 'TRANSFER_STOCK',
          title: `Transfer stock from ${sib.site_code} (${sib.site_name})`,
          feasible: false,
          ineligibleReason: `User lacks cross-site grant on source site ${sib.site_code}.`,
          expectedArrival: addDaysIso(asOfIso, 1),
          arrivalDays: 1,
          qtyCovered: 0,
          remainingShortage: targetQty,
          knownCostInr: 0,
          assumptions: 'Requires site grant on both source and destination sites.',
          constraintsChecked: [`Site grant check for ${sib.site_code}`],
          payload: { sourceSiteId: sib.site_id, sourceSiteCode: sib.site_code },
        });
      } else if (transferable <= 0) {
        options.push({
          optionKey: `transfer:${sib.site_id}`,
          optionType: 'TRANSFER_STOCK',
          title: `Transfer stock from ${sib.site_code} (${sib.site_name})`,
          feasible: false,
          ineligibleReason: `Source-site stock protection: ${sib.site_code} available (${available}) does not exceed protected minimum (${sib.protected_min_qty}).`,
          expectedArrival: addDaysIso(asOfIso, 1),
          arrivalDays: 1,
          qtyCovered: 0,
          remainingShortage: targetQty,
          knownCostInr: 0,
          assumptions: 'Protected minimum cannot be breached.',
          constraintsChecked: [`Protected minimum ${sib.protected_min_qty} units at ${sib.site_code}`],
          payload: { sourceSiteId: sib.site_id, sourceSiteCode: sib.site_code },
        });
      } else {
        const covered = Math.min(targetQty, transferable);
        const residual = Math.max(0, targetQty - covered);
        const transferCost = covered * 925;
        options.push({
          optionKey: `transfer:${sib.site_id}`,
          optionType: 'TRANSFER_STOCK',
          title: `Inter-site transfer of ${covered} units from ${sib.site_code}`,
          feasible: true,
          ineligibleReason: null,
          expectedArrival: addDaysIso(asOfIso, 1),
          arrivalDays: 1,
          qtyCovered: covered,
          remainingShortage: residual,
          knownCostInr: transferCost,
          assumptions: `Same-day/next-day dedicated shuttle from ${sib.site_code}; preserves ${sib.protected_min_qty}-unit source safety buffer (post-transfer available: ${available - covered}).`,
          constraintsChecked: [
            `Cross-site grant verified (${sib.site_code} -> destination)`,
            `Source protection respected (${available} available - ${covered} = ${available - covered} >= ${sib.protected_min_qty} min)`,
          ],
          payload: {
            sourceSiteId: sib.site_id,
            sourceSiteCode: sib.site_code,
            transferQty: covered,
            sourceAvailableBefore: available,
            sourceProtectedMin: sib.protected_min_qty,
          },
        });
      }
    }

    // 2. Expedite existing open PO
    const openLines = await db.queryAll<{
      po_id: string;
      po_number: string;
      po_line_id: string;
      due_date: string;
      unit_cost: number;
      open_qty: number;
      supplier_name: string;
    }>(
      `SELECT po.id AS po_id, po.po_number, pol.id AS po_line_id, pol.due_date, pol.unit_cost,
              (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) AS open_qty,
              sup.name AS supplier_name
       FROM purchase_order_lines pol
       JOIN purchase_orders po ON po.id = pol.po_id
       JOIN suppliers sup ON sup.id = po.supplier_id
       WHERE po.org_id = ? AND po.site_id = ? AND pol.product_id = ?
         AND po.status IN ('Issued', 'Acknowledged', 'Partially Received')
         AND (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) > 0
       ORDER BY pol.due_date ASC`,
      [exc.org_id, exc.site_id, exc.product_id]
    );

    for (const line of openLines) {
      const covered = Math.min(targetQty, line.open_qty);
      const residual = Math.max(0, targetQty - covered);
      const expediteFee = Math.round(covered * line.unit_cost * 0.2 + 12000);
      options.push({
        optionKey: `expedite:${line.po_id}`,
        optionType: 'EXPEDITE_INBOUND',
        title: `Expedite ${line.po_number} (${line.supplier_name}) via air freight`,
        feasible: true,
        ineligibleReason: null,
        expectedArrival: addDaysIso(asOfIso, 3),
        arrivalDays: 3,
        qtyCovered: covered,
        remainingShortage: residual,
        knownCostInr: expediteFee,
        assumptions: `Expedited carrier slot moves ${line.po_number} arrival to +3 days; arrives after immediate 48h committed demand window.`,
        constraintsChecked: [`Open PO ${line.po_number} has ${line.open_qty} open units`],
        payload: { poId: line.po_id, poNumber: line.po_number, poLineId: line.po_line_id, expediteQty: covered },
      });
    }

    // 3. Alternate Supplier options (Qualified + Ineligible)
    const supplierItems = await db.queryAll<{
      id: string;
      supplier_id: string;
      supplier_code: string;
      supplier_name: string;
      qualification_status: string;
      unit_price: number;
      moq: number;
      pack_size: number;
      lead_days: number;
      capacity_units: number;
      valid_until: string;
      approved_flag: number;
    }>(
      `SELECT si.*, sup.supplier_code, sup.name AS supplier_name, sup.qualification_status
       FROM supplier_items si
       JOIN suppliers sup ON sup.id = si.supplier_id
       WHERE si.org_id = ? AND si.product_id = ? AND sup.active = 1
       ORDER BY si.lead_days ASC, si.unit_price ASC`,
      [exc.org_id, exc.product_id]
    );

    for (const si of supplierItems) {
      const rawNeed = Math.max(targetQty, si.moq);
      const roundedQty = Math.ceil(rawNeed / Math.max(si.pack_size, 1)) * Math.max(si.pack_size, 1);

      if (si.qualification_status !== 'QUALIFIED' || !si.approved_flag) {
        options.push({
          optionKey: `altsup:${si.supplier_id}`,
          optionType: 'ALTERNATE_SUPPLIER',
          title: `Spot order from ${si.supplier_name} (${si.supplier_code})`,
          feasible: false,
          ineligibleReason: `Supplier qualification is ${si.qualification_status} (approved_flag=${si.approved_flag}); not qualified for production supply.`,
          expectedArrival: addDaysIso(asOfIso, si.lead_days),
          arrivalDays: si.lead_days,
          qtyCovered: 0,
          remainingShortage: targetQty,
          knownCostInr: roundedQty * si.unit_price,
          assumptions: 'Blocked until supplier passes quality audit.',
          constraintsChecked: [`Qualification status: ${si.qualification_status}`],
          payload: { supplierId: si.supplier_id, supplierCode: si.supplier_code },
        });
      } else if (roundedQty > si.capacity_units) {
        options.push({
          optionKey: `altsup:${si.supplier_id}`,
          optionType: 'ALTERNATE_SUPPLIER',
          title: `Alternate order from ${si.supplier_name} (${si.supplier_code})`,
          feasible: false,
          ineligibleReason: `Required MOQ/pack-rounded order (${roundedQty}) exceeds weekly capacity (${si.capacity_units}).`,
          expectedArrival: addDaysIso(asOfIso, si.lead_days),
          arrivalDays: si.lead_days,
          qtyCovered: 0,
          remainingShortage: targetQty,
          knownCostInr: roundedQty * si.unit_price,
          assumptions: 'Capacity constrained.',
          constraintsChecked: [`Capacity ${si.capacity_units} < ${roundedQty}`],
          payload: { supplierId: si.supplier_id, supplierCode: si.supplier_code },
        });
      } else {
        const covered = Math.min(targetQty, roundedQty);
        const residual = Math.max(0, targetQty - covered);
        options.push({
          optionKey: `altsup:${si.supplier_id}`,
          optionType: 'ALTERNATE_SUPPLIER',
          title: `Replenish ${roundedQty} units via ${si.supplier_name} (${si.supplier_code})`,
          feasible: true,
          ineligibleReason: null,
          expectedArrival: addDaysIso(asOfIso, si.lead_days),
          arrivalDays: si.lead_days,
          qtyCovered: covered,
          remainingShortage: residual,
          knownCostInr: roundedQty * si.unit_price,
          assumptions: `MOQ ${si.moq}, pack size ${si.pack_size}, capacity ${si.capacity_units}/wk, quote valid until ${si.valid_until}.`,
          constraintsChecked: [
            `Supplier ${si.supplier_code} QUALIFIED`,
            `Order ${roundedQty} >= MOQ ${si.moq} and <= capacity ${si.capacity_units}`,
          ],
          payload: {
            supplierId: si.supplier_id,
            supplierCode: si.supplier_code,
            orderQty: roundedQty,
            unitPrice: si.unit_price,
            moq: si.moq,
            packSize: si.pack_size,
          },
        });
      }
    }
  }

  // 4. Logistics recovery for shipment dwell or late order
  if (exc.exception_type === 'SHIPMENT_DWELL' || exc.exception_type === 'LATE_ORDER') {
    const trackingRef = (evidence.trackingRef ?? evidence.shipmentRef ?? 'SHP-RECOVERY') as string;
    options.push({
      optionKey: `logistics:${exc.id}`,
      optionType: 'LOGISTICS_RECOVERY',
      title: `Carrier escalation & dedicated linehaul recovery (${trackingRef})`,
      feasible: true,
      ineligibleReason: null,
      expectedArrival: addDaysIso(asOfIso, 2),
      arrivalDays: 2,
      qtyCovered: targetQty,
      remainingShortage: 0,
      knownCostInr: 14500,
      assumptions: 'Switches stuck consignment to dedicated express linehaul with 4-hour GPS telemetry.',
      constraintsChecked: ['Approved regional carrier SLA available'],
      payload: { trackingRef, exceptionId: exc.id },
    });
  }

  // Rank feasible options by service protection (lowest remainingShortage), earliest arrival, lowest cost
  options.sort((a, b) => {
    if (a.feasible !== b.feasible) return a.feasible ? -1 : 1;
    if (a.remainingShortage !== b.remainingShortage) return a.remainingShortage - b.remainingShortage;
    if (a.arrivalDays !== b.arrivalDays) return a.arrivalDays - b.arrivalDays;
    return a.knownCostInr - b.knownCostInr;
  });

  return {
    exceptionId: exc.id,
    options,
    scenarioNote:
      'Ranked by service protection (lowest residual shortage), earliest expected arrival, then incremental INR cost.',
  };
}

export async function createDecisionDraft(
  db: DbClient,
  ctx: UserSessionContext,
  exceptionId: string,
  input: {
    optionType: CandidateOption['optionType'];
    optionTitle: string;
    expectedArrival: string;
    qtyCovered: number;
    remainingShortage: number;
    knownCostInr: number;
    assumptions: string;
    rationale: string;
    optionPayload?: Record<string, unknown>;
  }
) {
  const exc = await db.queryOne<{ id: string; org_id: string; site_id: string; evidence_json: string }>(
    'SELECT * FROM exceptions WHERE id = ?',
    [exceptionId]
  );
  if (!exc) throw new AppError(404, 'NOT_FOUND', 'Exception not found.');
  await assertRecordSiteAccess(db, ctx, exc.org_id, exc.site_id, 'exception', exceptionId);

  if (!input.rationale?.trim()) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Rationale is required for a corrective proposal.');
  }

  const decisionId = await db.transaction(async (tx) => {
    const id = crypto.randomUUID();
    const snapshotId = `SNAP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const now = new Date().toISOString();

    await tx.execute(
      `INSERT INTO decisions (
        id, org_id, site_id, exception_id, revision, option_type, option_title, option_payload_json,
        expected_arrival, qty_covered, remaining_shortage, known_cost_inr, assumptions,
        evidence_snapshot_id, evidence_snapshot_json, rationale, status, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?)`,
      [
        id,
        exc.org_id,
        exc.site_id,
        exceptionId,
        input.optionType,
        input.optionTitle,
        JSON.stringify(input.optionPayload ?? {}),
        input.expectedArrival,
        input.qtyCovered,
        input.remainingShortage,
        input.knownCostInr,
        input.assumptions,
        snapshotId,
        exc.evidence_json,
        input.rationale.trim(),
        ctx.userId,
        now,
        now,
      ]
    );

    await tx.execute(
      `INSERT INTO exception_events (id, org_id, exception_id, event_type, actor_id, note, created_at)
       VALUES (?, ?, ?, 'DECISION_DRAFTED', ?, ?, ?)`,
      [crypto.randomUUID(), exc.org_id, exceptionId, ctx.userId, input.optionTitle, now]
    );

    await recordAuditEvent(tx, {
      orgId: exc.org_id,
      siteId: exc.site_id,
      actorId: ctx.userId,
      action: 'DECISION_DRAFT_CREATED',
      entityType: 'decision',
      entityId: id,
      outcome: 'SUCCESS',
      details: { exceptionId, optionType: input.optionType, costInr: input.knownCostInr },
    });

    return id;
  });

  return getDecisionDetail(db, ctx, decisionId);
}

export async function listDecisions(
  db: DbClient,
  ctx: UserSessionContext,
  query: { siteId?: string; status?: string }
) {
  const siteIds = await resolveScopedSiteIds(db, ctx, query.siteId, 'decision');
  const placeholders = sqlInPlaceholders(siteIds);
  const params: (string | number)[] = [ctx.orgId, ...siteIds];
  let where = `WHERE d.org_id = ? AND d.site_id IN (${placeholders})`;

  if (query.status && query.status !== 'all') {
    where += ` AND d.status = ?`;
    params.push(query.status);
  }

  const rows = await db.queryAll<Record<string, unknown>>(
    `SELECT d.*, e.title AS exception_title, e.severity AS exception_severity, e.shortage_qty,
            e.exception_type, e.status AS exception_status, s.code AS site_code,
            uc.display_name AS created_by_name, us.display_name AS submitted_by_name,
            ue.display_name AS confirmed_by_name
     FROM decisions d
     JOIN exceptions e ON e.id = d.exception_id
     JOIN sites s ON s.id = d.site_id
     LEFT JOIN users uc ON uc.id = d.created_by
     LEFT JOIN users us ON us.id = d.submitted_by
     LEFT JOIN users ue ON ue.id = d.execution_confirmed_by
     ${where}
     ORDER BY d.updated_at DESC`,
    params
  );

  const items = await Promise.all(
    rows.map(async (r) => {
      const reviews = await db.queryAll<Record<string, unknown>>(
        `SELECT dr.*, u.display_name AS reviewer_name
         FROM decision_reviews dr LEFT JOIN users u ON u.id = dr.reviewer_id
         WHERE dr.decision_id = ? ORDER BY dr.reviewed_at DESC`,
        [r.id as string]
      );
      return {
        ...r,
        optionPayload: JSON.parse(r.option_payload_json as string),
        evidenceSnapshot: JSON.parse(r.evidence_snapshot_json as string),
        reviews,
      };
    })
  );

  return {
    items,
    scopeSites: siteIds,
  };
}

export async function getDecisionDetail(
  db: DbClient,
  ctx: UserSessionContext,
  decisionId: string
) {
  const row = await db.queryOne<Record<string, unknown>>(
    `SELECT d.*, e.title AS exception_title, e.severity AS exception_severity, e.status AS exception_status,
            e.product_id, s.code AS site_code,
            uc.display_name AS created_by_name, us.display_name AS submitted_by_name
     FROM decisions d
     JOIN exceptions e ON e.id = d.exception_id
     JOIN sites s ON s.id = d.site_id
     LEFT JOIN users uc ON uc.id = d.created_by
     LEFT JOIN users us ON us.id = d.submitted_by
     WHERE d.id = ?`,
    [decisionId]
  );

  if (!row) throw new AppError(404, 'NOT_FOUND', 'Decision not found.');
  await assertRecordSiteAccess(db, ctx, row.org_id as string, row.site_id as string, 'decision', decisionId);

  const reviews = await db.queryAll<Record<string, unknown>>(
    `SELECT dr.*, u.display_name AS reviewer_name
     FROM decision_reviews dr LEFT JOIN users u ON u.id = dr.reviewer_id
     WHERE dr.decision_id = ? ORDER BY dr.reviewed_at DESC`,
    [decisionId]
  );
  const executions = await db.queryAll<Record<string, unknown>>(
    `SELECT ex.*, u.display_name AS executor_name
     FROM executions ex LEFT JOIN users u ON u.id = ex.executor_id
     WHERE ex.decision_id = ? ORDER BY ex.created_at DESC`,
    [decisionId]
  );

  return {
    decision: {
      ...row,
      optionPayload: JSON.parse(row.option_payload_json as string),
      evidenceSnapshot: JSON.parse(row.evidence_snapshot_json as string),
      reviews,
      executions,
    },
  };
}

export async function transitionDecision(
  db: DbClient,
  ctx: UserSessionContext,
  decisionId: string,
  input: {
    action: 'submit' | 'approve' | 'reject' | 'execute' | 'confirm' | 'revise';
    expectedRevision: number;
    reason?: string;
    executionRef?: string;
    rationale?: string;
  }
) {
  await db.transaction(async (tx) => {
    const dec = await tx.queryOne<{
      id: string;
      org_id: string;
      site_id: string;
      exception_id: string;
      revision: number;
      option_type: string;
      option_title: string;
      option_payload_json: string;
      qty_covered: number;
      known_cost_inr: number;
      status: string;
      created_by: string;
      submitted_by: string | null;
    }>('SELECT * FROM decisions WHERE id = ?', [decisionId]);

    if (!dec) throw new AppError(404, 'NOT_FOUND', 'Decision not found.');
    await assertRecordSiteAccess(tx, ctx, dec.org_id, dec.site_id, 'decision', decisionId);

    if (dec.revision !== input.expectedRevision) {
      throw new AppError(
        409,
        'STALE_REVISION',
        `Decision revision changed (expected ${input.expectedRevision}, current ${dec.revision}). Reload and review.`
      );
    }

    const now = new Date().toISOString();
    const payload = JSON.parse(dec.option_payload_json) as Record<string, unknown>;

    if (input.action === 'submit') {
      if (!ctx.capabilities.includes('decisions:propose')) {
        throw new AppError(403, 'FORBIDDEN_ACTION', 'User cannot submit decisions.');
      }
      if (dec.status !== 'Draft') {
        throw new AppError(409, 'INVALID_TRANSITION', `Cannot submit decision from status ${dec.status}.`);
      }
      await tx.execute(
        `UPDATE decisions SET status = 'Submitted', submitted_by = ?, submitted_at = ?, updated_at = ? WHERE id = ?`,
        [ctx.userId, now, now, decisionId]
      );

      await tx.execute(`UPDATE exceptions SET status = 'Action Pending', revision = revision + 1, updated_at = ? WHERE id = ?`, [
        now,
        dec.exception_id,
      ]);

      await tx.execute(
        `INSERT INTO exception_events (id, org_id, exception_id, event_type, actor_id, to_status, note, created_at)
         VALUES (?, ?, ?, 'DECISION_SUBMITTED', ?, 'Action Pending', ?, ?)`,
        [
          crypto.randomUUID(),
          dec.org_id,
          dec.exception_id,
          ctx.userId,
          `Submitted revision ${dec.revision}: ${dec.option_title}`,
          now,
        ]
      );

      await notifySiteRoleUsers(tx, {
        orgId: dec.org_id,
        siteId: dec.site_id,
        roles: ['operations_approver', 'super_admin'],
        notificationType: 'DECISION_SUBMITTED',
        title: `Approval needed: ${dec.option_title}`,
        body: `Submitted by ${ctx.displayName} (est. cost INR ${dec.known_cost_inr.toLocaleString('en-IN')})`,
        linkPath: `/approvals`,
        dedupeKey: `dec_sub:${decisionId}:r${dec.revision}`,
      });

      await recordAuditEvent(tx, {
        orgId: dec.org_id,
        siteId: dec.site_id,
        actorId: ctx.userId,
        action: 'DECISION_SUBMITTED',
        entityType: 'decision',
        entityId: decisionId,
        outcome: 'SUCCESS',
        details: { revision: dec.revision },
      });
    } else if (input.action === 'approve' || input.action === 'reject') {
      if (!ctx.canApprove && !ctx.capabilities.includes('decisions:approve')) {
        await recordAuditEvent(tx, {
          orgId: dec.org_id,
          siteId: dec.site_id,
          actorId: ctx.userId,
          action: 'APPROVAL_ROLE_DENIED',
          entityType: 'decision',
          entityId: decisionId,
          outcome: 'DENIED',
          details: { role: ctx.role },
        });
        throw new AppError(403, 'APPROVAL_FORBIDDEN', 'Only an authorized Operations Approver can review decisions.');
      }
      if (dec.status !== 'Submitted') {
        throw new AppError(409, 'INVALID_TRANSITION', `Cannot review decision in status ${dec.status}.`);
      }
      // Enforce separation of duties: no self-approval
      if (dec.created_by === ctx.userId || dec.submitted_by === ctx.userId) {
        await recordAuditEvent(tx, {
          orgId: dec.org_id,
          siteId: dec.site_id,
          actorId: ctx.userId,
          action: 'SELF_APPROVAL_BLOCKED',
          entityType: 'decision',
          entityId: decisionId,
          outcome: 'DENIED',
          details: { createdBy: dec.created_by, submittedBy: dec.submitted_by },
        });
        throw new AppError(
          403,
          'SELF_APPROVAL_FORBIDDEN',
          'Creators and submitters cannot approve or review their own submitted decision.'
        );
      }
      // Cross-site transfer check for reviewer
      if (dec.option_type === 'TRANSFER_STOCK' && typeof payload.sourceSiteId === 'string') {
        if (!ctx.grantedSiteIds.includes(payload.sourceSiteId)) {
          throw new AppError(
            403,
            'CROSS_SITE_APPROVAL_DENIED',
            'Reviewer must hold site grants on both source and destination sites for stock transfers.'
          );
        }
      }
      // Authority limit check for approval
      if (input.action === 'approve' && dec.known_cost_inr > ctx.approvalLimitInr) {
        await recordAuditEvent(tx, {
          orgId: dec.org_id,
          siteId: dec.site_id,
          actorId: ctx.userId,
          action: 'APPROVAL_LIMIT_EXCEEDED',
          entityType: 'decision',
          entityId: decisionId,
          outcome: 'DENIED',
          details: { costInr: dec.known_cost_inr, limitInr: ctx.approvalLimitInr },
        });
        throw new AppError(
          403,
          'APPROVAL_LIMIT_EXCEEDED',
          `Proposal cost (INR ${dec.known_cost_inr.toLocaleString('en-IN')}) exceeds your approval authority limit (INR ${ctx.approvalLimitInr.toLocaleString('en-IN')}). Escalate to Senior Approver.`
        );
      }
      if (!input.reason?.trim()) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Review rationale is required.');
      }

      const outcome = input.action === 'approve' ? 'APPROVED' : 'REJECTED';
      const nextStatus = input.action === 'approve' ? 'Approved' : 'Rejected';

      await tx.execute(
        `INSERT INTO decision_reviews (id, org_id, decision_id, decision_revision, outcome, reviewer_id, reason, reviewed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), dec.org_id, decisionId, dec.revision, outcome, ctx.userId, input.reason.trim(), now]
      );

      await tx.execute('UPDATE decisions SET status = ?, updated_at = ? WHERE id = ?', [nextStatus, now, decisionId]);

      if (input.action === 'reject') {
        await tx.execute(`UPDATE exceptions SET status = 'Investigating', revision = revision + 1, updated_at = ? WHERE id = ?`, [
          now,
          dec.exception_id,
        ]);
      }

      await tx.execute(
        `INSERT INTO exception_events (id, org_id, exception_id, event_type, actor_id, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          dec.org_id,
          dec.exception_id,
          `DECISION_${outcome}`,
          ctx.userId,
          `${outcome} rev ${dec.revision}: ${input.reason.trim()}`,
          now,
        ]
      );

      if (dec.submitted_by) {
        await createNotification(tx, {
          orgId: dec.org_id,
          siteId: dec.site_id,
          userId: dec.submitted_by,
          notificationType: 'REVIEW_COMPLETED',
          title: `Decision ${outcome.toLowerCase()}: ${dec.option_title}`,
          body: `${ctx.displayName}: ${input.reason.trim()}`,
          linkPath: `/exceptions/${dec.exception_id}`,
          dedupeKey: `rev:${decisionId}:r${dec.revision}:${outcome}`,
        });
      }

      await recordAuditEvent(tx, {
        orgId: dec.org_id,
        siteId: dec.site_id,
        actorId: ctx.userId,
        action: `DECISION_${outcome}`,
        entityType: 'decision',
        entityId: decisionId,
        outcome: 'SUCCESS',
        details: { revision: dec.revision, reason: input.reason.trim() },
      });
    } else if (input.action === 'revise') {
      if (!['Rejected', 'Draft'].includes(dec.status)) {
        throw new AppError(409, 'INVALID_TRANSITION', 'Only Rejected or Draft decisions can be revised.');
      }
      await tx.execute(
        `UPDATE decisions SET status = 'Draft', revision = revision + 1, rationale = COALESCE(?, rationale), updated_at = ? WHERE id = ?`,
        [input.rationale?.trim() || null, now, decisionId]
      );
    } else if (input.action === 'execute' || input.action === 'confirm') {
      if (!ctx.capabilities.includes('decisions:execute')) {
        throw new AppError(403, 'FORBIDDEN_ACTION', 'User is not authorized to record decision execution.');
      }
      if (!['Approved', 'Executed'].includes(dec.status)) {
        throw new AppError(409, 'INVALID_TRANSITION', `Decision must be Approved before execution (current: ${dec.status}).`);
      }

      // Revalidate material conditions before execution
      if (dec.option_type === 'TRANSFER_STOCK' && typeof payload.sourceSiteId === 'string') {
        const excRow = await tx.queryOne<{ product_id: string | null }>('SELECT product_id FROM exceptions WHERE id = ?', [
          dec.exception_id,
        ]);
        if (excRow?.product_id) {
          const srcBal = await tx.queryOne<{
            usable_qty: number;
            reserved_qty: number;
            protected_min_qty: number;
          }>('SELECT usable_qty, reserved_qty, protected_min_qty FROM stock_balances WHERE org_id = ? AND site_id = ? AND product_id = ?', [
            dec.org_id,
            payload.sourceSiteId,
            excRow.product_id,
          ]);
          const transferable = srcBal ? srcBal.usable_qty - srcBal.reserved_qty - srcBal.protected_min_qty : 0;
          if (transferable < dec.qty_covered) {
            throw new AppError(
              409,
              'MATERIAL_CONDITION_CHANGED',
              `Source site transferable stock dropped to ${transferable} (required ${dec.qty_covered}). Re-open review.`
            );
          }

          const execKey = `exec:${decisionId}:r${dec.revision}`;
          await applyStockEvent(tx, {
            orgId: dec.org_id,
            siteId: payload.sourceSiteId,
            productId: excRow.product_id,
            bucket: 'usable',
            delta: -dec.qty_covered,
            reason: `Approved inter-site transfer out (${input.executionRef || execKey})`,
            eventTime: now,
            sourceKey: `${execKey}:out`,
            actorId: ctx.userId,
          });
          await applyStockEvent(tx, {
            orgId: dec.org_id,
            siteId: dec.site_id,
            productId: excRow.product_id,
            bucket: 'inbound',
            delta: dec.qty_covered,
            reason: `Approved inter-site transfer inbound from ${payload.sourceSiteCode ?? payload.sourceSiteId}`,
            eventTime: now,
            sourceKey: `${execKey}:in`,
            actorId: ctx.userId,
          });
        }
      }

      const execRef = input.executionRef?.trim() || `LOC-CONF-${decisionId.slice(0, 6).toUpperCase()}-R${dec.revision}`;
      await tx.execute(
        `INSERT INTO executions (
          id, org_id, decision_id, decision_revision, status, mode, execution_ref, executor_id, confirmation_notes, revalidated_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'CONFIRMED', 'LOCAL_SIMULATED', ?, ?, ?, ?, ?, ?)
        ON CONFLICT DO NOTHING`,
        [
          crypto.randomUUID(),
          dec.org_id,
          decisionId,
          dec.revision,
          execRef,
          ctx.userId,
          input.reason?.trim() || 'Local execution confirmation recorded',
          now,
          now,
          now,
        ]
      );

      await tx.execute(
        `UPDATE decisions
         SET status = 'Confirmed', execution_ref = ?, execution_confirmed_by = ?, execution_confirmed_at = ?, updated_at = ?
         WHERE id = ?`,
        [execRef, ctx.userId, now, now, decisionId]
      );

      await tx.execute(
        `INSERT INTO exception_events (id, org_id, exception_id, event_type, actor_id, note, created_at)
         VALUES (?, ?, ?, 'EXECUTION_CONFIRMED', ?, ?, ?)`,
        [
          crypto.randomUUID(),
          dec.org_id,
          dec.exception_id,
          ctx.userId,
          `Execution confirmed (${execRef}): ${input.reason?.trim() || dec.option_title}`,
          now,
        ]
      );

      await recordAuditEvent(tx, {
        orgId: dec.org_id,
        siteId: dec.site_id,
        actorId: ctx.userId,
        action: 'DECISION_EXECUTION_CONFIRMED',
        entityType: 'decision',
        entityId: decisionId,
        outcome: 'SUCCESS',
        details: { executionRef: execRef, mode: 'LOCAL_SIMULATED' },
      });
    }
  });

  return getDecisionDetail(db, ctx, decisionId);
}
