import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { Pool, type PoolClient } from 'pg';
import { config } from '../config.js';
import { AppError } from '../domain/types.js';

export type DbDialect = 'postgres' | 'sqlite';

export interface DbClient {
  readonly dialect: DbDialect;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  queryAll<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  execute(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  execRaw(sql: string): Promise<void>;
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Converts SQLite `?` placeholders (outside single/double quotes) into PostgreSQL `$1, $2, ...`. */
export function convertSqlToPostgres(sql: string): string {
  let out = '';
  let idx = 1;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" && !inDouble) {
      if (inSingle && sql[i + 1] === "'") {
        out += "''";
        i++;
        continue;
      }
      inSingle = !inSingle;
      out += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      out += ch;
      continue;
    }
    if (ch === '?' && !inSingle && !inDouble) {
      out += `$${idx++}`;
      continue;
    }
    out += ch;
  }
  return out;
}

class SqliteDbClient implements DbClient {
  readonly dialect: DbDialect = 'sqlite';
  private inTx = false;

  constructor(private readonly db: DatabaseSync) {}

  async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return this.db.prepare(sql).get(...(params as SQLInputValue[])) as T | undefined;
  }

  async queryAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.db.prepare(sql).all(...(params as SQLInputValue[])) as T[];
  }

  async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const res = this.db.prepare(sql).run(...(params as SQLInputValue[]));
    return { changes: Number(res.changes ?? 0) };
  }

  async execRaw(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    if (this.inTx) {
      return fn(this);
    }
    this.db.exec('BEGIN IMMEDIATE;');
    this.inTx = true;
    try {
      const result = await fn(this);
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore already rolled back
      }
      throw err;
    } finally {
      this.inTx = false;
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

class PgQueryableClient implements DbClient {
  readonly dialect: DbDialect = 'postgres';

  constructor(
    private readonly pool: Pool,
    private readonly txClient?: PoolClient
  ) {}

  async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    const pgSql = convertSqlToPostgres(sql);
    const executor = this.txClient ?? this.pool;
    const res = await executor.query(pgSql, params);
    return res.rows[0] as T | undefined;
  }

  async queryAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const pgSql = convertSqlToPostgres(sql);
    const executor = this.txClient ?? this.pool;
    const res = await executor.query(pgSql, params);
    return res.rows as T[];
  }

  async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const pgSql = convertSqlToPostgres(sql);
    const executor = this.txClient ?? this.pool;
    const res = await executor.query(pgSql, params);
    return { changes: Number(res.rowCount ?? 0) };
  }

  async execRaw(sql: string): Promise<void> {
    const executor = this.txClient ?? this.pool;
    await executor.query(sql);
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    if (this.txClient) {
      return fn(this);
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const tx = new PgQueryableClient(this.pool, client);
      const res = await fn(tx);
      await client.query('COMMIT');
      return res;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    if (!this.txClient) {
      await this.pool.end();
    }
  }
}

export function createSqliteClient(dbPath: string = config.sqliteDbPath): DbClient {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  return new SqliteDbClient(db);
}

export function createPostgresClient(databaseUrl: string = config.databaseUrl): DbClient {
  if (!databaseUrl) {
    throw new AppError(
      503,
      'DATABASE_NOT_CONFIGURED',
      'Neon PostgreSQL DATABASE_URL is not configured. Add DATABASE_URL in your environment variables.'
    );
  }
  const isLocal = databaseUrl.includes('localhost') || databaseUrl.includes('127.0.0.1');
  const pool = new Pool({
    connectionString: databaseUrl,
    max: config.isServerlessRuntime ? 5 : 12,
    idleTimeoutMillis: 15_000,
    connectionTimeoutMillis: 10_000,
    ssl: isLocal ? undefined : { rejectUnauthorized: false },
  });
  return new PgQueryableClient(pool);
}
