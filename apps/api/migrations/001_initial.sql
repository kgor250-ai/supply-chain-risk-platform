-- V0.1 Supply Chain Risk Prediction & Decision Support Schema
-- Supports SQLite (local pilot via node:sqlite) and clean relational constraints.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  default_currency TEXT NOT NULL DEFAULT 'INR',
  default_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  data_mode TEXT NOT NULL DEFAULT 'LOCAL_PILOT_SEED',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  site_type TEXT NOT NULL DEFAULT 'PLANT',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, code),
  UNIQUE(org_id, id)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  identity_subject TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memberships (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN (
    'platform_admin',
    'planner',
    'buyer',
    'warehouse_operator',
    'logistics_coordinator',
    'operations_approver',
    'analyst'
  )),
  can_approve INTEGER NOT NULL DEFAULT 0,
  approval_limit_inr REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, user_id),
  UNIQUE(org_id, id)
);

CREATE TABLE IF NOT EXISTS site_grants (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  membership_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(membership_id, site_id),
  FOREIGN KEY(org_id, membership_id) REFERENCES memberships(org_id, id),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id)
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  base_uom TEXT NOT NULL,
  unit_cost REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'INR',
  safety_stock_default REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, sku),
  UNIQUE(org_id, id)
);

CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  supplier_code TEXT NOT NULL,
  name TEXT NOT NULL,
  qualification_status TEXT NOT NULL CHECK (qualification_status IN ('QUALIFIED', 'CONDITIONAL', 'PENDING_AUDIT', 'DISQUALIFIED')),
  lead_time_days INTEGER NOT NULL DEFAULT 7,
  capacity_per_week REAL NOT NULL DEFAULT 500,
  otif_score REAL,
  quality_rate REAL,
  sample_size INTEGER NOT NULL DEFAULT 0,
  scorecard_period TEXT NOT NULL DEFAULT 'Last 90 days',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, supplier_code),
  UNIQUE(org_id, id)
);

CREATE TABLE IF NOT EXISTS supplier_items (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  supplier_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  unit_price REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  moq REAL NOT NULL DEFAULT 1,
  pack_size REAL NOT NULL DEFAULT 1,
  lead_days INTEGER NOT NULL,
  capacity_units REAL NOT NULL,
  valid_until TEXT NOT NULL,
  approved_flag INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(org_id, supplier_id) REFERENCES suppliers(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  po_number TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('Draft', 'Issued', 'Acknowledged', 'Partially Received', 'Received', 'Cancelled')),
  ordered_at TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  source_ref TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  acknowledged_at TEXT,
  acknowledged_by TEXT,
  notes TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, po_number),
  UNIQUE(org_id, id),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id),
  FOREIGN KEY(org_id, supplier_id) REFERENCES suppliers(org_id, id)
);
CREATE INDEX IF NOT EXISTS idx_po_org_site_status ON purchase_orders(org_id, site_id, status);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  po_id TEXT NOT NULL,
  line_no INTEGER NOT NULL,
  product_id TEXT NOT NULL,
  ordered_qty REAL NOT NULL CHECK (ordered_qty > 0),
  received_accepted_qty REAL NOT NULL DEFAULT 0,
  received_quarantined_qty REAL NOT NULL DEFAULT 0,
  cancelled_qty REAL NOT NULL DEFAULT 0,
  unit_cost REAL NOT NULL CHECK (unit_cost >= 0),
  due_date TEXT NOT NULL,
  original_due_date TEXT NOT NULL,
  promised_date TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(po_id, line_no),
  UNIQUE(org_id, id),
  FOREIGN KEY(org_id, po_id) REFERENCES purchase_orders(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);
CREATE INDEX IF NOT EXISTS idx_pol_due_product ON purchase_order_lines(due_date, product_id);

CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  po_id TEXT NOT NULL,
  receipt_ref TEXT NOT NULL,
  received_at TEXT NOT NULL,
  posted_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'REVERSED')),
  notes TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(org_id, receipt_ref),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id),
  FOREIGN KEY(org_id, po_id) REFERENCES purchase_orders(org_id, id)
);

CREATE TABLE IF NOT EXISTS receipt_lines (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  receipt_id TEXT NOT NULL REFERENCES receipts(id),
  po_line_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  accepted_qty REAL NOT NULL DEFAULT 0 CHECK (accepted_qty >= 0),
  quarantined_qty REAL NOT NULL DEFAULT 0 CHECK (quarantined_qty >= 0),
  expected_qty REAL,
  event_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(org_id, event_id),
  FOREIGN KEY(org_id, po_line_id) REFERENCES purchase_order_lines(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);

CREATE TABLE IF NOT EXISTS stock_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('usable', 'reserved', 'quarantined', 'inbound')),
  delta REAL NOT NULL,
  reason TEXT NOT NULL,
  event_time TEXT NOT NULL,
  source_key TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(org_id, source_key),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);
CREATE INDEX IF NOT EXISTS idx_stock_events_lookup ON stock_events(org_id, site_id, product_id, event_time);

CREATE TABLE IF NOT EXISTS stock_balances (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  usable_qty REAL NOT NULL DEFAULT 0 CHECK (usable_qty >= 0),
  reserved_qty REAL NOT NULL DEFAULT 0 CHECK (reserved_qty >= 0),
  quarantined_qty REAL NOT NULL DEFAULT 0 CHECK (quarantined_qty >= 0),
  inbound_qty REAL NOT NULL DEFAULT 0 CHECK (inbound_qty >= 0),
  safety_stock_qty REAL NOT NULL DEFAULT 0,
  protected_min_qty REAL NOT NULL DEFAULT 0,
  as_of TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, site_id, product_id),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);

CREATE TABLE IF NOT EXISTS shipments (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  origin_site_id TEXT,
  po_id TEXT,
  carrier TEXT NOT NULL,
  tracking_ref TEXT NOT NULL,
  eta TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('Planned', 'Dispatched', 'In Transit', 'Delivered', 'Cancelled')),
  last_milestone_at TEXT NOT NULL,
  delivery_evidence_ref TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, tracking_ref),
  UNIQUE(org_id, id),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id)
);

CREATE TABLE IF NOT EXISTS shipment_lines (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  shipment_id TEXT NOT NULL,
  po_line_id TEXT,
  product_id TEXT NOT NULL,
  qty REAL NOT NULL CHECK (qty > 0),
  FOREIGN KEY(org_id, shipment_id) REFERENCES shipments(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);

CREATE TABLE IF NOT EXISTS shipment_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  shipment_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('Planned', 'Dispatched', 'In Transit', 'Delivered', 'Cancelled', 'Delay Notice', 'Customs Hold')),
  event_time TEXT NOT NULL,
  ingested_at TEXT NOT NULL,
  source_key TEXT NOT NULL,
  location TEXT,
  evidence_ref TEXT,
  notes TEXT,
  UNIQUE(org_id, source_key),
  FOREIGN KEY(org_id, shipment_id) REFERENCES shipments(org_id, id)
);

CREATE TABLE IF NOT EXISTS demand_observations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  period_start TEXT NOT NULL,
  quantity REAL NOT NULL,
  committed_flag INTEGER NOT NULL DEFAULT 0,
  stockout_flag INTEGER NOT NULL DEFAULT 0,
  source_key TEXT NOT NULL,
  as_of TEXT NOT NULL,
  UNIQUE(org_id, source_key),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);
CREATE INDEX IF NOT EXISTS idx_demand_obs_lookup ON demand_observations(org_id, site_id, product_id, period_start);

CREATE TABLE IF NOT EXISTS forecast_runs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  method TEXT NOT NULL,
  data_cutoff TEXT NOT NULL,
  horizon_days INTEGER NOT NULL DEFAULT 30,
  confidence_level TEXT NOT NULL,
  data_gaps TEXT,
  wape REAL,
  mae REAL,
  bias REAL,
  sample_days INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'PUBLISHED')),
  version INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  approved_by TEXT,
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);

CREATE TABLE IF NOT EXISTS forecast_points (
  id TEXT PRIMARY KEY,
  forecast_run_id TEXT NOT NULL REFERENCES forecast_runs(id),
  horizon_date TEXT NOT NULL,
  baseline_qty REAL NOT NULL,
  override_qty REAL,
  final_qty REAL NOT NULL,
  lower_bound REAL,
  upper_bound REAL,
  UNIQUE(forecast_run_id, horizon_date)
);

CREATE TABLE IF NOT EXISTS forecast_overrides (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  forecast_run_id TEXT NOT NULL REFERENCES forecast_runs(id),
  version INTEGER NOT NULL,
  horizon_date TEXT NOT NULL,
  old_value REAL NOT NULL,
  new_value REAL NOT NULL,
  reason TEXT NOT NULL,
  editor_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS risk_thresholds (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  horizon_days INTEGER NOT NULL DEFAULT 7,
  critical_hours INTEGER NOT NULL DEFAULT 48,
  dwell_hours INTEGER NOT NULL DEFAULT 48,
  stale_feed_hours INTEGER NOT NULL DEFAULT 24,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id)
);

CREATE TABLE IF NOT EXISTS exceptions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  exception_type TEXT NOT NULL CHECK (exception_type IN (
    'STOCK_SHORTAGE',
    'LATE_ORDER',
    'LOW_STOCK',
    'RECEIPT_DISCREPANCY',
    'SHIPMENT_DWELL',
    'DATA_FRESHNESS'
  )),
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  product_id TEXT,
  dedupe_key TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('Critical', 'High', 'Medium', 'Low')),
  status TEXT NOT NULL CHECK (status IN ('Open', 'Acknowledged', 'Investigating', 'Action Pending', 'Resolved', 'Closed', 'Dismissed')),
  owner_id TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  consequence TEXT NOT NULL,
  calculation_detail TEXT NOT NULL,
  risk_score REAL NOT NULL DEFAULT 0,
  shortage_qty REAL NOT NULL DEFAULT 0,
  projected_supply REAL,
  projected_demand REAL,
  detection_method TEXT NOT NULL DEFAULT 'RULE_ENGINE_V01',
  model_version TEXT NOT NULL DEFAULT 'rules-v0.1',
  revision INTEGER NOT NULL DEFAULT 1,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  first_impact_at TEXT,
  resolved_at TEXT,
  closed_at TEXT,
  resolution_evidence TEXT,
  parent_exception_id TEXT,
  evidence_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id)
);
CREATE INDEX IF NOT EXISTS idx_exceptions_scope ON exceptions(org_id, site_id, status, severity);
CREATE INDEX IF NOT EXISTS idx_exceptions_dedupe ON exceptions(org_id, dedupe_key, status);

CREATE TABLE IF NOT EXISTS exception_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  exception_id TEXT NOT NULL REFERENCES exceptions(id),
  event_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  note TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  exception_id TEXT NOT NULL REFERENCES exceptions(id),
  revision INTEGER NOT NULL DEFAULT 1,
  option_type TEXT NOT NULL CHECK (option_type IN ('TRANSFER_STOCK', 'EXPEDITE_INBOUND', 'ALTERNATE_SUPPLIER', 'REPLENISH', 'LOGISTICS_RECOVERY')),
  option_title TEXT NOT NULL,
  option_payload_json TEXT NOT NULL,
  expected_arrival TEXT NOT NULL,
  qty_covered REAL NOT NULL,
  remaining_shortage REAL NOT NULL,
  known_cost_inr REAL NOT NULL,
  assumptions TEXT NOT NULL,
  evidence_snapshot_id TEXT NOT NULL,
  evidence_snapshot_json TEXT NOT NULL,
  rationale TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('Draft', 'Submitted', 'Approved', 'Rejected', 'Executed', 'Confirmed')),
  created_by TEXT NOT NULL,
  submitted_by TEXT,
  submitted_at TEXT,
  execution_mode TEXT DEFAULT 'LOCAL_SIMULATED',
  execution_ref TEXT,
  execution_confirmed_by TEXT,
  execution_confirmed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id)
);

CREATE TABLE IF NOT EXISTS decision_reviews (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  decision_id TEXT NOT NULL REFERENCES decisions(id),
  decision_revision INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('APPROVED', 'REJECTED')),
  reviewer_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  reviewed_at TEXT NOT NULL,
  UNIQUE(decision_id, decision_revision, outcome)
);

CREATE TABLE IF NOT EXISTS executions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  decision_id TEXT NOT NULL REFERENCES decisions(id),
  decision_revision INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'CONFIRMED', 'FAILED')),
  mode TEXT NOT NULL DEFAULT 'LOCAL_SIMULATED',
  execution_ref TEXT,
  executor_id TEXT NOT NULL,
  confirmation_notes TEXT,
  revalidated_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(decision_id, decision_revision)
);

CREATE TABLE IF NOT EXISTS source_feeds (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  feed_code TEXT NOT NULL,
  feed_name TEXT NOT NULL,
  source_system TEXT NOT NULL,
  last_event_at TEXT NOT NULL,
  last_ingested_at TEXT NOT NULL,
  stale_threshold_hours INTEGER NOT NULL DEFAULT 24,
  status TEXT NOT NULL,
  UNIQUE(org_id, feed_code),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id)
);

CREATE TABLE IF NOT EXISTS import_batches (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('products', 'suppliers', 'inventory_opening', 'purchase_orders', 'receipts', 'shipments', 'demand_history')),
  filename TEXT NOT NULL,
  source TEXT NOT NULL,
  schema_version TEXT NOT NULL DEFAULT 'v1',
  checksum TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('VALIDATING', 'PREVIEWED', 'COMMITTED', 'PARTIAL_COMMIT', 'FAILED')),
  revision INTEGER NOT NULL DEFAULT 1,
  total_rows INTEGER NOT NULL DEFAULT 0,
  accepted_rows INTEGER NOT NULL DEFAULT 0,
  duplicate_rows INTEGER NOT NULL DEFAULT 0,
  rejected_rows INTEGER NOT NULL DEFAULT 0,
  committed_rows INTEGER NOT NULL DEFAULT 0,
  predecessor_batch_id TEXT,
  reconciliation_json TEXT,
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS import_rows (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES import_batches(id),
  row_number INTEGER NOT NULL,
  raw_json TEXT NOT NULL,
  normalized_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('ACCEPTED', 'DUPLICATE', 'REJECTED', 'COMMITTED')),
  error_message TEXT,
  source_key TEXT,
  UNIQUE(batch_id, row_number)
);

CREATE TABLE IF NOT EXISTS outbox_jobs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  job_type TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'DEAD_LETTER')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  last_error TEXT,
  result_json TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, dedupe_key)
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT,
  user_id TEXT NOT NULL REFERENCES users(id),
  notification_type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  link_path TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, dedupe_key)
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT,
  actor_id TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  outcome TEXT NOT NULL,
  correlation_id TEXT,
  details_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_org_created ON audit_events(org_id, created_at);

CREATE TABLE IF NOT EXISTS idempotency_records (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  actor_id TEXT NOT NULL,
  route_key TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(org_id, actor_id, route_key, idempotency_key)
);
