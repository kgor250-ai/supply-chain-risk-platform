import fs from 'node:fs';
import { config } from '../config.js';
import { createPostgresClient, createSqliteClient } from './client.js';
import { runMigrations } from './connection.js';

const ORDERED_TABLES = [
  'organizations',
  'sites',
  'users',
  'memberships',
  'site_grants',
  'role_permissions',
  'products',
  'suppliers',
  'supplier_items',
  'supplier_documents',
  'companies',
  'branches',
  'company_documents',
  'projects',
  'external_signals',
  'customer_orders',
  'purchase_requests',
  'rfqs',
  'supplier_quotations',
  'purchase_orders',
  'purchase_order_lines',
  'receipts',
  'receipt_lines',
  'stock_events',
  'stock_balances',
  'warehouses',
  'warehouse_zones',
  'warehouse_bins',
  'warehouse_activities',
  'transporters',
  'vehicles',
  'drivers',
  'routes',
  'shipments',
  'shipment_lines',
  'shipment_events',
  'demand_observations',
  'forecast_runs',
  'forecast_points',
  'forecast_overrides',
  'risk_thresholds',
  'exceptions',
  'exception_events',
  'decisions',
  'decision_reviews',
  'executions',
  'source_feeds',
  'import_batches',
  'import_rows',
  'outbox_jobs',
  'notifications',
  'audit_events',
  'login_history',
  'login_attempts',
  'organization_preferences',
  'user_preferences',
  'sample_data_batches',
];

async function main() {
  if (!config.databaseUrl) {
    throw new Error('DATABASE_URL must be set to migrate data from local SQLite into Neon PostgreSQL.');
  }
  if (!fs.existsSync(config.sqliteDbPath)) {
    console.log(`No local SQLite file found at ${config.sqliteDbPath}. Running PostgreSQL schema migrations only.`);
    const pg = createPostgresClient(config.databaseUrl);
    await runMigrations(pg);
    await pg.close();
    return;
  }

  const sqlite = createSqliteClient(config.sqliteDbPath);
  const pg = createPostgresClient(config.databaseUrl);
  await runMigrations(pg);

  for (const table of ORDERED_TABLES) {
    const rows = await sqlite.queryAll<Record<string, unknown>>(`SELECT * FROM ${table}`).catch(() => []);
    if (rows.length === 0) continue;
    const cols = Object.keys(rows[0]);
    const placeholders = cols.map(() => '?').join(', ');
    const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`;
    let inserted = 0;
    for (const row of rows) {
      const vals = cols.map((c) => row[c]);
      const res = await pg.execute(sql, vals);
      inserted += res.changes;
    }
    console.log(`Migrated ${inserted}/${rows.length} rows into ${table}`);
  }

  await sqlite.close();
  await pg.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
