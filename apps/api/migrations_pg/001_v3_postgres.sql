-- V3.0 Complete PostgreSQL Schema for Neon PostgreSQL (Multi-Tenant Supply Chain Platform)

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  org_code TEXT UNIQUE,
  org_type TEXT,
  industry TEXT,
  gstin TEXT,
  registration_number TEXT,
  company_size TEXT,
  employee_count INTEGER,
  contact_person TEXT,
  business_email TEXT,
  business_phone TEXT,
  website TEXT,
  registered_address TEXT,
  country TEXT DEFAULT 'India',
  state TEXT,
  city TEXT,
  pin_code TEXT,
  verification_status TEXT NOT NULL DEFAULT 'Pending',
  verification_notes TEXT,
  verified_by TEXT,
  verified_at TEXT,
  onboarding_completed INTEGER NOT NULL DEFAULT 0,
  workspace_mode TEXT NOT NULL DEFAULT 'CLEAN',
  default_currency TEXT NOT NULL DEFAULT 'INR',
  default_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  data_mode TEXT NOT NULL DEFAULT 'PRODUCTION',
  is_demo INTEGER NOT NULL DEFAULT 0,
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
  password_hash TEXT NOT NULL DEFAULT '!PASSWORDLESS_OTP_ONLY',
  identity_subject TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1,
  email_verified INTEGER NOT NULL DEFAULT 0,
  verification_token TEXT,
  mfa_enabled INTEGER NOT NULL DEFAULT 0,
  mfa_code_hint TEXT,
  phone TEXT,
  department TEXT,
  job_title TEXT,
  profile_image_url TEXT,
  company_name TEXT,
  address TEXT,
  city TEXT,
  state TEXT,
  pin_code TEXT,
  onboarding_status TEXT NOT NULL DEFAULT 'EMAIL_PENDING',
  is_privileged INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memberships (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,
  can_approve INTEGER NOT NULL DEFAULT 0,
  approval_limit_inr DOUBLE PRECISION NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  supplier_id TEXT,
  company_id TEXT,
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

CREATE TABLE IF NOT EXISTS login_attempts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  otp_request_status TEXT NOT NULL DEFAULT 'REQUESTED',
  email_delivery_status TEXT NOT NULL DEFAULT 'PENDING',
  verification_status TEXT NOT NULL DEFAULT 'PENDING',
  outcome TEXT NOT NULL,
  reason TEXT,
  user_id TEXT,
  org_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_otps (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  otp_hash TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'AUTH',
  expires_at TEXT NOT NULL,
  resend_available_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  consumed_at TEXT,
  invalidated_at TEXT,
  ip_address TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  org_id TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  user_agent TEXT,
  ip_address TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_seen_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_history (
  id TEXT PRIMARY KEY,
  org_id TEXT,
  user_id TEXT,
  email TEXT NOT NULL,
  outcome TEXT NOT NULL,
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

CREATE TABLE IF NOT EXISTS organization_invitations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  invite_code TEXT NOT NULL UNIQUE,
  email TEXT,
  role TEXT NOT NULL,
  site_ids_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  expires_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  accepted_by TEXT,
  accepted_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS organization_verifications (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  requested_by TEXT NOT NULL,
  status TEXT NOT NULL,
  notes TEXT,
  documents_json TEXT NOT NULL DEFAULT '[]',
  reviewer_id TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS organization_preferences (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL UNIQUE REFERENCES organizations(id),
  industry TEXT,
  interests_json TEXT NOT NULL DEFAULT '[]',
  onboarding_step INTEGER NOT NULL DEFAULT 1,
  draft_json TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_preferences (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  interests_json TEXT NOT NULL DEFAULT '[]',
  preferred_site_id TEXT,
  theme TEXT NOT NULL DEFAULT 'light',
  onboarding_draft_json TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sample_data_batches (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  industry TEXT NOT NULL,
  record_counts_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  removed_at TEXT
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  base_uom TEXT NOT NULL,
  unit_cost DOUBLE PRECISION NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'INR',
  safety_stock_default DOUBLE PRECISION NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  is_sample INTEGER NOT NULL DEFAULT 0,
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
  qualification_status TEXT NOT NULL,
  lead_time_days INTEGER NOT NULL DEFAULT 7,
  capacity_per_week DOUBLE PRECISION NOT NULL DEFAULT 500,
  otif_score DOUBLE PRECISION,
  quality_rate DOUBLE PRECISION,
  sample_size INTEGER NOT NULL DEFAULT 0,
  scorecard_period TEXT NOT NULL DEFAULT 'Last 90 days',
  active INTEGER NOT NULL DEFAULT 1,
  is_sample INTEGER NOT NULL DEFAULT 0,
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
  unit_price DOUBLE PRECISION NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  moq DOUBLE PRECISION NOT NULL DEFAULT 1,
  pack_size DOUBLE PRECISION NOT NULL DEFAULT 1,
  lead_days INTEGER NOT NULL,
  capacity_units DOUBLE PRECISION NOT NULL,
  valid_until TEXT NOT NULL,
  approved_flag INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(org_id, supplier_id) REFERENCES suppliers(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);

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

CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  org_type TEXT NOT NULL,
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
  verification_status TEXT NOT NULL DEFAULT 'Pending',
  verification_notes TEXT,
  verified_by TEXT,
  verified_at TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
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

CREATE TABLE IF NOT EXISTS company_documents (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  company_id TEXT NOT NULL REFERENCES companies(id),
  doc_type TEXT NOT NULL,
  filename TEXT NOT NULL,
  file_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'SUBMITTED',
  uploaded_by TEXT,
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
  budget_inr DOUBLE PRECISION NOT NULL DEFAULT 0,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  location TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, code),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id)
);

CREATE TABLE IF NOT EXISTS external_signals (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  signal_type TEXT NOT NULL,
  material_sku TEXT,
  location TEXT,
  title TEXT NOT NULL,
  severity TEXT NOT NULL,
  value_text TEXT NOT NULL,
  numeric_delta_pct DOUBLE PRECISION,
  source_name TEXT NOT NULL,
  integration_status TEXT NOT NULL DEFAULT 'MANUAL_OR_CSV',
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
  qty DOUBLE PRECISION NOT NULL,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  created_at TEXT NOT NULL,
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);

CREATE TABLE IF NOT EXISTS purchase_requests (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  project_id TEXT REFERENCES projects(id),
  site_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  pr_number TEXT NOT NULL,
  qty DOUBLE PRECISION NOT NULL,
  needed_by TEXT NOT NULL,
  estimated_cost_inr DOUBLE PRECISION NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Submitted',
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
  qty DOUBLE PRECISION NOT NULL,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Open',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(org_id, rfq_number)
);

CREATE TABLE IF NOT EXISTS supplier_quotations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  rfq_id TEXT NOT NULL REFERENCES rfqs(id),
  supplier_id TEXT NOT NULL,
  unit_price DOUBLE PRECISION NOT NULL,
  gst_rate DOUBLE PRECISION NOT NULL DEFAULT 18,
  lead_days INTEGER NOT NULL,
  valid_until TEXT NOT NULL,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'Submitted',
  submitted_by TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY(org_id, supplier_id) REFERENCES suppliers(org_id, id)
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  project_id TEXT,
  rfq_id TEXT,
  po_number TEXT NOT NULL,
  status TEXT NOT NULL,
  ordered_at TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  gst_rate DOUBLE PRECISION NOT NULL DEFAULT 18,
  subtotal_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  gst_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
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
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, po_number),
  UNIQUE(org_id, id),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id),
  FOREIGN KEY(org_id, supplier_id) REFERENCES suppliers(org_id, id)
);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  po_id TEXT NOT NULL,
  line_no INTEGER NOT NULL,
  product_id TEXT NOT NULL,
  ordered_qty DOUBLE PRECISION NOT NULL,
  received_accepted_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  received_quarantined_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  cancelled_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  unit_cost DOUBLE PRECISION NOT NULL,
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

CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  po_id TEXT NOT NULL,
  receipt_ref TEXT NOT NULL,
  received_at TEXT NOT NULL,
  posted_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'POSTED',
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
  accepted_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  quarantined_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  expected_qty DOUBLE PRECISION,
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
  bucket TEXT NOT NULL,
  delta DOUBLE PRECISION NOT NULL,
  reason TEXT NOT NULL,
  event_time TEXT NOT NULL,
  source_key TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(org_id, source_key),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);

CREATE TABLE IF NOT EXISTS stock_balances (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  usable_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  reserved_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  quarantined_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  inbound_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  safety_stock_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  protected_min_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  as_of TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE(org_id, site_id, product_id),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);

CREATE TABLE IF NOT EXISTS warehouses (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  site_id TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  location TEXT NOT NULL,
  capacity_units DOUBLE PRECISION NOT NULL,
  used_units DOUBLE PRECISION NOT NULL DEFAULT 0,
  uom TEXT NOT NULL DEFAULT 'EA',
  manager_name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  is_sample INTEGER NOT NULL DEFAULT 0,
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
  zone_type TEXT NOT NULL,
  capacity_units DOUBLE PRECISION NOT NULL,
  used_units DOUBLE PRECISION NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS warehouse_bins (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  zone_id TEXT NOT NULL REFERENCES warehouse_zones(id),
  bin_code TEXT NOT NULL,
  product_id TEXT,
  qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  capacity_units DOUBLE PRECISION NOT NULL
);

CREATE TABLE IF NOT EXISTS warehouse_activities (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
  activity_type TEXT NOT NULL,
  reference_id TEXT,
  product_id TEXT,
  qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  actor_id TEXT,
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transporters (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  contact_phone TEXT NOT NULL,
  rating DOUBLE PRECISION NOT NULL DEFAULT 4.5,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(org_id, code)
);

CREATE TABLE IF NOT EXISTS vehicles (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  transporter_id TEXT NOT NULL REFERENCES transporters(id),
  registration_no TEXT NOT NULL,
  vehicle_type TEXT NOT NULL,
  capacity_kg DOUBLE PRECISION NOT NULL,
  status TEXT NOT NULL DEFAULT 'AVAILABLE',
  UNIQUE(org_id, registration_no)
);

CREATE TABLE IF NOT EXISTS drivers (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  transporter_id TEXT NOT NULL REFERENCES transporters(id),
  name TEXT NOT NULL,
  license_no TEXT NOT NULL,
  phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE'
);

CREATE TABLE IF NOT EXISTS routes (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  code TEXT NOT NULL,
  origin_name TEXT NOT NULL,
  destination_name TEXT NOT NULL,
  distance_km DOUBLE PRECISION NOT NULL,
  estimated_hours DOUBLE PRECISION NOT NULL,
  base_freight_inr DOUBLE PRECISION NOT NULL,
  UNIQUE(org_id, code)
);

CREATE TABLE IF NOT EXISTS shipments (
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
  freight_cost_inr DOUBLE PRECISION NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  last_milestone_at TEXT NOT NULL,
  delivery_evidence_ref TEXT,
  gps_consent_enabled INTEGER NOT NULL DEFAULT 0,
  last_gps_lat DOUBLE PRECISION,
  last_gps_lng DOUBLE PRECISION,
  last_gps_at TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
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
  qty DOUBLE PRECISION NOT NULL,
  FOREIGN KEY(org_id, shipment_id) REFERENCES shipments(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);

CREATE TABLE IF NOT EXISTS shipment_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  shipment_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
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
  quantity DOUBLE PRECISION NOT NULL,
  committed_flag INTEGER NOT NULL DEFAULT 0,
  stockout_flag INTEGER NOT NULL DEFAULT 0,
  source_key TEXT NOT NULL,
  as_of TEXT NOT NULL,
  UNIQUE(org_id, source_key),
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id),
  FOREIGN KEY(org_id, product_id) REFERENCES products(org_id, id)
);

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
  wape DOUBLE PRECISION,
  mae DOUBLE PRECISION,
  bias DOUBLE PRECISION,
  sample_days INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT',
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
  baseline_qty DOUBLE PRECISION NOT NULL,
  override_qty DOUBLE PRECISION,
  final_qty DOUBLE PRECISION NOT NULL,
  lower_bound DOUBLE PRECISION,
  upper_bound DOUBLE PRECISION,
  UNIQUE(forecast_run_id, horizon_date)
);

CREATE TABLE IF NOT EXISTS forecast_overrides (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  forecast_run_id TEXT NOT NULL REFERENCES forecast_runs(id),
  version INTEGER NOT NULL,
  horizon_date TEXT NOT NULL,
  old_value DOUBLE PRECISION NOT NULL,
  new_value DOUBLE PRECISION NOT NULL,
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
  project_id TEXT,
  exception_type TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  product_id TEXT,
  dedupe_key TEXT NOT NULL,
  severity TEXT NOT NULL,
  status TEXT NOT NULL,
  owner_id TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  consequence TEXT NOT NULL,
  calculation_detail TEXT NOT NULL,
  recommended_action TEXT,
  risk_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  shortage_qty DOUBLE PRECISION NOT NULL DEFAULT 0,
  projected_supply DOUBLE PRECISION,
  projected_demand DOUBLE PRECISION,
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
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(org_id, site_id) REFERENCES sites(org_id, id)
);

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
  option_type TEXT NOT NULL,
  option_title TEXT NOT NULL,
  option_payload_json TEXT NOT NULL,
  expected_arrival TEXT NOT NULL,
  qty_covered DOUBLE PRECISION NOT NULL,
  remaining_shortage DOUBLE PRECISION NOT NULL,
  known_cost_inr DOUBLE PRECISION NOT NULL,
  assumptions TEXT NOT NULL,
  evidence_snapshot_id TEXT NOT NULL,
  evidence_snapshot_json TEXT NOT NULL,
  rationale TEXT NOT NULL,
  status TEXT NOT NULL,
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
  outcome TEXT NOT NULL,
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
  status TEXT NOT NULL,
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
  entity_type TEXT NOT NULL,
  filename TEXT NOT NULL,
  source TEXT NOT NULL,
  schema_version TEXT NOT NULL DEFAULT 'v1',
  checksum TEXT NOT NULL,
  status TEXT NOT NULL,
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
  status TEXT NOT NULL,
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
  status TEXT NOT NULL,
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
