import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { sqlInPlaceholders } from '../auth/rbac.js';
import type { UserSessionContext } from './types.js';

export function createNotification(
  db: DatabaseSync,
  params: {
    orgId: string;
    siteId?: string | null;
    userId: string;
    notificationType: string;
    title: string;
    body: string;
    linkPath: string;
    dedupeKey: string;
  }
): void {
  db.prepare(
    `INSERT OR IGNORE INTO notifications (
      id, org_id, site_id, user_id, notification_type, title, body, link_path, dedupe_key, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    params.orgId,
    params.siteId ?? null,
    params.userId,
    params.notificationType,
    params.title,
    params.body,
    params.linkPath,
    params.dedupeKey,
    new Date().toISOString()
  );
}

export function notifySiteRoleUsers(
  db: DatabaseSync,
  params: {
    orgId: string;
    siteId?: string | null;
    roles: string[];
    notificationType: string;
    title: string;
    body: string;
    linkPath: string;
    dedupeKey: string;
  }
): void {
  const rolePlaceholders = sqlInPlaceholders(params.roles);
  let users: Array<{ user_id: string }> = [];
  if (params.siteId) {
    users = db
      .prepare(
        `SELECT DISTINCT m.user_id
         FROM memberships m
         JOIN site_grants sg ON sg.membership_id = m.id AND sg.org_id = m.org_id
         WHERE m.org_id = ? AND m.status = 'ACTIVE' AND m.role IN (${rolePlaceholders}) AND sg.site_id = ?`
      )
      .all(params.orgId, ...params.roles, params.siteId) as Array<{ user_id: string }>;
  } else {
    users = db
      .prepare(
        `SELECT DISTINCT m.user_id
         FROM memberships m
         WHERE m.org_id = ? AND m.status = 'ACTIVE' AND m.role IN (${rolePlaceholders})`
      )
      .all(params.orgId, ...params.roles) as Array<{ user_id: string }>;
  }

  for (const u of users) {
    createNotification(db, {
      orgId: params.orgId,
      siteId: params.siteId,
      userId: u.user_id,
      notificationType: params.notificationType,
      title: params.title,
      body: params.body,
      linkPath: params.linkPath,
      dedupeKey: params.dedupeKey,
    });
  }
}

export function listNotifications(db: DatabaseSync, ctx: UserSessionContext) {
  const items = db
    .prepare(
      `SELECT * FROM notifications
       WHERE org_id = ? AND user_id = ?
       ORDER BY created_at DESC
       LIMIT 30`
    )
    .all(ctx.orgId, ctx.userId) as Array<Record<string, unknown>>;
  const unreadCount = items.filter((n) => !n.read_at).length;
  return { items, unreadCount };
}

export function markNotificationRead(
  db: DatabaseSync,
  ctx: UserSessionContext,
  notificationId: string
): void {
  db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND org_id = ? AND user_id = ?').run(
    new Date().toISOString(),
    notificationId,
    ctx.orgId,
    ctx.userId
  );
}

export function markAllNotificationsRead(db: DatabaseSync, ctx: UserSessionContext): number {
  const res = db
    .prepare('UPDATE notifications SET read_at = ? WHERE org_id = ? AND user_id = ? AND read_at IS NULL')
    .run(new Date().toISOString(), ctx.orgId, ctx.userId);
  return Number(res.changes ?? 0);
}
