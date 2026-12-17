import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { authenticateRequest, requireCapability, requireCsrf } from '../auth/rbac.js';
import { checkIdempotency, saveIdempotencyResult } from '../domain/idempotency.js';
import { getInventoryLedger, listInventory, postInventoryAdjustment, type StockBucket } from '../domain/inventory.js';
import { addShipmentMilestone, createShipment, getShipmentDetail, listShipments } from '../domain/logistics.js';
import {
  createPurchaseOrder,
  getPurchaseOrderDetail,
  listPurchaseOrders,
  postReceipt,
  transitionPurchaseOrder,
} from '../domain/procurement.js';

export function registerOperationsRoutes(app: FastifyInstance, db: DatabaseSync) {
  // Procurement
  app.get('/api/v1/purchase-orders', async (req) => {
    const ctx = authenticateRequest(db, req);
    const q = req.query as Record<string, string>;
    return listPurchaseOrders(db, ctx, {
      siteId: q.site_id,
      status: q.status,
      search: q.search,
      overdueOnly: q.overdue === 'true',
      otifScope: q.otif === 'true',
      from: q.from,
      to: q.to,
      limit: q.limit ? Number(q.limit) : undefined,
    });
  });

  app.get('/api/v1/purchase-orders/:id', async (req) => {
    const ctx = authenticateRequest(db, req);
    const { id } = req.params as { id: string };
    return getPurchaseOrderDetail(db, ctx, id);
  });

  app.post('/api/v1/purchase-orders', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'po:write', 'purchase_order');
    const body = req.body as {
      siteId: string;
      supplierId: string;
      currency?: string;
      notes?: string;
      lines: Array<{ productId: string; orderedQty: number; unitCost: number; dueDate: string }>;
    };
    const res = createPurchaseOrder(db, ctx, body);
    reply.code(201);
    return res;
  });

  app.post('/api/v1/purchase-orders/:id/transitions', async (req) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    const { id } = req.params as { id: string };
    const body = req.body as {
      action: 'issue' | 'acknowledge' | 'cancel' | 'update_due_date';
      expectedRevision: number;
      reason?: string;
      newDueDate?: string;
      lineId?: string;
    };
    const cap = body.action === 'acknowledge' ? 'po:acknowledge' : 'po:write';
    requireCapability(db, ctx, cap, 'purchase_order', id);
    return transitionPurchaseOrder(db, ctx, id, body);
  });

  // Receipts (Idempotency-Key required)
  app.post('/api/v1/receipts', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'receipts:post', 'receipt');
    const body = req.body as {
      siteId: string;
      poId: string;
      receiptRef: string;
      receivedAt: string;
      notes?: string;
      lines: Array<{ poLineId: string; acceptedQty: number; quarantinedQty?: number }>;
    };

    const idem = checkIdempotency(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      routeKey: 'POST:/api/v1/receipts',
      idempotencyKey: req.headers['idempotency-key'] as string | undefined,
      payload: body,
    });
    if (idem.hit) {
      reply.code(idem.status);
      return idem.body;
    }

    const res = postReceipt(db, ctx, body);
    saveIdempotencyResult(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      routeKey: 'POST:/api/v1/receipts',
      idempotencyKey: idem.key,
      requestHash: idem.hash,
      status: 201,
      body: res,
    });
    reply.code(201);
    return res;
  });

  // Inventory
  app.get('/api/v1/inventory', async (req) => {
    const ctx = authenticateRequest(db, req);
    const q = req.query as Record<string, string>;
    return listInventory(db, ctx, {
      siteId: q.site_id,
      search: q.search,
      availability: q.availability,
      limit: q.limit ? Number(q.limit) : undefined,
    });
  });

  app.get('/api/v1/inventory/:siteId/:productId', async (req) => {
    const ctx = authenticateRequest(db, req);
    const { siteId, productId } = req.params as { siteId: string; productId: string };
    return getInventoryLedger(db, ctx, siteId, productId);
  });

  app.post('/api/v1/inventory/adjustments', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'inventory:adjust', 'inventory');
    const body = req.body as {
      siteId: string;
      productId: string;
      bucket: StockBucket;
      delta: number;
      reason: string;
      releaseQuarantine?: boolean;
    };

    const idem = checkIdempotency(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      routeKey: 'POST:/api/v1/inventory/adjustments',
      idempotencyKey: req.headers['idempotency-key'] as string | undefined,
      payload: body,
    });
    if (idem.hit) {
      reply.code(idem.status);
      return idem.body;
    }

    const res = postInventoryAdjustment(db, ctx, {
      ...body,
      sourceKey: `adj:${ctx.userId}:${idem.key}`,
    });
    saveIdempotencyResult(db, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      routeKey: 'POST:/api/v1/inventory/adjustments',
      idempotencyKey: idem.key,
      requestHash: idem.hash,
      status: 201,
      body: res,
    });
    reply.code(201);
    return res;
  });

  // Logistics & Shipments
  app.get('/api/v1/shipments', async (req) => {
    const ctx = authenticateRequest(db, req);
    const q = req.query as Record<string, string>;
    return listShipments(db, ctx, {
      siteId: q.site_id,
      status: q.status,
      search: q.search,
      limit: q.limit ? Number(q.limit) : undefined,
    });
  });

  app.get('/api/v1/shipments/:id', async (req) => {
    const ctx = authenticateRequest(db, req);
    const { id } = req.params as { id: string };
    return getShipmentDetail(db, ctx, id);
  });

  app.post('/api/v1/shipments', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'shipments:write', 'shipment');
    const body = req.body as {
      siteId: string;
      poId?: string;
      carrier: string;
      trackingRef: string;
      eta: string;
      lines: Array<{ productId: string; poLineId?: string; qty: number }>;
    };
    const res = createShipment(db, ctx, body);
    reply.code(201);
    return res;
  });

  app.post('/api/v1/shipments/:id/milestones', async (req, reply) => {
    const ctx = authenticateRequest(db, req);
    requireCsrf(req, ctx);
    requireCapability(db, ctx, 'shipments:write', 'shipment');
    const { id } = req.params as { id: string };
    const body = req.body as {
      eventType: 'Planned' | 'Dispatched' | 'In Transit' | 'Delivered' | 'Cancelled' | 'Delay Notice' | 'Customs Hold';
      eventTime: string;
      sourceReference: string;
      location?: string;
      evidenceRef?: string;
      notes?: string;
      updatedEta?: string;
    };
    const res = addShipmentMilestone(db, ctx, id, body);
    reply.code(201);
    return res;
  });
}
