import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../db/connection.js';
import { recordAuditEvent } from './audit.js';
import { AppError, type UserSessionContext } from './types.js';
import { assertRecordSiteAccess, resolveScopedSiteIds, sqlInPlaceholders } from '../auth/rbac.js';

export type StockBucket = 'usable' | 'reserved' | 'quarantined' | 'inbound';

export function ensureStockBalanceRow(
  db: DatabaseSync,
  orgId: string,
  siteId: string,
  productId: string,
  asOf: string
): void {
  const existing = db
    .prepare('SELECT id FROM stock_balances WHERE org_id = ? AND site_id = ? AND product_id = ?')
    .get(orgId, siteId, productId) as { id: string } | undefined;
  if (!existing) {
    const product = db
      .prepare('SELECT safety_stock_default FROM products WHERE id = ? AND org_id = ?')
      .get(productId, orgId) as { safety_stock_default: number } | undefined;
    const safety = product?.safety_stock_default ?? 0;
    db.prepare(
      `INSERT INTO stock_balances (
        id, org_id, site_id, product_id, usable_qty, reserved_qty, quarantined_qty, inbound_qty,
        safety_stock_qty, protected_min_qty, as_of, updated_at
      ) VALUES (?, ?, ?, ?, 0, 0, 0, 0, ?, ?, ?, ?)`
    ).run(crypto.randomUUID(), orgId, siteId, productId, safety, safety, asOf, asOf);
  }
}

export function applyStockEvent(
  db: DatabaseSync,
  params: {
    orgId: string;
    siteId: string;
    productId: string;
    bucket: StockBucket;
    delta: number;
    reason: string;
    eventTime: string;
    sourceKey: string;
    actorId: string;
  }
): { eventId: string; balance: Record<string, unknown>; duplicate: boolean } {
  const existingEvent = db
    .prepare('SELECT id FROM stock_events WHERE org_id = ? AND source_key = ?')
    .get(params.orgId, params.sourceKey) as { id: string } | undefined;

  if (existingEvent) {
    const balance = db
      .prepare('SELECT * FROM stock_balances WHERE org_id = ? AND site_id = ? AND product_id = ?')
      .get(params.orgId, params.siteId, params.productId) as Record<string, unknown>;
    return { eventId: existingEvent.id, balance, duplicate: true };
  }

  ensureStockBalanceRow(db, params.orgId, params.siteId, params.productId, params.eventTime);

  const bal = db
    .prepare('SELECT * FROM stock_balances WHERE org_id = ? AND site_id = ? AND product_id = ?')
    .get(params.orgId, params.siteId, params.productId) as {
    id: string;
    usable_qty: number;
    reserved_qty: number;
    quarantined_qty: number;
    inbound_qty: number;
  };

  let usable = bal.usable_qty;
  let reserved = bal.reserved_qty;
  let quarantined = bal.quarantined_qty;
  let inbound = bal.inbound_qty;

  if (params.bucket === 'usable') usable += params.delta;
  if (params.bucket === 'reserved') reserved += params.delta;
  if (params.bucket === 'quarantined') quarantined += params.delta;
  if (params.bucket === 'inbound') inbound += params.delta;

  if (usable < 0 || reserved < 0 || quarantined < 0 || inbound < 0) {
    throw new AppError(
      422,
      'NEGATIVE_STOCK_FORBIDDEN',
      `Stock adjustment would produce a negative ${params.bucket} balance.`
    );
  }
  if (reserved > usable) {
    throw new AppError(
      422,
      'RESERVATION_EXCEEDS_USABLE',
      `Reserved quantity (${reserved}) cannot exceed usable on-hand (${usable}).`
    );
  }

  const eventId = crypto.randomUUID();
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO stock_events (
      id, org_id, site_id, product_id, bucket, delta, reason, event_time, source_key, actor_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    eventId,
    params.orgId,
    params.siteId,
    params.productId,
    params.bucket,
    params.delta,
    params.reason,
    params.eventTime,
    params.sourceKey,
    params.actorId,
    now
  );

  db.prepare(
    `UPDATE stock_balances
     SET usable_qty = ?, reserved_qty = ?, quarantined_qty = ?, inbound_qty = ?, as_of = ?, updated_at = ?
     WHERE id = ?`
  ).run(usable, reserved, quarantined, inbound, params.eventTime, now, bal.id);

  const updated = db
    .prepare('SELECT * FROM stock_balances WHERE id = ?')
    .get(bal.id) as Record<string, unknown>;

  return { eventId, balance: updated, duplicate: false };
}

export function listInventory(
  db: DatabaseSync,
  ctx: UserSessionContext,
  query: {
    siteId?: string;
    search?: string;
    availability?: string;
    limit?: number;
  }
) {
  const siteIds = resolveScopedSiteIds(db, ctx, query.siteId, 'inventory');
  const limit = Math.min(Math.max(Number(query.limit ?? 50), 1), 100);
  const placeholders = sqlInPlaceholders(siteIds);
  const params: (string | number)[] = [ctx.orgId, ...siteIds];
  let where = `WHERE sb.org_id = ? AND sb.site_id IN (${placeholders})`;

  if (query.search?.trim()) {
    const q = `%${query.search.trim().toLowerCase()}%`;
    where += ` AND (LOWER(p.sku) LIKE ? OR LOWER(p.name) LIKE ? OR LOWER(s.code) LIKE ?)`;
    params.push(q, q, q);
  }

  if (query.availability === 'shortage') {
    where += ` AND (sb.usable_qty - sb.reserved_qty) < sb.safety_stock_qty`;
  } else if (query.availability === 'quarantined') {
    where += ` AND sb.quarantined_qty > 0`;
  }

  params.push(limit);

  const rows = db
    .prepare(
      `SELECT
        sb.*,
        (sb.usable_qty - sb.reserved_qty) AS available_qty,
        (sb.usable_qty + sb.quarantined_qty) AS physical_qty,
        s.code AS site_code,
        s.name AS site_name,
        p.sku,
        p.name AS product_name,
        p.category,
        p.base_uom,
        p.unit_cost,
        p.currency
      FROM stock_balances sb
      JOIN sites s ON s.id = sb.site_id
      JOIN products p ON p.id = sb.product_id
      ${where}
      ORDER BY s.code ASC, p.sku ASC
      LIMIT ?`
    )
    .all(...params) as Array<Record<string, unknown>>;

  return {
    items: rows,
    asOf: rows[0]?.as_of ?? null,
    scopeSites: siteIds,
  };
}

export function getInventoryLedger(
  db: DatabaseSync,
  ctx: UserSessionContext,
  siteId: string,
  productId: string
) {
  assertRecordSiteAccess(db, ctx, ctx.orgId, siteId, 'inventory', `${siteId}:${productId}`);
  const balance = db
    .prepare(
      `SELECT sb.*, (sb.usable_qty - sb.reserved_qty) AS available_qty, (sb.usable_qty + sb.quarantined_qty) AS physical_qty,
              s.code AS site_code, s.name AS site_name, p.sku, p.name AS product_name, p.base_uom, p.unit_cost, p.currency
       FROM stock_balances sb
       JOIN sites s ON s.id = sb.site_id
       JOIN products p ON p.id = sb.product_id
       WHERE sb.org_id = ? AND sb.site_id = ? AND sb.product_id = ?`
    )
    .get(ctx.orgId, siteId, productId) as Record<string, unknown> | undefined;

  if (!balance) {
    throw new AppError(404, 'NOT_FOUND', 'Stock balance not found for SKU and site.');
  }

  const events = db
    .prepare(
      `SELECT se.*, u.display_name AS actor_name
       FROM stock_events se
       LEFT JOIN users u ON u.id = se.actor_id
       WHERE se.org_id = ? AND se.site_id = ? AND se.product_id = ?
       ORDER BY se.event_time DESC, se.created_at DESC
       LIMIT 100`
    )
    .all(ctx.orgId, siteId, productId) as Array<Record<string, unknown>>;

  return { balance, events };
}

export function postInventoryAdjustment(
  db: DatabaseSync,
  ctx: UserSessionContext,
  input: {
    siteId: string;
    productId: string;
    bucket: StockBucket;
    delta: number;
    reason: string;
    sourceKey?: string;
    releaseQuarantine?: boolean;
  }
) {
  assertRecordSiteAccess(db, ctx, ctx.orgId, input.siteId, 'inventory_adjustment', input.productId);
  if (!input.reason?.trim()) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Adjustment reason is required.', {
      reason: 'Provide an operational reason for the stock event.',
    });
  }
  if (!Number.isFinite(input.delta) || input.delta === 0) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Delta must be a non-zero number.', {
      delta: 'Enter a non-zero quantity.',
    });
  }

  return withTransaction(db, () => {
    const now = new Date().toISOString();
    const baseKey = input.sourceKey ?? `adj:${ctx.userId}:${crypto.randomUUID()}`;

    if (input.releaseQuarantine && input.delta > 0) {
      applyStockEvent(db, {
        orgId: ctx.orgId,
        siteId: input.siteId,
        productId: input.productId,
        bucket: 'quarantined',
        delta: -input.delta,
        reason: `Quarantine release: ${input.reason.trim()}`,
        eventTime: now,
        sourceKey: `${baseKey}:q_out`,
        actorId: ctx.userId,
      });
      const res = applyStockEvent(db, {
        orgId: ctx.orgId,
        siteId: input.siteId,
        productId: input.productId,
        bucket: 'usable',
        delta: input.delta,
        reason: `Quarantine release: ${input.reason.trim()}`,
        eventTime: now,
        sourceKey: `${baseKey}:u_in`,
        actorId: ctx.userId,
      });
      recordAuditEvent(db, {
        orgId: ctx.orgId,
        siteId: input.siteId,
        actorId: ctx.userId,
        action: 'INVENTORY_QUARANTINE_RELEASE',
        entityType: 'stock_balance',
        entityId: `${input.siteId}:${input.productId}`,
        outcome: 'SUCCESS',
        details: { qty: input.delta, reason: input.reason },
      });
      return res;
    }

    const res = applyStockEvent(db, {
      orgId: ctx.orgId,
      siteId: input.siteId,
      productId: input.productId,
      bucket: input.bucket,
      delta: input.delta,
      reason: input.reason.trim(),
      eventTime: now,
      sourceKey: baseKey,
      actorId: ctx.userId,
    });

    recordAuditEvent(db, {
      orgId: ctx.orgId,
      siteId: input.siteId,
      actorId: ctx.userId,
      action: 'INVENTORY_ADJUSTED',
      entityType: 'stock_balance',
      entityId: `${input.siteId}:${input.productId}`,
      outcome: 'SUCCESS',
      details: { bucket: input.bucket, delta: input.delta, reason: input.reason },
    });

    return res;
  });
}
