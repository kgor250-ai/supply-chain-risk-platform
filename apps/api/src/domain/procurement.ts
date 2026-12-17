import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../db/connection.js';
import { assertRecordSiteAccess, resolveScopedSiteIds, sqlInPlaceholders } from '../auth/rbac.js';
import { recordAuditEvent } from './audit.js';
import { applyStockEvent } from './inventory.js';
import { AppError, type UserSessionContext } from './types.js';

export function listPurchaseOrders(
  db: DatabaseSync,
  ctx: UserSessionContext,
  query: {
    siteId?: string;
    status?: string;
    search?: string;
    overdueOnly?: boolean;
    otifScope?: boolean;
    from?: string;
    to?: string;
    asOf?: string;
    limit?: number;
  }
) {
  const siteIds = resolveScopedSiteIds(db, ctx, query.siteId, 'purchase_order');
  const placeholders = sqlInPlaceholders(siteIds);
  const limit = Math.min(Math.max(Number(query.limit ?? 50), 1), 100);
  const params: (string | number)[] = [ctx.orgId, ...siteIds];
  let where = `WHERE po.org_id = ? AND po.site_id IN (${placeholders})`;

  if (query.status && query.status !== 'all') {
    where += ` AND po.status = ?`;
    params.push(query.status);
  }
  if (query.search?.trim()) {
    const q = `%${query.search.trim().toLowerCase()}%`;
    where += ` AND (LOWER(po.po_number) LIKE ? OR LOWER(sup.name) LIKE ? OR LOWER(sup.supplier_code) LIKE ?)`;
    params.push(q, q, q);
  }
  const asOfDate = (query.asOf ?? '2026-12-15').slice(0, 10);
  if (query.overdueOnly) {
    where += ` AND po.status IN ('Issued', 'Acknowledged', 'Partially Received') AND EXISTS (
      SELECT 1 FROM purchase_order_lines pol
      WHERE pol.po_id = po.id
        AND (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) > 0
        AND pol.due_date < ?
    )`;
    params.push(asOfDate);
  }

  if (query.otifScope) {
    where += ` AND po.status != 'Cancelled' AND EXISTS (
      SELECT 1 FROM purchase_order_lines pol
      WHERE pol.po_id = po.id AND pol.due_date >= ? AND pol.due_date <= ?
    )`;
    params.push(query.from ?? '2026-11-16', query.to ?? '2026-12-13');
  }

  params.push(limit);

  const pos = db
    .prepare(
      `SELECT po.*, s.code AS site_code, s.name AS site_name, sup.supplier_code, sup.name AS supplier_name,
              sup.qualification_status AS supplier_qualification
       FROM purchase_orders po
       JOIN sites s ON s.id = po.site_id
       JOIN suppliers sup ON sup.id = po.supplier_id
       ${where}
       ORDER BY po.ordered_at DESC, po.po_number DESC
       LIMIT ?`
    )
    .all(...params) as Array<Record<string, unknown>>;

  const lineStmt = db.prepare(
    `SELECT pol.*, p.sku, p.name AS product_name, p.base_uom,
            (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) AS remaining_qty
     FROM purchase_order_lines pol
     JOIN products p ON p.id = pol.product_id
     WHERE pol.po_id = ?
     ORDER BY pol.line_no ASC`
  );

  const enriched = pos.map((po) => {
    const lines = lineStmt.all(po.id as string) as Array<Record<string, unknown>>;
    const totalOrdered = lines.reduce((acc, l) => acc + Number(l.ordered_qty), 0);
    const totalRemaining = lines.reduce((acc, l) => acc + Number(l.remaining_qty), 0);
    const totalValue = lines.reduce((acc, l) => acc + Number(l.ordered_qty) * Number(l.unit_cost), 0);
    return {
      ...po,
      lines,
      totalOrdered,
      totalRemaining,
      totalValue,
    };
  });

  return { items: enriched, scopeSites: siteIds };
}

export function getPurchaseOrderDetail(
  db: DatabaseSync,
  ctx: UserSessionContext,
  poId: string
) {
  const po = db
    .prepare(
      `SELECT po.*, s.code AS site_code, s.name AS site_name, sup.supplier_code, sup.name AS supplier_name,
              sup.qualification_status AS supplier_qualification
       FROM purchase_orders po
       JOIN sites s ON s.id = po.site_id
       JOIN suppliers sup ON sup.id = po.supplier_id
       WHERE po.id = ?`
    )
    .get(poId) as Record<string, unknown> | undefined;

  if (!po) {
    throw new AppError(404, 'NOT_FOUND', 'Purchase order not found.');
  }
  assertRecordSiteAccess(db, ctx, po.org_id as string, po.site_id as string, 'purchase_order', poId);

  const lines = db
    .prepare(
      `SELECT pol.*, p.sku, p.name AS product_name, p.base_uom,
              (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) AS remaining_qty
       FROM purchase_order_lines pol
       JOIN products p ON p.id = pol.product_id
       WHERE pol.po_id = ?
       ORDER BY pol.line_no ASC`
    )
    .all(poId) as Array<Record<string, unknown>>;

  const receipts = db
    .prepare(
      `SELECT r.*, u.display_name AS posted_by_name
       FROM receipts r
       LEFT JOIN users u ON u.id = r.posted_by
       WHERE r.po_id = ?
       ORDER BY r.received_at DESC`
    )
    .all(poId) as Array<Record<string, unknown>>;

  const receiptLineStmt = db.prepare(
    `SELECT rl.*, p.sku, p.name AS product_name
     FROM receipt_lines rl
     JOIN products p ON p.id = rl.product_id
     WHERE rl.receipt_id = ?`
  );
  const receiptsWithLines = receipts.map((r) => ({
    ...r,
    lines: receiptLineStmt.all(r.id as string),
  }));

  const shipments = db
    .prepare(
      `SELECT * FROM shipments WHERE org_id = ? AND po_id = ? ORDER BY eta ASC`
    )
    .all(ctx.orgId, poId) as Array<Record<string, unknown>>;

  const history = db
    .prepare(
      `SELECT ae.*, u.display_name AS actor_name
       FROM audit_events ae
       LEFT JOIN users u ON u.id = ae.actor_id
       WHERE ae.org_id = ? AND ae.entity_type IN ('purchase_order', 'receipt') AND (ae.entity_id = ? OR ae.details_json LIKE ?)
       ORDER BY ae.created_at DESC`
    )
    .all(ctx.orgId, poId, `%${poId}%`) as Array<Record<string, unknown>>;

  return {
    purchaseOrder: po,
    lines,
    receipts: receiptsWithLines,
    shipments,
    history,
  };
}

export function createPurchaseOrder(
  db: DatabaseSync,
  ctx: UserSessionContext,
  input: {
    siteId: string;
    supplierId: string;
    currency?: string;
    notes?: string;
    lines: Array<{
      productId: string;
      orderedQty: number;
      unitCost: number;
      dueDate: string;
    }>;
  }
) {
  assertRecordSiteAccess(db, ctx, ctx.orgId, input.siteId, 'purchase_order', 'new');
  if (!input.lines || input.lines.length === 0) {
    throw new AppError(422, 'VALIDATION_ERROR', 'At least one PO line is required.');
  }

  const supplier = db
    .prepare('SELECT id, qualification_status FROM suppliers WHERE id = ? AND org_id = ?')
    .get(input.supplierId, ctx.orgId) as { id: string; qualification_status: string } | undefined;
  if (!supplier) {
    throw new AppError(404, 'NOT_FOUND', 'Supplier not found.');
  }

  return withTransaction(db, () => {
    const poId = crypto.randomUUID();
    const now = new Date().toISOString();
    const poNumber = `PO-2026-${Math.floor(200 + Math.random() * 799)}`;
    const currency = input.currency ?? ctx.defaultCurrency;

    db.prepare(
      `INSERT INTO purchase_orders (
        id, org_id, site_id, supplier_id, po_number, status, ordered_at, currency, source_ref, revision, notes, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'Draft', ?, ?, ?, 1, ?, ?, ?, ?)`
    ).run(
      poId,
      ctx.orgId,
      input.siteId,
      input.supplierId,
      poNumber,
      now,
      currency,
      `LOCAL:${poNumber}`,
      input.notes ?? null,
      ctx.userId,
      now,
      now
    );

    input.lines.forEach((line, idx) => {
      if (line.orderedQty <= 0 || line.unitCost < 0) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Line quantity must be positive and unit cost non-negative.');
      }
      const lineId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO purchase_order_lines (
          id, org_id, po_id, line_no, product_id, ordered_qty, received_accepted_qty, received_quarantined_qty,
          cancelled_qty, unit_cost, due_date, original_due_date, promised_date, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?)`
      ).run(
        lineId,
        ctx.orgId,
        poId,
        idx + 1,
        line.productId,
        line.orderedQty,
        line.unitCost,
        line.dueDate,
        line.dueDate,
        line.dueDate,
        now,
        now
      );
    });

    recordAuditEvent(db, {
      orgId: ctx.orgId,
      siteId: input.siteId,
      actorId: ctx.userId,
      action: 'PO_CREATED',
      entityType: 'purchase_order',
      entityId: poId,
      outcome: 'SUCCESS',
      details: { poNumber, lineCount: input.lines.length },
    });

    return getPurchaseOrderDetail(db, ctx, poId);
  });
}

export function transitionPurchaseOrder(
  db: DatabaseSync,
  ctx: UserSessionContext,
  poId: string,
  input: {
    action: 'issue' | 'acknowledge' | 'cancel' | 'update_due_date';
    expectedRevision: number;
    reason?: string;
    newDueDate?: string;
    lineId?: string;
  }
) {
  return withTransaction(db, () => {
    const po = db
      .prepare('SELECT * FROM purchase_orders WHERE id = ?')
      .get(poId) as
      | {
          id: string;
          org_id: string;
          site_id: string;
          status: string;
          revision: number;
        }
      | undefined;

    if (!po) throw new AppError(404, 'NOT_FOUND', 'Purchase order not found.');
    assertRecordSiteAccess(db, ctx, po.org_id, po.site_id, 'purchase_order', poId);

    if (po.revision !== input.expectedRevision) {
      throw new AppError(
        409,
        'STALE_REVISION',
        `Purchase order was modified (expected revision ${input.expectedRevision}, current ${po.revision}). Reload and review.`
      );
    }

    const now = new Date().toISOString();
    let nextStatus = po.status;

    if (input.action === 'issue') {
      if (po.status !== 'Draft') {
        throw new AppError(409, 'INVALID_TRANSITION', `Cannot issue PO from status ${po.status}.`);
      }
      nextStatus = 'Issued';
      const lines = db
        .prepare('SELECT product_id, ordered_qty FROM purchase_order_lines WHERE po_id = ?')
        .all(poId) as Array<{ product_id: string; ordered_qty: number }>;
      for (const l of lines) {
        applyStockEvent(db, {
          orgId: po.org_id,
          siteId: po.site_id,
          productId: l.product_id,
          bucket: 'inbound',
          delta: l.ordered_qty,
          reason: `PO issued inbound commitment (${poId})`,
          eventTime: now,
          sourceKey: `po_issue:${poId}:${l.product_id}`,
          actorId: ctx.userId,
        });
      }
    } else if (input.action === 'acknowledge') {
      if (po.status !== 'Issued') {
        throw new AppError(409, 'INVALID_TRANSITION', `Cannot acknowledge PO from status ${po.status}.`);
      }
      nextStatus = 'Acknowledged';
      db.prepare('UPDATE purchase_orders SET acknowledged_at = ?, acknowledged_by = ? WHERE id = ?').run(
        now,
        ctx.userId,
        poId
      );
    } else if (input.action === 'cancel') {
      if (!['Draft', 'Issued', 'Acknowledged', 'Partially Received'].includes(po.status)) {
        throw new AppError(409, 'INVALID_TRANSITION', `Cannot cancel PO in status ${po.status}.`);
      }
      if (!input.reason?.trim()) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Cancellation reason is required.');
      }
      nextStatus = 'Cancelled';
      const lines = db
        .prepare(
          `SELECT id, product_id, (ordered_qty - received_accepted_qty - received_quarantined_qty - cancelled_qty) AS open_qty
           FROM purchase_order_lines WHERE po_id = ?`
        )
        .all(poId) as Array<{ id: string; product_id: string; open_qty: number }>;
      for (const l of lines) {
        if (l.open_qty > 0) {
          db.prepare('UPDATE purchase_order_lines SET cancelled_qty = cancelled_qty + ?, updated_at = ? WHERE id = ?').run(
            l.open_qty,
            now,
            l.id
          );
          if (po.status !== 'Draft') {
            applyStockEvent(db, {
              orgId: po.org_id,
              siteId: po.site_id,
              productId: l.product_id,
              bucket: 'inbound',
              delta: -l.open_qty,
              reason: `PO cancelled: ${input.reason.trim()}`,
              eventTime: now,
              sourceKey: `po_cancel:${poId}:${l.id}`,
              actorId: ctx.userId,
            });
          }
        }
      }
    } else if (input.action === 'update_due_date') {
      if (!input.newDueDate || !input.reason?.trim()) {
        throw new AppError(422, 'VALIDATION_ERROR', 'newDueDate and reason are required.');
      }
      if (input.lineId) {
        db.prepare('UPDATE purchase_order_lines SET due_date = ?, updated_at = ? WHERE id = ? AND po_id = ?').run(
          input.newDueDate,
          now,
          input.lineId,
          poId
        );
      } else {
        db.prepare('UPDATE purchase_order_lines SET due_date = ?, updated_at = ? WHERE po_id = ?').run(
          input.newDueDate,
          now,
          poId
        );
      }
    }

    db.prepare(
      'UPDATE purchase_orders SET status = ?, revision = revision + 1, updated_at = ? WHERE id = ?'
    ).run(nextStatus, now, poId);

    recordAuditEvent(db, {
      orgId: po.org_id,
      siteId: po.site_id,
      actorId: ctx.userId,
      action: `PO_TRANSITION:${input.action.toUpperCase()}`,
      entityType: 'purchase_order',
      entityId: poId,
      outcome: 'SUCCESS',
      details: { fromStatus: po.status, toStatus: nextStatus, reason: input.reason ?? null },
    });

    return getPurchaseOrderDetail(db, ctx, poId);
  });
}

export function postReceipt(
  db: DatabaseSync,
  ctx: UserSessionContext,
  input: {
    siteId: string;
    poId: string;
    receiptRef: string;
    receivedAt: string;
    notes?: string;
    lines: Array<{
      poLineId: string;
      acceptedQty: number;
      quarantinedQty?: number;
    }>;
  }
) {
  assertRecordSiteAccess(db, ctx, ctx.orgId, input.siteId, 'receipt', input.poId);
  if (!input.receiptRef?.trim()) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Receipt reference is required.');
  }
  if (!input.lines || input.lines.length === 0) {
    throw new AppError(422, 'VALIDATION_ERROR', 'At least one receipt line is required.');
  }

  return withTransaction(db, () => {
    const po = db
      .prepare('SELECT * FROM purchase_orders WHERE id = ? AND org_id = ?')
      .get(input.poId, ctx.orgId) as
      | { id: string; org_id: string; site_id: string; status: string; po_number: string }
      | undefined;

    if (!po) throw new AppError(404, 'NOT_FOUND', 'Purchase order not found.');
    if (po.site_id !== input.siteId) {
      throw new AppError(422, 'SITE_MISMATCH', 'Receipt site must match purchase order site.');
    }
    if (!['Issued', 'Acknowledged', 'Partially Received'].includes(po.status)) {
      throw new AppError(
        409,
        'INVALID_PO_STATUS',
        `Cannot post receipt against PO in status ${po.status}.`
      );
    }

    const receiptId = crypto.randomUUID();
    const now = new Date().toISOString();
    const stockEventIds: string[] = [];

    db.prepare(
      `INSERT INTO receipts (
        id, org_id, site_id, po_id, receipt_ref, received_at, posted_by, status, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?)`
    ).run(
      receiptId,
      ctx.orgId,
      input.siteId,
      input.poId,
      input.receiptRef.trim(),
      input.receivedAt,
      ctx.userId,
      input.notes ?? null,
      now
    );

    for (const lineInput of input.lines) {
      const accepted = Number(lineInput.acceptedQty ?? 0);
      const quarantined = Number(lineInput.quarantinedQty ?? 0);
      if (accepted < 0 || quarantined < 0 || accepted + quarantined <= 0) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Receipt line must have positive accepted or quarantined quantity.');
      }

      const poLine = db
        .prepare('SELECT * FROM purchase_order_lines WHERE id = ? AND po_id = ? AND org_id = ?')
        .get(lineInput.poLineId, input.poId, ctx.orgId) as
        | {
            id: string;
            product_id: string;
            ordered_qty: number;
            received_accepted_qty: number;
            received_quarantined_qty: number;
            cancelled_qty: number;
          }
        | undefined;

      if (!poLine) {
        throw new AppError(404, 'NOT_FOUND', `PO line ${lineInput.poLineId} not found.`);
      }

      const remaining =
        poLine.ordered_qty -
        poLine.received_accepted_qty -
        poLine.received_quarantined_qty -
        poLine.cancelled_qty;

      const totalReceiving = accepted + quarantined;
      if (totalReceiving > remaining) {
        throw new AppError(
          422,
          'OVER_RECEIPT_FORBIDDEN',
          `Receipt quantity (${totalReceiving}) exceeds remaining open PO line quantity (${remaining}).`
        );
      }

      const eventId = `rcpt:${receiptId}:${poLine.id}`;
      db.prepare(
        `INSERT INTO receipt_lines (
          id, org_id, receipt_id, po_line_id, product_id, accepted_qty, quarantined_qty, expected_qty, event_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        ctx.orgId,
        receiptId,
        poLine.id,
        poLine.product_id,
        accepted,
        quarantined,
        remaining,
        eventId,
        now
      );

      const newRemaining = remaining - totalReceiving;
      db.prepare(
        `UPDATE purchase_order_lines
         SET received_accepted_qty = received_accepted_qty + ?,
             received_quarantined_qty = received_quarantined_qty + ?,
             completed_at = CASE WHEN ? = 0 THEN ? ELSE completed_at END,
             updated_at = ?
         WHERE id = ?`
      ).run(accepted, quarantined, newRemaining, input.receivedAt, now, poLine.id);

      // Decrement inbound by total receiving
      const inboundRes = applyStockEvent(db, {
        orgId: ctx.orgId,
        siteId: input.siteId,
        productId: poLine.product_id,
        bucket: 'inbound',
        delta: -totalReceiving,
        reason: `Receipt ${input.receiptRef} for ${po.po_number}`,
        eventTime: input.receivedAt,
        sourceKey: `${eventId}:inbound`,
        actorId: ctx.userId,
      });
      stockEventIds.push(inboundRes.eventId);

      if (accepted > 0) {
        const usableRes = applyStockEvent(db, {
          orgId: ctx.orgId,
          siteId: input.siteId,
          productId: poLine.product_id,
          bucket: 'usable',
          delta: accepted,
          reason: `Accepted receipt ${input.receiptRef} for ${po.po_number}`,
          eventTime: input.receivedAt,
          sourceKey: `${eventId}:usable`,
          actorId: ctx.userId,
        });
        stockEventIds.push(usableRes.eventId);
      }

      if (quarantined > 0) {
        const qRes = applyStockEvent(db, {
          orgId: ctx.orgId,
          siteId: input.siteId,
          productId: poLine.product_id,
          bucket: 'quarantined',
          delta: quarantined,
          reason: `Quarantined receipt ${input.receiptRef} for ${po.po_number}`,
          eventTime: input.receivedAt,
          sourceKey: `${eventId}:quarantined`,
          actorId: ctx.userId,
        });
        stockEventIds.push(qRes.eventId);
      }
    }

    const allLines = db
      .prepare(
        `SELECT (ordered_qty - received_accepted_qty - received_quarantined_qty - cancelled_qty) AS remaining_qty
         FROM purchase_order_lines WHERE po_id = ?`
      )
      .all(input.poId) as Array<{ remaining_qty: number }>;

    const allClosed = allLines.every((l) => l.remaining_qty <= 0);
    const nextPoStatus = allClosed ? 'Received' : 'Partially Received';

    db.prepare('UPDATE purchase_orders SET status = ?, revision = revision + 1, updated_at = ? WHERE id = ?').run(
      nextPoStatus,
      now,
      input.poId
    );

    recordAuditEvent(db, {
      orgId: ctx.orgId,
      siteId: input.siteId,
      actorId: ctx.userId,
      action: 'RECEIPT_POSTED',
      entityType: 'receipt',
      entityId: receiptId,
      outcome: 'SUCCESS',
      details: { poId: input.poId, poNumber: po.po_number, receiptRef: input.receiptRef, nextPoStatus },
    });

    return {
      receiptId,
      receiptRef: input.receiptRef,
      poId: input.poId,
      poStatus: nextPoStatus,
      stockEventIds,
      purchaseOrder: getPurchaseOrderDetail(db, ctx, input.poId),
    };
  });
}
