import crypto from 'node:crypto';
import type { DbClient } from '../db/client.js';
import { sqlInPlaceholders } from '../auth/rbac.js';
import type { UserSessionContext } from './types.js';

export async function createNotification(
  db: DbClient,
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
): Promise<void> {
  await db.execute(
    `INSERT INTO notifications (
      id, org_id, site_id, user_id, notification_type, title, body, link_path, dedupe_key, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    [
      crypto.randomUUID(),
      params.orgId,
      params.siteId ?? null,
      params.userId,
      params.notificationType,
      params.title,
      params.body,
      params.linkPath,
      params.dedupeKey,
      new Date().toISOString(),
    ]
  );
}

export async function notifySiteRoleUsers(
  db: DbClient,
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
): Promise<void> {
  const rolePlaceholders = sqlInPlaceholders(params.roles);
  let users: Array<{ user_id: string }> = [];
  if (params.siteId) {
    users = await db.queryAll<{ user_id: string }>(
      `SELECT DISTINCT m.user_id
       FROM memberships m
       JOIN site_grants sg ON sg.membership_id = m.id AND sg.org_id = m.org_id
       WHERE m.org_id = ? AND m.status = 'ACTIVE' AND m.role IN (${rolePlaceholders}) AND sg.site_id = ?`,
      [params.orgId, ...params.roles, params.siteId]
    );
  } else {
    users = await db.queryAll<{ user_id: string }>(
      `SELECT DISTINCT m.user_id
       FROM memberships m
       WHERE m.org_id = ? AND m.status = 'ACTIVE' AND m.role IN (${rolePlaceholders})`,
      [params.orgId, ...params.roles]
    );
  }

  for (const u of users) {
    await createNotification(db, {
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

export async function listNotifications(db: DbClient, ctx: UserSessionContext) {
  const items = await db.queryAll<Record<string, unknown>>(
    `SELECT * FROM notifications
     WHERE org_id = ? AND user_id = ?
     ORDER BY created_at DESC
     LIMIT 30`,
    [ctx.orgId, ctx.userId]
  );
  const unreadCount = items.filter((n) => !n.read_at).length;
  return { items, unreadCount };
}

export async function markNotificationRead(
  db: DbClient,
  ctx: UserSessionContext,
  notificationId: string
): Promise<void> {
  await db.execute('UPDATE notifications SET read_at = ? WHERE id = ? AND org_id = ? AND user_id = ?', [
    new Date().toISOString(),
    notificationId,
    ctx.orgId,
    ctx.userId,
  ]);
}

export async function markAllNotificationsRead(db: DbClient, ctx: UserSessionContext): Promise<number> {
  const res = await db.execute(
    'UPDATE notifications SET read_at = ? WHERE org_id = ? AND user_id = ? AND read_at IS NULL',
    [new Date().toISOString(), ctx.orgId, ctx.userId]
  );
  return res.changes;
}
