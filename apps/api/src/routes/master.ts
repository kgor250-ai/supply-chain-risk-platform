import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { authenticateRequest, requireCapability, requireCsrf, resolveScopedSiteIds, sqlInPlaceholders } from '../auth/rbac.js';
import type { DbClient } from '../db/client.js';
import { recordAuditEvent } from '../domain/audit.js';
import { AppError } from '../domain/types.js';

export function registerMasterRoutes(app: FastifyInstance, db: DbClient) {
  app.get('/api/v1/products', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const q = ((req.query as Record<string, string>)?.search ?? '').trim().toLowerCase();
    let sql = 'SELECT * FROM products WHERE org_id = ? AND active = 1';
    const params: string[] = [ctx.orgId];
    if (q) {
      sql += ' AND (LOWER(sku) LIKE ? OR LOWER(name) LIKE ? OR LOWER(category) LIKE ?)';
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    sql += ' ORDER BY sku ASC';
    return { items: await db.queryAll(sql, params) };
  });

  app.post('/api/v1/products', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'products:write', 'product');
    const body = (req.body ?? {}) as {
      sku?: string;
      name?: string;
      category?: string;
      baseUom?: string;
      unitCost?: number;
      safetyStockDefault?: number;
    };
    if (!body.sku?.trim() || !body.name?.trim() || !body.category?.trim() || !body.baseUom?.trim()) {
      throw new AppError(422, 'VALIDATION_ERROR', 'sku, name, category, and baseUom are required.');
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    try {
      await db.execute(
        `INSERT INTO products (id, org_id, sku, name, category, base_uom, unit_cost, currency, safety_stock_default, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          id,
          ctx.orgId,
          body.sku.trim(),
          body.name.trim(),
          body.category.trim(),
          body.baseUom.trim(),
          Number(body.unitCost ?? 0),
          ctx.defaultCurrency,
          Number(body.safetyStockDefault ?? 10),
          now,
          now,
        ]
      );
    } catch {
      throw new AppError(409, 'DUPLICATE_SKU', `SKU ${body.sku} already exists.`);
    }
    await recordAuditEvent(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: 'PRODUCT_CREATED',
      entityType: 'product',
      entityId: id,
      outcome: 'SUCCESS',
      details: { sku: body.sku },
    });
    reply.code(201);
    return { product: await db.queryOne('SELECT * FROM products WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  app.patch('/api/v1/products/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'products:write', 'product');
    const { id } = req.params as { id: string };
    const existing = await db.queryOne<Record<string, unknown>>('SELECT * FROM products WHERE id = ? AND org_id = ?', [
      id,
      ctx.orgId,
    ]);
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Product not found.');
    const body = (req.body ?? {}) as { name?: string; category?: string; unitCost?: number; safetyStockDefault?: number };
    await db.execute(
      `UPDATE products SET name = ?, category = ?, unit_cost = ?, safety_stock_default = ?, updated_at = ?
       WHERE id = ? AND org_id = ?`,
      [
        body.name?.trim() || String(existing.name),
        body.category?.trim() || String(existing.category),
        body.unitCost !== undefined ? Number(body.unitCost) : Number(existing.unit_cost),
        body.safetyStockDefault !== undefined ? Number(body.safetyStockDefault) : Number(existing.safety_stock_default),
        new Date().toISOString(),
        id,
        ctx.orgId,
      ]
    );
    return { product: await db.queryOne('SELECT * FROM products WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  app.get('/api/v1/suppliers', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const query = req.query as { qualification?: string; search?: string; siteId?: string };
    const siteIds = await resolveScopedSiteIds(db, ctx, query.siteId, 'supplier');
    const placeholders = sqlInPlaceholders(siteIds);

    const params: string[] = [...siteIds, ctx.orgId];
    let where = 'WHERE sup.org_id = ? AND sup.active = 1';
    if (query.qualification && query.qualification !== 'all') {
      where += ' AND sup.qualification_status = ?';
      params.push(query.qualification);
    }
    if (query.search?.trim()) {
      const q = `%${query.search.trim().toLowerCase()}%`;
      where += ' AND (LOWER(sup.supplier_code) LIKE ? OR LOWER(sup.name) LIKE ?)';
      params.push(q, q);
    }

    const items = await db.queryAll(
      `SELECT sup.*,
              COUNT(DISTINCT CASE WHEN po.site_id IN (${placeholders}) THEN po.id END) AS open_po_count,
              COUNT(DISTINCT si.id) AS item_count
       FROM suppliers sup
       LEFT JOIN purchase_orders po ON po.supplier_id = sup.id AND po.status IN ('Issued', 'Acknowledged', 'Partially Received')
       LEFT JOIN supplier_items si ON si.supplier_id = sup.id
       ${where}
       GROUP BY sup.id
       ORDER BY sup.supplier_code ASC`,
      params
    );

    return { items };
  });

  app.get('/api/v1/suppliers/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    const { id } = req.params as { id: string };
    const supplier = await db.queryOne<Record<string, unknown>>('SELECT * FROM suppliers WHERE id = ? AND org_id = ?', [
      id,
      ctx.orgId,
    ]);
    if (!supplier) throw new AppError(404, 'NOT_FOUND', 'Supplier not found.');

    const siteIds = await resolveScopedSiteIds(db, ctx, undefined, 'supplier');
    const placeholders = sqlInPlaceholders(siteIds);

    const items = await db.queryAll(
      `SELECT si.*, p.sku, p.name AS product_name, p.base_uom
       FROM supplier_items si
       JOIN products p ON p.id = si.product_id
       WHERE si.supplier_id = ? AND si.org_id = ?
       ORDER BY p.sku ASC`,
      [id, ctx.orgId]
    );

    const lateLines = await db.queryAll(
      `SELECT po.id AS po_id, po.po_number, s.code AS site_code, p.sku, pol.due_date, pol.original_due_date,
              (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) AS remaining_qty,
              po.status
       FROM purchase_order_lines pol
       JOIN purchase_orders po ON po.id = pol.po_id
       JOIN sites s ON s.id = po.site_id
       JOIN products p ON p.id = pol.product_id
       WHERE po.supplier_id = ? AND po.org_id = ? AND po.site_id IN (${placeholders})
         AND po.status IN ('Issued', 'Acknowledged', 'Partially Received')
       ORDER BY pol.due_date ASC`,
      [id, ctx.orgId, ...siteIds]
    );

    return { supplier, items, openLines: lateLines };
  });

  app.post('/api/v1/suppliers', async (req, reply) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'suppliers:write', 'supplier');
    const body = (req.body ?? {}) as {
      supplierCode?: string;
      name?: string;
      qualificationStatus?: string;
      leadTimeDays?: number;
      capacityPerWeek?: number;
    };
    if (!body.supplierCode?.trim() || !body.name?.trim()) {
      throw new AppError(422, 'VALIDATION_ERROR', 'supplierCode and name are required.');
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    try {
      await db.execute(
        `INSERT INTO suppliers (id, org_id, supplier_code, name, qualification_status, lead_time_days, capacity_per_week, scorecard_period, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'New supplier (no completed POs)', 1, ?, ?)`,
        [
          id,
          ctx.orgId,
          body.supplierCode.trim(),
          body.name.trim(),
          body.qualificationStatus ?? 'PENDING_AUDIT',
          Number(body.leadTimeDays ?? 7),
          Number(body.capacityPerWeek ?? 200),
          now,
          now,
        ]
      );
    } catch {
      throw new AppError(409, 'DUPLICATE_SUPPLIER', `Supplier code ${body.supplierCode.trim()} already exists.`);
    }

    await recordAuditEvent(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: 'SUPPLIER_CREATED',
      entityType: 'supplier',
      entityId: id,
      outcome: 'SUCCESS',
      details: { supplierCode: body.supplierCode },
    });

    reply.code(201);
    return { supplier: await db.queryOne('SELECT * FROM suppliers WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  app.patch('/api/v1/suppliers/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'suppliers:write', 'supplier');
    const { id } = req.params as { id: string };
    const existing = await db.queryOne<Record<string, unknown>>('SELECT * FROM suppliers WHERE id = ? AND org_id = ?', [
      id,
      ctx.orgId,
    ]);
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'Supplier not found.');

    const body = (req.body ?? {}) as {
      name?: string;
      qualificationStatus?: string;
      leadTimeDays?: number;
      capacityPerWeek?: number;
    };
    await db.execute(
      `UPDATE suppliers
       SET name = ?, qualification_status = ?, lead_time_days = ?, capacity_per_week = ?, updated_at = ?
       WHERE id = ? AND org_id = ?`,
      [
        body.name?.trim() || String(existing.name),
        body.qualificationStatus ?? String(existing.qualification_status),
        body.leadTimeDays !== undefined ? Number(body.leadTimeDays) : Number(existing.lead_time_days),
        body.capacityPerWeek !== undefined ? Number(body.capacityPerWeek) : Number(existing.capacity_per_week),
        new Date().toISOString(),
        id,
        ctx.orgId,
      ]
    );
    return { supplier: await db.queryOne('SELECT * FROM suppliers WHERE id = ? AND org_id = ?', [id, ctx.orgId]) };
  });

  app.delete('/api/v1/suppliers/:id', async (req) => {
    const ctx = await authenticateRequest(db, req);
    requireCsrf(req, ctx);
    await requireCapability(db, ctx, 'suppliers:write', 'supplier');
    const { id } = req.params as { id: string };
    const openPos = await db.queryOne<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM purchase_orders WHERE supplier_id = ? AND org_id = ? AND status NOT IN ('Received', 'Completed', 'Cancelled')",
      [id, ctx.orgId]
    );
    if (Number(openPos?.cnt ?? 0) > 0) {
      throw new AppError(409, 'SUPPLIER_HAS_OPEN_POS', 'Cannot remove supplier with open purchase orders.');
    }
    await db.execute('UPDATE suppliers SET active = 0, updated_at = ? WHERE id = ? AND org_id = ?', [
      new Date().toISOString(),
      id,
      ctx.orgId,
    ]);
    return { deleted: true, id };
  });
}
