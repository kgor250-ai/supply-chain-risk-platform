import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import type { DatabaseSync } from 'node:sqlite';
import { resolveScopedSiteIds, sqlInPlaceholders } from '../auth/rbac.js';
import { AppError, type UserSessionContext } from './types.js';

export type ReportType =
  | 'exceptions'
  | 'supplier_performance'
  | 'inventory_position'
  | 'order_service'
  | 'warehouse_utilization'
  | 'freight_cost'
  | 'demand_supply'
  | 'project_performance';

export function buildScopedReport(
  db: DatabaseSync,
  ctx: UserSessionContext,
  params: {
    reportType: ReportType;
    siteId?: string;
    severity?: string;
    from?: string;
    to?: string;
  }
) {
  const siteIds = resolveScopedSiteIds(db, ctx, params.siteId, 'report');
  const placeholders = sqlInPlaceholders(siteIds);

  if (params.reportType === 'exceptions') {
    const args: string[] = [ctx.orgId, ...siteIds];
    let where = `WHERE e.org_id = ? AND e.site_id IN (${placeholders})`;
    if (params.severity && params.severity !== 'all') {
      const sevs = params.severity.split(',').map((s) => s.trim());
      where += ` AND e.severity IN (${sqlInPlaceholders(sevs)})`;
      args.push(...sevs);
    }
    const rows = db
      .prepare(
        `SELECT s.code AS site_code, e.exception_type, e.severity, e.status, COALESCE(p.sku, '-') AS sku,
                e.shortage_qty, e.title, e.first_seen, e.last_seen, COALESCE(u.display_name, 'Unassigned') AS owner
         FROM exceptions e
         JOIN sites s ON s.id = e.site_id
         LEFT JOIN products p ON p.id = e.product_id
         LEFT JOIN users u ON u.id = e.owner_id
         ${where}
         ORDER BY e.severity ASC, e.first_seen DESC`
      )
      .all(...args) as Array<Record<string, unknown>>;

    return {
      reportType: params.reportType,
      generatedAt: new Date().toISOString(),
      filters: { siteIds, severity: params.severity ?? 'all' },
      columns: ['site_code', 'exception_type', 'severity', 'status', 'sku', 'shortage_qty', 'title', 'owner', 'first_seen'],
      rows,
    };
  }

  if (params.reportType === 'inventory_position') {
    const rows = db
      .prepare(
        `SELECT s.code AS site_code, p.sku, p.name AS product_name, p.base_uom,
                sb.usable_qty, sb.reserved_qty, (sb.usable_qty - sb.reserved_qty) AS available_qty,
                sb.quarantined_qty, sb.inbound_qty, sb.safety_stock_qty, sb.protected_min_qty,
                ROUND(sb.usable_qty * p.unit_cost, 2) AS stock_value_inr, sb.as_of
         FROM stock_balances sb
         JOIN sites s ON s.id = sb.site_id
         JOIN products p ON p.id = sb.product_id
         WHERE sb.org_id = ? AND sb.site_id IN (${placeholders})
         ORDER BY s.code ASC, p.sku ASC`
      )
      .all(ctx.orgId, ...siteIds) as Array<Record<string, unknown>>;

    return {
      reportType: params.reportType,
      generatedAt: new Date().toISOString(),
      filters: { siteIds },
      columns: ['site_code', 'sku', 'product_name', 'usable_qty', 'reserved_qty', 'available_qty', 'quarantined_qty', 'inbound_qty', 'safety_stock_qty', 'stock_value_inr'],
      rows,
    };
  }

  if (params.reportType === 'supplier_performance') {
    const rows = db
      .prepare(
        `SELECT sup.supplier_code, sup.name, sup.qualification_status, sup.lead_time_days,
                sup.capacity_per_week, sup.otif_score, sup.quality_rate, sup.sample_size, sup.scorecard_period,
                COUNT(DISTINCT CASE WHEN po.site_id IN (${placeholders}) THEN po.id END) AS scoped_po_count
         FROM suppliers sup
         LEFT JOIN purchase_orders po ON po.supplier_id = sup.id AND po.org_id = sup.org_id
         WHERE sup.org_id = ? AND sup.active = 1
         GROUP BY sup.id
         ORDER BY sup.supplier_code ASC`
      )
      .all(...siteIds, ctx.orgId) as Array<Record<string, unknown>>;

    return {
      reportType: params.reportType,
      generatedAt: new Date().toISOString(),
      filters: { siteIds },
      columns: ['supplier_code', 'name', 'qualification_status', 'lead_time_days', 'capacity_per_week', 'otif_score', 'quality_rate', 'sample_size', 'scorecard_period', 'scoped_po_count'],
      rows,
    };
  }

  if (params.reportType === 'order_service') {
    const fromDate = (params.from ?? '2026-11-16').slice(0, 10);
    const toDate = (params.to ?? '2026-12-31').slice(0, 10);
    const rows = db
      .prepare(
        `SELECT po.po_number, s.code AS site_code, sup.supplier_code, po.status, p.sku,
                pol.ordered_qty, pol.received_accepted_qty,
                (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) AS remaining_qty,
                pol.original_due_date, pol.due_date, pol.completed_at, po.currency
         FROM purchase_order_lines pol
         JOIN purchase_orders po ON po.id = pol.po_id
         JOIN sites s ON s.id = po.site_id
         JOIN suppliers sup ON sup.id = po.supplier_id
         JOIN products p ON p.id = pol.product_id
         WHERE po.org_id = ? AND po.site_id IN (${placeholders})
           AND pol.due_date >= ? AND pol.due_date <= ?
         ORDER BY pol.due_date ASC, po.po_number ASC`
      )
      .all(ctx.orgId, ...siteIds, fromDate, toDate) as Array<Record<string, unknown>>;

    return {
      reportType: params.reportType,
      generatedAt: new Date().toISOString(),
      filters: { siteIds, from: fromDate, to: toDate },
      columns: ['po_number', 'site_code', 'supplier_code', 'status', 'sku', 'ordered_qty', 'received_accepted_qty', 'remaining_qty', 'original_due_date', 'due_date', 'completed_at'],
      rows,
    };
  }

  if (params.reportType === 'warehouse_utilization') {
    const rows = db
      .prepare(
        `SELECT w.code, w.name, s.code AS site_code, w.location, w.capacity_units, w.used_units,
                ROUND((w.used_units * 100.0) / MAX(w.capacity_units, 1), 1) AS utilization_pct, w.uom, w.manager_name
         FROM warehouses w
         JOIN sites s ON s.id = w.site_id
         WHERE w.org_id = ? AND w.site_id IN (${placeholders}) AND w.active = 1
         ORDER BY utilization_pct DESC`
      )
      .all(ctx.orgId, ...siteIds) as Array<Record<string, unknown>>;

    return {
      reportType: params.reportType,
      generatedAt: new Date().toISOString(),
      filters: { siteIds },
      columns: ['code', 'name', 'site_code', 'location', 'capacity_units', 'used_units', 'utilization_pct', 'uom', 'manager_name'],
      rows,
    };
  }

  if (params.reportType === 'freight_cost') {
    const rows = db
      .prepare(
        `SELECT sh.tracking_ref, s.code AS site_code, sh.carrier, sh.status, sh.freight_cost_inr,
                sh.eta, sh.last_milestone_at, COALESCE(po.po_number, '-') AS po_number
         FROM shipments sh
         JOIN sites s ON s.id = sh.site_id
         LEFT JOIN purchase_orders po ON po.id = sh.po_id
         WHERE sh.org_id = ? AND sh.site_id IN (${placeholders})
         ORDER BY sh.freight_cost_inr DESC`
      )
      .all(ctx.orgId, ...siteIds) as Array<Record<string, unknown>>;

    return {
      reportType: params.reportType,
      generatedAt: new Date().toISOString(),
      filters: { siteIds },
      columns: ['tracking_ref', 'site_code', 'carrier', 'status', 'freight_cost_inr', 'eta', 'last_milestone_at', 'po_number'],
      rows,
    };
  }

  if (params.reportType === 'demand_supply') {
    const rows = db
      .prepare(
        `SELECT s.code AS site_code, p.sku, p.name AS product_name,
                (sb.usable_qty - sb.reserved_qty) AS available_qty, sb.inbound_qty,
                COALESCE((SELECT SUM(d.quantity) FROM demand_observations d WHERE d.org_id = sb.org_id AND d.site_id = sb.site_id AND d.product_id = sb.product_id AND d.committed_flag = 1), 0) AS committed_demand_7d,
                ((sb.usable_qty - sb.reserved_qty) + sb.inbound_qty - COALESCE((SELECT SUM(d.quantity) FROM demand_observations d WHERE d.org_id = sb.org_id AND d.site_id = sb.site_id AND d.product_id = sb.product_id AND d.committed_flag = 1), 0)) AS net_position
         FROM stock_balances sb
         JOIN sites s ON s.id = sb.site_id
         JOIN products p ON p.id = sb.product_id
         WHERE sb.org_id = ? AND sb.site_id IN (${placeholders})
         ORDER BY net_position ASC`
      )
      .all(ctx.orgId, ...siteIds) as Array<Record<string, unknown>>;

    return {
      reportType: params.reportType,
      generatedAt: new Date().toISOString(),
      filters: { siteIds },
      columns: ['site_code', 'sku', 'product_name', 'available_qty', 'inbound_qty', 'committed_demand_7d', 'net_position'],
      rows,
    };
  }

  if (params.reportType === 'project_performance') {
    const rows = db
      .prepare(
        `SELECT pr.code, pr.name, s.code AS site_code, pr.government_dept, pr.status, pr.budget_inr,
                COALESCE((SELECT SUM(po.total_amount) FROM purchase_orders po WHERE po.project_id = pr.id), 0) AS committed_po_inr,
                pr.start_date, pr.end_date
         FROM projects pr
         JOIN sites s ON s.id = pr.site_id
         WHERE pr.org_id = ? AND pr.site_id IN (${placeholders})
         ORDER BY pr.start_date DESC`
      )
      .all(ctx.orgId, ...siteIds) as Array<Record<string, unknown>>;

    return {
      reportType: params.reportType,
      generatedAt: new Date().toISOString(),
      filters: { siteIds },
      columns: ['code', 'name', 'site_code', 'government_dept', 'status', 'budget_inr', 'committed_po_inr', 'start_date', 'end_date'],
      rows,
    };
  }

  throw new AppError(422, 'INVALID_REPORT_TYPE', `Unsupported report type: ${params.reportType}`);
}

export function reportToCsv(report: ReturnType<typeof buildScopedReport>): string {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = report.columns.join(',');
  const lines = report.rows.map((r) => report.columns.map((c) => esc(r[c])).join(','));
  return [header, ...lines].join('\n');
}

export async function reportToXlsxBuffer(report: ReturnType<typeof buildScopedReport>): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Apex Supply Chain Control Tower V1.0';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet(report.reportType.slice(0, 31));

  sheet.addRow([`Report: ${report.reportType}`, `Generated: ${report.generatedAt}`, `Filters: ${JSON.stringify(report.filters)}`]);
  sheet.addRow([]);
  const headerRow = sheet.addRow(report.columns);
  headerRow.font = { bold: true };
  for (const row of report.rows) {
    sheet.addRow(report.columns.map((c) => row[c] ?? ''));
  }
  sheet.columns.forEach((col) => {
    col.width = 20;
  });

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

export async function reportToPdfBuffer(report: ReturnType<typeof buildScopedReport>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(16).fillColor('#0F172A').text(`Apex Supply Chain V1.0 — ${report.reportType.replace(/_/g, ' ').toUpperCase()}`);
    doc.moveDown(0.3);
    doc.fontSize(9).fillColor('#475569').text(`Generated: ${report.generatedAt} | Filters: ${JSON.stringify(report.filters)}`);
    doc.moveDown(0.8);

    const cols = report.columns.slice(0, 7);
    const colWidth = 760 / Math.max(cols.length, 1);

    doc.fontSize(9).fillColor('#0F766E');
    let y = doc.y;
    cols.forEach((c, idx) => {
      doc.text(c, 36 + idx * colWidth, y, { width: colWidth - 6, ellipsis: true });
    });
    doc.moveDown(0.5);
    doc.moveTo(36, doc.y).lineTo(800, doc.y).stroke('#CBD5E1');
    doc.moveDown(0.4);

    doc.fontSize(8.5).fillColor('#0F172A');
    for (const row of report.rows.slice(0, 35)) {
      const rowY = doc.y;
      if (rowY > 520) {
        doc.addPage();
      }
      const curY = doc.y;
      cols.forEach((c, idx) => {
        doc.text(String(row[c] ?? '—'), 36 + idx * colWidth, curY, { width: colWidth - 6, ellipsis: true });
      });
      doc.moveDown(0.6);
    }

    doc.end();
  });
}
