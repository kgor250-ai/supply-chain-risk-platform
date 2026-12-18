import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { hashPassword } from '../auth/session.js';
import { config } from '../config.js';
import { generateBaselineForecast } from '../domain/forecasting.js';
import { runRiskScan } from '../domain/risk.js';
import type { UserSessionContext } from '../domain/types.js';
import { getDb, runMigrations, withTransaction } from './connection.js';
import { seedV1Enterprise } from './seed_v1.js';

function dateStr(offsetFromAsOf: number): string {
  const base = new Date(config.demoAsOf);
  base.setUTCDate(base.getUTCDate() + offsetFromAsOf);
  return base.toISOString().slice(0, 10);
}

export function seedDatabase(db: DatabaseSync): { seeded: boolean; summary: Record<string, number> } {
  runMigrations(db);

  const existingOrg = db.prepare("SELECT id FROM organizations WHERE slug = 'apex-pilot'").get() as
    | { id: string }
    | undefined;
  if (existingOrg) {
    seedV1Enterprise(db);
    return { seeded: false, summary: { alreadySeeded: 1 } };
  }

  const now = config.demoAsOf;
  const orgId = 'org-apex-pilot';
  const pwHash = hashPassword('PilotDemo!2026');

  const sites = [
    { id: 'site-blr-01', code: 'BLR-01', name: 'Bengaluru Main Plant', type: 'PLANT' },
    { id: 'site-pun-02', code: 'PUN-02', name: 'Pune Regional Hub', type: 'WAREHOUSE' },
    { id: 'site-che-03', code: 'CHE-03', name: 'Chennai Depot', type: 'DEPOT' },
  ];

  const users = [
    {
      id: 'user-admin',
      email: 'admin@apex-pilot.local',
      name: 'Rohan Kulkarni (Platform Admin)',
      role: 'platform_admin',
      canApprove: 0,
      limit: 0,
      sites: ['site-blr-01', 'site-pun-02', 'site-che-03'],
    },
    {
      id: 'user-planner',
      email: 'planner@apex-pilot.local',
      name: 'Meera Iyer (Supply Planner)',
      role: 'planner',
      canApprove: 0,
      limit: 0,
      sites: ['site-blr-01', 'site-pun-02'],
    },
    {
      id: 'user-buyer',
      email: 'buyer@apex-pilot.local',
      name: 'Arjun Nair (Senior Buyer)',
      role: 'buyer',
      canApprove: 0,
      limit: 0,
      sites: ['site-blr-01', 'site-pun-02'],
    },
    {
      id: 'user-warehouse',
      email: 'warehouse@apex-pilot.local',
      name: 'Vikram Gowda (Warehouse Operator)',
      role: 'warehouse_operator',
      canApprove: 0,
      limit: 0,
      sites: ['site-blr-01'],
    },
    {
      id: 'user-logistics',
      email: 'logistics@apex-pilot.local',
      name: 'Priya Menon (Logistics Coordinator)',
      role: 'logistics_coordinator',
      canApprove: 0,
      limit: 0,
      sites: ['site-blr-01', 'site-pun-02'],
    },
    {
      id: 'user-approver',
      email: 'approver@apex-pilot.local',
      name: 'Kavita Deshmukh (Operations Approver)',
      role: 'operations_approver',
      canApprove: 1,
      limit: 500000,
      sites: ['site-blr-01', 'site-pun-02'],
    },
    {
      id: 'user-senior-approver',
      email: 'senior.approver@apex-pilot.local',
      name: 'Suresh Subramanian (VP Operations Approver)',
      role: 'operations_approver',
      canApprove: 1,
      limit: 2500000,
      sites: ['site-blr-01', 'site-pun-02', 'site-che-03'],
    },
    {
      id: 'user-analyst',
      email: 'analyst@apex-pilot.local',
      name: 'Neha Verma (Supply Chain Analyst)',
      role: 'analyst',
      canApprove: 0,
      limit: 0,
      sites: ['site-blr-01', 'site-pun-02'],
    },
    {
      id: 'user-blr-buyer',
      email: 'blr.buyer@apex-pilot.local',
      name: 'Karthik Rao (BLR-01 Restricted Buyer)',
      role: 'buyer',
      canApprove: 0,
      limit: 0,
      sites: ['site-blr-01'],
    },
    {
      id: 'user-che-analyst',
      email: 'che.analyst@apex-pilot.local',
      name: 'Divya Krishnan (CHE-03 Restricted Analyst)',
      role: 'analyst',
      canApprove: 0,
      limit: 0,
      sites: ['site-che-03'],
    },
  ];

  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO organizations (id, name, slug, default_currency, default_timezone, data_mode, created_at, updated_at)
       VALUES (?, 'Apex Precision Components', 'apex-pilot', 'INR', 'Asia/Kolkata', 'LOCAL_PILOT_SEED', ?, ?)`
    ).run(orgId, now, now);

    for (const s of sites) {
      db.prepare(
        `INSERT INTO sites (id, org_id, code, name, timezone, site_type, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'Asia/Kolkata', ?, 1, ?, ?)`
      ).run(s.id, orgId, s.code, s.name, s.type, now, now);
    }

    for (const u of users) {
      db.prepare(
        `INSERT INTO users (id, email, display_name, password_hash, identity_subject, active, is_demo, phone, department, company_name, address, city, state, pin_code, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 1, '+91-80-41102200', ?, 'Apex Precision Components', 'Plot 42, Peenya Industrial Area Phase II', 'Bengaluru', 'Karnataka', '560058', ?, ?)`
      ).run(u.id, u.email, u.name, pwHash, `local:${u.email}`, u.role.replace(/_/g, ' '), now, now);

      const memId = `mem-${u.id}`;
      db.prepare(
        `INSERT INTO memberships (id, org_id, user_id, role, can_approve, approval_limit_inr, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`
      ).run(memId, orgId, u.id, u.role, u.canApprove, u.limit, now, now);

      for (const siteId of u.sites) {
        db.prepare(
          `INSERT INTO site_grants (id, org_id, membership_id, site_id, created_at) VALUES (?, ?, ?, ?, ?)`
        ).run(crypto.randomUUID(), orgId, memId, siteId, now);
      }
    }

    db.prepare(
      `INSERT INTO risk_thresholds (id, org_id, horizon_days, critical_hours, dwell_hours, stale_feed_hours, updated_by, updated_at)
       VALUES (?, ?, 7, 48, 48, 24, 'user-admin', ?)`
    ).run('thresh-apex', orgId, now);

    // Products
    const products = [
      { id: 'prod-brg420', sku: 'SKU-BRG-420', name: 'Precision Spindle Bearing 420', cat: 'Mechanical Bearings', uom: 'EA', cost: 2400, safety: 25 },
      { id: 'prod-vlv110', sku: 'SKU-VLV-110', name: 'Hydraulic Control Valve 110', cat: 'Fluid Systems', uom: 'EA', cost: 4100, safety: 30 },
      { id: 'prod-mtr880', sku: 'SKU-MTR-880', name: 'Brushless Servo Motor 880', cat: 'Motion & Drives', uom: 'EA', cost: 12500, safety: 15 },
      { id: 'prod-sns019', sku: 'SKU-SNS-019', name: 'Optical Proximity Sensor 019', cat: 'Electronics', uom: 'EA', cost: 1850, safety: 20 },
      { id: 'prod-gsk005', sku: 'SKU-GSK-005', name: 'PTFE Flange Gasket 005', cat: 'Seals & Hardware', uom: 'EA', cost: 320, safety: 40 },
      { id: 'prod-che900', sku: 'SKU-CHE-900', name: 'Chennai Assembly Housing 900', cat: 'Enclosures', uom: 'EA', cost: 3600, safety: 10 },
    ];
    for (const p of products) {
      db.prepare(
        `INSERT INTO products (id, org_id, sku, name, category, base_uom, unit_cost, currency, safety_stock_default, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'INR', ?, 1, ?, ?)`
      ).run(p.id, orgId, p.sku, p.name, p.cat, p.uom, p.cost, p.safety, now, now);
    }

    // Suppliers
    const suppliers = [
      { id: 'sup-krn', code: 'SUP-KRN', name: 'Karan Industrial Precision', qual: 'QUALIFIED', lead: 6, cap: 300, otif: 84.5, qrate: 98.2, sample: 24, period: 'Last 90 days (24 PO lines)' },
      { id: 'sup-vkt', code: 'SUP-VKT', name: 'Vikram Precision Works', qual: 'QUALIFIED', lead: 5, cap: 200, otif: 95.0, qrate: 99.4, sample: 18, period: 'Last 90 days (18 PO lines)' },
      { id: 'sup-unq', code: 'SUP-UNQ', name: 'Metro Castings & Forge', qual: 'PENDING_AUDIT', lead: 3, cap: 400, otif: null, qrate: null, sample: 0, period: 'Pending initial audit' },
      { id: 'sup-hyd', code: 'SUP-HYD', name: 'Deccan Hydraulics Ltd', qual: 'QUALIFIED', lead: 4, cap: 500, otif: 92.3, qrate: 99.1, sample: 13, period: 'Last 90 days (13 PO lines)' },
      { id: 'sup-che', code: 'SUP-CHE', name: 'Coromandel Industrial Supply', qual: 'QUALIFIED', lead: 4, cap: 250, otif: 91.0, qrate: 98.8, sample: 11, period: 'Last 90 days (11 PO lines)' },
    ];
    for (const sup of suppliers) {
      db.prepare(
        `INSERT INTO suppliers (id, org_id, supplier_code, name, qualification_status, lead_time_days, capacity_per_week, otif_score, quality_rate, sample_size, scorecard_period, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      ).run(sup.id, orgId, sup.code, sup.name, sup.qual, sup.lead, sup.cap, sup.otif, sup.qrate, sup.sample, sup.period, now, now);
    }

    // Supplier Items
    const supItems = [
      { id: 'si-1', supId: 'sup-krn', prodId: 'prod-brg420', price: 2400, moq: 20, pack: 10, lead: 6, cap: 150, approved: 1 },
      { id: 'si-2', supId: 'sup-vkt', prodId: 'prod-brg420', price: 2750, moq: 50, pack: 10, lead: 5, cap: 120, approved: 1 },
      { id: 'si-3', supId: 'sup-unq', prodId: 'prod-brg420', price: 2150, moq: 10, pack: 10, lead: 3, cap: 200, approved: 0 },
      { id: 'si-4', supId: 'sup-hyd', prodId: 'prod-vlv110', price: 4100, moq: 25, pack: 5, lead: 4, cap: 300, approved: 1 },
      { id: 'si-5', supId: 'sup-vkt', prodId: 'prod-mtr880', price: 12500, moq: 60, pack: 10, lead: 5, cap: 100, approved: 1 },
      { id: 'si-6', supId: 'sup-krn', prodId: 'prod-sns019', price: 1850, moq: 20, pack: 10, lead: 4, cap: 200, approved: 1 },
      { id: 'si-7', supId: 'sup-che', prodId: 'prod-che900', price: 3600, moq: 10, pack: 5, lead: 4, cap: 150, approved: 1 },
    ];
    for (const si of supItems) {
      db.prepare(
        `INSERT INTO supplier_items (id, org_id, supplier_id, product_id, unit_price, currency, moq, pack_size, lead_days, capacity_units, valid_until, approved_flag, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, '2027-06-30', ?, 1, ?, ?)`
      ).run(si.id, orgId, si.supId, si.prodId, si.price, si.moq, si.pack, si.lead, si.cap, si.approved, now, now);
    }

    // Stock balances & initial ledger events
    const balances = [
      // BLR-01 SKU-BRG-420: usable=50, reserved=10 -> available=40; inbound=40 (PO-2026-104); total supply=80 vs 110 demand -> 30 shortage!
      { id: 'sb-blr-brg420', siteId: 'site-blr-01', prodId: 'prod-brg420', usable: 50, reserved: 10, quarantined: 4, inbound: 40, safety: 25, prot: 25 },
      // PUN-02 SKU-BRG-420: usable=80, reserved=10 -> available=70, protected_min=50 -> 20 units eligible transfer!
      { id: 'sb-pun-brg420', siteId: 'site-pun-02', prodId: 'prod-brg420', usable: 80, reserved: 10, quarantined: 0, inbound: 0, safety: 50, prot: 50 },
      // BLR-01 SKU-VLV-110: inbound=100 from PO-2026-108 (partial receipt test!)
      { id: 'sb-blr-vlv110', siteId: 'site-blr-01', prodId: 'prod-vlv110', usable: 35, reserved: 5, quarantined: 0, inbound: 100, safety: 30, prot: 30 },
      // BLR-01 SKU-MTR-880: usable=12, reserved=2 -> available=10 vs 18 demand -> 8 shortage (high-value alternate supplier > 500k INR!)
      { id: 'sb-blr-mtr880', siteId: 'site-blr-01', prodId: 'prod-mtr880', usable: 12, reserved: 2, quarantined: 0, inbound: 0, safety: 15, prot: 15 },
      // BLR-01 SKU-SNS-019: available=24, inbound=60 (overdue PO-2026-109)
      { id: 'sb-blr-sns019', siteId: 'site-blr-01', prodId: 'prod-sns019', usable: 28, reserved: 4, quarantined: 0, inbound: 60, safety: 20, prot: 20 },
      // BLR-01 SKU-GSK-005
      { id: 'sb-blr-gsk005', siteId: 'site-blr-01', prodId: 'prod-gsk005', usable: 150, reserved: 10, quarantined: 0, inbound: 0, safety: 40, prot: 40 },
      // CHE-03 SKU-CHE-900 (for cross-site access isolation tests)
      { id: 'sb-che-900', siteId: 'site-che-03', prodId: 'prod-che900', usable: 15, reserved: 5, quarantined: 0, inbound: 20, safety: 15, prot: 15 },
    ];

    for (const b of balances) {
      db.prepare(
        `INSERT INTO stock_balances (id, org_id, site_id, product_id, usable_qty, reserved_qty, quarantined_qty, inbound_qty, safety_stock_qty, protected_min_qty, as_of, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(b.id, orgId, b.siteId, b.prodId, b.usable, b.reserved, b.quarantined, b.inbound, b.safety, b.prot, now, now);

      const evBuckets: Array<{ bucket: string; delta: number }> = [
        { bucket: 'usable', delta: b.usable },
        { bucket: 'reserved', delta: b.reserved },
        { bucket: 'quarantined', delta: b.quarantined },
        { bucket: 'inbound', delta: b.inbound },
      ];
      for (const eb of evBuckets) {
        if (eb.delta > 0) {
          db.prepare(
            `INSERT INTO stock_events (id, org_id, site_id, product_id, bucket, delta, reason, event_time, source_key, actor_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'Seeded opening baseline', ?, ?, 'user-admin', ?)`
          ).run(
            crypto.randomUUID(),
            orgId,
            b.siteId,
            b.prodId,
            eb.bucket,
            eb.delta,
            now,
            `seed:${b.id}:${eb.bucket}`,
            now
          );
        }
      }
    }

    // 10 Completed / Due Historical POs for OTIF = 80% (8 of 10 agreed; 7 of 10 original)
    const historicalPos = [
      { id: 'po-hist-081', num: 'PO-2026-081', site: 'site-blr-01', sup: 'sup-vkt', prod: 'prod-brg420', qty: 40, origDue: '2026-11-20', due: '2026-11-20', completed: '2026-11-19T11:00:00Z', recv: 40, status: 'Received' },
      { id: 'po-hist-082', num: 'PO-2026-082', site: 'site-blr-01', sup: 'sup-hyd', prod: 'prod-vlv110', qty: 50, origDue: '2026-11-23', due: '2026-11-23', completed: '2026-11-22T14:00:00Z', recv: 50, status: 'Received' },
      { id: 'po-hist-083', num: 'PO-2026-083', site: 'site-blr-01', sup: 'sup-krn', prod: 'prod-sns019', qty: 30, origDue: '2026-11-26', due: '2026-11-26', completed: '2026-11-26T09:00:00Z', recv: 30, status: 'Received' },
      { id: 'po-hist-084', num: 'PO-2026-084', site: 'site-pun-02', sup: 'sup-vkt', prod: 'prod-brg420', qty: 60, origDue: '2026-11-29', due: '2026-11-29', completed: '2026-11-28T16:00:00Z', recv: 60, status: 'Received' },
      { id: 'po-hist-085', num: 'PO-2026-085', site: 'site-blr-01', sup: 'sup-hyd', prod: 'prod-vlv110', qty: 45, origDue: '2026-12-03', due: '2026-12-03', completed: '2026-12-02T10:00:00Z', recv: 45, status: 'Received' },
      { id: 'po-hist-086', num: 'PO-2026-086', site: 'site-blr-01', sup: 'sup-vkt', prod: 'prod-mtr880', qty: 15, origDue: '2026-12-06', due: '2026-12-06', completed: '2026-12-05T15:00:00Z', recv: 15, status: 'Received' },
      { id: 'po-hist-087', num: 'PO-2026-087', site: 'site-pun-02', sup: 'sup-hyd', prod: 'prod-vlv110', qty: 30, origDue: '2026-12-09', due: '2026-12-09', completed: '2026-12-08T12:00:00Z', recv: 30, status: 'Received' },
      // Amended due date: meets agreed due date, misses original due date
      { id: 'po-hist-088', num: 'PO-2026-088', site: 'site-blr-01', sup: 'sup-krn', prod: 'prod-brg420', qty: 25, origDue: '2026-11-28', due: '2026-12-02', completed: '2026-12-01T13:00:00Z', recv: 25, status: 'Received' },
      // Failed OTIF #1: Delivered late
      { id: 'po-hist-089', num: 'PO-2026-089', site: 'site-blr-01', sup: 'sup-krn', prod: 'prod-brg420', qty: 35, origDue: '2026-12-04', due: '2026-12-04', completed: '2026-12-07T16:00:00Z', recv: 35, status: 'Received' },
      // Failed OTIF #2: Short-shipped & late
      { id: 'po-hist-090', num: 'PO-2026-090', site: 'site-blr-01', sup: 'sup-krn', prod: 'prod-sns019', qty: 50, origDue: '2026-12-10', due: '2026-12-10', completed: '2026-12-12T11:00:00Z', recv: 42, status: 'Received' },
    ];

    for (const hp of historicalPos) {
      db.prepare(
        `INSERT INTO purchase_orders (id, org_id, site_id, supplier_id, po_number, status, ordered_at, currency, source_ref, revision, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '2026-11-10T08:00:00Z', 'INR', ?, 1, 'user-buyer', ?, ?)`
      ).run(hp.id, orgId, hp.site, hp.sup, hp.num, hp.status, `SEED:${hp.num}`, now, now);

      db.prepare(
        `INSERT INTO purchase_order_lines (id, org_id, po_id, line_no, product_id, ordered_qty, received_accepted_qty, received_quarantined_qty, cancelled_qty, unit_cost, due_date, original_due_date, promised_date, completed_at, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?, ?, 0, 0, 2400, ?, ?, ?, ?, ?, ?)`
      ).run(`pol-${hp.id}`, orgId, hp.id, hp.prod, hp.qty, hp.recv, hp.due, hp.origDue, hp.due, hp.completed, now, now);
    }

    // Active Open POs
    const openPos = [
      {
        id: 'po-2026-104',
        num: 'PO-2026-104',
        site: 'site-blr-01',
        sup: 'sup-krn',
        status: 'Issued',
        prod: 'prod-brg420',
        qty: 40,
        cost: 2400,
        origDue: dateStr(-2),
        due: dateStr(3),
        notes: 'Critical Spindle Bearings inbound; carrier ETA slipped past due date.',
      },
      {
        id: 'po-2026-108',
        num: 'PO-2026-108',
        site: 'site-blr-01',
        sup: 'sup-hyd',
        status: 'Acknowledged',
        prod: 'prod-vlv110',
        qty: 100,
        cost: 4100,
        origDue: dateStr(5),
        due: dateStr(5),
        notes: 'Scheduled replenishment batch of 100 Hydraulic Valves.',
      },
      {
        id: 'po-2026-109',
        num: 'PO-2026-109',
        site: 'site-blr-01',
        sup: 'sup-krn',
        status: 'Acknowledged',
        prod: 'prod-sns019',
        qty: 60,
        cost: 1850,
        origDue: dateStr(-1),
        due: dateStr(-1),
        notes: 'Overdue sensor batch awaiting carrier movement.',
      },
      {
        id: 'po-2026-901',
        num: 'PO-2026-901',
        site: 'site-che-03',
        sup: 'sup-che',
        status: 'Issued',
        prod: 'prod-che900',
        qty: 20,
        cost: 3600,
        origDue: dateStr(-4),
        due: dateStr(-4),
        notes: 'Chennai Depot assembly housings (isolated site test record).',
      },
    ];

    for (const op of openPos) {
      db.prepare(
        `INSERT INTO purchase_orders (id, org_id, site_id, supplier_id, po_number, status, ordered_at, currency, source_ref, revision, notes, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '2026-12-01T09:00:00Z', 'INR', ?, 1, ?, 'user-buyer', ?, ?)`
      ).run(op.id, orgId, op.site, op.sup, op.num, op.status, `SEED:${op.num}`, op.notes, now, now);

      db.prepare(
        `INSERT INTO purchase_order_lines (id, org_id, po_id, line_no, product_id, ordered_qty, received_accepted_qty, received_quarantined_qty, cancelled_qty, unit_cost, due_date, original_due_date, promised_date, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?)`
      ).run(`pol-${op.id}`, orgId, op.id, op.prod, op.qty, op.cost, op.due, op.origDue, op.due, now, now);
    }

    // Shipments & Milestones
    const shipments = [
      {
        id: 'shp-2026-501',
        site: 'site-blr-01',
        poId: 'po-2026-104',
        poLineId: 'pol-po-2026-104',
        prodId: 'prod-brg420',
        qty: 40,
        carrier: 'BlueDart Freight',
        ref: 'BD-774920',
        eta: `${dateStr(5)}T10:00:00Z`,
        status: 'In Transit',
        lastMilestone: '2026-12-14T16:00:00Z',
        events: [
          { type: 'Planned', time: '2026-12-10T08:00:00Z', loc: 'Pune Factory Gate', notes: 'Consignment booked' },
          { type: 'Dispatched', time: '2026-12-11T14:30:00Z', loc: 'Pune Hub', notes: 'Dispatched on linehaul' },
          { type: 'In Transit', time: '2026-12-14T16:00:00Z', loc: 'Belgaum Transit Hub', notes: 'Weather delay reported; ETA revised +2d' },
        ],
      },
      {
        id: 'shp-2026-502',
        site: 'site-blr-01',
        poId: 'po-2026-109',
        poLineId: 'pol-po-2026-109',
        prodId: 'prod-sns019',
        qty: 60,
        carrier: 'Safexpress Cargo',
        ref: 'SX-991042',
        eta: `${dateStr(2)}T14:00:00Z`,
        status: 'Dispatched',
        lastMilestone: '2026-12-12T06:00:00Z', // > 48h dwell!
        events: [
          { type: 'Planned', time: '2026-12-11T09:00:00Z', loc: 'Mumbai Hub', notes: 'Manifest created' },
          { type: 'Dispatched', time: '2026-12-12T06:00:00Z', loc: 'Bhiwandi Depot', notes: 'Awaiting customs/eway clearance' },
        ],
      },
      {
        id: 'shp-2026-901',
        site: 'site-che-03',
        poId: 'po-2026-901',
        poLineId: 'pol-po-2026-901',
        prodId: 'prod-che900',
        qty: 20,
        carrier: 'TCI Freight',
        ref: 'TCI-33019',
        eta: `${dateStr(1)}T09:00:00Z`,
        status: 'In Transit',
        lastMilestone: '2026-12-14T09:00:00Z',
        events: [
          { type: 'Dispatched', time: '2026-12-13T08:00:00Z', loc: 'Coimbatore Plant', notes: 'Departed' },
          { type: 'In Transit', time: '2026-12-14T09:00:00Z', loc: 'Vellore Checkpost', notes: 'On route to Chennai' },
        ],
      },
    ];

    for (const sh of shipments) {
      db.prepare(
        `INSERT INTO shipments (id, org_id, site_id, po_id, carrier, tracking_ref, eta, status, last_milestone_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(sh.id, orgId, sh.site, sh.poId, sh.carrier, sh.ref, sh.eta, sh.status, sh.lastMilestone, now, now);

      db.prepare(
        `INSERT INTO shipment_lines (id, org_id, shipment_id, po_line_id, product_id, qty)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(crypto.randomUUID(), orgId, sh.id, sh.poLineId, sh.prodId, sh.qty);

      sh.events.forEach((ev, idx) => {
        db.prepare(
          `INSERT INTO shipment_events (id, org_id, shipment_id, event_type, event_time, ingested_at, source_key, location, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(crypto.randomUUID(), orgId, sh.id, ev.type, ev.time, ev.time, `seed:${sh.id}:${idx}`, ev.loc, ev.notes);
      });
    }

    // Source Feeds (WMS-BLR-FEED intentionally stale: 32h old at 2026-12-15T07:20:00Z)
    db.prepare(
      `INSERT INTO source_feeds (id, org_id, site_id, feed_code, feed_name, source_system, last_event_at, last_ingested_at, stale_threshold_hours, status)
       VALUES
       ('feed-erp', ?, 'site-blr-01', 'ERP-PO-FEED', 'ERP Procurement Sync', 'SAP S/4HANA (Pilot CSV)', '2026-12-15T06:45:00Z', '2026-12-15T06:46:00Z', 24, 'HEALTHY'),
       ('feed-wms', ?, 'site-blr-01', 'WMS-BLR-FEED', 'Bengaluru WMS Stock Feed', 'Manhattan WMS (Local Fixture)', '2026-12-13T23:00:00Z', '2026-12-13T23:02:00Z', 24, 'STALE'),
       ('feed-tms', ?, 'site-pun-02', 'TMS-TRACK-FEED', 'Pune Hub Carrier Telemetry', 'Carrier EDI Mock', '2026-12-15T06:10:00Z', '2026-12-15T06:12:00Z', 24, 'HEALTHY')`
    ).run(orgId, orgId, orgId);

    // Committed demand over 7-day horizon (BLR-01 SKU-BRG-420 = 110 units; SKU-MTR-880 = 18 units)
    const brgCommitted = [25, 25, 15, 15, 10, 10, 10]; // Sum = 110
    brgCommitted.forEach((qty, i) => {
      db.prepare(
        `INSERT INTO demand_observations (id, org_id, site_id, product_id, period_start, quantity, committed_flag, stockout_flag, source_key, as_of)
         VALUES (?, ?, 'site-blr-01', 'prod-brg420', ?, ?, 1, 0, ?, ?)`
      ).run(crypto.randomUUID(), orgId, dateStr(i), qty, `comm:blr:brg420:${i}`, now);
    });

    const mtrCommitted = [4, 3, 3, 2, 2, 2, 2]; // Sum = 18
    mtrCommitted.forEach((qty, i) => {
      db.prepare(
        `INSERT INTO demand_observations (id, org_id, site_id, product_id, period_start, quantity, committed_flag, stockout_flag, source_key, as_of)
         VALUES (?, ?, 'site-blr-01', 'prod-mtr880', ?, ?, 1, 0, ?, ?)`
      ).run(crypto.randomUUID(), orgId, dateStr(i), qty, `comm:blr:mtr880:${i}`, now);
    });

    // Historical daily demand observations for Forecasting
    // 1. SKU-MTR-880: 35 days (seasonal weekly cycle)
    const weeklyPatternMtr = [3, 4, 4, 5, 4, 2, 2];
    for (let d = 35; d >= 1; d--) {
      const qty = weeklyPatternMtr[(35 - d) % 7] + (d % 5 === 0 ? 1 : 0);
      db.prepare(
        `INSERT INTO demand_observations (id, org_id, site_id, product_id, period_start, quantity, committed_flag, stockout_flag, source_key, as_of)
         VALUES (?, ?, 'site-blr-01', 'prod-mtr880', ?, ?, 0, ?, ?, ?)`
      ).run(crypto.randomUUID(), orgId, dateStr(-d), qty, d === 12 ? 1 : 0, `hist:blr:mtr880:${d}`, now);
    }

    // 2. SKU-BRG-420: 30 days
    const weeklyPatternBrg = [15, 16, 18, 16, 15, 12, 10];
    for (let d = 30; d >= 1; d--) {
      const qty = weeklyPatternBrg[(30 - d) % 7];
      db.prepare(
        `INSERT INTO demand_observations (id, org_id, site_id, product_id, period_start, quantity, committed_flag, stockout_flag, source_key, as_of)
         VALUES (?, ?, 'site-blr-01', 'prod-brg420', ?, ?, 0, 0, ?, ?)`
      ).run(crypto.randomUUID(), orgId, dateStr(-d), qty, `hist:blr:brg420:${d}`, now);
    }

    // 3. SKU-SNS-019: 10 days (Sparse -> triggers RECENT_AVERAGE_FALLBACK)
    for (let d = 10; d >= 1; d--) {
      db.prepare(
        `INSERT INTO demand_observations (id, org_id, site_id, product_id, period_start, quantity, committed_flag, stockout_flag, source_key, as_of)
         VALUES (?, ?, 'site-blr-01', 'prod-sns019', ?, ?, 0, 0, ?, ?)`
      ).run(crypto.randomUUID(), orgId, dateStr(-d), 6 + (d % 3), `hist:blr:sns019:${d}`, now);
    }

    // 4. SKU-GSK-005: 3 days (Insufficient -> triggers INSUFFICIENT_DATA)
    for (let d = 3; d >= 1; d--) {
      db.prepare(
        `INSERT INTO demand_observations (id, org_id, site_id, product_id, period_start, quantity, committed_flag, stockout_flag, source_key, as_of)
         VALUES (?, ?, 'site-blr-01', 'prod-gsk005', ?, ?, 0, 0, ?, ?)`
      ).run(crypto.randomUUID(), orgId, dateStr(-d), 12, `hist:blr:gsk005:${d}`, now);
    }
  });

  // Run V1.0 enterprise seed extensions, risk scan and baseline forecasts
  seedV1Enterprise(db);
  runRiskScan(db, orgId, now, 'user-admin');

  const plannerCtx: UserSessionContext = {
    userId: 'user-planner',
    email: 'planner@apex-pilot.local',
    displayName: 'Meera Iyer (Supply Planner)',
    phone: '+91-80-41102200',
    department: 'Planning',
    companyName: 'Apex Precision Components',
    address: 'Plot 42, Peenya Industrial Area Phase II',
    city: 'Bengaluru',
    state: 'Karnataka',
    pinCode: '560058',
    isDemo: true,
    orgId,
    orgName: 'Apex Precision Components',
    orgSlug: 'apex-pilot',
    defaultCurrency: 'INR',
    defaultTimezone: 'Asia/Kolkata',
    dataMode: 'LOCAL_PILOT_SEED',
    role: 'planner',
    canApprove: false,
    approvalLimitInr: 0,
    supplierId: null,
    companyId: null,
    mfaEnabled: false,
    emailVerified: true,
    grantedSiteIds: ['site-blr-01', 'site-pun-02'],
    grantedSites: [],
    capabilities: ['planning:edit'],
    permissions: [],
    csrfToken: 'seed',
  };

  generateBaselineForecast(db, plannerCtx, {
    siteId: 'site-blr-01',
    productId: 'prod-mtr880',
    cutoffDate: dateStr(-1),
    horizonDays: 30,
  });
  generateBaselineForecast(db, plannerCtx, {
    siteId: 'site-blr-01',
    productId: 'prod-brg420',
    cutoffDate: dateStr(-1),
    horizonDays: 30,
  });
  generateBaselineForecast(db, plannerCtx, {
    siteId: 'site-blr-01',
    productId: 'prod-sns019',
    cutoffDate: dateStr(-1),
    horizonDays: 30,
  });

  return {
    seeded: true,
    summary: {
      sites: sites.length,
      users: users.length,
      products: 6,
    },
  };
}

if (import.meta.url && (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('seed.ts'))) {
  const db = getDb();
  const res = seedDatabase(db);
  console.log('Seed result:', JSON.stringify(res));
}
