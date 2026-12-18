-- V3.0 Enterprise Passwordless OTP, Multi-Tenant Onboarding, Session Store & Sample Data Separation

ALTER TABLE users ADD COLUMN job_title TEXT;
ALTER TABLE users ADD COLUMN profile_image_url TEXT;
ALTER TABLE users ADD COLUMN onboarding_status TEXT NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE users ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE users ADD COLUMN is_privileged INTEGER NOT NULL DEFAULT 0;

ALTER TABLE sites ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0;
UPDATE sites SET is_primary = 1 WHERE id = 'site-blr-01';

UPDATE users
SET is_privileged = 1
WHERE id IN ('user-super-admin', 'user-admin', 'user-government', 'user-approver', 'user-senior-approver');

ALTER TABLE organizations ADD COLUMN org_code TEXT;
ALTER TABLE organizations ADD COLUMN org_type TEXT;
ALTER TABLE organizations ADD COLUMN industry TEXT;
ALTER TABLE organizations ADD COLUMN gstin TEXT;
ALTER TABLE organizations ADD COLUMN registration_number TEXT;
ALTER TABLE organizations ADD COLUMN company_size TEXT;
ALTER TABLE organizations ADD COLUMN employee_count INTEGER;
ALTER TABLE organizations ADD COLUMN contact_person TEXT;
ALTER TABLE organizations ADD COLUMN business_email TEXT;
ALTER TABLE organizations ADD COLUMN business_phone TEXT;
ALTER TABLE organizations ADD COLUMN website TEXT;
ALTER TABLE organizations ADD COLUMN registered_address TEXT;
ALTER TABLE organizations ADD COLUMN country TEXT DEFAULT 'India';
ALTER TABLE organizations ADD COLUMN state TEXT;
ALTER TABLE organizations ADD COLUMN city TEXT;
ALTER TABLE organizations ADD COLUMN pin_code TEXT;
ALTER TABLE organizations ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'Verified';
ALTER TABLE organizations ADD COLUMN verification_notes TEXT;
ALTER TABLE organizations ADD COLUMN verified_by TEXT;
ALTER TABLE organizations ADD COLUMN verified_at TEXT;
ALTER TABLE organizations ADD COLUMN onboarding_completed INTEGER NOT NULL DEFAULT 1;
ALTER TABLE organizations ADD COLUMN workspace_mode TEXT NOT NULL DEFAULT 'SAMPLE_PACK';
ALTER TABLE organizations ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0;

UPDATE organizations
SET org_code = 'APEX-PILOT',
    org_type = 'CONTRACTOR',
    industry = 'Engineering and EPC',
    verification_status = 'Verified',
    onboarding_completed = 1,
    workspace_mode = 'SAMPLE_PACK',
    is_demo = 1
WHERE id = 'org-apex-pilot';

CREATE UNIQUE INDEX IF NOT EXISTS idx_orgs_code ON organizations(org_code);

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
CREATE INDEX IF NOT EXISTS idx_login_attempts_email_created ON login_attempts(email, created_at);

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
CREATE INDEX IF NOT EXISTS idx_email_otps_lookup ON email_otps(email, created_at);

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
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, revoked_at);

CREATE TABLE IF NOT EXISTS organization_invitations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  invite_code TEXT NOT NULL UNIQUE,
  email TEXT,
  role TEXT NOT NULL,
  site_ids_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'USED', 'REVOKED', 'EXPIRED')),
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
  status TEXT NOT NULL CHECK (status IN ('Pending', 'Under Review', 'Verified', 'Active', 'Rejected', 'Suspended')),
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
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REMOVED')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  removed_at TEXT
);

ALTER TABLE suppliers ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE companies ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE warehouses ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stock_balances ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE purchase_orders ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shipments ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE exceptions ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
