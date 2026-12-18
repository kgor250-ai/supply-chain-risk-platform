import crypto from 'node:crypto';
import type { DbClient } from '../db/client.js';
import { recordAuditEvent } from './audit.js';
import { applyStockEvent } from './inventory.js';
import { AppError, type UserSessionContext } from './types.js';

export type ImportEntityType =
  | 'products'
  | 'suppliers'
  | 'inventory_opening'
  | 'purchase_orders'
  | 'receipts'
  | 'shipments'
  | 'demand_history';

export const CSV_TEMPLATES: Record<
  ImportEntityType,
  { requiredColumns: string[]; sampleCsv: string; description: string }
> = {
  products: {
    requiredColumns: ['sku', 'name', 'category', 'base_uom'],
    description: 'Master product catalog (load before stock, POs, or demand)',
    sampleCsv:
      'sku,name,category,base_uom,unit_cost,currency\nSKU-BLT-305,High-Tensile Flange Bolt M12,Fasteners,EA,145,INR\nSKU-BRG-420,Precision Spindle Bearing 420,Mechanical Bearings,EA,2400,INR\n',
  },
  suppliers: {
    requiredColumns: ['supplier_code', 'name', 'qualification_status'],
    description: 'Supplier master with qualification status (QUALIFIED, CONDITIONAL, PENDING_AUDIT, DISQUALIFIED)',
    sampleCsv:
      'supplier_code,name,qualification_status,lead_time_days,capacity_per_week\nSUP-RJP,Rajputana Precision Alloys,QUALIFIED,5,250\n',
  },
  inventory_opening: {
    requiredColumns: ['external_id', 'site_code', 'sku', 'usable_qty', 'reserved_qty', 'quarantined_qty', 'as_of'],
    description: 'Dated opening stock baseline per site and SKU (ISO 8601 as_of)',
    sampleCsv:
      'external_id,site_code,sku,usable_qty,reserved_qty,quarantined_qty,as_of\nOPEN-BLR-305,BLR-01,SKU-BLT-305,120,20,0,2026-12-15T06:00:00Z\n',
  },
  purchase_orders: {
    requiredColumns: [
      'external_id',
      'po_number',
      'line_no',
      'site_code',
      'supplier_code',
      'sku',
      'ordered_qty',
      'unit_cost',
      'currency',
      'due_date',
      'status',
    ],
    description: 'Purchase order headers and lines (dates in YYYY-MM-DD site-local business date)',
    sampleCsv:
      'external_id,po_number,line_no,site_code,supplier_code,sku,ordered_qty,unit_cost,currency,due_date,status\nIMP-PO-201-1,PO-2026-201,1,BLR-01,SUP-KRN,SKU-BLT-305,150,145,INR,2026-12-22,Issued\n',
  },
  receipts: {
    requiredColumns: ['external_id', 'po_external_id', 'accepted_qty', 'quarantined_qty', 'received_at'],
    description: 'Inbound receipts matched by PO external_id or PO number',
    sampleCsv:
      'external_id,po_external_id,accepted_qty,quarantined_qty,received_at\nIMP-RCPT-201,IMP-PO-201-1,50,0,2026-12-15T07:00:00Z\n',
  },
  shipments: {
    requiredColumns: ['external_id', 'po_external_id', 'carrier', 'tracking_ref', 'eta', 'status'],
    description: 'Inbound shipments and tracking milestones',
    sampleCsv:
      'external_id,po_external_id,carrier,tracking_ref,eta,status\nIMP-SHP-201,IMP-PO-201-1,BlueDart Freight,BD-2026-8841,2026-12-21T14:00:00Z,In Transit\n',
  },
  demand_history: {
    requiredColumns: ['external_id', 'site_code', 'sku', 'period_start', 'quantity'],
    description: 'Daily demand observations (YYYY-MM-DD)',
    sampleCsv:
      'external_id,site_code,sku,period_start,quantity\nDEM-BLR-305-1,BLR-01,SKU-BLT-305,2026-12-14,18\n',
  },
};

export function parseCsvText(csvText: string): { headers: string[]; rows: Array<Record<string, string>> } {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    throw new AppError(422, 'EMPTY_CSV', 'CSV payload is empty.');
  }
  if (lines.length > 2001) {
    throw new AppError(422, 'ROW_LIMIT_EXCEEDED', 'CSV batch exceeds maximum 2,000 rows for V0.1 pilot.');
  }

  const parseLine = (line: string): string[] => {
    const out: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    out.push(current.trim());
    return out;
  };

  const headers = parseLine(lines[0]).map((h) => h.trim());
  const rows: Array<Record<string, string>> = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = parseLine(lines[i]);
    const rec: Record<string, string> = {};
    headers.forEach((h, idx) => {
      rec[h] = vals[idx] ?? '';
    });
    rows.push(rec);
  }
  return { headers, rows };
}

async function validateRow(
  db: DbClient,
  ctx: UserSessionContext,
  entityType: ImportEntityType,
  row: Record<string, string>
): Promise<{
  status: 'ACCEPTED' | 'DUPLICATE' | 'REJECTED';
  sourceKey: string | null;
  error?: string;
  normalized?: Record<string, unknown>;
}> {
  const required = CSV_TEMPLATES[entityType].requiredColumns;
  for (const col of required) {
    if (!row[col] || row[col].trim() === '') {
      return { status: 'REJECTED', sourceKey: row.external_id || null, error: `Missing required field "${col}".` };
    }
  }

  if (entityType === 'products') {
    const sku = row.sku.trim();
    const existing = await db.queryOne('SELECT id FROM products WHERE org_id = ? AND sku = ?', [ctx.orgId, sku]);
    const unitCost = row.unit_cost ? Number(row.unit_cost) : 0;
    if (!Number.isFinite(unitCost) || unitCost < 0) {
      return { status: 'REJECTED', sourceKey: sku, error: 'unit_cost must be a non-negative number.' };
    }
    return {
      status: existing ? 'DUPLICATE' : 'ACCEPTED',
      sourceKey: `product:${sku}`,
      normalized: {
        sku,
        name: row.name,
        category: row.category,
        base_uom: row.base_uom,
        unit_cost: unitCost,
        currency: row.currency || ctx.defaultCurrency,
      },
    };
  }

  if (entityType === 'suppliers') {
    const code = row.supplier_code.trim();
    const validQual = ['QUALIFIED', 'CONDITIONAL', 'PENDING_AUDIT', 'DISQUALIFIED'];
    if (!validQual.includes(row.qualification_status)) {
      return { status: 'REJECTED', sourceKey: code, error: `Invalid qualification_status "${row.qualification_status}".` };
    }
    const existing = await db.queryOne('SELECT id FROM suppliers WHERE org_id = ? AND supplier_code = ?', [
      ctx.orgId,
      code,
    ]);
    return {
      status: existing ? 'DUPLICATE' : 'ACCEPTED',
      sourceKey: `supplier:${code}`,
      normalized: {
        supplier_code: code,
        name: row.name,
        qualification_status: row.qualification_status,
        lead_time_days: Number(row.lead_time_days || 7),
        capacity_per_week: Number(row.capacity_per_week || 200),
      },
    };
  }

  if (entityType === 'inventory_opening') {
    const site = await db.queryOne<{ id: string }>('SELECT id FROM sites WHERE org_id = ? AND code = ?', [
      ctx.orgId,
      row.site_code,
    ]);
    if (!site) return { status: 'REJECTED', sourceKey: row.external_id, error: `Unknown site_code "${row.site_code}".` };
    if (!ctx.grantedSiteIds.includes(site.id)) {
      return { status: 'REJECTED', sourceKey: row.external_id, error: `No site permission for "${row.site_code}".` };
    }
    const prod = await db.queryOne<{ id: string }>('SELECT id FROM products WHERE org_id = ? AND sku = ?', [
      ctx.orgId,
      row.sku,
    ]);
    if (!prod) return { status: 'REJECTED', sourceKey: row.external_id, error: `Unknown SKU "${row.sku}".` };
    const usable = Number(row.usable_qty);
    const reserved = Number(row.reserved_qty);
    const quarantined = Number(row.quarantined_qty);
    if ([usable, reserved, quarantined].some((n) => !Number.isFinite(n) || n < 0)) {
      return { status: 'REJECTED', sourceKey: row.external_id, error: 'Stock quantities must be non-negative numbers.' };
    }
    if (reserved > usable) {
      return { status: 'REJECTED', sourceKey: row.external_id, error: 'reserved_qty cannot exceed usable_qty.' };
    }
    const sourceKey = `imp_open:${row.external_id}`;
    const dup = await db.queryOne('SELECT id FROM stock_events WHERE org_id = ? AND source_key = ?', [
      ctx.orgId,
      `${sourceKey}:usable`,
    ]);
    return {
      status: dup ? 'DUPLICATE' : 'ACCEPTED',
      sourceKey,
      normalized: {
        site_id: site.id,
        product_id: prod.id,
        usable_qty: usable,
        reserved_qty: reserved,
        quarantined_qty: quarantined,
        as_of: row.as_of,
      },
    };
  }

  if (entityType === 'purchase_orders') {
    const site = await db.queryOne<{ id: string }>('SELECT id FROM sites WHERE org_id = ? AND code = ?', [
      ctx.orgId,
      row.site_code,
    ]);
    if (!site) return { status: 'REJECTED', sourceKey: row.external_id, error: `Unknown site_code "${row.site_code}".` };
    if (!ctx.grantedSiteIds.includes(site.id)) {
      return { status: 'REJECTED', sourceKey: row.external_id, error: `No site permission for "${row.site_code}".` };
    }
    const sup = await db.queryOne<{ id: string }>('SELECT id FROM suppliers WHERE org_id = ? AND supplier_code = ?', [
      ctx.orgId,
      row.supplier_code,
    ]);
    if (!sup) {
      return { status: 'REJECTED', sourceKey: row.external_id, error: `Unknown supplier_code "${row.supplier_code}".` };
    }
    const prod = await db.queryOne<{ id: string }>('SELECT id FROM products WHERE org_id = ? AND sku = ?', [
      ctx.orgId,
      row.sku,
    ]);
    if (!prod) return { status: 'REJECTED', sourceKey: row.external_id, error: `Unknown SKU "${row.sku}".` };
    const qty = Number(row.ordered_qty);
    const cost = Number(row.unit_cost);
    const lineNo = Number(row.line_no);
    if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(cost) || cost < 0 || !Number.isInteger(lineNo) || lineNo <= 0) {
      return { status: 'REJECTED', sourceKey: row.external_id, error: 'Invalid ordered_qty, unit_cost, or line_no.' };
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.due_date)) {
      return { status: 'REJECTED', sourceKey: row.external_id, error: 'due_date must be YYYY-MM-DD.' };
    }
    const existingPo = await db.queryOne<{ id: string }>('SELECT id FROM purchase_orders WHERE org_id = ? AND po_number = ?', [
      ctx.orgId,
      row.po_number,
    ]);
    const dupLine = existingPo
      ? await db.queryOne('SELECT id FROM purchase_order_lines WHERE po_id = ? AND line_no = ?', [existingPo.id, lineNo])
      : undefined;
    return {
      status: dupLine ? 'DUPLICATE' : 'ACCEPTED',
      sourceKey: `imp_po:${row.external_id}`,
      normalized: {
        external_id: row.external_id,
        po_number: row.po_number,
        line_no: lineNo,
        site_id: site.id,
        supplier_id: sup.id,
        product_id: prod.id,
        ordered_qty: qty,
        unit_cost: cost,
        currency: row.currency,
        due_date: row.due_date,
        status: ['Draft', 'Issued', 'Acknowledged'].includes(row.status) ? row.status : 'Issued',
      },
    };
  }

  if (entityType === 'receipts') {
    const accepted = Number(row.accepted_qty);
    const quarantined = Number(row.quarantined_qty);
    if (!Number.isFinite(accepted) || accepted < 0 || !Number.isFinite(quarantined) || quarantined < 0 || accepted + quarantined <= 0) {
      return { status: 'REJECTED', sourceKey: row.external_id, error: 'accepted_qty + quarantined_qty must be positive.' };
    }
    const poLine = await db.queryOne<{
      id: string;
      po_id: string;
      product_id: string;
      site_id: string;
      remaining_qty: number;
    }>(
      `SELECT pol.id, pol.po_id, pol.product_id, po.site_id,
              (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) AS remaining_qty
       FROM purchase_order_lines pol
       JOIN purchase_orders po ON po.id = pol.po_id
       WHERE po.org_id = ? AND (po.source_ref = ? OR po.po_number = ?)`,
      [ctx.orgId, row.po_external_id, row.po_external_id]
    );
    if (!poLine) {
      return { status: 'REJECTED', sourceKey: row.external_id, error: `PO reference "${row.po_external_id}" not found.` };
    }
    if (accepted + quarantined > poLine.remaining_qty) {
      return {
        status: 'REJECTED',
        sourceKey: row.external_id,
        error: `Receipt quantity exceeds remaining PO open quantity (${poLine.remaining_qty}).`,
      };
    }
    const dup = await db.queryOne('SELECT id FROM receipts WHERE org_id = ? AND receipt_ref = ?', [
      ctx.orgId,
      row.external_id,
    ]);
    return {
      status: dup ? 'DUPLICATE' : 'ACCEPTED',
      sourceKey: `imp_rcpt:${row.external_id}`,
      normalized: { ...poLine, receipt_ref: row.external_id, accepted_qty: accepted, quarantined_qty: quarantined, received_at: row.received_at },
    };
  }

  if (entityType === 'shipments') {
    const po = await db.queryOne<{ id: string; site_id: string }>(
      'SELECT id, site_id FROM purchase_orders WHERE org_id = ? AND (source_ref = ? OR po_number = ?)',
      [ctx.orgId, row.po_external_id, row.po_external_id]
    );
    if (!po) {
      return { status: 'REJECTED', sourceKey: row.external_id, error: `PO reference "${row.po_external_id}" not found.` };
    }
    const dup = await db.queryOne('SELECT id FROM shipments WHERE org_id = ? AND tracking_ref = ?', [
      ctx.orgId,
      row.tracking_ref,
    ]);
    return {
      status: dup ? 'DUPLICATE' : 'ACCEPTED',
      sourceKey: `imp_shp:${row.external_id}`,
      normalized: { po_id: po.id, site_id: po.site_id, carrier: row.carrier, tracking_ref: row.tracking_ref, eta: row.eta, status: row.status },
    };
  }

  // demand_history
  const site = await db.queryOne<{ id: string }>('SELECT id FROM sites WHERE org_id = ? AND code = ?', [
    ctx.orgId,
    row.site_code,
  ]);
  if (!site) return { status: 'REJECTED', sourceKey: row.external_id, error: `Unknown site_code "${row.site_code}".` };
  const prod = await db.queryOne<{ id: string }>('SELECT id FROM products WHERE org_id = ? AND sku = ?', [
    ctx.orgId,
    row.sku,
  ]);
  if (!prod) return { status: 'REJECTED', sourceKey: row.external_id, error: `Unknown SKU "${row.sku}".` };
  const qty = Number(row.quantity);
  if (!Number.isFinite(qty) || qty < 0) {
    return { status: 'REJECTED', sourceKey: row.external_id, error: 'quantity must be non-negative.' };
  }
  const dup = await db.queryOne('SELECT id FROM demand_observations WHERE org_id = ? AND source_key = ?', [
    ctx.orgId,
    `imp_dem:${row.external_id}`,
  ]);
  return {
    status: dup ? 'DUPLICATE' : 'ACCEPTED',
    sourceKey: `imp_dem:${row.external_id}`,
    normalized: { site_id: site.id, product_id: prod.id, period_start: row.period_start, quantity: qty },
  };
}

export async function createImportPreview(
  db: DbClient,
  ctx: UserSessionContext,
  input: {
    entityType: ImportEntityType;
    filename: string;
    source: string;
    csvText: string;
    predecessorBatchId?: string;
  }
) {
  if (!(input.entityType in CSV_TEMPLATES)) {
    throw new AppError(422, 'UNSUPPORTED_ENTITY_TYPE', `Unsupported import type "${input.entityType}".`);
  }
  const { headers, rows } = parseCsvText(input.csvText);
  const checksum = crypto.createHash('sha256').update(input.csvText).digest('hex');

  const batchId = await db.transaction(async (tx) => {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    let acceptedCount = 0;
    let duplicateCount = 0;
    let rejectedCount = 0;
    let totalUnits = 0;
    const valueByCurrency: Record<string, number> = {};

    const evaluated = [];
    for (let idx = 0; idx < rows.length; idx++) {
      const row = rows[idx];
      const res = await validateRow(tx, ctx, input.entityType, row);
      if (res.status === 'ACCEPTED') {
        acceptedCount++;
        const qty = Number(row.ordered_qty ?? row.usable_qty ?? row.accepted_qty ?? row.quantity ?? 0);
        const cost = Number(row.unit_cost ?? 0);
        const cur = row.currency || ctx.defaultCurrency;
        if (Number.isFinite(qty)) totalUnits += qty;
        if (Number.isFinite(qty) && Number.isFinite(cost) && cost > 0) {
          valueByCurrency[cur] = (valueByCurrency[cur] ?? 0) + qty * cost;
        }
      } else if (res.status === 'DUPLICATE') {
        duplicateCount++;
      } else {
        rejectedCount++;
      }
      evaluated.push({ rowNumber: idx + 1, raw: row, ...res });
    }

    const reconciliation = {
      headers,
      lineCount: rows.length,
      acceptedCount,
      duplicateCount,
      rejectedCount,
      totalUnits,
      valueByCurrency,
    };

    await tx.execute(
      `INSERT INTO import_batches (
        id, org_id, entity_type, filename, source, schema_version, checksum, status, revision,
        total_rows, accepted_rows, duplicate_rows, rejected_rows, committed_rows, predecessor_batch_id,
        reconciliation_json, uploaded_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'v1', ?, 'PREVIEWED', 1, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      [
        id,
        ctx.orgId,
        input.entityType,
        input.filename,
        input.source,
        checksum,
        rows.length,
        acceptedCount,
        duplicateCount,
        rejectedCount,
        input.predecessorBatchId ?? null,
        JSON.stringify(reconciliation),
        ctx.userId,
        now,
        now,
      ]
    );

    for (const r of evaluated) {
      await tx.execute(
        `INSERT INTO import_rows (id, batch_id, row_number, raw_json, normalized_json, status, error_message, source_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          id,
          r.rowNumber,
          JSON.stringify(r.raw),
          r.normalized ? JSON.stringify(r.normalized) : null,
          r.status,
          r.error ?? null,
          r.sourceKey,
        ]
      );
    }

    await recordAuditEvent(tx, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: 'IMPORT_BATCH_PREVIEWED',
      entityType: 'import_batch',
      entityId: id,
      outcome: 'SUCCESS',
      details: { entityType: input.entityType, totalRows: rows.length, acceptedCount, duplicateCount, rejectedCount },
    });

    return id;
  });

  return getImportBatchDetail(db, ctx, batchId);
}

export async function getImportBatchDetail(
  db: DbClient,
  ctx: UserSessionContext,
  batchId: string
) {
  const batch = await db.queryOne<Record<string, unknown>>(
    `SELECT ib.*, u.display_name AS uploaded_by_name
     FROM import_batches ib
     LEFT JOIN users u ON u.id = ib.uploaded_by
     WHERE ib.id = ? AND ib.org_id = ?`,
    [batchId, ctx.orgId]
  );
  if (!batch) throw new AppError(404, 'NOT_FOUND', 'Import batch not found.');

  const rows = await db.queryAll<Record<string, unknown>>(
    'SELECT * FROM import_rows WHERE batch_id = ? ORDER BY row_number ASC',
    [batchId]
  );

  return {
    batch: {
      ...batch,
      reconciliation: batch.reconciliation_json ? JSON.parse(batch.reconciliation_json as string) : null,
    },
    rows: rows.map((r) => ({
      ...r,
      raw: JSON.parse(r.raw_json as string),
      normalized: r.normalized_json ? JSON.parse(r.normalized_json as string) : null,
    })),
  };
}

export async function listImportBatches(db: DbClient, ctx: UserSessionContext) {
  const batches = await db.queryAll<Record<string, unknown>>(
    `SELECT ib.*, u.display_name AS uploaded_by_name
     FROM import_batches ib
     LEFT JOIN users u ON u.id = ib.uploaded_by
     WHERE ib.org_id = ?
     ORDER BY ib.created_at DESC
     LIMIT 50`,
    [ctx.orgId]
  );
  return {
    items: batches.map((b) => ({
      ...b,
      reconciliation: b.reconciliation_json ? JSON.parse(b.reconciliation_json as string) : null,
    })),
  };
}

export async function commitImportBatch(
  db: DbClient,
  ctx: UserSessionContext,
  batchId: string,
  expectedRevision: number
) {
  let alreadyCommitted = false;
  await db.transaction(async (tx) => {
    const batch = await tx.queryOne<{
      id: string;
      entity_type: ImportEntityType;
      status: string;
      revision: number;
      accepted_rows: number;
      rejected_rows: number;
    }>('SELECT * FROM import_batches WHERE id = ? AND org_id = ?', [batchId, ctx.orgId]);

    if (!batch) throw new AppError(404, 'NOT_FOUND', 'Import batch not found.');
    if (batch.revision !== expectedRevision) {
      throw new AppError(409, 'STALE_REVISION', 'Batch revision changed. Reload batch before committing.');
    }
    if (batch.status === 'COMMITTED') {
      alreadyCommitted = true;
      return;
    }

    const rows = await tx.queryAll<{ id: string; normalized_json: string; source_key: string }>(
      "SELECT * FROM import_rows WHERE batch_id = ? AND status = 'ACCEPTED' ORDER BY row_number ASC",
      [batchId]
    );

    const now = new Date().toISOString();
    let committed = 0;

    for (const r of rows) {
      const data = JSON.parse(r.normalized_json) as Record<string, unknown>;
      if (batch.entity_type === 'products') {
        await tx.execute(
          `INSERT INTO products (id, org_id, sku, name, category, base_uom, unit_cost, currency, safety_stock_default, active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 10, 1, ?, ?)
           ON CONFLICT DO NOTHING`,
          [
            crypto.randomUUID(),
            ctx.orgId,
            data.sku as string,
            data.name as string,
            data.category as string,
            data.base_uom as string,
            Number(data.unit_cost ?? 0),
            (data.currency as string) || ctx.defaultCurrency,
            now,
            now,
          ]
        );
      } else if (batch.entity_type === 'suppliers') {
        await tx.execute(
          `INSERT INTO suppliers (id, org_id, supplier_code, name, qualification_status, lead_time_days, capacity_per_week, active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
           ON CONFLICT DO NOTHING`,
          [
            crypto.randomUUID(),
            ctx.orgId,
            data.supplier_code as string,
            data.name as string,
            data.qualification_status as string,
            Number(data.lead_time_days ?? 7),
            Number(data.capacity_per_week ?? 200),
            now,
            now,
          ]
        );
      } else if (batch.entity_type === 'inventory_opening') {
        const usable = Number(data.usable_qty);
        const reserved = Number(data.reserved_qty);
        const quarantined = Number(data.quarantined_qty);
        const asOf = data.as_of as string;
        if (usable > 0) {
          await applyStockEvent(tx, {
            orgId: ctx.orgId,
            siteId: data.site_id as string,
            productId: data.product_id as string,
            bucket: 'usable',
            delta: usable,
            reason: `CSV opening baseline (${r.source_key})`,
            eventTime: asOf,
            sourceKey: `${r.source_key}:usable`,
            actorId: ctx.userId,
          });
        }
        if (reserved > 0) {
          await applyStockEvent(tx, {
            orgId: ctx.orgId,
            siteId: data.site_id as string,
            productId: data.product_id as string,
            bucket: 'reserved',
            delta: reserved,
            reason: `CSV opening reserved (${r.source_key})`,
            eventTime: asOf,
            sourceKey: `${r.source_key}:reserved`,
            actorId: ctx.userId,
          });
        }
        if (quarantined > 0) {
          await applyStockEvent(tx, {
            orgId: ctx.orgId,
            siteId: data.site_id as string,
            productId: data.product_id as string,
            bucket: 'quarantined',
            delta: quarantined,
            reason: `CSV opening quarantined (${r.source_key})`,
            eventTime: asOf,
            sourceKey: `${r.source_key}:quarantined`,
            actorId: ctx.userId,
          });
        }
      } else if (batch.entity_type === 'purchase_orders') {
        let po = await tx.queryOne<{ id: string }>('SELECT id FROM purchase_orders WHERE org_id = ? AND po_number = ?', [
          ctx.orgId,
          data.po_number as string,
        ]);
        if (!po) {
          const poId = crypto.randomUUID();
          await tx.execute(
            `INSERT INTO purchase_orders (id, org_id, site_id, supplier_id, po_number, status, ordered_at, currency, source_ref, revision, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
            [
              poId,
              ctx.orgId,
              data.site_id as string,
              data.supplier_id as string,
              data.po_number as string,
              data.status as string,
              now,
              data.currency as string,
              data.external_id as string,
              ctx.userId,
              now,
              now,
            ]
          );
          po = { id: poId };
        }
        await tx.execute(
          `INSERT INTO purchase_order_lines (id, org_id, po_id, line_no, product_id, ordered_qty, received_accepted_qty, received_quarantined_qty, cancelled_qty, unit_cost, due_date, original_due_date, promised_date, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?)`,
          [
            crypto.randomUUID(),
            ctx.orgId,
            po.id,
            Number(data.line_no),
            data.product_id as string,
            Number(data.ordered_qty),
            Number(data.unit_cost),
            data.due_date as string,
            data.due_date as string,
            data.due_date as string,
            now,
            now,
          ]
        );
        if ((data.status as string) !== 'Draft') {
          await applyStockEvent(tx, {
            orgId: ctx.orgId,
            siteId: data.site_id as string,
            productId: data.product_id as string,
            bucket: 'inbound',
            delta: Number(data.ordered_qty),
            reason: `CSV imported PO ${data.po_number}`,
            eventTime: now,
            sourceKey: `${r.source_key}:inbound`,
            actorId: ctx.userId,
          });
        }
      } else if (batch.entity_type === 'receipts') {
        const accepted = Number(data.accepted_qty);
        const quarantined = Number(data.quarantined_qty);
        const totalReceiving = accepted + quarantined;
        const poLine = await tx.queryOne<{
          id: string;
          po_id: string;
          product_id: string;
          ordered_qty: number;
          received_accepted_qty: number;
          received_quarantined_qty: number;
          cancelled_qty: number;
        }>(
          'SELECT id, po_id, product_id, ordered_qty, received_accepted_qty, received_quarantined_qty, cancelled_qty FROM purchase_order_lines WHERE id = ?',
          [data.id as string]
        );
        if (!poLine) throw new AppError(404, 'NOT_FOUND', 'PO line not found during receipt import commit.');
        const remaining = poLine.ordered_qty - poLine.received_accepted_qty - poLine.received_quarantined_qty - poLine.cancelled_qty;
        if (totalReceiving > remaining) {
          throw new AppError(422, 'OVER_RECEIPT_FORBIDDEN', `Imported receipt exceeds remaining open quantity (${remaining}).`);
        }
        const rcptId = crypto.randomUUID();
        await tx.execute(
          `INSERT INTO receipts (id, org_id, site_id, po_id, receipt_ref, received_at, posted_by, status, notes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'POSTED', 'CSV import receipt', ?)`,
          [rcptId, ctx.orgId, data.site_id as string, poLine.po_id, data.receipt_ref as string, data.received_at as string, ctx.userId, now]
        );
        await tx.execute(
          `INSERT INTO receipt_lines (id, org_id, receipt_id, po_line_id, product_id, accepted_qty, quarantined_qty, expected_qty, event_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [crypto.randomUUID(), ctx.orgId, rcptId, poLine.id, poLine.product_id, accepted, quarantined, remaining, r.source_key, now]
        );
        const newRem = remaining - totalReceiving;
        await tx.execute(
          `UPDATE purchase_order_lines
           SET received_accepted_qty = received_accepted_qty + ?,
               received_quarantined_qty = received_quarantined_qty + ?,
               completed_at = CASE WHEN ? = 0 THEN ? ELSE completed_at END,
               updated_at = ?
           WHERE id = ?`,
          [accepted, quarantined, newRem, data.received_at as string, now, poLine.id]
        );
        await applyStockEvent(tx, {
          orgId: ctx.orgId,
          siteId: data.site_id as string,
          productId: poLine.product_id,
          bucket: 'inbound',
          delta: -totalReceiving,
          reason: `CSV receipt ${data.receipt_ref}`,
          eventTime: data.received_at as string,
          sourceKey: `${r.source_key}:inbound`,
          actorId: ctx.userId,
        });
        if (accepted > 0) {
          await applyStockEvent(tx, {
            orgId: ctx.orgId,
            siteId: data.site_id as string,
            productId: poLine.product_id,
            bucket: 'usable',
            delta: accepted,
            reason: `CSV accepted receipt ${data.receipt_ref}`,
            eventTime: data.received_at as string,
            sourceKey: `${r.source_key}:usable`,
            actorId: ctx.userId,
          });
        }
        if (quarantined > 0) {
          await applyStockEvent(tx, {
            orgId: ctx.orgId,
            siteId: data.site_id as string,
            productId: poLine.product_id,
            bucket: 'quarantined',
            delta: quarantined,
            reason: `CSV quarantined receipt ${data.receipt_ref}`,
            eventTime: data.received_at as string,
            sourceKey: `${r.source_key}:quarantined`,
            actorId: ctx.userId,
          });
        }
        const remLines = await tx.queryAll<{ rem: number }>(
          'SELECT (ordered_qty - received_accepted_qty - received_quarantined_qty - cancelled_qty) AS rem FROM purchase_order_lines WHERE po_id = ?',
          [poLine.po_id]
        );
        const nextPoStatus = remLines.every((l) => Number(l.rem) <= 0) ? 'Received' : 'Partially Received';
        await tx.execute('UPDATE purchase_orders SET status = ?, revision = revision + 1, updated_at = ? WHERE id = ?', [
          nextPoStatus,
          now,
          poLine.po_id,
        ]);
      } else if (batch.entity_type === 'shipments') {
        const shpId = crypto.randomUUID();
        const validStatus = ['Planned', 'Dispatched', 'In Transit', 'Delivered', 'Cancelled'].includes(String(data.status))
          ? String(data.status)
          : 'In Transit';
        await tx.execute(
          `INSERT INTO shipments (id, org_id, site_id, po_id, carrier, tracking_ref, eta, status, last_milestone_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT DO NOTHING`,
          [
            shpId,
            ctx.orgId,
            data.site_id as string,
            data.po_id as string,
            data.carrier as string,
            data.tracking_ref as string,
            data.eta as string,
            validStatus,
            now,
            now,
            now,
          ]
        );
        await tx.execute(
          `INSERT INTO shipment_events (id, org_id, shipment_id, event_type, event_time, ingested_at, source_key, location, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'CSV Import', 'Imported carrier milestone')
           ON CONFLICT DO NOTHING`,
          [crypto.randomUUID(), ctx.orgId, shpId, validStatus, now, now, `${r.source_key}:ev`]
        );
      } else if (batch.entity_type === 'demand_history') {
        await tx.execute(
          `INSERT INTO demand_observations (id, org_id, site_id, product_id, period_start, quantity, committed_flag, stockout_flag, source_key, as_of)
           VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
           ON CONFLICT DO NOTHING`,
          [
            crypto.randomUUID(),
            ctx.orgId,
            data.site_id as string,
            data.product_id as string,
            data.period_start as string,
            Number(data.quantity),
            r.source_key,
            now,
          ]
        );
      }

      await tx.execute("UPDATE import_rows SET status = 'COMMITTED' WHERE id = ?", [r.id]);
      committed++;
    }

    const nextStatus = batch.rejected_rows > 0 ? 'PARTIAL_COMMIT' : 'COMMITTED';
    await tx.execute('UPDATE import_batches SET status = ?, committed_rows = ?, revision = revision + 1, updated_at = ? WHERE id = ?', [
      nextStatus,
      committed,
      now,
      batchId,
    ]);

    await recordAuditEvent(tx, {
      orgId: ctx.orgId,
      actorId: ctx.userId,
      action: 'IMPORT_BATCH_COMMITTED',
      entityType: 'import_batch',
      entityId: batchId,
      outcome: 'SUCCESS',
      details: { committedRows: committed, status: nextStatus },
    });
  });

  if (alreadyCommitted) {
    return getImportBatchDetail(db, ctx, batchId);
  }
  return getImportBatchDetail(db, ctx, batchId);
}
