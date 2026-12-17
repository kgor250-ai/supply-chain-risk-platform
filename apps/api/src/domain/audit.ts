import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export function recordAuditEvent(
  db: DatabaseSync,
  params: {
    orgId: string;
    siteId?: string | null;
    actorId?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    outcome: 'ALLOWED' | 'DENIED' | 'SUCCESS' | 'FAILED' | 'CONFLICT';
    correlationId?: string | null;
    details?: Record<string, unknown>;
  }
): string {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO audit_events (
      id, org_id, site_id, actor_id, action, entity_type, entity_id, outcome, correlation_id, details_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.orgId,
    params.siteId ?? null,
    params.actorId ?? null,
    params.action,
    params.entityType,
    params.entityId ?? null,
    params.outcome,
    params.correlationId ?? null,
    JSON.stringify(params.details ?? {}),
    new Date().toISOString()
  );
  return id;
}
