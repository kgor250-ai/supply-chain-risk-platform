import crypto from 'node:crypto';
import type { DbClient } from './client.js';
import { recordAuditEvent } from '../domain/audit.js';

const INDUSTRY_CATALOGS: Record<
  string,
  { prefix: string; categories: string[]; itemBase: string[]; contractorPrefix: string; supplierPrefix: string }
> = {
  Manufacturing: {
    prefix: 'MFG',
    categories: ['Precision Bearings', 'Fluid Systems', 'Servo Drives', 'CNC Tooling', 'Industrial Sensors'],
    itemBase: ['Spindle Bearing', 'Hydraulic Valve', 'Servo Motor', 'Proximity Sensor', 'Carbide Insert'],
    contractorPrefix: 'Precision Engineering Contractor',
    supplierPrefix: 'Industrial Component Works',
  },
  'Infrastructure and Construction': {
    prefix: 'INF',
    categories: ['Structural Steel', 'Concrete Additives', 'MEP Switchgear', 'Formwork', 'Piping'],
    itemBase: ['TMT Rebar Bundle', 'ReadyMix Admixture', 'HT Switchgear Panel', 'Modular Shuttering', 'HDPE Conduit'],
    contractorPrefix: 'Civil Infra Builders',
    supplierPrefix: 'Infra Materials Corp',
  },
  'Engineering and EPC': {
    prefix: 'EPC',
    categories: ['Heat Exchangers', 'Control Panels', 'Process Piping', 'Instrumentation', 'Fasteners'],
    itemBase: ['Shell & Tube Coil', 'PLC Control Rack', 'Alloy Flange', 'Flow Transmitter', 'Stud Bolt Kit'],
    contractorPrefix: 'Turnkey EPC Partners',
    supplierPrefix: 'Process Equipment Co',
  },
  Automotive: {
    prefix: 'AUT',
    categories: ['Powertrain', 'Braking Systems', 'Battery Cells', 'Wiring Harnesses', 'Chassis Castings'],
    itemBase: ['EV Inverter Module', 'Ceramic Brake Caliper', 'LiFePO4 Cell Pack', 'CANBus Harness', 'Alloy Knuckle'],
    contractorPrefix: 'Tier-1 Assembly Partner',
    supplierPrefix: 'AutoTech Forgings',
  },
  Electronics: {
    prefix: 'ELC',
    categories: ['PCBs', 'Microcontrollers', 'Power Modules', 'Connectors', 'Thermal Management'],
    itemBase: ['6-Layer Controller PCB', 'ARM SoC Tray', '48V DC-DC Converter', 'High-Speed Header', 'Vapor Chamber'],
    contractorPrefix: 'EMS Assembly Contractor',
    supplierPrefix: 'Semicon & PCB Supply',
  },
  'Logistics and Transportation': {
    prefix: 'LOG',
    categories: ['Fleet Spares', 'Packaging & Pallets', 'Cold Chain', 'Telematics', 'Dock Equipment'],
    itemBase: ['Heavy Axle Assembly', 'Euro Pallet Wrap', 'Cryo Logger', 'GPS OBD Tracker', 'Hydraulic Dock Leveler'],
    contractorPrefix: 'Regional Fleet Operator',
    supplierPrefix: 'Fleet & Packaging Supply',
  },
  'Retail and Distribution': {
    prefix: 'RTL',
    categories: ['Fulfillment Packaging', 'POS Hardware', 'Apparel Basics', 'FMCG Staples', 'Cold Storage'],
    itemBase: ['Corrugated Mailer', 'Thermal Label Roll', 'RF Barcode Scanner', 'Carton Seal Tape', 'Insulated Tote'],
    contractorPrefix: 'Regional 3PL Partner',
    supplierPrefix: 'Wholesale Trade Vendor',
  },
  'Government and Public Sector': {
    prefix: 'GOV',
    categories: ['Public Utilities', 'Transit Rolling Stock', 'Smart Grid', 'Water Works', 'Civil Safety'],
    itemBase: ['Smart Energy Meter', 'DI Water Valve', 'Substation Transformer', 'LED Street Controller', 'Signal Relay'],
    contractorPrefix: 'Empaneled Civic Contractor',
    supplierPrefix: 'PSU Approved Vendor',
  },
  Pharmaceuticals: {
    prefix: 'PHM',
    categories: ['APIs & Excipients', 'Sterile Vials', 'Blister Foil', 'Cold Chain Packs', 'Lab Filtration'],
    itemBase: ['Borosilicate Vial 10ml', 'USP Excipient Drum', 'Alu-Alu Blister Foil', '2-8C Gel Shipper', 'HEPA Cartridge'],
    contractorPrefix: 'GMP Formulation Partner',
    supplierPrefix: 'Pharma Pack & Chem',
  },
  Agriculture: {
    prefix: 'AGR',
    categories: ['Irrigation', 'Grain Storage', 'Bio-Inputs', 'Agri Machinery', 'Cold Chain Crates'],
    itemBase: ['Drip Emitter Roll', 'Hermetic Silo Liner', 'NPK Granular Bag', 'Harvester Blade Set', 'Ventilated Crate'],
    contractorPrefix: 'Agri Co-op Integrator',
    supplierPrefix: 'AgriTech Inputs Ltd',
  },
};

async function batchInsert(
  tx: DbClient,
  table: string,
  columns: string[],
  rows: unknown[][],
  onConflictDoNothing = false
): Promise<void> {
  if (rows.length === 0) return;
  const rowPlaceholder = `(${columns.map(() => '?').join(', ')})`;
  const CHUNK_SIZE = 100;
  for (let start = 0; start < rows.length; start += CHUNK_SIZE) {
    const chunk = rows.slice(start, start + CHUNK_SIZE);
    const placeholders = chunk.map(() => rowPlaceholder).join(', ');
    const params = chunk.flat();
    await tx.execute(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${placeholders}${onConflictDoNothing ? ' ON CONFLICT DO NOTHING' : ''}`,
      params
    );
  }
}

export async function generateIndustrySamplePack(
  db: DbClient,
  orgId: string,
  industry: string,
  siteIds: string[],
  actorId: string
): Promise<{ batchId: string; counts: Record<string, number> }> {
  const existingBatch = await db.queryOne<{ id: string; record_counts_json: string }>(
    "SELECT id, record_counts_json FROM sample_data_batches WHERE org_id = ? AND status = 'ACTIVE' LIMIT 1",
    [orgId]
  );
  if (existingBatch) {
    return {
      batchId: existingBatch.id,
      counts: JSON.parse(existingBatch.record_counts_json) as Record<string, number>,
    };
  }

  const catalog = INDUSTRY_CATALOGS[industry] ?? INDUSTRY_CATALOGS.Manufacturing;
  const primarySite = siteIds[0];
  if (!primarySite) {
    throw new Error('Cannot generate sample pack without at least one site.');
  }

  const now = new Date().toISOString();
  const baseDate = new Date();
  const isoDay = (offset: number) => {
    const d = new Date(baseDate);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };

  const batchId = crypto.randomUUID();
  const tag = orgId.slice(-6).toUpperCase();

  await db.transaction(async (tx) => {
    // Ensure a secondary site exists so stock_balances can generate 100 distinct rows (50 SKUs x 2 sites)
    const activeSites = [...siteIds];
    if (activeSites.length < 2) {
      const secSiteId = `site-sec-${orgId.slice(-8)}`;
      await tx.execute(
        `INSERT INTO sites (id, org_id, code, name, timezone, site_type, is_primary, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'Asia/Kolkata', 'WAREHOUSE', 0, 1, ?, ?)
         ON CONFLICT DO NOTHING`,
        [secSiteId, orgId, 'HUB-02', `${industry} Regional Distribution Hub (Sample Site)`, now, now]
      );
      activeSites.push(secSiteId);
      const memRow = await tx.queryOne<{ id: string }>(
        'SELECT id FROM memberships WHERE org_id = ? AND user_id = ? LIMIT 1',
        [orgId, actorId]
      );
      if (memRow) {
        await tx.execute(
          `INSERT INTO site_grants (id, org_id, membership_id, site_id, created_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT DO NOTHING`,
          [crypto.randomUUID(), orgId, memRow.id, secSiteId, now]
        );
      }
    }

    // 1. 25 Suppliers (is_sample = 1)
    const supplierIds: string[] = [];
    const supplierRows: unknown[][] = [];
    const qualPool = ['QUALIFIED', 'QUALIFIED', 'QUALIFIED', 'CONDITIONAL', 'PENDING_AUDIT'];
    for (let i = 1; i <= 25; i++) {
      const sid = crypto.randomUUID();
      supplierIds.push(sid);
      const qual = qualPool[(i - 1) % qualPool.length];
      const otif = qual === 'PENDING_AUDIT' ? null : Number((78 + ((i * 7) % 20)).toFixed(1));
      const qrate = qual === 'PENDING_AUDIT' ? null : Number((94 + ((i * 3) % 6)).toFixed(1));
      supplierRows.push([
        sid,
        orgId,
        `SMP-${catalog.prefix}-S${String(i).padStart(2, '0')}`,
        `[SAMPLE] ${catalog.supplierPrefix} #${i}`,
        qual,
        3 + (i % 9),
        150 + i * 15,
        otif,
        qrate,
        qual === 'PENDING_AUDIT' ? 0 : 10 + i,
        'Sample Pack 90d',
        1,
        1,
        now,
        now,
      ]);
    }
    await batchInsert(
      tx,
      'suppliers',
      [
        'id',
        'org_id',
        'supplier_code',
        'name',
        'qualification_status',
        'lead_time_days',
        'capacity_per_week',
        'otif_score',
        'quality_rate',
        'sample_size',
        'scorecard_period',
        'active',
        'is_sample',
        'created_at',
        'updated_at',
      ],
      supplierRows
    );

    // 2. 15 Contractors / Partner Companies (is_sample = 1)
    const companyIds: string[] = [];
    const companyRows: unknown[][] = [];
    const verStatuses = ['Verified', 'Verified', 'Verified', 'Under Review', 'Pending'];
    for (let i = 1; i <= 15; i++) {
      const cid = crypto.randomUUID();
      companyIds.push(cid);
      companyRows.push([
        cid,
        orgId,
        `[SAMPLE] ${catalog.contractorPrefix} ${i}`,
        'CONTRACTOR',
        `29AADCS${String(1000 + i)}K1Z${i % 9}`,
        `REG-${tag}-${String(i).padStart(3, '0')}`,
        `Sample Coordinator ${i}`,
        `sample.contractor${i}@example.invalid`,
        `+91-80-4000${String(1000 + i)}`,
        `Sector ${i}, Industrial Estate`,
        'Karnataka',
        'Bengaluru',
        '560058',
        verStatuses[(i - 1) % verStatuses.length],
        'Industry Sample Pack record',
        1,
        now,
        now,
      ]);
    }
    await batchInsert(
      tx,
      'companies',
      [
        'id',
        'org_id',
        'name',
        'org_type',
        'gstin',
        'registration_number',
        'contact_person',
        'email',
        'phone',
        'registered_address',
        'state',
        'city',
        'pin_code',
        'verification_status',
        'verification_notes',
        'is_sample',
        'created_at',
        'updated_at',
      ],
      companyRows
    );

    // 3. 50 Products / Materials (is_sample = 1) + 100 Supplier Items
    const productIds: string[] = [];
    const productRows: unknown[][] = [];
    const supplierItemRows: unknown[][] = [];
    for (let i = 1; i <= 50; i++) {
      const pid = crypto.randomUUID();
      productIds.push(pid);
      const cat = catalog.categories[(i - 1) % catalog.categories.length];
      const baseName = catalog.itemBase[(i - 1) % catalog.itemBase.length];
      const unitCost = 450 + i * 175;
      productRows.push([
        pid,
        orgId,
        `SMP-${catalog.prefix}-${String(i).padStart(3, '0')}`,
        `[SAMPLE] ${baseName} Spec-${i}`,
        cat,
        'EA',
        unitCost,
        'INR',
        15 + (i % 25),
        1,
        1,
        now,
        now,
      ]);

      const supA = supplierIds[(i - 1) % supplierIds.length];
      const supB = supplierIds[(i + 2) % supplierIds.length];
      supplierItemRows.push([
        crypto.randomUUID(),
        orgId,
        supA,
        pid,
        unitCost,
        'INR',
        10,
        5,
        4,
        250,
        '2027-12-31',
        1,
        1,
        now,
        now,
      ]);
      supplierItemRows.push([
        crypto.randomUUID(),
        orgId,
        supB,
        pid,
        Math.round(unitCost * 1.08),
        'INR',
        20,
        10,
        6,
        300,
        '2027-12-31',
        1,
        1,
        now,
        now,
      ]);
    }
    await batchInsert(
      tx,
      'products',
      [
        'id',
        'org_id',
        'sku',
        'name',
        'category',
        'base_uom',
        'unit_cost',
        'currency',
        'safety_stock_default',
        'active',
        'is_sample',
        'created_at',
        'updated_at',
      ],
      productRows
    );
    await batchInsert(
      tx,
      'supplier_items',
      [
        'id',
        'org_id',
        'supplier_id',
        'product_id',
        'unit_price',
        'currency',
        'moq',
        'pack_size',
        'lead_days',
        'capacity_units',
        'valid_until',
        'approved_flag',
        'version',
        'created_at',
        'updated_at',
      ],
      supplierItemRows
    );

    // 4. 5 Warehouses (is_sample = 1)
    const warehouseIds: string[] = [];
    const warehouseRows: unknown[][] = [];
    for (let i = 1; i <= 5; i++) {
      const whId = crypto.randomUUID();
      warehouseIds.push(whId);
      const siteId = activeSites[(i - 1) % activeSites.length];
      warehouseRows.push([
        whId,
        orgId,
        siteId,
        `SMP-WH-${i}`,
        `[SAMPLE] ${industry} Warehouse Zone ${i}`,
        i % 2 === 0 ? 'Pune Chakan Logistics Hub' : 'Bengaluru Peenya Industrial Park',
        800 + i * 100,
        420 + i * 65,
        'EA',
        `Warehouse Lead ${i}`,
        1,
        1,
        now,
      ]);
    }
    await batchInsert(
      tx,
      'warehouses',
      ['id', 'org_id', 'site_id', 'code', 'name', 'location', 'capacity_units', 'used_units', 'uom', 'manager_name', 'active', 'is_sample', 'created_at'],
      warehouseRows
    );

    // 5. 100 Inventory Balances (50 SKUs x 2 sites)
    let invCount = 0;
    const stockRows: unknown[][] = [];
    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const siteId = activeSites[sIdx % activeSites.length];
      for (let pIdx = 0; pIdx < 50; pIdx++) {
        const pid = productIds[pIdx];
        const usable = sIdx === 0 && pIdx < 8 ? 12 + pIdx : 45 + ((pIdx * 5) % 80);
        const reserved = sIdx === 0 && pIdx < 8 ? 4 : 5;
        const inbound = pIdx % 3 === 0 ? 30 : 0;
        const safety = 20 + (pIdx % 15);
        stockRows.push([
          crypto.randomUUID(),
          orgId,
          siteId,
          pid,
          usable,
          reserved,
          pIdx % 10 === 0 ? 2 : 0,
          inbound,
          safety,
          Math.max(10, safety - 5),
          now,
          now,
          1,
        ]);
        invCount++;
      }
    }
    await batchInsert(
      tx,
      'stock_balances',
      ['id', 'org_id', 'site_id', 'product_id', 'usable_qty', 'reserved_qty', 'quarantined_qty', 'inbound_qty', 'safety_stock_qty', 'protected_min_qty', 'as_of', 'updated_at', 'is_sample'],
      stockRows,
      true
    );

    // 6. 10 Projects (is_sample = 1)
    const projectIds: string[] = [];
    const projectRows: unknown[][] = [];
    for (let i = 1; i <= 10; i++) {
      const prjId = crypto.randomUUID();
      projectIds.push(prjId);
      projectRows.push([
        prjId,
        orgId,
        companyIds[(i - 1) % companyIds.length],
        activeSites[(i - 1) % activeSites.length],
        `SMP-PRJ-${String(i).padStart(2, '0')}`,
        `[SAMPLE] ${industry} Program Workstream #${i}`,
        industry === 'Government and Public Sector' ? 'Public Works Nodal Authority' : `${industry} PMO`,
        5000000 + i * 2500000,
        isoDay(-30),
        isoDay(150),
        i <= 3 ? 'AT_RISK' : 'ACTIVE',
        i % 2 === 0 ? 'Pune, Maharashtra' : 'Bengaluru, Karnataka',
        1,
        now,
        now,
      ]);
    }
    await batchInsert(
      tx,
      'projects',
      ['id', 'org_id', 'company_id', 'site_id', 'code', 'name', 'government_dept', 'budget_inr', 'start_date', 'end_date', 'status', 'location', 'is_sample', 'created_at', 'updated_at'],
      projectRows
    );

    // 7. 30 Purchase Orders + Lines (is_sample = 1)
    const poIds: string[] = [];
    const poRows: unknown[][] = [];
    const poLineRows: unknown[][] = [];
    const poStatuses = ['Issued', 'Acknowledged', 'Partially Received', 'Received', 'Draft'];
    for (let i = 1; i <= 30; i++) {
      const poId = crypto.randomUUID();
      poIds.push(poId);
      const status = poStatuses[(i - 1) % poStatuses.length];
      const siteId = activeSites[(i - 1) % activeSites.length];
      const supId = supplierIds[(i - 1) % supplierIds.length];
      const prodId = productIds[(i - 1) % productIds.length];
      const prjId = projectIds[(i - 1) % projectIds.length];
      const qty = 40 + (i % 6) * 15;
      const cost = 500 + (i % 10) * 200;
      const subtotal = qty * cost;
      const gstAmount = Number((subtotal * 0.18).toFixed(2));
      const total = Number((subtotal + gstAmount).toFixed(2));
      const due = isoDay((i % 12) - 4);
      const receivedAccepted = status === 'Received' ? qty : status === 'Partially Received' ? Math.floor(qty / 2) : 0;

      poRows.push([
        poId,
        orgId,
        siteId,
        supId,
        prjId,
        `SMP-PO-${tag}-${String(i).padStart(3, '0')}`,
        status,
        now,
        'INR',
        18,
        subtotal,
        gstAmount,
        total,
        `SAMPLE:${tag}:${i}`,
        1,
        'Industry Sample Pack PO',
        1,
        actorId,
        now,
        now,
      ]);

      poLineRows.push([
        crypto.randomUUID(),
        orgId,
        poId,
        1,
        prodId,
        qty,
        receivedAccepted,
        0,
        0,
        cost,
        due,
        due,
        due,
        status === 'Received' ? now : null,
        now,
        now,
      ]);
    }
    await batchInsert(
      tx,
      'purchase_orders',
      ['id', 'org_id', 'site_id', 'supplier_id', 'project_id', 'po_number', 'status', 'ordered_at', 'currency', 'gst_rate', 'subtotal_amount', 'gst_amount', 'total_amount', 'source_ref', 'revision', 'notes', 'is_sample', 'created_by', 'created_at', 'updated_at'],
      poRows
    );
    await batchInsert(
      tx,
      'purchase_order_lines',
      ['id', 'org_id', 'po_id', 'line_no', 'product_id', 'ordered_qty', 'received_accepted_qty', 'received_quarantined_qty', 'cancelled_qty', 'unit_cost', 'due_date', 'original_due_date', 'promised_date', 'completed_at', 'created_at', 'updated_at'],
      poLineRows
    );

    // 8. 20 Shipments (is_sample = 1)
    const shipmentRows: unknown[][] = [];
    const shipmentEventRows: unknown[][] = [];
    const shpStatuses = ['In Transit', 'Dispatched', 'Planned', 'Delivered'];
    for (let i = 1; i <= 20; i++) {
      const shpId = crypto.randomUUID();
      const poId = poIds[(i - 1) % poIds.length];
      const siteId = activeSites[(i - 1) % activeSites.length];
      const st = shpStatuses[(i - 1) % shpStatuses.length];
      shipmentRows.push([
        shpId,
        orgId,
        siteId,
        poId,
        projectIds[(i - 1) % projectIds.length],
        i % 2 === 0 ? 'BlueDart Freight' : 'Safexpress Cargo',
        `SMP-SHP-${tag}-${String(i).padStart(3, '0')}`,
        `${isoDay(i % 7)}T12:00:00Z`,
        st,
        now,
        12000 + i * 750,
        1,
        now,
        now,
      ]);
      shipmentEventRows.push([
        crypto.randomUUID(),
        orgId,
        shpId,
        st,
        now,
        now,
        `smp:shp:${shpId}:0`,
        'Regional Logistics Hub',
        'Industry Sample Pack milestone',
      ]);
    }
    await batchInsert(
      tx,
      'shipments',
      ['id', 'org_id', 'site_id', 'po_id', 'project_id', 'carrier', 'tracking_ref', 'eta', 'status', 'last_milestone_at', 'freight_cost_inr', 'is_sample', 'created_at', 'updated_at'],
      shipmentRows
    );
    await batchInsert(
      tx,
      'shipment_events',
      ['id', 'org_id', 'shipment_id', 'event_type', 'event_time', 'ingested_at', 'source_key', 'location', 'notes'],
      shipmentEventRows
    );

    // 9. 15 Risk Assessments / Exceptions (is_sample = 1)
    const exceptionIds: string[] = [];
    const exceptionRows: unknown[][] = [];
    const excTypes = ['STOCK_SHORTAGE', 'LATE_ORDER', 'LOW_STOCK', 'SHIPMENT_DWELL', 'SUPPLIER_HIGH_RISK'];
    const sevCycle = ['Critical', 'High', 'High', 'Medium', 'Medium'];
    for (let i = 1; i <= 15; i++) {
      const excId = crypto.randomUUID();
      exceptionIds.push(excId);
      const siteId = activeSites[(i - 1) % activeSites.length];
      const prodId = productIds[(i - 1) % productIds.length];
      const excType = excTypes[(i - 1) % excTypes.length];
      const sev = sevCycle[(i - 1) % sevCycle.length];
      exceptionRows.push([
        excId,
        orgId,
        siteId,
        excType,
        'product',
        prodId,
        prodId,
        `SMP:${orgId}:${excType}:${i}`,
        sev,
        'Open',
        actorId,
        `[SAMPLE] ${excType.replace(/_/g, ' ')} on SMP-${catalog.prefix}-${String(i).padStart(3, '0')}`,
        `Simulated ${industry} baseline risk case #${i} generated for your starter workspace evaluation.`,
        'Sample risk assessment; resolve or remove sample pack before production go-live.',
        `sample_baseline_${excType.toLowerCase()}_check(${i})`,
        'Compare transfer / alternate supplier recovery options.',
        92 - i * 2,
        i <= 8 ? 20 + i * 2 : 0,
        i <= 8 ? 40 : 60,
        i <= 8 ? 60 + i * 2 : 50,
        'SAMPLE_PACK_BASELINE',
        'rules-v3.0',
        1,
        now,
        now,
        now,
        JSON.stringify({ sampleBatchId: batchId, industry, index: i, label: 'DEMO_SAMPLE_PACK' }),
        1,
        now,
        now,
      ]);
    }
    await batchInsert(
      tx,
      'exceptions',
      ['id', 'org_id', 'site_id', 'exception_type', 'subject_type', 'subject_id', 'product_id', 'dedupe_key', 'severity', 'status', 'owner_id', 'title', 'summary', 'consequence', 'calculation_detail', 'recommended_action', 'risk_score', 'shortage_qty', 'projected_supply', 'projected_demand', 'detection_method', 'model_version', 'revision', 'first_seen', 'last_seen', 'first_impact_at', 'evidence_json', 'is_sample', 'created_at', 'updated_at'],
      exceptionRows
    );

    // 10. 20 Notifications
    const notifRows: unknown[][] = [];
    for (let i = 1; i <= 20; i++) {
      notifRows.push([
        crypto.randomUUID(),
        orgId,
        actorId,
        activeSites[(i - 1) % activeSites.length],
        i <= 5 ? 'CRITICAL_EXCEPTION' : 'SAMPLE_PACK_INFO',
        `[SAMPLE] ${industry} Alert #${i}`,
        `Sample starter pack item #${i}. You can remove sample data anytime from Organization Settings.`,
        '/exceptions',
        `smp:${orgId}:notif:${i}`,
        now,
      ]);
    }
    await batchInsert(
      tx,
      'notifications',
      ['id', 'org_id', 'user_id', 'site_id', 'notification_type', 'title', 'body', 'link_path', 'dedupe_key', 'created_at'],
      notifRows,
      true
    );

    // 11. Historical demand observations for first 5 sample SKUs so demand planning renders charts immediately
    const demandRows: unknown[][] = [];
    for (let pIdx = 0; pIdx < 5; pIdx++) {
      const pid = productIds[pIdx];
      for (let d = 30; d >= 1; d--) {
        demandRows.push([
          crypto.randomUUID(),
          orgId,
          primarySite,
          pid,
          isoDay(-d),
          14 + ((d + pIdx) % 9),
          0,
          0,
          `smp:${orgId}:dem:${pIdx}:${d}`,
          now,
        ]);
      }
    }
    await batchInsert(
      tx,
      'demand_observations',
      ['id', 'org_id', 'site_id', 'product_id', 'period_start', 'quantity', 'committed_flag', 'stockout_flag', 'source_key', 'as_of'],
      demandRows,
      true
    );

    // 12. Source Data Freshness Feeds (Dashboard source health)
    const feedDefs = [
      ['ERP_PO', 'ERP Procurement Sync', 'SAP / REST Ingestion'],
      ['WMS_STOCK', 'Warehouse Stock Balances', 'WMS Edge Sync'],
      ['TMS_EVENTS', 'Shipment Tracking Feed', 'Carrier Webhook'],
      ['DEMAND_OBS', 'Daily Consumption & Demand Feed', 'Demand Historian'],
    ];
    const sourceFeedRows = feedDefs.map(([code, title, sys]) => [
      crypto.randomUUID(),
      orgId,
      primarySite,
      `SMP-${code}-${tag}`,
      title,
      sys,
      now,
      now,
      24,
      'FRESH',
    ]);
    await batchInsert(
      tx,
      'source_feeds',
      ['id', 'org_id', 'site_id', 'feed_code', 'feed_name', 'source_system', 'last_event_at', 'last_ingested_at', 'stale_threshold_hours', 'status'],
      sourceFeedRows,
      true
    );

    // 13. Decisions / Pending Approvals (populating KPI card + /approvals page)
    const decisionRows = [0, 1, 2].map((idx) => {
      const excId = exceptionIds[idx];
      const status = idx < 2 ? 'Submitted' : 'Approved';
      return [
        crypto.randomUUID(),
        orgId,
        activeSites[idx % activeSites.length],
        excId,
        1,
        idx === 0 ? 'TRANSFER_STOCK' : idx === 1 ? 'ALTERNATE_SUPPLIER' : 'EXPEDITE_INBOUND',
        `[SAMPLE] ${idx === 0 ? 'Inter-site safety buffer transfer (+20 units)' : idx === 1 ? 'Alternate qualified supplier allocation' : 'Express air-freight expediting'}`,
        JSON.stringify({ sampleBatchId: batchId, sourceSite: activeSites[1] ?? primarySite }),
        `${isoDay(2 + idx)}T18:00:00Z`,
        20,
        idx === 0 ? 4 : 0,
        14500 + idx * 8200,
        'Generated from starter workspace baseline stock & supplier lead-time snapshot.',
        `snap-smp-${tag}-${idx + 1}`,
        JSON.stringify({ stockAvailable: 40, safetyStock: 20, sample: true }),
        'Recommended recovery action ready for governance approval.',
        status,
        actorId,
        actorId,
        now,
        now,
        now,
      ];
    });
    await batchInsert(
      tx,
      'decisions',
      ['id', 'org_id', 'site_id', 'exception_id', 'revision', 'option_type', 'option_title', 'option_payload_json', 'expected_arrival', 'qty_covered', 'remaining_shortage', 'known_cost_inr', 'assumptions', 'evidence_snapshot_id', 'evidence_snapshot_json', 'rationale', 'status', 'created_by', 'submitted_by', 'submitted_at', 'created_at', 'updated_at'],
      decisionRows
    );

    // 14. Purchase Requests, RFQs & Supplier Quotations (populating /procurement tabs)
    const prIds: string[] = [];
    const prRows: unknown[][] = [];
    for (let i = 1; i <= 5; i++) {
      const prId = crypto.randomUUID();
      prIds.push(prId);
      prRows.push([
        prId,
        orgId,
        projectIds[(i - 1) % projectIds.length],
        activeSites[(i - 1) % activeSites.length],
        productIds[(i - 1) % productIds.length],
        `SMP-PR-${tag}-${String(i).padStart(2, '0')}`,
        50 + i * 10,
        isoDay(6 + i),
        85000 + i * 15000,
        `[SAMPLE] Planned replenishment for ${industry} line #${i}`,
        i <= 3 ? 'Submitted' : 'Approved',
        actorId,
        i > 3 ? actorId : null,
        i > 3 ? now : null,
        now,
        now,
      ]);
    }
    await batchInsert(
      tx,
      'purchase_requests',
      ['id', 'org_id', 'project_id', 'site_id', 'product_id', 'pr_number', 'qty', 'needed_by', 'estimated_cost_inr', 'reason', 'status', 'requested_by', 'approved_by', 'approved_at', 'created_at', 'updated_at'],
      prRows,
      true
    );

    const rfqRows: unknown[][] = [];
    const quoteRows: unknown[][] = [];
    for (let i = 1; i <= 3; i++) {
      const rfqId = crypto.randomUUID();
      const pid = productIds[(i - 1) % productIds.length];
      rfqRows.push([
        rfqId,
        orgId,
        prIds[(i - 1) % prIds.length],
        activeSites[(i - 1) % activeSites.length],
        pid,
        `SMP-RFQ-${tag}-${String(i).padStart(2, '0')}`,
        80 + i * 20,
        isoDay(5 + i),
        i === 3 ? 'Awarded' : 'Open',
        actorId,
        now,
      ]);
      quoteRows.push(
        [crypto.randomUUID(), orgId, rfqId, supplierIds[(i - 1) % supplierIds.length], 1250 + i * 140, 18, 4 + i, isoDay(30), 'Primary qualified bidder quote', i === 3 ? 'Selected' : 'Submitted', actorId, now],
        [crypto.randomUUID(), orgId, rfqId, supplierIds[(i + 2) % supplierIds.length], 1340 + i * 150, 18, 3 + i, isoDay(30), 'Secondary alternate quote', 'Submitted', actorId, now]
      );
    }
    await batchInsert(
      tx,
      'rfqs',
      ['id', 'org_id', 'pr_id', 'site_id', 'product_id', 'rfq_number', 'qty', 'due_date', 'status', 'created_by', 'created_at'],
      rfqRows,
      true
    );
    await batchInsert(
      tx,
      'supplier_quotations',
      ['id', 'org_id', 'rfq_id', 'supplier_id', 'unit_price', 'gst_rate', 'lead_days', 'valid_until', 'notes', 'status', 'submitted_by', 'created_at'],
      quoteRows
    );

    // 15. WMS Zones, Rack/Bins & Warehouse Activities (populating /warehouses)
    const zoneIds: string[] = [];
    const zoneRows: unknown[][] = [];
    const binRows: unknown[][] = [];
    const whActRows: unknown[][] = [];
    for (let i = 0; i < warehouseIds.length; i++) {
      const whId = warehouseIds[i];
      const zId = crypto.randomUUID();
      zoneIds.push(zId);
      zoneRows.push([zId, orgId, whId, `SMP-Z${i + 1}`, `High-Bay Storage Zone ${i + 1}`, i === 4 ? 'QUARANTINE' : 'AMBIENT', 500, 260 + i * 25]);
      binRows.push(
        [crypto.randomUUID(), orgId, zId, `R${i + 1}-B01`, productIds[i], 45 + i * 5, 100],
        [crypto.randomUUID(), orgId, zId, `R${i + 1}-B02`, productIds[i + 5], 30 + i * 4, 100]
      );
      whActRows.push([
        crypto.randomUUID(),
        orgId,
        whId,
        i % 2 === 0 ? 'INWARD' : 'OUTWARD',
        `SMP-ACT-${tag}-${i + 1}`,
        productIds[i],
        25 + i * 5,
        actorId,
        '[SAMPLE] Warehouse dock movement recorded',
        now,
      ]);
    }
    await batchInsert(tx, 'warehouse_zones', ['id', 'org_id', 'warehouse_id', 'code', 'name', 'zone_type', 'capacity_units', 'used_units'], zoneRows);
    await batchInsert(tx, 'warehouse_bins', ['id', 'org_id', 'zone_id', 'bin_code', 'product_id', 'qty', 'capacity_units'], binRows);
    await batchInsert(tx, 'warehouse_activities', ['id', 'org_id', 'warehouse_id', 'activity_type', 'reference_id', 'product_id', 'qty', 'actor_id', 'notes', 'created_at'], whActRows);

    // 16. Fleet & TMS (Transporters, Vehicles, Drivers, Routes)
    const trIds: string[] = [];
    const trRows: unknown[][] = [];
    const vehRows: unknown[][] = [];
    const drvRows: unknown[][] = [];
    const routeRows: unknown[][] = [];
    for (let i = 1; i <= 3; i++) {
      const trId = crypto.randomUUID();
      trIds.push(trId);
      trRows.push([trId, orgId, `SMP-TR-${tag}-${i}`, `[SAMPLE] Express Freight Partner ${i}`, `+91-98100020${i}`, Number((4.3 + i * 0.2).toFixed(1)), 1]);
      vehRows.push([crypto.randomUUID(), orgId, trId, `KA-01-SMP-${100 + i}`, i === 1 ? '14ft Reefer' : '32ft Multi-Axle', 8500 + i * 1500, i === 1 ? 'IN_TRANSIT' : 'AVAILABLE']);
      drvRows.push([crypto.randomUUID(), orgId, trId, `Sample Driver ${i}`, `DL-KA01-202600${i}`, `+91-98200030${i}`, 'ACTIVE']);
      routeRows.push([crypto.randomUUID(), orgId, `SMP-RT-${tag}-${i}`, 'Bengaluru Hub', i === 1 ? 'Pune Chakan' : i === 2 ? 'Chennai Port' : 'Hyderabad ICD', 540 + i * 140, 11 + i * 3, 18500 + i * 4200]);
    }
    await batchInsert(tx, 'transporters', ['id', 'org_id', 'code', 'name', 'contact_phone', 'rating', 'active'], trRows, true);
    await batchInsert(tx, 'vehicles', ['id', 'org_id', 'transporter_id', 'registration_no', 'vehicle_type', 'capacity_kg', 'status'], vehRows, true);
    await batchInsert(tx, 'drivers', ['id', 'org_id', 'transporter_id', 'name', 'license_no', 'phone', 'status'], drvRows);
    await batchInsert(tx, 'routes', ['id', 'org_id', 'code', 'origin_name', 'destination_name', 'distance_km', 'estimated_hours', 'base_freight_inr'], routeRows, true);

    // 17. External Signals & Published Baseline Forecast Run (populating /planning)
    const signalRows = [
      [crypto.randomUUID(), orgId, 'MARKET_PRICE', `SMP-${catalog.prefix}-001`, 'Western Corridor', '[SAMPLE] Industrial Alloy Spot Index +6.4%', 'Medium', '+6.4% MoM', 6.4, 'Sample Pack Market Feed', 'MANUAL_OR_CSV', now, now, actorId],
      [crypto.randomUUID(), orgId, 'WEATHER', null, 'Nhava Sheva / Mumbai Port', '[SAMPLE] Coastal Port Swell Congestion Advisory', 'High', '18h berth delay', null, 'Sample Pack Port Advisory', 'MANUAL_OR_CSV', now, now, actorId],
      [crypto.randomUUID(), orgId, 'ECONOMIC', null, 'BLR-PUN Highway', '[SAMPLE] Linehaul Spot Freight Rate Revision', 'Low', '+3.2% per ton-km', 3.2, 'Sample Pack TMS Benchmark', 'MANUAL_OR_CSV', now, now, actorId],
    ];
    await batchInsert(
      tx,
      'external_signals',
      ['id', 'org_id', 'signal_type', 'material_sku', 'location', 'title', 'severity', 'value_text', 'numeric_delta_pct', 'source_name', 'integration_status', 'observed_at', 'last_synced_at', 'created_by'],
      signalRows
    );

    const fcRunId = crypto.randomUUID();
    await tx.execute(
      `INSERT INTO forecast_runs (
        id, org_id, site_id, product_id, method, data_cutoff, horizon_days, confidence_level,
        data_gaps, wape, mae, bias, sample_days, status, version, revision, created_by, approved_by, published_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'SEASONAL_NAIVE_7D', ?, 14, 'MEDIUM', 'Generated from 30-day starter sample history', 11.4, 2.3, 0.4, 30, 'PUBLISHED', 1, 1, ?, ?, ?, ?, ?)`,
      [fcRunId, orgId, primarySite, productIds[0], isoDay(-1), actorId, actorId, now, now, now]
    );
    const fcPoints = Array.from({ length: 14 }, (_, idx) => {
      const qty = 16 + (idx % 5);
      return [crypto.randomUUID(), fcRunId, isoDay(idx + 1), qty, null, qty, Math.max(0, qty - 3), qty + 4];
    });
    await batchInsert(
      tx,
      'forecast_points',
      ['id', 'forecast_run_id', 'horizon_date', 'baseline_qty', 'override_qty', 'final_qty', 'lower_bound', 'upper_bound'],
      fcPoints,
      true
    );

    const counts = {
      suppliers: 25,
      contractors: 15,
      materials: 50,
      warehouses: 5,
      inventory: invCount,
      purchaseOrders: 30,
      shipments: 20,
      projects: 10,
      riskAssessments: 15,
      notifications: 20,
    };

    await tx.execute(
      `INSERT INTO sample_data_batches (id, org_id, industry, record_counts_json, status, created_by, created_at)
       VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?)`,
      [batchId, orgId, industry, JSON.stringify(counts), actorId, now]
    );

    await recordAuditEvent(tx, {
      orgId,
      actorId,
      action: 'SAMPLE_PACK_GENERATED',
      entityType: 'sample_data_batch',
      entityId: batchId,
      outcome: 'SUCCESS',
      details: { industry, counts },
    });
  });

  return {
    batchId,
    counts: {
      suppliers: 25,
      contractors: 15,
      materials: 50,
      warehouses: 5,
      inventory: 100,
      purchaseOrders: 30,
      shipments: 20,
      projects: 10,
      riskAssessments: 15,
      notifications: 20,
    },
  };
}

export async function removeIndustrySamplePack(
  db: DbClient,
  orgId: string,
  actorId: string
): Promise<{ removed: boolean; removedAt: string }> {
  const now = new Date().toISOString();

  await db.transaction(async (tx) => {
    await tx.execute(
      `DELETE FROM exception_events WHERE org_id = ? AND exception_id IN (SELECT id FROM exceptions WHERE org_id = ? AND is_sample = 1)`,
      [orgId, orgId]
    );
    await tx.execute(
      `DELETE FROM decision_reviews WHERE org_id = ? AND decision_id IN (SELECT id FROM decisions WHERE org_id = ? AND exception_id IN (SELECT id FROM exceptions WHERE org_id = ? AND is_sample = 1))`,
      [orgId, orgId, orgId]
    );
    await tx.execute(
      `DELETE FROM executions WHERE org_id = ? AND decision_id IN (SELECT id FROM decisions WHERE org_id = ? AND exception_id IN (SELECT id FROM exceptions WHERE org_id = ? AND is_sample = 1))`,
      [orgId, orgId, orgId]
    );
    await tx.execute(
      `DELETE FROM decisions WHERE org_id = ? AND exception_id IN (SELECT id FROM exceptions WHERE org_id = ? AND is_sample = 1)`,
      [orgId, orgId]
    );
    await tx.execute('DELETE FROM exceptions WHERE org_id = ? AND is_sample = 1', [orgId]);

    await tx.execute(
      `DELETE FROM shipment_events WHERE org_id = ? AND shipment_id IN (SELECT id FROM shipments WHERE org_id = ? AND is_sample = 1)`,
      [orgId, orgId]
    );
    await tx.execute(
      `DELETE FROM shipment_lines WHERE org_id = ? AND shipment_id IN (SELECT id FROM shipments WHERE org_id = ? AND is_sample = 1)`,
      [orgId, orgId]
    );
    await tx.execute('DELETE FROM shipments WHERE org_id = ? AND is_sample = 1', [orgId]);

    await tx.execute(
      `DELETE FROM supplier_quotations WHERE org_id = ? AND rfq_id IN (SELECT id FROM rfqs WHERE org_id = ? AND rfq_number LIKE 'SMP-RFQ-%')`,
      [orgId, orgId]
    );
    await tx.execute(`DELETE FROM rfqs WHERE org_id = ? AND rfq_number LIKE 'SMP-RFQ-%'`, [orgId]);
    await tx.execute(`DELETE FROM purchase_requests WHERE org_id = ? AND pr_number LIKE 'SMP-PR-%'`, [orgId]);

    await tx.execute(
      `DELETE FROM purchase_order_lines WHERE org_id = ? AND po_id IN (SELECT id FROM purchase_orders WHERE org_id = ? AND is_sample = 1)`,
      [orgId, orgId]
    );
    await tx.execute('DELETE FROM purchase_orders WHERE org_id = ? AND is_sample = 1', [orgId]);

    await tx.execute(`DELETE FROM notifications WHERE org_id = ? AND dedupe_key LIKE 'smp:%'`, [orgId]);
    await tx.execute(`DELETE FROM source_feeds WHERE org_id = ? AND feed_code LIKE 'SMP-%'`, [orgId]);
    await tx.execute(`DELETE FROM external_signals WHERE org_id = ? AND source_name LIKE 'Sample Pack%'`, [orgId]);
    await tx.execute(
      `DELETE FROM forecast_overrides WHERE org_id = ? AND forecast_run_id IN (SELECT id FROM forecast_runs WHERE org_id = ? AND product_id IN (SELECT id FROM products WHERE org_id = ? AND is_sample = 1))`,
      [orgId, orgId, orgId]
    );
    await tx.execute(
      `DELETE FROM forecast_points WHERE forecast_run_id IN (SELECT id FROM forecast_runs WHERE org_id = ? AND product_id IN (SELECT id FROM products WHERE org_id = ? AND is_sample = 1))`,
      [orgId, orgId]
    );
    await tx.execute(
      `DELETE FROM forecast_runs WHERE org_id = ? AND product_id IN (SELECT id FROM products WHERE org_id = ? AND is_sample = 1)`,
      [orgId, orgId]
    );
    await tx.execute(`DELETE FROM demand_observations WHERE org_id = ? AND source_key LIKE 'smp:%'`, [orgId]);

    await tx.execute('DELETE FROM projects WHERE org_id = ? AND is_sample = 1', [orgId]);
    await tx.execute('DELETE FROM stock_balances WHERE org_id = ? AND is_sample = 1', [orgId]);
    await tx.execute(
      `DELETE FROM warehouse_activities WHERE org_id = ? AND warehouse_id IN (SELECT id FROM warehouses WHERE org_id = ? AND is_sample = 1)`,
      [orgId, orgId]
    );
    await tx.execute(
      `DELETE FROM warehouse_bins WHERE org_id = ? AND zone_id IN (SELECT id FROM warehouse_zones WHERE org_id = ? AND warehouse_id IN (SELECT id FROM warehouses WHERE org_id = ? AND is_sample = 1))`,
      [orgId, orgId, orgId]
    );
    await tx.execute(
      `DELETE FROM warehouse_zones WHERE org_id = ? AND warehouse_id IN (SELECT id FROM warehouses WHERE org_id = ? AND is_sample = 1)`,
      [orgId, orgId]
    );
    await tx.execute('DELETE FROM warehouses WHERE org_id = ? AND is_sample = 1', [orgId]);

    await tx.execute(
      `DELETE FROM vehicles WHERE org_id = ? AND transporter_id IN (SELECT id FROM transporters WHERE org_id = ? AND code LIKE 'SMP-TR-%')`,
      [orgId, orgId]
    );
    await tx.execute(
      `DELETE FROM drivers WHERE org_id = ? AND transporter_id IN (SELECT id FROM transporters WHERE org_id = ? AND code LIKE 'SMP-TR-%')`,
      [orgId, orgId]
    );
    await tx.execute(`DELETE FROM transporters WHERE org_id = ? AND code LIKE 'SMP-TR-%'`, [orgId]);
    await tx.execute(`DELETE FROM routes WHERE org_id = ? AND code LIKE 'SMP-RT-%'`, [orgId]);

    await tx.execute(
      `DELETE FROM supplier_items WHERE org_id = ? AND (supplier_id IN (SELECT id FROM suppliers WHERE org_id = ? AND is_sample = 1) OR product_id IN (SELECT id FROM products WHERE org_id = ? AND is_sample = 1))`,
      [orgId, orgId, orgId]
    );
    await tx.execute('DELETE FROM suppliers WHERE org_id = ? AND is_sample = 1', [orgId]);
    await tx.execute('DELETE FROM products WHERE org_id = ? AND is_sample = 1', [orgId]);
    await tx.execute('DELETE FROM companies WHERE org_id = ? AND is_sample = 1', [orgId]);

    await tx.execute(
      `UPDATE sample_data_batches SET status = 'REMOVED', removed_at = ? WHERE org_id = ? AND status = 'ACTIVE'`,
      [now, orgId]
    );
    await tx.execute(`UPDATE organizations SET workspace_mode = 'CLEAN', updated_at = ? WHERE id = ?`, [now, orgId]);

    await recordAuditEvent(tx, {
      orgId,
      actorId,
      action: 'SAMPLE_PACK_REMOVED',
      entityType: 'organization',
      entityId: orgId,
      outcome: 'SUCCESS',
      details: { removedAt: now },
    });
  });

  return { removed: true, removedAt: now };
}
