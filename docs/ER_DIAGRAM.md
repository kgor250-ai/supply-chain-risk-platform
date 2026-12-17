# Entity Relationship Diagram — Supply Chain Management & Risk Intelligence Platform (V1.0)

Covers all relational tables across [001_initial.sql](file:///c:/project/project%203/apps/api/migrations/001_initial.sql) and [002_v1_enterprise.sql](file:///c:/project/project%203/apps/api/migrations/002_v1_enterprise.sql).

```mermaid
erDiagram
    organizations ||--o{ sites : owns
    organizations ||--o{ memberships : has
    organizations ||--o{ companies : registers
    organizations ||--o{ projects : funds
    organizations ||--o{ products : catalogs
    organizations ||--o{ suppliers : approves
    organizations ||--o{ warehouses : operates

    users ||--o{ memberships : holds
    users ||--o{ login_history : logs
    users ||--o{ password_resets : requests
    memberships ||--o{ site_grants : scoped_to
    sites ||--o{ site_grants : grants
    roles_matrix ||--o{ role_permissions : defines

    companies ||--o{ branches : has
    companies ||--o{ company_documents : submits
    companies ||--o{ projects : executes

    suppliers ||--o{ supplier_items : quotes
    suppliers ||--o{ supplier_documents : uploads
    suppliers ||--o{ purchase_orders : fulfills
    suppliers ||--o{ supplier_quotations : bids
    products ||--o{ supplier_items : supplied_as

    projects ||--o{ purchase_requests : raises
    projects ||--o{ purchase_orders : finances
    projects ||--o{ customer_orders : serves
    purchase_requests ||--o{ rfqs : converts_to
    rfqs ||--o{ supplier_quotations : receives

    purchase_orders ||--o{ purchase_order_lines : contains
    purchase_orders ||--o{ receipts : receives
    purchase_orders ||--o{ shipments : ships_via
    receipts ||--o{ receipt_lines : records
    purchase_order_lines ||--o{ receipt_lines : fulfills

    sites ||--o{ stock_balances : tracks
    products ||--o{ stock_balances : stocked_in
    sites ||--o{ stock_events : logs
    products ||--o{ stock_events : moves

    warehouses ||--o{ warehouse_zones : divides_into
    warehouse_zones ||--o{ warehouse_bins : stores_in
    warehouses ||--o{ warehouse_activities : logs

    transporters ||--o{ vehicles : owns
    transporters ||--o{ drivers : employs
    shipments ||--o{ shipment_lines : carries
    shipments ||--o{ shipment_events : tracks
    routes ||--o{ shipments : guides

    sites ||--o{ demand_observations : observes
    sites ||--o{ forecast_runs : forecasts
    forecast_runs ||--o{ forecast_points : outputs
    forecast_runs ||--o{ forecast_overrides : overrides
    organizations ||--o{ external_signals : ingests

    sites ||--o{ exceptions : detects
    exceptions ||--o{ exception_events : logs
    exceptions ||--o{ decisions : proposes
    decisions ||--o{ decision_reviews : reviewed_by
    decisions ||--o{ executions : executed_via

    organizations ||--o{ import_batches : ingests
    import_batches ||--o{ import_rows : validates
    organizations ||--o{ outbox_jobs : queues
    organizations ||--o{ audit_events : audits
    users ||--o{ notifications : receives
```
