import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../db/connection.js';
import { assertRecordSiteAccess, resolveScopedSiteIds, sqlInPlaceholders } from '../auth/rbac.js';
import { recordAuditEvent } from './audit.js';
import { AppError, type UserSessionContext } from './types.js';

const STATUS_ORDER: Record<string, number> = {
  Planned: 1,
  Dispatched: 2,
  'In Transit': 3,
  Delivered: 4,
  Cancelled: 5,
};

export function listShipments(
  db: DatabaseSync,
  ctx: UserSessionContext,
  query: {
    siteId?: string;
    status?: string;
    search?: string;
    limit?: number;
  }
) {
  const siteIds = resolveScopedSiteIds(db, ctx, query.siteId, 'shipment');
  const placeholders = sqlInPlaceholders(siteIds);
  const limit = Math.min(Math.max(Number(query.limit ?? 50), 1), 100);
  const params: (string | number)[] = [ctx.orgId, ...siteIds];
  let where = `WHERE sh.org_id = ? AND sh.site_id IN (${placeholders})`;

  if (query.status && query.status !== 'all') {
    where += ` AND sh.status = ?`;
    params.push(query.status);
  }
  if (query.search?.trim()) {
    const q = `%${query.search.trim().toLowerCase()}%`;
    where += ` AND (LOWER(sh.tracking_ref) LIKE ? OR LOWER(sh.carrier) LIKE ? OR LOWER(COALESCE(po.po_number, '')) LIKE ?)`;
    params.push(q, q, q);
  }
  params.push(limit);

  const items = db
    .prepare(
      `SELECT sh.*, s.code AS site_code, s.name AS site_name, po.po_number
       FROM shipments sh
       JOIN sites s ON s.id = sh.site_id
       LEFT JOIN purchase_orders po ON po.id = sh.po_id
       ${where}
       ORDER BY sh.eta ASC`
    )
    .all(...params) as Array<Record<string, unknown>>;

  return { items, scopeSites: siteIds };
}

export function getShipmentDetail(
  db: DatabaseSync,
  ctx: UserSessionContext,
  shipmentId: string
) {
  const shipment = db
    .prepare(
      `SELECT sh.*, s.code AS site_code, s.name AS site_name, po.po_number, po.status AS po_status
       FROM shipments sh
       JOIN sites s ON s.id = sh.site_id
       LEFT JOIN purchase_orders po ON po.id = sh.po_id
       WHERE sh.id = ?`
    )
    .get(shipmentId) as Record<string, unknown> | undefined;

  if (!shipment) throw new AppError(404, 'NOT_FOUND', 'Shipment not found.');
  assertRecordSiteAccess(
    db,
    ctx,
    shipment.org_id as string,
    shipment.site_id as string,
    'shipment',
    shipmentId
  );

  const lines = db
    .prepare(
      `SELECT sl.*, p.sku, p.name AS product_name, p.base_uom, pol.due_date AS po_due_date
       FROM shipment_lines sl
       JOIN products p ON p.id = sl.product_id
       LEFT JOIN purchase_order_lines pol ON pol.id = sl.po_line_id
       WHERE sl.shipment_id = ?`
    )
    .all(shipmentId) as Array<Record<string, unknown>>;

  const events = db
    .prepare(
      `SELECT * FROM shipment_events WHERE shipment_id = ? ORDER BY event_time ASC, ingested_at ASC`
    )
    .all(shipmentId) as Array<Record<string, unknown>>;

  return { shipment, lines, events };
}

export function createShipment(
  db: DatabaseSync,
  ctx: UserSessionContext,
  input: {
    siteId: string;
    poId?: string;
    carrier: string;
    trackingRef: string;
    eta: string;
    lines: Array<{ productId: string; poLineId?: string; qty: number }>;
  }
) {
  assertRecordSiteAccess(db, ctx, ctx.orgId, input.siteId, 'shipment', 'new');
  if (!input.carrier?.trim() || !input.trackingRef?.trim() || !input.eta) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Carrier, trackingRef, and eta are required.');
  }

  return withTransaction(db, () => {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO shipments (
        id, org_id, site_id, po_id, carrier, tracking_ref, eta, status, last_milestone_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Planned', ?, ?, ?)`
    ).run(
      id,
      ctx.orgId,
      input.siteId,
      input.poId ?? null,
      input.carrier.trim(),
      input.trackingRef.trim(),
      input.eta,
      now,
      now,
      now
    );

    for (const line of input.lines ?? []) {
      db.prepare(
        `INSERT INTO shipment_lines (id, org_id, shipment_id, po_line_id, product_id, qty)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(crypto.randomUUID(), ctx.orgId, id, line.poLineId ?? null, line.productId, line.qty);
    }

    db.prepare(
      `INSERT INTO shipment_events (id, org_id, shipment_id, event_type, event_time, ingested_at, source_key, location, notes)
       VALUES (?, ?, ?, 'Planned', ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      ctx.orgId,
      id,
      now,
      now,
      `shp_create:${id}`,
      'Origin Hub',
      'Shipment planned'
    );

    recordAuditEvent(db, {
      orgId: ctx.orgId,
      siteId: input.siteId,
      actorId: ctx.userId,
      action: 'SHIPMENT_CREATED',
      entityType: 'shipment',
      entityId: id,
      outcome: 'SUCCESS',
      details: { trackingRef: input.trackingRef, carrier: input.carrier },
    });

    return getShipmentDetail(db, ctx, id);
  });
}

export function addShipmentMilestone(
  db: DatabaseSync,
  ctx: UserSessionContext,
  shipmentId: string,
  input: {
    eventType: 'Planned' | 'Dispatched' | 'In Transit' | 'Delivered' | 'Cancelled' | 'Delay Notice' | 'Customs Hold';
    eventTime: string;
    sourceReference: string;
    location?: string;
    evidenceRef?: string;
    notes?: string;
    updatedEta?: string;
  }
) {
  return withTransaction(db, () => {
    const sh = db
      .prepare('SELECT * FROM shipments WHERE id = ?')
      .get(shipmentId) as
      | {
          id: string;
          org_id: string;
          site_id: string;
          status: string;
          last_milestone_at: string;
          eta: string;
        }
      | undefined;

    if (!sh) throw new AppError(404, 'NOT_FOUND', 'Shipment not found.');
    assertRecordSiteAccess(db, ctx, sh.org_id, sh.site_id, 'shipment', shipmentId);

    const dup = db
      .prepare('SELECT id FROM shipment_events WHERE org_id = ? AND source_key = ?')
      .get(ctx.orgId, input.sourceReference) as { id: string } | undefined;
    if (dup) {
      return getShipmentDetail(db, ctx, shipmentId);
    }

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO shipment_events (
        id, org_id, shipment_id, event_type, event_time, ingested_at, source_key, location, evidence_ref, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      ctx.orgId,
      shipmentId,
      input.eventType,
      input.eventTime,
      now,
      input.sourceReference,
      input.location ?? null,
      input.evidenceRef ?? null,
      input.notes ?? null
    );

    // Event ordering rule: late-arriving historical events retain original eventTime but cannot silently regress confirmed status.
    let nextStatus = sh.status;
    const isLifecycleStatus = input.eventType in STATUS_ORDER;
    if (isLifecycleStatus) {
      if (sh.status === 'Delivered' || sh.status === 'Cancelled') {
        // Confirmed terminal state cannot regress
        nextStatus = sh.status;
      } else if (STATUS_ORDER[input.eventType] >= STATUS_ORDER[sh.status]) {
        nextStatus = input.eventType;
      }
    }

    const nextLastMilestone =
      input.eventTime > sh.last_milestone_at ? input.eventTime : sh.last_milestone_at;
    const nextEta = input.updatedEta ?? sh.eta;

    db.prepare(
      `UPDATE shipments
       SET status = ?, last_milestone_at = ?, eta = ?,
           delivery_evidence_ref = COALESCE(?, delivery_evidence_ref), updated_at = ?
       WHERE id = ?`
    ).run(
      nextStatus,
      nextLastMilestone,
      nextEta,
      input.eventType === 'Delivered' ? (input.evidenceRef ?? `POD-${shipmentId.slice(0, 8)}`) : null,
      now,
      shipmentId
    );

    recordAuditEvent(db, {
      orgId: ctx.orgId,
      siteId: sh.site_id,
      actorId: ctx.userId,
      action: 'SHIPMENT_MILESTONE_RECORDED',
      entityType: 'shipment',
      entityId: shipmentId,
      outcome: 'SUCCESS',
      details: {
        eventType: input.eventType,
        eventTime: input.eventTime,
        statusBefore: sh.status,
        statusAfter: nextStatus,
      },
    });

    return getShipmentDetail(db, ctx, shipmentId);
  });
}
