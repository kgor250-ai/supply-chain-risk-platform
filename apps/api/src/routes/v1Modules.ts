import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  assertRecordSiteAccess,
  authenticateRequest,
  requireCapability,
  requireCsrf,
  resolveScopedSiteIds,
  sqlInPlaceholders,
} from '../auth/rbac.js';
import type { DbClient } from '../db/client.js';
import { recordAuditEvent } from '../domain/audit.js';
import { applyStockEvent } from '../domain/inventory.js';
import { notifySiteRoleUsers } from '../domain/notifications.js';
import { broadcastOrgEvent } from '../domain/realtime.js';
import { AppError } from '../domain/types.js';

export function registerV1ModuleRoutes(app: FastifyInstance, db: DbClient) {
  // Module 03: Supplier comparison & automatic scorecard recalculation
  app.get('/api/v1/suppliers/compare', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const productId = (req.query as Record<string, string>)?.product_id;
    let sql = `SELECT si.*, sup.supplier_code, sup.name AS supplier_name, sup.qualification_status,
                      sup.otif_score, sup.quality_rate, sup.sample_size, p.sku, p.name AS product_name
               FROM supplier_items si
               JOIN suppliers sup ON sup.id = si.supplier_id
               JOIN products p ON p.id = si.product_id
               WHERE si.org_id = ? AND sup.active = 1`;
    const params: string[] = [ctx.orgId];
    if (productId) {
      sql += ' AND si.product_id = ?';
      params.push(productId);
    }
    sql += ' ORDER BY p.sku ASC, sup.qualification_status DESC, si.unit_price ASC';
    return { items: await db.queryAll(sql, params) };
  });

  app.post('/api/v1/suppliers/:id/recalculate', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'suppliers:write', 'supplier');
    const { id } = req.params as { id: string };

    const lines = await db.queryAll<{
      ordered_qty: number;
      cancelled_qty: number;
      received_accepted_qty: number;
      received_quarantined_qty: number;
      due_date: string;
      completed_at: string | null;
    }>(
      `SELECT pol.ordered_qty, pol.cancelled_qty, pol.received_accepted_qty, pol.received_quarantined_qty, pol.due_date, pol.completed_at
       FROM purchase_order_lines pol
       JOIN purchase_orders po ON po.id = pol.po_id
       WHERE po.org_id = ? AND po.supplier_id = ? AND po.status = 'Received'`,
      [ctx.orgId, id]
    );

    if (lines.length === 0) {
      return { supplier: await db.queryOne('SELECT * FROM suppliers WHERE id = ? AND org_id = ?', [id, ctx.orgId]), sampleSize: 0 };
    }

    const onTimeCount = lines.filter(
      (l) => l.completed_at && l.completed_at.slice(0, 10) <= l.due_date && l.received_accepted_qty >= l.ordered_qty - l.cancelled_qty
    ).length;
    const totalRecv = lines.reduce((s, l) => s + l.received_accepted_qty + l.received_quarantined_qty, 0);
    const totalAcc = lines.reduce((s, l) => s + l.received_accepted_qty, 0);
    const otif = Number(((onTimeCount / lines.length) * 100).toFixed(1));
    const quality = totalRecv > 0 ? Number(((totalAcc / totalRecv) * 100).toFixed(1)) : 100;

    await db.execute(
      `UPDATE suppliers SET otif_score = ?, quality_rate = ?, sample_size = ?, scorecard_period = 'Recalculated from completed POs', updated_at = ?
       WHERE id = ? AND org_id = ?`,
      [otif, quality, lines.length, new Date().toISOString(), id, ctx.orgId]
    );

    return { supplier: await db.queryOne('SELECT * FROM suppliers WHERE id = ? AND org_id = ?', [id, ctx.orgId]), sampleSize: lines.length };
  });

  // Module 04: Demand & Supply External Signals + Customer Orders
  app.get('/api/v1/signals', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const q = (req.query ?? {}) as { search?: string; signal_type?: string; severity?: string };
    const params: string[] = [ctx.orgId];
    let where = 'WHERE org_id = ?';
    if (q.signal_type && q.signal_type !== 'all') {
      where += ' AND signal_type = ?';
      params.push(q.signal_type);
    }
    if (q.severity && q.severity !== 'all') {
      where += ' AND severity = ?';
      params.push(q.severity);
    }
    if (q.search?.trim()) {
      const s = `%${q.search.trim().toLowerCase()}%`;
      where += ' AND (LOWER(title) LIKE ? OR LOWER(value_text) LIKE ? OR LOWER(COALESCE(location, \'\')) LIKE ? OR LOWER(COALESCE(material_sku, \'\')) LIKE ?)';
      params.push(s, s, s, s);
    }
    const items = await db.queryAll(`SELECT * FROM external_signals ${where} ORDER BY observed_at DESC`, params);
    return { items };
  });

  app.post('/api/v1/signals', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'signals:write', 'external_signal');
    const body = req.body as {
      signalType: 'WEATHER' | 'MARKET_PRICE' | 'ECONOMIC' | 'NEWS_EVENT';
      materialSku?: string;
      location?: string;
      title: string;
      severity: 'Low' | 'Medium' | 'High' | 'Critical';
      valueText: string;
      numericDeltaPct?: number;
      sourceName: string;
    };
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO external_signals (
        id, org_id, signal_type, material_sku, location, title, severity, value_text, numeric_delta_pct,
        source_name, integration_status, observed_at, last_synced_at, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MANUAL_OR_CSV', ?, ?, ?)`,
      [
        id,
        ctx.orgId,
        body.signalType,
        body.materialSku ?? null,
        body.location ?? null,
        body.title.trim(),
        body.severity,
        body.valueText.trim(),
        body.numericDeltaPct ?? null,
        body.sourceName.trim(),
        now,
        now,
        ctx.userId,
      ]
    );
    reply.code(201);
    return { signal: await db.queryOne('SELECT * FROM external_signals WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  app.delete('/api/v1/signals/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'signals:write', 'external_signal');
    const { id } = req.params as { id: string };
    await db.execute('DELETE FROM external_signals WHERE id = ? AND org_id = ?', [id, ctx.orgId]);
    return { deleted: true, id };
  });

  app.get('/api/v1/customer-orders', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const q = (req.query ?? {}) as { site_id?: string; search?: string; status?: string };
    const siteIds = await resolveScopedSiteIds(db, ctx, q.site_id, 'customer_order');
    const placeholders = sqlInPlaceholders(siteIds);
    const params: string[] = [ctx.orgId, ...siteIds];
    let where = `WHERE co.org_id = ? AND co.site_id IN (${placeholders})`;
    if (q.status && q.status !== 'all') {
      where += ' AND co.status = ?';
      params.push(q.status);
    }
    if (q.search?.trim()) {
      const s = `%${q.search.trim().toLowerCase()}%`;
      where += ' AND (LOWER(co.order_ref) LIKE ? OR LOWER(co.customer_name) LIKE ? OR LOWER(p.sku) LIKE ?)';
      params.push(s, s, s);
    }
    const items = await db.queryAll(
      `SELECT co.*, s.code AS site_code, p.sku, p.name AS product_name, pr.code AS project_code
       FROM customer_orders co
       JOIN sites s ON s.id = co.site_id
       JOIN products p ON p.id = co.product_id
       LEFT JOIN projects pr ON pr.id = co.project_id
       ${where}
       ORDER BY co.due_date ASC`,
      params
    );
    return { items };
  });

  app.post('/api/v1/customer-orders', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'pr:write', 'customer_order');
    const body = req.body as { siteId: string; projectId?: string; customerName: string; productId: string; qty: number; dueDate: string };
    await assertRecordSiteAccess(db, ctx, ctx.orgId, body.siteId, 'customer_order', 'new');
    if (!body.customerName?.trim() || !body.productId || !body.dueDate || Number(body.qty) <= 0) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Customer name, SKU, positive quantity, and due date are required.');
    }
    const id = crypto.randomUUID();
    const orderRef = `CO-2026-${Math.floor(100 + Math.random() * 899)}`;
    await db.execute(
      `INSERT INTO customer_orders (id, org_id, project_id, site_id, order_ref, customer_name, product_id, qty, due_date, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)`,
      [id, ctx.orgId, body.projectId || null, body.siteId, orderRef, body.customerName.trim(), body.productId, Number(body.qty), body.dueDate, new Date().toISOString()]
    );
    reply.code(201);
    return { customerOrder: await db.queryOne('SELECT * FROM customer_orders WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  // Module 05: Purchase Requests, RFQs & Supplier Quotations
  app.get('/api/v1/purchase-requests', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const q = (req.query ?? {}) as { site_id?: string; search?: string; status?: string };
    const siteIds = await resolveScopedSiteIds(db, ctx, q.site_id, 'purchase_request');
    const placeholders = sqlInPlaceholders(siteIds);
    const params: string[] = [ctx.orgId, ...siteIds];
    let where = `WHERE pr.org_id = ? AND pr.site_id IN (${placeholders})`;
    if (q.status && q.status !== 'all') {
      where += ' AND pr.status = ?';
      params.push(q.status);
    }
    if (q.search?.trim()) {
      const s = `%${q.search.trim().toLowerCase()}%`;
      where += ' AND (LOWER(pr.pr_number) LIKE ? OR LOWER(p.sku) LIKE ? OR LOWER(pr.reason) LIKE ?)';
      params.push(s, s, s);
    }
    const items = await db.queryAll(
      `SELECT pr.*, s.code AS site_code, p.sku, p.name AS product_name, p.unit_cost,
              pj.code AS project_code, u.display_name AS requested_by_name
       FROM purchase_requests pr
       JOIN sites s ON s.id = pr.site_id
       JOIN products p ON p.id = pr.product_id
       LEFT JOIN projects pj ON pj.id = pr.project_id
       LEFT JOIN users u ON u.id = pr.requested_by
       ${where}
       ORDER BY pr.created_at DESC`,
      params
    );
    return { items };
  });

  app.post('/api/v1/purchase-requests', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'pr:write', 'purchase_request');
    const body = req.body as {
      siteId: string;
      projectId?: string;
      productId: string;
      qty: number;
      neededBy: string;
      reason: string;
    };
    await assertRecordSiteAccess(db, ctx, ctx.orgId, body.siteId, 'purchase_request', 'new');
    const prod = await db.queryOne<{ unit_cost: number }>('SELECT unit_cost FROM products WHERE id = ? AND org_id = ?', [
      body.productId,
      ctx.orgId,
    ]);
    if (!prod) throw new AppError(404, 'NOT_FOUND', 'Product not found.');

    const id = crypto.randomUUID();
    const prNumber = `PR-2026-${Math.floor(100 + Math.random() * 899)}`;
    const now = new Date().toISOString();
    const estCost = Number(body.qty) * prod.unit_cost;

    await db.execute(
      `INSERT INTO purchase_requests (
        id, org_id, project_id, site_id, product_id, pr_number, qty, needed_by, estimated_cost_inr, reason, status, requested_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Submitted', ?, ?, ?)`,
      [id, ctx.orgId, body.projectId ?? null, body.siteId, body.productId, prNumber, Number(body.qty), body.neededBy, estCost, body.reason.trim(), ctx.userId, now, now]
    );

    reply.code(201);
    return { purchaseRequest: await db.queryOne('SELECT * FROM purchase_requests WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  app.post('/api/v1/purchase-requests/:id/transition', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    const { id } = req.params as { id: string };
    const body = req.body as { action: 'approve' | 'reject' | 'convert_rfq' };
    const pr = await db.queryOne<{
      id: string;
      site_id: string;
      product_id: string;
      qty: number;
      needed_by: string;
      status: string;
    }>('SELECT * FROM purchase_requests WHERE id = ? AND org_id = ?', [id, ctx.orgId]);
    if (!pr) throw new AppError(404, 'NOT_FOUND', 'Purchase request not found.');
    await assertRecordSiteAccess(db, ctx, ctx.orgId, pr.site_id, 'purchase_request', id);

    const now = new Date().toISOString();
    if (body.action === 'approve' || body.action === 'reject') {
      await requireCapability(db, ctx, 'po:approve', 'purchase_request', id);
      const next = body.action === 'approve' ? 'Approved' : 'Rejected';
      await db.execute('UPDATE purchase_requests SET status = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ? AND org_id = ?', [
        next,
        ctx.userId,
        now,
        now,
        id,
        ctx.orgId,
      ]);
    } else if (body.action === 'convert_rfq') {
      await requireCapability(db, ctx, 'rfq:write', 'rfq', id);
      const rfqId = crypto.randomUUID();
      const rfqNo = `RFQ-2026-${Math.floor(100 + Math.random() * 899)}`;
      await db.transaction(async (tx) => {
        await tx.execute(
          `INSERT INTO rfqs (id, org_id, pr_id, site_id, product_id, rfq_number, qty, due_date, status, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Open', ?, ?)`,
          [rfqId, ctx.orgId, id, pr.site_id, pr.product_id, rfqNo, pr.qty, pr.needed_by, ctx.userId, now]
        );
        await tx.execute("UPDATE purchase_requests SET status = 'Converted to RFQ', updated_at = ? WHERE id = ? AND org_id = ?", [
          now,
          id,
          ctx.orgId,
        ]);
      });
    }
    return { purchaseRequest: await db.queryOne('SELECT * FROM purchase_requests WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  app.delete('/api/v1/purchase-requests/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'pr:write', 'purchase_request');
    const { id } = req.params as { id: string };
    const pr = await db.queryOne<{ id: string; site_id: string; status: string }>(
      'SELECT * FROM purchase_requests WHERE id = ? AND org_id = ?',
      [id, ctx.orgId]
    );
    if (!pr) throw new AppError(404, 'NOT_FOUND', 'Purchase request not found.');
    await assertRecordSiteAccess(db, ctx, ctx.orgId, pr.site_id, 'purchase_request', id);
    if (!['Draft', 'Submitted', 'Rejected'].includes(pr.status)) {
      throw new AppError(409, 'PR_LOCKED', 'Cannot delete a purchase request that has already been approved or converted.');
    }
    await db.execute('DELETE FROM purchase_requests WHERE id = ? AND org_id = ?', [id, ctx.orgId]);
    return { deleted: true, id };
  });

  app.get('/api/v1/rfqs', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const q = (req.query ?? {}) as { site_id?: string; search?: string; status?: string };
    const siteIds = await resolveScopedSiteIds(db, ctx, q.site_id, 'rfq');
    const placeholders = sqlInPlaceholders(siteIds);
    const params: string[] = [ctx.orgId, ...siteIds];
    let where = `WHERE r.org_id = ? AND r.site_id IN (${placeholders})`;
    if (q.status && q.status !== 'all') {
      where += ' AND r.status = ?';
      params.push(q.status);
    }
    if (q.search?.trim()) {
      const s = `%${q.search.trim().toLowerCase()}%`;
      where += ' AND (LOWER(r.rfq_number) LIKE ? OR LOWER(p.sku) LIKE ? OR LOWER(p.name) LIKE ?)';
      params.push(s, s, s);
    }

    const rfqs = await db.queryAll<Record<string, unknown>>(
      `SELECT r.*, s.code AS site_code, p.sku, p.name AS product_name
       FROM rfqs r
       JOIN sites s ON s.id = r.site_id
       JOIN products p ON p.id = r.product_id
       ${where}
       ORDER BY r.created_at DESC`,
      params
    );

    const items = await Promise.all(
      rfqs.map(async (r) => ({
        ...r,
        quotations: await db.queryAll(
          `SELECT sq.*, sup.supplier_code, sup.name AS supplier_name, sup.qualification_status, sup.otif_score
           FROM supplier_quotations sq
           JOIN suppliers sup ON sup.id = sq.supplier_id
           WHERE sq.rfq_id = ? AND sq.org_id = ?
           ORDER BY sq.unit_price ASC`,
          [r.id as string, ctx.orgId]
        ),
      }))
    );

    return { items };
  });

  app.post('/api/v1/rfqs/:id/quotations', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    if (!ctx.capabilities.includes('quotation:submit') && !ctx.capabilities.includes('rfq:write')) {
      throw new AppError(403, 'FORBIDDEN_ACTION', 'Not permitted to submit quotations.');
    }
    const { id } = req.params as { id: string };
    const body = req.body as {
      supplierId?: string;
      unitPrice: number;
      gstRate?: number;
      leadDays: number;
      validUntil: string;
      notes?: string;
    };
    const rfq = await db.queryOne<{ id: string; site_id: string }>('SELECT * FROM rfqs WHERE id = ? AND org_id = ?', [
      id,
      ctx.orgId,
    ]);
    if (!rfq) throw new AppError(404, 'NOT_FOUND', 'RFQ not found.');

    const supplierId = ctx.supplierId ?? body.supplierId;
    if (!supplierId) throw new AppError(422, 'VALIDATION_ERROR', 'supplierId is required.');

    const qId = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO supplier_quotations (id, org_id, rfq_id, supplier_id, unit_price, gst_rate, lead_days, valid_until, notes, status, submitted_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Submitted', ?, ?)`,
        [
          qId,
          ctx.orgId,
          id,
          supplierId,
          Number(body.unitPrice),
          Number(body.gstRate ?? 18),
          Number(body.leadDays),
          body.validUntil,
          body.notes ?? null,
          ctx.userId,
          now,
        ]
      );
      await tx.execute("UPDATE rfqs SET status = 'Quotations Received' WHERE id = ? AND org_id = ? AND status = 'Open'", [
        id,
        ctx.orgId,
      ]);
    });
    reply.code(201);
    return { quotation: await db.queryOne('SELECT * FROM supplier_quotations WHERE id = ? AND org_id = ?', [qId, ctx.orgId]) };
  });

  app.post('/api/v1/rfqs/:id/award', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'po:write', 'rfq');
    const { id } = req.params as { id: string };
    const body = req.body as { quotationId: string };

    const rfq = await db.queryOne<{
      id: string;
      pr_id: string | null;
      site_id: string;
      product_id: string;
      qty: number;
      due_date: string;
    }>('SELECT * FROM rfqs WHERE id = ? AND org_id = ?', [id, ctx.orgId]);
    if (!rfq) throw new AppError(404, 'NOT_FOUND', 'RFQ not found.');
    await assertRecordSiteAccess(db, ctx, ctx.orgId, rfq.site_id, 'rfq', id);

    const quote = await db.queryOne<{ id: string; supplier_id: string; unit_price: number; gst_rate: number }>(
      'SELECT * FROM supplier_quotations WHERE id = ? AND rfq_id = ? AND org_id = ?',
      [body.quotationId, id, ctx.orgId]
    );
    if (!quote) throw new AppError(404, 'NOT_FOUND', 'Quotation not found.');

    const poId = crypto.randomUUID();
    const poNumber = `PO-2026-${Math.floor(400 + Math.random() * 599)}`;
    const now = new Date().toISOString();
    const subtotal = rfq.qty * quote.unit_price;
    const gstAmount = Number(((subtotal * quote.gst_rate) / 100).toFixed(2));
    const totalAmount = Number((subtotal + gstAmount).toFixed(2));

    await db.transaction(async (tx) => {
      await tx.execute("UPDATE supplier_quotations SET status = CASE WHEN id = ? THEN 'Selected' ELSE 'Rejected' END WHERE rfq_id = ? AND org_id = ?", [
        quote.id,
        id,
        ctx.orgId,
      ]);
      await tx.execute("UPDATE rfqs SET status = 'Awarded' WHERE id = ? AND org_id = ?", [id, ctx.orgId]);
      if (rfq.pr_id) {
        await tx.execute("UPDATE purchase_requests SET status = 'Converted to PO', updated_at = ? WHERE id = ? AND org_id = ?", [
          now,
          rfq.pr_id,
          ctx.orgId,
        ]);
      }

      await tx.execute(
        `INSERT INTO purchase_orders (
          id, org_id, site_id, supplier_id, rfq_id, po_number, status, ordered_at, currency,
          gst_rate, subtotal_amount, gst_amount, total_amount, expected_delivery_date,
          source_ref, revision, notes, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'Approved', ?, 'INR', ?, ?, ?, ?, ?, ?, 1, 'Awarded from RFQ comparison', ?, ?, ?)`,
        [
          poId,
          ctx.orgId,
          rfq.site_id,
          quote.supplier_id,
          id,
          poNumber,
          now,
          quote.gst_rate,
          subtotal,
          gstAmount,
          totalAmount,
          rfq.due_date,
          `RFQ:${id}`,
          ctx.userId,
          now,
          now,
        ]
      );

      await tx.execute(
        `INSERT INTO purchase_order_lines (
          id, org_id, po_id, line_no, product_id, ordered_qty, received_accepted_qty, received_quarantined_qty,
          cancelled_qty, unit_cost, due_date, original_due_date, promised_date, created_at, updated_at
        ) VALUES (?, ?, ?, 1, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), ctx.orgId, poId, rfq.product_id, rfq.qty, quote.unit_price, rfq.due_date, rfq.due_date, rfq.due_date, now, now]
      );

      await applyStockEvent(tx, {
        orgId: ctx.orgId,
        siteId: rfq.site_id,
        productId: rfq.product_id,
        bucket: 'inbound',
        delta: rfq.qty,
        reason: `RFQ awarded PO ${poNumber}`,
        eventTime: now,
        sourceKey: `rfq_award:${poId}`,
        actorId: ctx.userId,
      });

      await notifySiteRoleUsers(tx, {
        orgId: ctx.orgId,
        siteId: rfq.site_id,
        roles: ['supplier', 'buyer'],
        notificationType: 'PO_AWARDED',
        title: `PO ${poNumber} awarded (${rfq.qty} units)`,
        body: `Total value INR ${totalAmount.toLocaleString('en-IN')} incl. ${quote.gst_rate}% GST`,
        linkPath: `/procurement/${poId}`,
        dedupeKey: `po_award:${poId}`,
      });
    });

    broadcastOrgEvent(ctx.orgId, {
      type: 'PO_APPROVED',
      entityType: 'purchase_order',
      entityId: poId,
      title: `PO ${poNumber} awarded from RFQ`,
      details: { totalAmount, siteId: rfq.site_id },
    });

    reply.code(201);
    return { poId, poNumber, totalAmount };
  });

  // Module 07: Warehouse Management System
  app.get('/api/v1/warehouses', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const siteIds = await resolveScopedSiteIds(db, ctx, (req.query as Record<string, string>)?.site_id, 'warehouse');
    const placeholders = sqlInPlaceholders(siteIds);

    const warehousesRaw = await db.queryAll<Record<string, unknown>>(
      `SELECT w.*, s.code AS site_code, s.name AS site_name
       FROM warehouses w
       JOIN sites s ON s.id = w.site_id
       WHERE w.org_id = ? AND w.site_id IN (${placeholders}) AND w.active = 1
       ORDER BY w.code ASC`,
      [ctx.orgId, ...siteIds]
    );

    const items = await Promise.all(
      warehousesRaw.map(async (w) => {
        const cap = Math.max(Number(w.capacity_units ?? 0), 1);
        const used = Number(w.used_units ?? 0);
        const utilization_pct = Number(((used * 100) / cap).toFixed(1));
        const zones = await db.queryAll('SELECT * FROM warehouse_zones WHERE warehouse_id = ? AND org_id = ? ORDER BY code ASC', [
          w.id as string,
          ctx.orgId,
        ]);
        const bins = await db.queryAll(
          `SELECT wb.*, p.sku, p.name AS product_name
           FROM warehouse_bins wb
           JOIN warehouse_zones wz ON wz.id = wb.zone_id
           LEFT JOIN products p ON p.id = wb.product_id
           WHERE wz.warehouse_id = ? AND wb.org_id = ?
           ORDER BY wb.bin_code ASC`,
          [w.id as string, ctx.orgId]
        );
        const activities = await db.queryAll(
          `SELECT wa.*, p.sku, u.display_name AS actor_name
           FROM warehouse_activities wa
           LEFT JOIN products p ON p.id = wa.product_id
           LEFT JOIN users u ON u.id = wa.actor_id
           WHERE wa.warehouse_id = ? AND wa.org_id = ?
           ORDER BY wa.created_at DESC
           LIMIT 20`,
          [w.id as string, ctx.orgId]
        );
        return {
          ...w,
          utilization_pct,
          zones,
          bins,
          activities,
        };
      })
    );

    return { items };
  });

  app.post('/api/v1/warehouses/:id/activities', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'warehouse:manage', 'warehouse');
    const { id } = req.params as { id: string };
    const body = req.body as {
      activityType: 'INWARD' | 'OUTWARD' | 'INSPECTION' | 'PICK_PACK' | 'DISPATCH' | 'TRANSFER';
      productId?: string;
      qty: number;
      referenceId?: string;
      notes?: string;
    };

    const wh = await db.queryOne<{ id: string; site_id: string; used_units: number; capacity_units: number }>(
      'SELECT * FROM warehouses WHERE id = ? AND org_id = ?',
      [id, ctx.orgId]
    );
    if (!wh) throw new AppError(404, 'NOT_FOUND', 'Warehouse not found.');
    await assertRecordSiteAccess(db, ctx, ctx.orgId, wh.site_id, 'warehouse', id);

    const delta =
      body.activityType === 'INWARD'
        ? Number(body.qty)
        : body.activityType === 'OUTWARD' || body.activityType === 'DISPATCH'
          ? -Number(body.qty)
          : 0;
    const nextUsed = Math.max(0, wh.used_units + delta);
    if (nextUsed > wh.capacity_units) {
      throw new AppError(422, 'WAREHOUSE_CAPACITY_EXCEEDED', `Activity exceeds warehouse capacity (${wh.capacity_units} units).`);
    }

    const actId = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO warehouse_activities (id, org_id, warehouse_id, activity_type, reference_id, product_id, qty, actor_id, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [actId, ctx.orgId, id, body.activityType, body.referenceId ?? null, body.productId ?? null, Number(body.qty), ctx.userId, body.notes ?? null, now]
      );
      await tx.execute('UPDATE warehouses SET used_units = ? WHERE id = ? AND org_id = ?', [nextUsed, id, ctx.orgId]);
    });

    await recordAuditEvent(db, {
      orgId: ctx.orgId,
      siteId: wh.site_id,
      actorId: ctx.userId,
      action: `WAREHOUSE_${body.activityType}`,
      entityType: 'warehouse',
      entityId: id,
      outcome: 'SUCCESS',
      details: { qty: body.qty, nextUsed },
    });

    reply.code(201);
    return { activityId: actId, usedUnits: nextUsed };
  });

  // Module 08: Fleet & Consent-Based GPS
  app.get('/api/v1/fleet', async (req) => {
    const ctx = await authenticateRequest(db, req);
    return {
      transporters: await db.queryAll('SELECT * FROM transporters WHERE org_id = ? ORDER BY name ASC', [ctx.orgId]),
      vehicles: await db.queryAll(
        `SELECT v.*, t.name AS transporter_name FROM vehicles v
         JOIN transporters t ON t.id = v.transporter_id
         WHERE v.org_id = ? ORDER BY v.registration_no ASC`,
        [ctx.orgId]
      ),
      drivers: await db.queryAll(
        `SELECT d.*, t.name AS transporter_name FROM drivers d
         JOIN transporters t ON t.id = d.transporter_id
         WHERE d.org_id = ? ORDER BY d.name ASC`,
        [ctx.orgId]
      ),
      routes: await db.queryAll('SELECT * FROM routes WHERE org_id = ? ORDER BY code ASC', [ctx.orgId]),
    };
  });

  app.post('/api/v1/fleet/vehicles', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'fleet:manage', 'vehicle');
    const body = req.body as { transporterId: string; registrationNo: string; vehicleType: string; capacityKg: number };
    const id = crypto.randomUUID();
    await db.execute(
      `INSERT INTO vehicles (id, org_id, transporter_id, registration_no, vehicle_type, capacity_kg, status)
       VALUES (?, ?, ?, ?, ?, ?, 'AVAILABLE')`,
      [id, ctx.orgId, body.transporterId, body.registrationNo.trim().toUpperCase(), body.vehicleType.trim(), Number(body.capacityKg)]
    );
    reply.code(201);
    return { vehicle: await db.queryOne('SELECT * FROM vehicles WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  app.post('/api/v1/shipments/:id/assign', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'shipments:write', 'shipment');
    const { id } = req.params as { id: string };
    const body = req.body as {
      transporterId: string;
      vehicleId: string;
      driverId: string;
      routeId?: string;
      freightCostInr: number;
    };
    const sh = await db.queryOne<{ id: string; site_id: string }>('SELECT * FROM shipments WHERE id = ? AND org_id = ?', [
      id,
      ctx.orgId,
    ]);
    if (!sh) throw new AppError(404, 'NOT_FOUND', 'Shipment not found.');
    await assertRecordSiteAccess(db, ctx, ctx.orgId, sh.site_id, 'shipment', id);

    const now = new Date().toISOString();
    await db.execute(
      `UPDATE shipments SET transporter_id = ?, vehicle_id = ?, driver_id = ?, route_id = ?, freight_cost_inr = ?, status = 'Assigned', updated_at = ?
       WHERE id = ? AND org_id = ?`,
      [body.transporterId, body.vehicleId, body.driverId, body.routeId ?? null, Number(body.freightCostInr ?? 0), now, id, ctx.orgId]
    );
    await db.execute("UPDATE vehicles SET status = 'IN_TRANSIT' WHERE id = ? AND org_id = ?", [body.vehicleId, ctx.orgId]);
    await db.execute("UPDATE drivers SET status = 'ON_TRIP' WHERE id = ? AND org_id = ?", [body.driverId, ctx.orgId]);

    broadcastOrgEvent(ctx.orgId, {
      type: 'SHIPMENT_DISPATCHED',
      entityType: 'shipment',
      entityId: id,
      title: 'Vehicle & driver assigned to shipment',
    });

    return { shipment: await db.queryOne('SELECT * FROM shipments WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  app.post('/api/v1/shipments/:id/gps', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'shipments:write', 'shipment');
    const { id } = req.params as { id: string };
    const body = req.body as { lat: number; lng: number; consentVerified: boolean };
    if (!body.consentVerified) {
      throw new AppError(422, 'GPS_CONSENT_REQUIRED', 'GPS location update requires explicit driver/device consent.');
    }
    const sh = await db.queryOne<{ id: string; site_id: string }>('SELECT * FROM shipments WHERE id = ? AND org_id = ?', [
      id,
      ctx.orgId,
    ]);
    if (!sh) throw new AppError(404, 'NOT_FOUND', 'Shipment not found.');
    await assertRecordSiteAccess(db, ctx, ctx.orgId, sh.site_id, 'shipment', id);

    const now = new Date().toISOString();
    await db.execute(
      `UPDATE shipments SET gps_consent_enabled = 1, last_gps_lat = ?, last_gps_lng = ?, last_gps_at = ?, updated_at = ? WHERE id = ? AND org_id = ?`,
      [Number(body.lat), Number(body.lng), now, now, id, ctx.orgId]
    );

    return { shipment: await db.queryOne('SELECT * FROM shipments WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });
}
