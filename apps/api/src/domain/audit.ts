import crypto from 'node:crypto';
import type { DbClient } from '../db/client.js';

export async function recordAuditEvent(
  db: DbClient,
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
): Promise<string> {
  const id = crypto.randomUUID();
  await db.execute(
    `INSERT INTO audit_events (
      id, org_id, site_id, actor_id, action, entity_type, entity_id, outcome, correlation_id, details_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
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
      new Date().toISOString(),
    ]
  );
  return id;
}
