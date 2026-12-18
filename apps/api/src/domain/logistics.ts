import crypto from 'node:crypto';
import type { DbClient } from '../db/client.js';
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

export async function listShipments(
  db: DbClient,
  ctx: UserSessionContext,
  query: {
    siteId?: string;
    status?: string;
    search?: string;
    limit?: number;
  }
) {
  const siteIds = await resolveScopedSiteIds(db, ctx, query.siteId, 'shipment');
  const placeholders = sqlInPlaceholders(siteIds);
  const limit = Math.min(Math.max(Number(query.limit ?? 50), 1), 100);
  const params: unknown[] = [ctx.orgId, ...siteIds];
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

  const items = await db.queryAll<Record<string, unknown>>(
    `SELECT sh.*, s.code AS site_code, s.name AS site_name, po.po_number
     FROM shipments sh
     JOIN sites s ON s.id = sh.site_id
     LEFT JOIN purchase_orders po ON po.id = sh.po_id
     ${where}
     ORDER BY sh.eta ASC
     LIMIT ?`,
    params
  );

  return { items, scopeSites: siteIds };
}

export async function getShipmentDetail(
  db: DbClient,
  ctx: UserSessionContext,
  shipmentId: string
) {
  const shipment = await db.queryOne<Record<string, unknown>>(
    `SELECT sh.*, s.code AS site_code, s.name AS site_name, po.po_number, po.status AS po_status
     FROM shipments sh
     JOIN sites s ON s.id = sh.site_id
     LEFT JOIN purchase_orders po ON po.id = sh.po_id
     WHERE sh.id = ?`,
    [shipmentId]
  );

  if (!shipment) throw new AppError(404, 'NOT_FOUND', 'Shipment not found.');
  await assertRecordSiteAccess(
    db,
    ctx,
    shipment.org_id as string,
    shipment.site_id as string,
    'shipment',
    shipmentId
  );

  const lines = await db.queryAll<Record<string, unknown>>(
    `SELECT sl.*, p.sku, p.name AS product_name, p.base_uom, pol.due_date AS po_due_date
     FROM shipment_lines sl
     JOIN products p ON p.id = sl.product_id
     LEFT JOIN purchase_order_lines pol ON pol.id = sl.po_line_id
     WHERE sl.shipment_id = ?`,
    [shipmentId]
  );

  const events = await db.queryAll<Record<string, unknown>>(
    `SELECT * FROM shipment_events WHERE shipment_id = ? ORDER BY event_time ASC, ingested_at ASC`,
    [shipmentId]
  );

  return { shipment, lines, events };
}

export async function createShipment(
  db: DbClient,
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
  await assertRecordSiteAccess(db, ctx, ctx.orgId, input.siteId, 'shipment', 'new');
  if (!input.carrier?.trim() || !input.trackingRef?.trim() || !input.eta) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Carrier, trackingRef, and eta are required.');
  }

  return withTransaction(db, async (tx) => {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await tx.execute(
      `INSERT INTO shipments (
        id, org_id, site_id, po_id, carrier, tracking_ref, eta, status, last_milestone_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Planned', ?, ?, ?)`,
      [
        id,
        ctx.orgId,
        input.siteId,
        input.poId ?? null,
        input.carrier.trim(),
        input.trackingRef.trim(),
        input.eta,
        now,
        now,
        now,
      ]
    );

    for (const line of input.lines ?? []) {
      await tx.execute(
        `INSERT INTO shipment_lines (id, org_id, shipment_id, po_line_id, product_id, qty)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), ctx.orgId, id, line.poLineId ?? null, line.productId, line.qty]
      );
    }

    await tx.execute(
      `INSERT INTO shipment_events (id, org_id, shipment_id, event_type, event_time, ingested_at, source_key, location, notes)
       VALUES (?, ?, ?, 'Planned', ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), ctx.orgId, id, now, now, `shp_create:${id}`, 'Origin Hub', 'Shipment planned']
    );

    await recordAuditEvent(tx, {
      orgId: ctx.orgId,
      siteId: input.siteId,
      actorId: ctx.userId,
      action: 'SHIPMENT_CREATED',
      entityType: 'shipment',
      entityId: id,
      outcome: 'SUCCESS',
      details: { trackingRef: input.trackingRef, carrier: input.carrier },
    });

    return getShipmentDetail(tx, ctx, id);
  });
}

export async function addShipmentMilestone(
  db: DbClient,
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
  return withTransaction(db, async (tx) => {
    const sh = await tx.queryOne<{
      id: string;
      org_id: string;
      site_id: string;
      status: string;
      last_milestone_at: string;
      eta: string;
    }>('SELECT * FROM shipments WHERE id = ?', [shipmentId]);

    if (!sh) throw new AppError(404, 'NOT_FOUND', 'Shipment not found.');
    await assertRecordSiteAccess(tx, ctx, sh.org_id, sh.site_id, 'shipment', shipmentId);

    const dup = await tx.queryOne<{ id: string }>(
      'SELECT id FROM shipment_events WHERE org_id = ? AND source_key = ?',
      [ctx.orgId, input.sourceReference]
    );
    if (dup) {
      return getShipmentDetail(tx, ctx, shipmentId);
    }

    const now = new Date().toISOString();
    await tx.execute(
      `INSERT INTO shipment_events (
        id, org_id, shipment_id, event_type, event_time, ingested_at, source_key, location, evidence_ref, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        ctx.orgId,
        shipmentId,
        input.eventType,
        input.eventTime,
        now,
        input.sourceReference,
        input.location ?? null,
        input.evidenceRef ?? null,
        input.notes ?? null,
      ]
    );

    let nextStatus = sh.status;
    const isLifecycleStatus = input.eventType in STATUS_ORDER;
    if (isLifecycleStatus) {
      if (sh.status === 'Delivered' || sh.status === 'Cancelled') {
        nextStatus = sh.status;
      } else if (STATUS_ORDER[input.eventType] >= (STATUS_ORDER[sh.status] ?? 0)) {
        nextStatus = input.eventType;
      }
    }

    const nextLastMilestone =
      input.eventTime > sh.last_milestone_at ? input.eventTime : sh.last_milestone_at;
    const nextEta = input.updatedEta ?? sh.eta;

    await tx.execute(
      `UPDATE shipments
       SET status = ?, last_milestone_at = ?, eta = ?,
           delivery_evidence_ref = COALESCE(?, delivery_evidence_ref), updated_at = ?
       WHERE id = ?`,
      [
        nextStatus,
        nextLastMilestone,
        nextEta,
        input.eventType === 'Delivered' ? (input.evidenceRef ?? `POD-${shipmentId.slice(0, 8)}`) : null,
        now,
        shipmentId,
      ]
    );

    await recordAuditEvent(tx, {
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

    return getShipmentDetail(tx, ctx, shipmentId);
  });
}
