import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AppError } from './types.js';

export function canonicalHash(payload: unknown): string {
  const stableStringify = (value: unknown): string => {
    if (value === null || typeof value !== 'object') {
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
      return `[${value.map(stableStringify).join(',')}]`;
    }
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
  };
  return crypto.createHash('sha256').update(stableStringify(payload)).digest('hex');
}

export function checkIdempotency(
  db: DatabaseSync,
  params: {
    orgId: string;
    actorId: string;
    routeKey: string;
    idempotencyKey: string | undefined;
    payload: unknown;
  }
): { hit: true; status: number; body: unknown } | { hit: false; key: string; hash: string } {
  const key = params.idempotencyKey?.trim();
  if (!key) {
    throw new AppError(
      422,
      'IDEMPOTENCY_KEY_REQUIRED',
      'Idempotency-Key header is required for this mutation.'
    );
  }
  const hash = canonicalHash(params.payload);
  const existing = db
    .prepare(
      `SELECT request_hash, response_status, response_json
       FROM idempotency_records
       WHERE org_id = ? AND actor_id = ? AND route_key = ? AND idempotency_key = ?`
    )
    .get(params.orgId, params.actorId, params.routeKey, key) as
    | { request_hash: string; response_status: number; response_json: string }
    | undefined;

  if (existing) {
    if (existing.request_hash !== hash) {
      throw new AppError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Idempotency-Key was reused with a different request payload.'
      );
    }
    return {
      hit: true,
      status: existing.response_status,
      body: JSON.parse(existing.response_json),
    };
  }
  return { hit: false, key, hash };
}

export function saveIdempotencyResult(
  db: DatabaseSync,
  params: {
    orgId: string;
    actorId: string;
    routeKey: string;
    idempotencyKey: string;
    requestHash: string;
    status: number;
    body: unknown;
  }
): void {
  db.prepare(
    `INSERT INTO idempotency_records (
      id, org_id, actor_id, route_key, idempotency_key, request_hash, response_status, response_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    params.orgId,
    params.actorId,
    params.routeKey,
    params.idempotencyKey,
    params.requestHash,
    params.status,
    JSON.stringify(params.body),
    new Date().toISOString()
  );
}
