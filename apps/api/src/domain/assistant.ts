import type { DatabaseSync } from 'node:sqlite';
import { resolveScopedSiteIds, sqlInPlaceholders } from '../auth/rbac.js';
import { config } from '../config.js';
import type { UserSessionContext } from './types.js';

export const SUPPORTED_ASSISTANT_QUERIES = [
  {
    intent: 'late_pos_next_week',
    prompt: 'Which POs are likely to miss delivery next week?',
  },
  {
    intent: 'critical_shortages',
    prompt: 'What is our highest-severity stock shortage and recommended action?',
  },
  {
    intent: 'stalled_shipments',
    prompt: 'Which shipments are currently stalled or dwelling?',
  },
  {
    intent: 'data_freshness',
    prompt: 'How fresh is our operational data and are any feeds stale?',
  },
  {
    intent: 'pending_approvals',
    prompt: 'What proposals are awaiting approval?',
  },
];

export function queryReadOnlyAssistant(
  db: DatabaseSync,
  ctx: UserSessionContext,
  input: { question: string; siteId?: string }
) {
  const siteIds = resolveScopedSiteIds(db, ctx, input.siteId, 'assistant');
  const placeholders = sqlInPlaceholders(siteIds);
  const asOf = config.demoAsOf;
  const q = (input.question || '').toLowerCase();

  const staleFeeds = db
    .prepare(
      `SELECT feed_code, feed_name, last_event_at, status FROM source_feeds
       WHERE org_id = ? AND site_id IN (${placeholders}) AND status = 'STALE'`
    )
    .all(ctx.orgId, ...siteIds) as Array<{ feed_code: string; feed_name: string; last_event_at: string }>;

  const dataGaps =
    staleFeeds.length > 0
      ? staleFeeds.map((f) => `${f.feed_code} (${f.feed_name}) is stale since ${f.last_event_at}.`)
      : [];

  if (q.includes('po') || q.includes('miss') || q.includes('late') || q.includes('delivery')) {
    const rows = db
      .prepare(
        `SELECT po.id, po.po_number, s.code AS site_code, sup.name AS supplier_name,
                pol.due_date, p.sku,
                (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) AS open_qty,
                sh.tracking_ref, sh.eta
         FROM purchase_order_lines pol
         JOIN purchase_orders po ON po.id = pol.po_id
         JOIN sites s ON s.id = po.site_id
         JOIN suppliers sup ON sup.id = po.supplier_id
         JOIN products p ON p.id = pol.product_id
         LEFT JOIN shipments sh ON sh.po_id = po.id
         WHERE po.org_id = ? AND po.site_id IN (${placeholders})
           AND po.status IN ('Issued', 'Acknowledged', 'Partially Received')
           AND (pol.ordered_qty - pol.received_accepted_qty - pol.received_quarantined_qty - pol.cancelled_qty) > 0
           AND (pol.due_date <= '2026-12-22' AND (pol.due_date < ? OR (sh.eta IS NOT NULL AND substr(sh.eta, 1, 10) > pol.due_date)))
         ORDER BY pol.due_date ASC`
      )
      .all(ctx.orgId, ...siteIds, asOf.slice(0, 10)) as Array<Record<string, unknown>>;

    return {
      supported: true,
      intent: 'late_pos_next_week',
      asOf,
      timezone: ctx.defaultTimezone,
      dataGaps,
      answer:
        rows.length === 0
          ? 'No open POs in your permitted sites are currently projected to miss delivery within the next 7 days.'
          : `Found ${rows.length} PO line(s) in your permitted scope at risk of missing delivery: ${rows
              .map(
                (r) =>
                  `${r.po_number} (${r.sku} at ${r.site_code}, ${r.open_qty} open, due ${r.due_date}${r.eta ? `, shipment ETA ${String(r.eta).slice(0, 10)}` : ''})`
              )
              .join('; ')}.`,
      citations: rows.map((r) => ({
        label: `${r.po_number} · ${r.sku} (${r.site_code})`,
        path: `/procurement/${r.id}`,
        reason: r.eta ? `Shipment ${r.tracking_ref} ETA exceeds due date ${r.due_date}` : `Due date ${r.due_date} already passed`,
      })),
    };
  }

  if (q.includes('shortage') || q.includes('stock') || q.includes('critical') || q.includes('risk')) {
    const rows = db
      .prepare(
        `SELECT e.id, e.title, e.severity, e.shortage_qty, e.summary, s.code AS site_code, p.sku
         FROM exceptions e
         JOIN sites s ON s.id = e.site_id
         LEFT JOIN products p ON p.id = e.product_id
         WHERE e.org_id = ? AND e.site_id IN (${placeholders})
           AND e.exception_type IN ('STOCK_SHORTAGE', 'LOW_STOCK')
           AND e.status IN ('Open', 'Acknowledged', 'Investigating', 'Action Pending')
         ORDER BY CASE e.severity WHEN 'Critical' THEN 1 WHEN 'High' THEN 2 ELSE 3 END ASC, e.shortage_qty DESC`
      )
      .all(ctx.orgId, ...siteIds) as Array<Record<string, unknown>>;

    return {
      supported: true,
      intent: 'critical_shortages',
      asOf,
      timezone: ctx.defaultTimezone,
      dataGaps,
      answer:
        rows.length === 0
          ? 'No active stock shortage or low-stock exceptions exist in your permitted sites.'
          : `Top stock exposure in scope: ${rows[0].title} (${rows[0].severity}). ${rows[0].summary}`,
      citations: rows.map((r) => ({
        label: `${r.severity}: ${r.title}`,
        path: `/exceptions/${r.id}`,
        reason: `${r.shortage_qty} unit gap at ${r.site_code}`,
      })),
    };
  }

  if (q.includes('shipment') || q.includes('dwell') || q.includes('stall') || q.includes('transit')) {
    const rows = db
      .prepare(
        `SELECT e.id, e.title, e.summary, e.subject_id, s.code AS site_code
         FROM exceptions e
         JOIN sites s ON s.id = e.site_id
         WHERE e.org_id = ? AND e.site_id IN (${placeholders})
           AND e.exception_type = 'SHIPMENT_DWELL'
           AND e.status IN ('Open', 'Acknowledged', 'Investigating', 'Action Pending')`
      )
      .all(ctx.orgId, ...siteIds) as Array<Record<string, unknown>>;

    return {
      supported: true,
      intent: 'stalled_shipments',
      asOf,
      timezone: ctx.defaultTimezone,
      dataGaps,
      answer:
        rows.length === 0
          ? 'No stalled shipments exceeding the 48-hour dwell threshold in your permitted sites.'
          : `${rows.length} shipment dwell alert(s): ${rows.map((r) => r.title).join('; ')}.`,
      citations: rows.map((r) => ({
        label: String(r.title),
        path: `/shipments/${r.subject_id}`,
        reason: String(r.summary),
      })),
    };
  }

  if (q.includes('fresh') || q.includes('stale') || q.includes('feed')) {
    const feeds = db
      .prepare(
        `SELECT sf.*, s.code AS site_code FROM source_feeds sf JOIN sites s ON s.id = sf.site_id
         WHERE sf.org_id = ? AND sf.site_id IN (${placeholders})`
      )
      .all(ctx.orgId, ...siteIds) as Array<Record<string, unknown>>;

    return {
      supported: true,
      intent: 'data_freshness',
      asOf,
      timezone: ctx.defaultTimezone,
      dataGaps,
      answer: `Monitoring ${feeds.length} source feed(s) in your scope as of ${asOf}: ${staleFeeds.length} stale (${staleFeeds.map((f) => f.feed_code).join(', ') || 'none'}).`,
      citations: feeds.map((f) => ({
        label: `${f.feed_code} (${f.site_code}) · ${f.status}`,
        path: '/imports',
        reason: `Last accepted event: ${f.last_event_at}`,
      })),
    };
  }

  if (q.includes('approval') || q.includes('pending') || q.includes('decision') || q.includes('proposal')) {
    const rows = db
      .prepare(
        `SELECT d.id, d.option_title, d.known_cost_inr, d.exception_id, s.code AS site_code, u.display_name AS submitter
         FROM decisions d
         JOIN sites s ON s.id = d.site_id
         LEFT JOIN users u ON u.id = d.submitted_by
         WHERE d.org_id = ? AND d.site_id IN (${placeholders}) AND d.status = 'Submitted'`
      )
      .all(ctx.orgId, ...siteIds) as Array<Record<string, unknown>>;

    return {
      supported: true,
      intent: 'pending_approvals',
      asOf,
      timezone: ctx.defaultTimezone,
      dataGaps,
      answer:
        rows.length === 0
          ? 'There are currently no submitted proposals awaiting approval in your permitted sites.'
          : `${rows.length} proposal(s) awaiting independent review: ${rows.map((r) => `${r.option_title} (${r.site_code}, INR ${Number(r.known_cost_inr).toLocaleString('en-IN')})`).join('; ')}.`,
      citations: rows.map((r) => ({
        label: `${r.option_title} (${r.site_code})`,
        path: '/approvals',
        reason: `Submitted by ${r.submitter ?? 'operator'}`,
      })),
    };
  }

  return {
    supported: false,
    intent: 'unsupported',
    asOf,
    timezone: ctx.defaultTimezone,
    dataGaps,
    answer:
      'That question is outside V0.1 read-only supported intents. Select one of the structured operational queries below to inspect verified records.',
    supportedQueries: SUPPORTED_ASSISTANT_QUERIES,
    citations: [],
  };
}
