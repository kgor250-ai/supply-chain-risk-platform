-- V1.0 Enterprise Supply Chain Management & Risk Intelligence Schema Extension
-- Preserves all V0.1 pilot tables and data while adding V1.0 roles, orgs/projects,
-- PR/RFQ/quotations, WMS (zones/bins), TMS (transporters/vehicles/drivers/routes),
-- external signals, granular permissions, login history, and expanded risk categories.

PRAGMA foreign_keys = OFF;

-- 1. Widen memberships to support both V0.1 roles and V1.0 roles (super_admin, government, contractor, supplier, logistics_manager, analyst)
CREATE TABLE IF NOT EXISTS memberships_v1 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN (
    'platform_admin', 'planner', 'buyer', 'warehouse_operator', 'logistics_coordinator', 'operations_approver', 'analyst',
    'super_admin', 'government', 'contractor', 'supplier', 'logistics_manager'
  )),
  can_approve INTEGER NOT NULL DEFAULT 0,
  approval_limit_inr REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'PENDING_APPROVAL')),
  supplier_id TEXT,
  company_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, user_id),
  UNIQUE(org_id, id)
);
INSERT OR IGNORE INTO memberships_v1 (id, org_id, user_id, role, can_approve, approval_limit_inr, status, created_at, updated_at)
SELECT id, org_id, user_id, role, can_approve, approval_limit_inr, status, created_at, updated_at FROM memberships;
DROP TABLE memberships;
ALTER TABLE memberships_v1 RENAME TO memberships;

-- 2. Extend users for V1.0 registration, email verification, MFA, phone, department
ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN verification_token TEXT;
ALTER TABLE users ADD COLUMN mfa_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN mfa_code_hint TEXT;
ALTER TABLE users ADD COLUMN phone TEXT;
ALTER TABLE users ADD COLUMN department TEXT;

-- 3. Widen purchase_orders to support V1.0 lifecycle + GST + project link
CREATE TABLE IF NOT EXISTS purchase_orders_v1 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  project_id TEXT,
  rfq_id TEXT,
  po_number TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'Draft', 'Submitted', 'Approved', 'Rejected', 'Issued', 'Acknowledged',
    'Supplier Accepted', 'Processing', 'Dispatched', 'Partially Received', 'Received', 'Completed', 'Cancelled'
  )),
  ordered_at TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  gst_rate REAL NOT NULL DEFAULT 18,
  subtotal_amount REAL NOT NULL DEFAULT 0,
  gst_amount REAL NOT NULL DEFAULT 0,
  total_amount REAL NOT NULL DEFAULT 0,
  expected_delivery_date TEXT,
  actual_delivery_date TEXT,
  source_ref TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  acknowledged_at TEXT,
  acknowledged_by TEXT,
  approved_by TEXT,
  approved_at TEXT,
  rejection_reason TEXT,
  notes TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, po_number),
  UNIQUE(org_id, id),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id),
  FOREIGN KEY(org_id, supplier_id) REFERENCES suppliers(org_id, id)
);
INSERT OR IGNORE INTO purchase_orders_v1 (
  id, org_id, site_id, supplier_id, po_number, status, ordered_at, currency,
  source_ref, revision, acknowledged_at, acknowledged_by, notes, created_by, created_at, updated_at
)
SELECT id, org_id, site_id, supplier_id, po_number, status, ordered_at, currency,
       source_ref, revision, acknowledged_at, acknowledged_by, notes, created_by, created_at, updated_at
FROM purchase_orders;
DROP TABLE purchase_orders;
ALTER TABLE purchase_orders_v1 RENAME TO purchase_orders;
CREATE INDEX IF NOT EXISTS idx_po_org_site_status ON purchase_orders(org_id, site_id, status);

-- 4. Widen shipments for V1.0 TMS lifecycle + transporter/vehicle/driver/route/freight/GPS
CREATE TABLE IF NOT EXISTS shipments_v1 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  origin_site_id TEXT,
  po_id TEXT,
  project_id TEXT,
  transporter_id TEXT,
  vehicle_id TEXT,
  driver_id TEXT,
  route_id TEXT,
  carrier TEXT NOT NULL,
  tracking_ref TEXT NOT NULL,
  eta TEXT NOT NULL,
  actual_delivery_at TEXT,
  freight_cost_inr REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN (
    'Created', 'Assigned', 'Picked Up', 'Planned', 'Dispatched', 'In Transit',
    'Delayed', 'Delivered', 'Failed', 'Closed', 'Cancelled'
  )),
  last_milestone_at TEXT NOT NULL,
  delivery_evidence_ref TEXT,
  gps_consent_enabled INTEGER NOT NULL DEFAULT 0,
  last_gps_lat REAL,
  last_gps_lng REAL,
  last_gps_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, tracking_ref),
  UNIQUE(org_id, id),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id)
);
INSERT OR IGNORE INTO shipments_v1 (
  id, org_id, site_id, origin_site_id, po_id, carrier, tracking_ref, eta, status, last_milestone_at, delivery_evidence_ref, created_at, updated_at
)
SELECT id, org_id, site_id, origin_site_id, po_id, carrier, tracking_ref, eta, status, last_milestone_at, delivery_evidence_ref, created_at, updated_at
FROM shipments;
DROP TABLE shipments;
ALTER TABLE shipments_v1 RENAME TO shipments;

-- 5. Widen exceptions for V1.0 risk categories + project link + recommended action
CREATE TABLE IF NOT EXISTS exceptions_v1 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  project_id TEXT,
  exception_type TEXT NOT NULL CHECK (exception_type IN (
    'STOCK_SHORTAGE', 'LATE_ORDER', 'LOW_STOCK', 'RECEIPT_DISCREPANCY', 'SHIPMENT_DWELL', 'DATA_FRESHNESS',
    'PRICE_ANOMALY', 'SUPPLIER_HIGH_RISK', 'WAREHOUSE_CAPACITY', 'WEATHER_DISRUPTION', 'DEMAND_SUPPLY_IMBALANCE', 'REORDER_THRESHOLD'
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
  recommended_action TEXT,
  risk_score REAL NOT NULL DEFAULT 0,
  shortage_qty REAL NOT NULL DEFAULT 0,
  projected_supply REAL,
  projected_demand REAL,
  detection_method TEXT NOT NULL DEFAULT 'RULE_ENGINE_V01',
  model_version TEXT NOT NULL DEFAULT 'rules-v1.0',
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
INSERT OR IGNORE INTO exceptions_v1 (
  id, org_id, site_id, exception_type, subject_type, subject_id, product_id, dedupe_key,
  severity, status, owner_id, title, summary, consequence, calculation_detail, risk_score,
  shortage_qty, projected_supply, projected_demand, detection_method, model_version, revision,
  first_seen, last_seen, first_impact_at, resolved_at, closed_at, resolution_evidence,
  parent_exception_id, evidence_json, created_at, updated_at
)
SELECT id, org_id, site_id, exception_type, subject_type, subject_id, product_id, dedupe_key,
       severity, status, owner_id, title, summary, consequence, calculation_detail, risk_score,
       shortage_qty, projected_supply, projected_demand, detection_method, model_version, revision,
       first_seen, last_seen, first_impact_at, resolved_at, closed_at, resolution_evidence,
       parent_exception_id, evidence_json, created_at, updated_at
FROM exceptions;
DROP TABLE exceptions;
ALTER TABLE exceptions_v1 RENAME TO exceptions;
CREATE INDEX IF NOT EXISTS idx_exceptions_scope ON exceptions(org_id, site_id, status, severity);
CREATE INDEX IF NOT EXISTS idx_exceptions_dedupe ON exceptions(org_id, dedupe_key, status);

PRAGMA foreign_keys = ON;

-- 6. Granular Role Permissions Matrix (View, Create, Edit, Delete, Approve, Reject, Assign, Export)
CREATE TABLE IF NOT EXISTS role_permissions (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  module TEXT NOT NULL,
  can_view INTEGER NOT NULL DEFAULT 1,
  can_create INTEGER NOT NULL DEFAULT 0,
  can_edit INTEGER NOT NULL DEFAULT 0,
  can_delete INTEGER NOT NULL DEFAULT 0,
  can_approve INTEGER NOT NULL DEFAULT 0,
  can_reject INTEGER NOT NULL DEFAULT 0,
  can_assign INTEGER NOT NULL DEFAULT 0,
  can_export INTEGER NOT NULL DEFAULT 0,
  UNIQUE(role, module)
);

CREATE TABLE IF NOT EXISTS login_history (
  id TEXT PRIMARY KEY,
  org_id TEXT,
  user_id TEXT,
  email TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('SUCCESS', 'FAILED', 'LOCKED', 'PENDING_APPROVAL')),
  reason TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS password_resets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

-- 7. Module 02: Companies, GSTIN, Branches, Projects & Verification Documents
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  org_type TEXT NOT NULL CHECK (org_type IN ('GOVERNMENT_DEPT', 'CONTRACTOR', 'SUPPLIER', 'LOGISTICS')),
  gstin TEXT,
  gst_verification_note TEXT NOT NULL DEFAULT 'Format validated locally; official GSTN API not configured.',
  registration_number TEXT NOT NULL,
  contact_person TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  registered_address TEXT NOT NULL,
  state TEXT NOT NULL,
  city TEXT NOT NULL,
  pin_code TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'Pending' CHECK (verification_status IN ('Pending', 'Under Review', 'Verified', 'Rejected', 'Suspended')),
  verification_notes TEXT,
  verified_by TEXT,
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS branches (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  company_id TEXT NOT NULL REFERENCES companies(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  state TEXT NOT NULL,
  pin_code TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  company_id TEXT REFERENCES companies(id),
  site_id TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  government_dept TEXT,
  budget_inr REAL NOT NULL DEFAULT 0,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PLANNING', 'ACTIVE', 'AT_RISK', 'COMPLETED')),
  location TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, code),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id)
);

CREATE TABLE IF NOT EXISTS company_documents (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  company_id TEXT NOT NULL REFERENCES companies(id),
  doc_type TEXT NOT NULL,
  filename TEXT NOT NULL,
  file_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED', 'VERIFIED', 'REJECTED')),
  uploaded_by TEXT,
  created_at TEXT NOT NULL
);

-- 8. Module 03: Supplier Documents
CREATE TABLE IF NOT EXISTS supplier_documents (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  supplier_id TEXT NOT NULL,
  doc_type TEXT NOT NULL,
  filename TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'VERIFIED',
  uploaded_at TEXT NOT NULL,
  FOREIGN KEY(org_id, supplier_id) REFERENCES suppliers(org_id, id)
);

-- 9. Module 04: External Signals & Customer Orders
CREATE TABLE IF NOT EXISTS external_signals (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  signal_type TEXT NOT NULL CHECK (signal_type IN ('WEATHER', 'MARKET_PRICE', 'ECONOMIC', 'NEWS_EVENT')),
  material_sku TEXT,
  location TEXT,
  title TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('Low', 'Medium', 'High', 'Critical')),
  value_text TEXT NOT NULL,
  numeric_delta_pct REAL,
  source_name TEXT NOT NULL,
  integration_status TEXT NOT NULL DEFAULT 'MANUAL_OR_CSV' CHECK (integration_status IN ('CONFIGURED_API', 'MANUAL_OR_CSV', 'UNAVAILABLE')),
  observed_at TEXT NOT NULL,
  last_synced_at TEXT NOT NULL,
  created_by TEXT
);

CREATE TABLE IF NOT EXISTS customer_orders (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  project_id TEXT REFERENCES projects(id),
  site_id TEXT NOT NULL,
  order_ref TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  product_id TEXT NOT NULL,
  qty REAL NOT NULL,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ALLOCATED', 'FULFILLED', 'CANCELLED')),
  created_at TEXT NOT NULL,
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);

-- 10. Module 05: Purchase Requests, RFQs & Supplier Quotations
CREATE TABLE IF NOT EXISTS purchase_requests (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  project_id TEXT REFERENCES projects(id),
  site_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  pr_number TEXT NOT NULL,
  qty REAL NOT NULL CHECK (qty > 0),
  needed_by TEXT NOT NULL,
  estimated_cost_inr REAL NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Submitted' CHECK (status IN ('Draft', 'Submitted', 'Approved', 'Rejected', 'Converted to RFQ', 'Converted to PO')),
  requested_by TEXT NOT NULL,
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, pr_number),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);

CREATE TABLE IF NOT EXISTS rfqs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  pr_id TEXT REFERENCES purchase_requests(id),
  site_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  rfq_number TEXT NOT NULL,
  qty REAL NOT NULL CHECK (qty > 0),
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Quotations Received', 'Awarded', 'Closed')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(org_id, rfq_number)
);

CREATE TABLE IF NOT EXISTS supplier_quotations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  rfq_id TEXT NOT NULL REFERENCES rfqs(id),
  supplier_id TEXT NOT NULL,
  unit_price REAL NOT NULL,
  gst_rate REAL NOT NULL DEFAULT 18,
  lead_days INTEGER NOT NULL,
  valid_until TEXT NOT NULL,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'Submitted' CHECK (status IN ('Submitted', 'Selected', 'Rejected')),
  submitted_by TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY(org_id, supplier_id) REFERENCES suppliers(org_id, id)
);

-- 11. Module 07: Warehouse Management System (Warehouses, Zones, Rack/Bins, Activity)
CREATE TABLE IF NOT EXISTS warehouses (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  location TEXT NOT NULL,
  capacity_units REAL NOT NULL,
  used_units REAL NOT NULL DEFAULT 0,
  uom TEXT NOT NULL DEFAULT 'EA',
  manager_name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE(org_id, code),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id)
);

CREATE TABLE IF NOT EXISTS warehouse_zones (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  zone_type TEXT NOT NULL CHECK (zone_type IN ('AMBIENT', 'CLIMATE_CONTROLLED', 'QUARANTINE', 'STAGING', 'HEAVY_RACK')),
  capacity_units REAL NOT NULL,
  used_units REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS warehouse_bins (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  zone_id TEXT NOT NULL REFERENCES warehouse_zones(id),
  bin_code TEXT NOT NULL,
  product_id TEXT,
  qty REAL NOT NULL DEFAULT 0,
  capacity_units REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS warehouse_activities (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  activity_type TEXT NOT NULL CHECK (activity_type IN ('INWARD', 'OUTWARD', 'INSPECTION', 'PICK_PACK', 'DISPATCH', 'TRANSFER')),
  reference_id TEXT,
  product_id TEXT,
  qty REAL NOT NULL DEFAULT 0,
  actor_id TEXT,
  notes TEXT,
  created_at TEXT NOT NULL
);

-- 12. Module 08: Transportation Management System (Transporters, Vehicles, Drivers, Routes)
CREATE TABLE IF NOT EXISTS transporters (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  contact_phone TEXT NOT NULL,
  rating REAL NOT NULL DEFAULT 4.5,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(org_id, code)
);

CREATE TABLE IF NOT EXISTS vehicles (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  transporter_id TEXT NOT NULL REFERENCES transporters(id),
  registration_no TEXT NOT NULL,
  vehicle_type TEXT NOT NULL,
  capacity_kg REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'IN_TRANSIT', 'MAINTENANCE')),
  UNIQUE(org_id, registration_no)
);

CREATE TABLE IF NOT EXISTS drivers (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  transporter_id TEXT NOT NULL REFERENCES transporters(id),
  name TEXT NOT NULL,
  license_no TEXT NOT NULL,
  phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ON_TRIP', 'OFF_DUTY'))
);

CREATE TABLE IF NOT EXISTS routes (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  code TEXT NOT NULL,
  origin_name TEXT NOT NULL,
  destination_name TEXT NOT NULL,
  distance_km REAL NOT NULL,
  estimated_hours REAL NOT NULL,
  base_freight_inr REAL NOT NULL,
  UNIQUE(org_id, code)
);
