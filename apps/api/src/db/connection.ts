import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { AppError } from '../domain/types.js';
import { createPostgresClient, createSqliteClient, type DbClient } from './client.js';

export type { DbClient } from './client.js';

let singletonDb: DbClient | null = null;
let migrationsPromise: Promise<string[]> | null = null;

export function openDatabase(dbPath: string = config.sqliteDbPath): DbClient {
  return createSqliteClient(dbPath);
}

export function getDb(): DbClient {
  if (!singletonDb) {
    if (config.databaseUrl) {
      singletonDb = createPostgresClient(config.databaseUrl);
    } else if (config.isProduction && config.nodeEnv !== 'test') {
      throw new AppError(
        503,
        'DATABASE_NOT_CONFIGURED',
        'Neon PostgreSQL DATABASE_URL is not configured in production. Temporary SQLite fallback is disabled in production.'
      );
    } else {
      singletonDb = createSqliteClient(config.sqliteDbPath);
    }
  }
  return singletonDb;
}

export function setDbForTesting(db: DbClient | null): void {
  singletonDb = db;
  migrationsPromise = null;
}

export async function withTransaction<T>(db: DbClient, fn: (tx: DbClient) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}

export async function runMigrations(db: DbClient): Promise<string[]> {
  if (db.dialect === 'postgres') {
    await db.execRaw(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);
    const dir = config.pgMigrationsDir;
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.sql') && !f.startsWith('rollback_'))
      .sort();

    const appliedRows = await db.queryAll<{ version: string }>('SELECT version FROM schema_migrations');
    const applied = new Set(appliedRows.map((r) => r.version));
    const newlyApplied: string[] = [];

    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      await withTransaction(db, async (tx) => {
        await tx.execRaw(sql);
        await tx.execute('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?) ON CONFLICT DO NOTHING', [
          file,
          new Date().toISOString(),
        ]);
      });
      newlyApplied.push(file);
    }
    return newlyApplied;
  }

  // SQLite local development / :memory: Vitest path
  await db.execRaw('PRAGMA foreign_keys = ON;');
  await db.execRaw(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);
  const dir = config.migrationsDir;
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const appliedRows = await db.queryAll<{ version: string }>('SELECT version FROM schema_migrations');
  const applied = new Set(appliedRows.map((r) => r.version));
  const newlyApplied: string[] = [];

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    await db.execRaw('PRAGMA foreign_keys = OFF;');
    await withTransaction(db, async (tx) => {
      await tx.execRaw(sql);
      await tx.execute('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [
        file,
        new Date().toISOString(),
      ]);
    });
    await db.execRaw('PRAGMA foreign_keys = ON;');
    newlyApplied.push(file);
  }
  return newlyApplied;
}

export async function ensureMigrationsOnce(db: DbClient): Promise<string[]> {
  if (!migrationsPromise) {
    migrationsPromise = runMigrations(db).catch((err) => {
      migrationsPromise = null;
      throw err;
    });
  }
  return migrationsPromise;
}
