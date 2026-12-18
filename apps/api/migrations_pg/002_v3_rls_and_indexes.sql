-- V3.0 PostgreSQL Indexes & Row-Level Security Policies

CREATE INDEX IF NOT EXISTS idx_login_attempts_email_created ON login_attempts(email, created_at);
CREATE INDEX IF NOT EXISTS idx_email_otps_lookup ON email_otps(email, created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_po_org_site_status ON purchase_orders(org_id, site_id, status);
CREATE INDEX IF NOT EXISTS idx_pol_due_product ON purchase_order_lines(due_date, product_id);
CREATE INDEX IF NOT EXISTS idx_stock_events_lookup ON stock_events(org_id, site_id, product_id, event_time);
CREATE INDEX IF NOT EXISTS idx_demand_obs_lookup ON demand_observations(org_id, site_id, product_id, period_start);
CREATE INDEX IF NOT EXISTS idx_exceptions_scope ON exceptions(org_id, site_id, status, severity);
CREATE INDEX IF NOT EXISTS idx_exceptions_dedupe ON exceptions(org_id, dedupe_key, status);
CREATE INDEX IF NOT EXISTS idx_audit_org_created ON audit_events(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_companies_org ON companies(org_id, verification_status);
CREATE INDEX IF NOT EXISTS idx_projects_org_site ON projects(org_id, site_id);
CREATE INDEX IF NOT EXISTS idx_shipments_org_site ON shipments(org_id, site_id, status);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, org_id, created_at);

-- Defense-in-depth Tenant Row-Level Security policies (enforced when app.current_org_id GUC is set)
ALTER TABLE sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipments ENABLE ROW LEVEL SECURITY;
ALTER TABLE exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl TEXT;
  tbls TEXT[] := ARRAY['sites','suppliers','products','purchase_orders','stock_balances','warehouses','shipments','exceptions','companies','projects'];
BEGIN
  FOREACH tbl IN ARRAY tbls LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I USING (COALESCE(current_setting(''app.current_org_id'', true), '''') = '''' OR org_id = current_setting(''app.current_org_id'', true))',
      tbl
    );
  END LOOP;
END $$;
