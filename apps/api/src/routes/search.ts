import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { authenticateRequest, resolveScopedSiteIds, sqlInPlaceholders } from '../auth/rbac.js';

export interface GlobalSearchHit {
  id: string;
  module: 'Exception' | 'Purchase Order' | 'Inventory' | 'Supplier' | 'Shipment' | 'Project' | 'Company' | 'Warehouse';
  title: string;
  subtitle: string;
  status: string;
  path: string;
}

export function registerSearchRoutes(app: FastifyInstance, db: DatabaseSync) {
  app.get('/api/v1/search', async (req) => {
    const ctx = authenticateRequest(db, req);
    const queryObj = (req.query ?? {}) as { q?: string; site_id?: string; limit?: string };
    const rawQ = (queryObj.q ?? '').trim();
    if (!rawQ) {
      return { query: '', total: 0, items: [] as GlobalSearchHit[] };
    }

    const q = `%${rawQ.toLowerCase()}%`;
    const qCompact = `%${rawQ.toLowerCase().replace(/[-\s]/g, '')}%`;
    const siteIds = resolveScopedSiteIds(db, ctx, queryObj.site_id, 'search');
    const placeholders = sqlInPlaceholders(siteIds);
    const perGroupLimit = Math.min(Math.max(Number(queryObj.limit ?? 5), 1), 15);
    const hits: GlobalSearchHit[] = [];

    // 1. Purchase Orders
    const pos = db
      .prepare(
        `SELECT po.id, po.po_number, po.status, s.code AS site_code, sup.name AS supplier_name
         FROM purchase_orders po
         JOIN sites s ON s.id = po.site_id
         JOIN suppliers sup ON sup.id = po.supplier_id
         WHERE po.org_id = ? AND po.site_id IN (${placeholders})
           AND (
             LOWER(po.po_number) LIKE ?
             OR LOWER(po.status) LIKE ?
             OR LOWER(sup.name) LIKE ?
             OR LOWER(sup.supplier_code) LIKE ?
             OR EXISTS (
               SELECT 1 FROM purchase_order_lines pol
               JOIN products p ON p.id = pol.product_id
               WHERE pol.po_id = po.id AND (LOWER(p.sku) LIKE ? OR REPLACE(LOWER(p.sku), '-', '') LIKE ? OR LOWER(p.name) LIKE ?)
             )
           )
         ORDER BY po.ordered_at DESC
         LIMIT ?`
      )
      .all(ctx.orgId, ...siteIds, q, q, q, q, q, qCompact, q, perGroupLimit) as Array<{
      id: string;
      po_number: string;
      status: string;
      site_code: string;
      supplier_name: string;
    }>;
    for (const po of pos) {
      hits.push({
        id: `po-${po.id}`,
        module: 'Purchase Order',
        title: `${po.po_number} · ${po.supplier_name}`,
        subtitle: `Site ${po.site_code}`,
        status: po.status,
        path: `/procurement/${po.id}`,
      });
    }

    // 2. Exceptions / Risks
    const excs = db
      .prepare(
        `SELECT e.id, e.title, e.exception_type, e.severity, e.status, s.code AS site_code, COALESCE(p.sku, '') AS sku
         FROM exceptions e
         JOIN sites s ON s.id = e.site_id
         LEFT JOIN products p ON p.id = e.product_id
         WHERE e.org_id = ? AND e.site_id IN (${placeholders})
           AND (
             LOWER(e.title) LIKE ?
             OR LOWER(e.summary) LIKE ?
             OR LOWER(e.exception_type) LIKE ?
             OR LOWER(e.severity) LIKE ?
             OR LOWER(e.status) LIKE ?
             OR LOWER(COALESCE(p.sku, '')) LIKE ?
             OR REPLACE(LOWER(COALESCE(p.sku, '')), '-', '') LIKE ?
           )
         ORDER BY e.last_seen DESC
         LIMIT ?`
      )
      .all(ctx.orgId, ...siteIds, q, q, q, q, q, q, qCompact, perGroupLimit) as Array<{
      id: string;
      title: string;
      exception_type: string;
      severity: string;
      status: string;
      site_code: string;
      sku: string;
    }>;
    for (const e of excs) {
      hits.push({
        id: `exc-${e.id}`,
        module: 'Exception',
        title: e.title,
        subtitle: `${e.site_code} · ${e.severity} · ${e.exception_type}${e.sku ? ` · ${e.sku}` : ''}`,
        status: e.status,
        path: `/exceptions/${e.id}`,
      });
    }

    // 3. Inventory & Products
    const invs = db
      .prepare(
        `SELECT sb.site_id, sb.product_id, (sb.usable_qty - sb.reserved_qty) AS available_qty,
                s.code AS site_code, p.sku, p.name AS product_name, p.category, p.base_uom
         FROM stock_balances sb
         JOIN sites s ON s.id = sb.site_id
         JOIN products p ON p.id = sb.product_id
         WHERE sb.org_id = ? AND sb.site_id IN (${placeholders})
           AND (LOWER(p.sku) LIKE ? OR REPLACE(LOWER(p.sku), '-', '') LIKE ? OR LOWER(p.name) LIKE ? OR LOWER(p.category) LIKE ? OR LOWER(s.code) LIKE ?)
         ORDER BY s.code ASC, p.sku ASC
         LIMIT ?`
      )
      .all(ctx.orgId, ...siteIds, q, qCompact, q, q, q, perGroupLimit) as Array<{
      site_id: string;
      product_id: string;
      available_qty: number;
      site_code: string;
      sku: string;
      product_name: string;
      category: string;
      base_uom: string;
    }>;
    for (const inv of invs) {
      hits.push({
        id: `inv-${inv.site_id}-${inv.product_id}`,
        module: 'Inventory',
        title: `${inv.sku} — ${inv.product_name}`,
        subtitle: `${inv.site_code} · ${inv.category} · ${inv.available_qty} ${inv.base_uom} available`,
        status: 'ACTIVE',
        path: `/inventory?site_id=${encodeURIComponent(inv.site_id)}&search=${encodeURIComponent(inv.sku)}`,
      });
    }

    // 4. Suppliers
    const sups = db
      .prepare(
        `SELECT id, supplier_code, name, qualification_status, lead_time_days
         FROM suppliers
         WHERE org_id = ? AND active = 1
           AND (LOWER(supplier_code) LIKE ? OR LOWER(name) LIKE ? OR LOWER(qualification_status) LIKE ?)
         ORDER BY supplier_code ASC
         LIMIT ?`
      )
      .all(ctx.orgId, q, q, q, perGroupLimit) as Array<{
      id: string;
      supplier_code: string;
      name: string;
      qualification_status: string;
      lead_time_days: number;
    }>;
    for (const sup of sups) {
      hits.push({
        id: `sup-${sup.id}`,
        module: 'Supplier',
        title: `${sup.supplier_code} — ${sup.name}`,
        subtitle: `Lead time ${sup.lead_time_days}d`,
        status: sup.qualification_status,
        path: `/suppliers/${sup.id}`,
      });
    }

    // 5. Shipments
    const shps = db
      .prepare(
        `SELECT sh.id, sh.tracking_ref, sh.carrier, sh.status, s.code AS site_code
         FROM shipments sh
         JOIN sites s ON s.id = sh.site_id
         WHERE sh.org_id = ? AND sh.site_id IN (${placeholders})
           AND (LOWER(sh.tracking_ref) LIKE ? OR LOWER(sh.carrier) LIKE ? OR LOWER(sh.status) LIKE ? OR LOWER(s.code) LIKE ?)
         ORDER BY sh.eta ASC
         LIMIT ?`
      )
      .all(ctx.orgId, ...siteIds, q, q, q, q, perGroupLimit) as Array<{
      id: string;
      tracking_ref: string;
      carrier: string;
      status: string;
      site_code: string;
    }>;
    for (const sh of shps) {
      hits.push({
        id: `shp-${sh.id}`,
        module: 'Shipment',
        title: `${sh.tracking_ref} — ${sh.carrier}`,
        subtitle: `Destination ${sh.site_code}`,
        status: sh.status,
        path: `/shipments/${sh.id}`,
      });
    }

    // 6. Projects & Companies
    const prjs = db
      .prepare(
        `SELECT p.id, p.code, p.name, p.location, p.status, s.code AS site_code
         FROM projects p
         JOIN sites s ON s.id = p.site_id
         WHERE p.org_id = ? AND p.site_id IN (${placeholders})
           AND (LOWER(p.code) LIKE ? OR LOWER(p.name) LIKE ? OR LOWER(p.location) LIKE ? OR LOWER(COALESCE(p.government_dept, '')) LIKE ?)
         LIMIT ?`
      )
      .all(ctx.orgId, ...siteIds, q, q, q, q, perGroupLimit) as Array<{
      id: string;
      code: string;
      name: string;
      location: string;
      status: string;
      site_code: string;
    }>;
    for (const pr of prjs) {
      hits.push({
        id: `prj-${pr.id}`,
        module: 'Project',
        title: `${pr.code} — ${pr.name}`,
        subtitle: `${pr.site_code} · ${pr.location}`,
        status: pr.status,
        path: `/organizations?tab=projects&search=${encodeURIComponent(pr.code)}`,
      });
    }

    const comps = db
      .prepare(
        `SELECT id, name, org_type, city, state, verification_status
         FROM companies
         WHERE org_id = ?
           AND (LOWER(name) LIKE ? OR LOWER(COALESCE(gstin, '')) LIKE ? OR LOWER(city) LIKE ? OR LOWER(org_type) LIKE ?)
         LIMIT ?`
      )
      .all(ctx.orgId, q, q, q, q, perGroupLimit) as Array<{
      id: string;
      name: string;
      org_type: string;
      city: string;
      state: string;
      verification_status: string;
    }>;
    for (const c of comps) {
      hits.push({
        id: `comp-${c.id}`,
        module: 'Company',
        title: c.name,
        subtitle: `${c.org_type} · ${c.city}, ${c.state}`,
        status: c.verification_status,
        path: `/organizations?search=${encodeURIComponent(c.name)}`,
      });
    }

    // 7. Warehouses
    const whs = db
      .prepare(
        `SELECT w.id, w.site_id, w.code, w.name, w.location, s.code AS site_code
         FROM warehouses w
         JOIN sites s ON s.id = w.site_id
         WHERE w.org_id = ? AND w.site_id IN (${placeholders}) AND w.active = 1
           AND (LOWER(w.code) LIKE ? OR LOWER(w.name) LIKE ? OR LOWER(w.location) LIKE ?)
         LIMIT ?`
      )
      .all(ctx.orgId, ...siteIds, q, q, q, perGroupLimit) as Array<{
      id: string;
      site_id: string;
      code: string;
      name: string;
      location: string;
      site_code: string;
    }>;
    for (const w of whs) {
      hits.push({
        id: `wh-${w.id}`,
        module: 'Warehouse',
        title: `${w.code} — ${w.name}`,
        subtitle: `${w.site_code} · ${w.location}`,
        status: 'ACTIVE',
        path: `/warehouses?site_id=${encodeURIComponent(w.site_id)}&search=${encodeURIComponent(w.code)}`,
      });
    }

    return {
      query: rawQ,
      total: hits.length,
      items: hits.slice(0, 20),
    };
  });
}
