import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { createSqliteClient, type DbClient } from '../db/client.js';
import { runMigrations, setDbForTesting } from '../db/connection.js';
import { seedDatabase } from '../db/seed.js';
import { enqueueOutboxJob } from '../domain/jobs.js';
import { runRiskScan } from '../domain/risk.js';

interface AuthSession {
  cookie: string;
  csrfToken: string;
  userId: string;
}

async function loginAs(app: FastifyInstance, email: string): Promise<AuthSession> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password: 'PilotDemo!2026' },
  });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const cookieHeader = Array.isArray(setCookie) ? setCookie[0].split(';')[0] : String(setCookie).split(';')[0];
  const body = res.json();
  return {
    cookie: cookieHeader,
    csrfToken: body.user.csrfToken,
    userId: body.user.userId,
  };
}

describe('Supply Chain V0.1 Pilot Acceptance Suite', () => {
  let db: DbClient;
  let app: FastifyInstance;

  beforeEach(async () => {
    db = createSqliteClient(':memory:');
    setDbForTesting(db);
    await runMigrations(db);
    await seedDatabase(db);
    app = await buildApp(db);
  });

  afterEach(async () => {
    await db.close();
  });

  it('AT-01 & AT-03: Partial receipt (40 of 100), idempotent replay, payload conflict 409, and over-receipt rejection', async () => {
    const wh = await loginAs(app, 'warehouse@apex-pilot.local');

    // Inspect initial inventory for SKU-VLV-110 at BLR-01
    const invBefore = await app.inject({
      method: 'GET',
      url: '/api/v1/inventory/site-blr-01/prod-vlv110',
      headers: { cookie: wh.cookie },
    });
    expect(invBefore.statusCode).toBe(200);
    expect(invBefore.json().balance.usable_qty).toBe(35);
    expect(invBefore.json().balance.inbound_qty).toBe(100);

    const receiptPayload = {
      siteId: 'site-blr-01',
      poId: 'po-2026-108',
      receiptRef: 'GRN-BLR-401',
      receivedAt: '2026-12-15T07:30:00Z',
      notes: 'First partial batch',
      lines: [{ poLineId: 'pol-po-2026-108', acceptedQty: 40, quarantinedQty: 0 }],
    };

    const res1 = await app.inject({
      method: 'POST',
      url: '/api/v1/receipts',
      headers: {
        cookie: wh.cookie,
        'x-csrf-token': wh.csrfToken,
        'idempotency-key': 'idem-rcpt-401',
      },
      payload: receiptPayload,
    });
    expect(res1.statusCode).toBe(201);
    const body1 = res1.json();
    expect(body1.poStatus).toBe('Partially Received');
    expect(body1.purchaseOrder.lines[0].remaining_qty).toBe(60);

    // Replay same request with same Idempotency-Key -> returns existing result, stock changes once!
    const resReplay = await app.inject({
      method: 'POST',
      url: '/api/v1/receipts',
      headers: {
        cookie: wh.cookie,
        'x-csrf-token': wh.csrfToken,
        'idempotency-key': 'idem-rcpt-401',
      },
      payload: receiptPayload,
    });
    expect(resReplay.statusCode).toBe(201);
    expect(resReplay.json().receiptId).toBe(body1.receiptId);

    const invAfter = await app.inject({
      method: 'GET',
      url: '/api/v1/inventory/site-blr-01/prod-vlv110',
      headers: { cookie: wh.cookie },
    });
    expect(invAfter.json().balance.usable_qty).toBe(75); // 35 + 40 once
    expect(invAfter.json().balance.inbound_qty).toBe(60); // 100 - 40 once

    // Reusing same Idempotency-Key with altered payload returns 409 conflict
    const resConflict = await app.inject({
      method: 'POST',
      url: '/api/v1/receipts',
      headers: {
        cookie: wh.cookie,
        'x-csrf-token': wh.csrfToken,
        'idempotency-key': 'idem-rcpt-401',
      },
      payload: { ...receiptPayload, notes: 'Changed payload' },
    });
    expect(resConflict.statusCode).toBe(409);

    // Over-receipt (> 60 remaining) returns 422
    const resOver = await app.inject({
      method: 'POST',
      url: '/api/v1/receipts',
      headers: {
        cookie: wh.cookie,
        'x-csrf-token': wh.csrfToken,
        'idempotency-key': 'idem-rcpt-over',
      },
      payload: {
        ...receiptPayload,
        receiptRef: 'GRN-BLR-OVER',
        lines: [{ poLineId: 'pol-po-2026-108', acceptedQty: 61, quarantinedQty: 0 }],
      },
    });
    expect(resOver.statusCode).toBe(422);
    expect(resOver.json().code).toBe('OVER_RECEIPT_FORBIDDEN');

    // Receiving remaining 60 completes the PO
    const resFinal = await app.inject({
      method: 'POST',
      url: '/api/v1/receipts',
      headers: {
        cookie: wh.cookie,
        'x-csrf-token': wh.csrfToken,
        'idempotency-key': 'idem-rcpt-402',
      },
      payload: {
        ...receiptPayload,
        receiptRef: 'GRN-BLR-402',
        lines: [{ poLineId: 'pol-po-2026-108', acceptedQty: 60, quarantinedQty: 0 }],
      },
    });
    expect(resFinal.statusCode).toBe(201);
    expect(resFinal.json().poStatus).toBe('Received');
    expect(resFinal.json().purchaseOrder.lines[0].remaining_qty).toBe(0);
  });

  it('AT-02: Cross-site access isolation across API, detail, reports, exports, and assistant + audit record', async () => {
    const cheUser = await loginAs(app, 'che.analyst@apex-pilot.local');
    const blrBuyer = await loginAs(app, 'blr.buyer@apex-pilot.local');

    // CHE-03 restricted analyst cannot access BLR-01 PO detail
    const poRes = await app.inject({
      method: 'GET',
      url: '/api/v1/purchase-orders/po-2026-104',
      headers: { cookie: cheUser.cookie },
    });
    expect(poRes.statusCode).toBe(404);

    // CHE-03 restricted analyst querying BLR-01 site_id gets 403 SITE_ACCESS_DENIED
    const excRes = await app.inject({
      method: 'GET',
      url: '/api/v1/exceptions?site_id=site-blr-01',
      headers: { cookie: cheUser.cookie },
    });
    expect(excRes.statusCode).toBe(403);

    // BLR-only buyer cannot see CHE-03 POs in list, reports, or assistant
    const blrPos = await app.inject({
      method: 'GET',
      url: '/api/v1/purchase-orders',
      headers: { cookie: blrBuyer.cookie },
    });
    expect(blrPos.statusCode).toBe(200);
    const poNums = blrPos.json().items.map((p: { po_number: string }) => p.po_number);
    expect(poNums).not.toContain('PO-2026-901');

    const reportRes = await app.inject({
      method: 'GET',
      url: '/api/v1/reports/order_service',
      headers: { cookie: cheUser.cookie },
    });
    expect(reportRes.statusCode).toBe(200);
    expect(reportRes.json().rows.every((r: { site_code: string }) => r.site_code === 'CHE-03')).toBe(true);

    const asstRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assistant/query',
      headers: { cookie: cheUser.cookie, 'x-csrf-token': cheUser.csrfToken },
      payload: { question: 'Which POs are likely to miss delivery next week?' },
    });
    expect(asstRes.statusCode).toBe(200);
    expect(asstRes.json().answer).not.toContain('PO-2026-104');

    // Verify audit event logged for denied cross-site access
    const auditRow = await db.queryOne<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM audit_events WHERE actor_id = ? AND outcome = 'DENIED'",
      [cheUser.userId]
    );
    expect(Number(auditRow?.cnt ?? 0)).toBeGreaterThanOrEqual(2);
  });

  it('AT-04 & AT-06: Stale source detection, deduplicated risk scan, and OTIF 80% reconciliation', async () => {
    const analyst = await loginAs(app, 'analyst@apex-pilot.local');

    // Repeat risk scan does not duplicate active exceptions
    const beforeCount = Number(
      (await db.queryOne<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM exceptions WHERE status = 'Open'"))?.cnt ?? 0
    );
    const scan2 = await runRiskScan(db, 'org-apex-pilot', '2026-12-15T07:20:00Z', 'user-admin');
    const afterCount = Number(
      (await db.queryOne<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM exceptions WHERE status = 'Open'"))?.cnt ?? 0
    );
    expect(scan2.created).toBe(0);
    expect(afterCount).toBe(beforeCount);

    // Dashboard KPI reconciliation: OTIF = 80% (8 of 10 orders)
    const dash = await app.inject({
      method: 'GET',
      url: '/api/v1/dashboard/summary',
      headers: { cookie: analyst.cookie },
    });
    expect(dash.statusCode).toBe(200);
    const kpis = dash.json().kpis;
    expect(kpis.otif.value).toBe(80);
    expect(kpis.otif.agreedPass).toBe(8);
    expect(kpis.otif.eligibleCount).toBe(10);
    expect(kpis.otif.originalOtifPct).toBe(70);
    expect(dash.json().freshness.staleFeedCount).toBe(1);

    // Drilldown POs match eligible count 10
    const drill = await app.inject({
      method: 'GET',
      url: '/api/v1/purchase-orders?otif=true&from=2026-11-16&to=2026-12-13',
      headers: { cookie: analyst.cookie },
    });
    expect(drill.statusCode).toBe(200);
    expect(drill.json().items.length).toBe(10);

    // Zero denominator window displays Unavailable
    const emptyWindow = await app.inject({
      method: 'GET',
      url: '/api/v1/dashboard/summary?from=2025-01-01&to=2025-01-31',
      headers: { cookie: analyst.cookie },
    });
    expect(emptyWindow.json().kpis.otif.displayValue).toBe('Unavailable');
  });

  it('AT-05 & Section 6 Demo: 80 vs 110 shortage (30), 20-unit transfer (10 residual), no self-approval, limit check, execution & closure', async () => {
    const buyer = await loginAs(app, 'buyer@apex-pilot.local');
    const approver = await loginAs(app, 'approver@apex-pilot.local');
    const seniorApprover = await loginAs(app, 'senior.approver@apex-pilot.local');

    // 1. Locate the Critical SKU-BRG-420 shortage exception at BLR-01
    const excList = await app.inject({
      method: 'GET',
      url: '/api/v1/exceptions?type=STOCK_SHORTAGE&severity=Critical',
      headers: { cookie: buyer.cookie },
    });
    expect(excList.statusCode).toBe(200);
    const brgExc = excList.json().items.find((e: { sku: string }) => e.sku === 'SKU-BRG-420');
    expect(brgExc).toBeDefined();
    expect(brgExc.projected_supply).toBe(80);
    expect(brgExc.projected_demand).toBe(110);
    expect(brgExc.shortage_qty).toBe(30);

    // 2. Compare candidate options (20-unit transfer from PUN-02 leaves 10 residual; SUP-UNQ ineligible)
    const optsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/exceptions/${brgExc.id}/options`,
      headers: { cookie: buyer.cookie },
    });
    expect(optsRes.statusCode).toBe(200);
    const options = optsRes.json().options;
    const transferOpt = options.find((o: { optionType: string; feasible: boolean }) => o.optionType === 'TRANSFER_STOCK' && o.feasible);
    const unqOpt = options.find((o: { optionType: string; feasible: boolean }) => o.optionType === 'ALTERNATE_SUPPLIER' && !o.feasible);
    expect(transferOpt).toBeDefined();
    expect(transferOpt.qtyCovered).toBe(20);
    expect(transferOpt.remainingShortage).toBe(10);
    expect(unqOpt).toBeDefined();
    expect(unqOpt.ineligibleReason).toContain('PENDING_AUDIT');

    // 3. Buyer creates draft & submits proposal
    const draftRes = await app.inject({
      method: 'POST',
      url: `/api/v1/exceptions/${brgExc.id}/decisions`,
      headers: { cookie: buyer.cookie, 'x-csrf-token': buyer.csrfToken },
      payload: {
        optionType: transferOpt.optionType,
        optionTitle: transferOpt.title,
        expectedArrival: transferOpt.expectedArrival,
        qtyCovered: transferOpt.qtyCovered,
        remainingShortage: transferOpt.remainingShortage,
        knownCostInr: transferOpt.knownCostInr,
        assumptions: transferOpt.assumptions,
        rationale: 'Transferring 20 protected surplus units from PUN-02 avoids immediate line stop.',
        optionPayload: transferOpt.payload,
      },
    });
    expect(draftRes.statusCode).toBe(201);
    const decision = draftRes.json().decision;

    const subRes = await app.inject({
      method: 'POST',
      url: `/api/v1/decisions/${decision.id}/transitions`,
      headers: { cookie: buyer.cookie, 'x-csrf-token': buyer.csrfToken },
      payload: { action: 'submit', expectedRevision: decision.revision },
    });
    expect(subRes.statusCode).toBe(200);
    expect(subRes.json().decision.status).toBe('Submitted');

    // 4. Buyer cannot approve own submission
    const selfAppRes = await app.inject({
      method: 'POST',
      url: `/api/v1/decisions/${decision.id}/transitions`,
      headers: { cookie: buyer.cookie, 'x-csrf-token': buyer.csrfToken },
      payload: { action: 'approve', expectedRevision: decision.revision, reason: 'Self approve attempt' },
    });
    expect(selfAppRes.statusCode).toBe(403);

    // 5. Authorized Operations Approver approves
    const appRes = await app.inject({
      method: 'POST',
      url: `/api/v1/decisions/${decision.id}/transitions`,
      headers: { cookie: approver.cookie, 'x-csrf-token': approver.csrfToken },
      payload: {
        action: 'approve',
        expectedRevision: decision.revision,
        reason: 'Verified PUN-02 safety buffer remains at 50 units.',
      },
    });
    expect(appRes.statusCode).toBe(200);
    expect(appRes.json().decision.status).toBe('Approved');

    // 6. Buyer records local execution confirmation & closes exception
    const execRes = await app.inject({
      method: 'POST',
      url: `/api/v1/decisions/${decision.id}/transitions`,
      headers: {
        cookie: buyer.cookie,
        'x-csrf-token': buyer.csrfToken,
        'idempotency-key': 'idem-exec-transfer-1',
      },
      payload: {
        action: 'confirm',
        expectedRevision: decision.revision,
        executionRef: 'STO-PUN-BLR-2026-01',
        reason: 'Shuttle manifest confirmed for 20 units.',
      },
    });
    expect(execRes.statusCode).toBe(200);
    expect(execRes.json().decision.status).toBe('Confirmed');

    // Verify PUN-02 usable dropped from 80 to 60 and BLR-01 inbound increased from 40 to 60
    const punBal = await app.inject({
      method: 'GET',
      url: '/api/v1/inventory/site-pun-02/prod-brg420',
      headers: { cookie: buyer.cookie },
    });
    expect(punBal.json().balance.usable_qty).toBe(60);

    // 7. Close exception with evidence
    const excRefreshed = await app.inject({
      method: 'GET',
      url: `/api/v1/exceptions/${brgExc.id}`,
      headers: { cookie: buyer.cookie },
    });
    const rev = excRefreshed.json().exception.revision;
    const closeRes = await app.inject({
      method: 'POST',
      url: `/api/v1/exceptions/${brgExc.id}/transitions`,
      headers: { cookie: buyer.cookie, 'x-csrf-token': buyer.csrfToken },
      payload: {
        action: 'close',
        expectedRevision: rev,
        resolutionEvidence: 'STO-PUN-BLR-2026-01 confirmed; 20 units inbound, 10 units covered by buffer.',
      },
    });
    expect(closeRes.statusCode).toBe(200);
    expect(closeRes.json().exception.status).toBe('Closed');

    // 8. Over-limit approval test: SKU-MTR-880 alternate supplier order costs 60 * 12500 = 750,000 INR (> 500,000 limit)
    const allShortages = await app.inject({
      method: 'GET',
      url: '/api/v1/exceptions?type=STOCK_SHORTAGE',
      headers: { cookie: buyer.cookie },
    });
    const mtrExc = allShortages.json().items.find((e: { sku: string }) => e.sku === 'SKU-MTR-880');
    const mtrDraft = await app.inject({
      method: 'POST',
      url: `/api/v1/exceptions/${mtrExc.id}/decisions`,
      headers: { cookie: buyer.cookie, 'x-csrf-token': buyer.csrfToken },
      payload: {
        optionType: 'ALTERNATE_SUPPLIER',
        optionTitle: 'Replenish 60 units via Vikram Precision Works',
        expectedArrival: '2026-12-20',
        qtyCovered: 8,
        remainingShortage: 0,
        knownCostInr: 750000,
        assumptions: 'MOQ 60',
        rationale: 'Urgent servo motor replenishment',
      },
    });
    const mtrDec = mtrDraft.json().decision;
    await app.inject({
      method: 'POST',
      url: `/api/v1/decisions/${mtrDec.id}/transitions`,
      headers: { cookie: buyer.cookie, 'x-csrf-token': buyer.csrfToken },
      payload: { action: 'submit', expectedRevision: mtrDec.revision },
    });

    // Standard approver (limit 500,000) is blocked!
    const overLimitRes = await app.inject({
      method: 'POST',
      url: `/api/v1/decisions/${mtrDec.id}/transitions`,
      headers: { cookie: approver.cookie, 'x-csrf-token': approver.csrfToken },
      payload: { action: 'approve', expectedRevision: mtrDec.revision, reason: 'Try approve over limit' },
    });
    expect(overLimitRes.statusCode).toBe(403);
    expect(overLimitRes.json().code).toBe('APPROVAL_LIMIT_EXCEEDED');

    // Senior approver (limit 2,500,000) succeeds!
    const seniorRes = await app.inject({
      method: 'POST',
      url: `/api/v1/decisions/${mtrDec.id}/transitions`,
      headers: { cookie: seniorApprover.cookie, 'x-csrf-token': seniorApprover.csrfToken },
      payload: { action: 'approve', expectedRevision: mtrDec.revision, reason: 'Approved under VP authority.' },
    });
    expect(seniorRes.statusCode).toBe(200);
    expect(seniorRes.json().decision.status).toBe('Approved');
  });

  it('AT-07 & AT-08: Forecast fallbacks, overrides/publish, CSV import validation/replay, and worker job retry', async () => {
    const planner = await loginAs(app, 'planner@apex-pilot.local');
    const approver = await loginAs(app, 'approver@apex-pilot.local');
    const admin = await loginAs(app, 'admin@apex-pilot.local');

    // Insufficient data (<7 days) for SKU-GSK-005
    const insufRes = await app.inject({
      method: 'POST',
      url: '/api/v1/forecast-runs',
      headers: { cookie: planner.cookie, 'x-csrf-token': planner.csrfToken },
      payload: { siteId: 'site-blr-01', productId: 'prod-gsk005', cutoffDate: '2026-12-14' },
    });
    expect(insufRes.statusCode).toBe(201);
    expect(insufRes.json().run.method).toBe('INSUFFICIENT_DATA');
    expect(insufRes.json().run.confidence_level).toBe('UNAVAILABLE');

    // Planner override & approver publish on SKU-MTR-880
    const runsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/forecast-runs?product_id=prod-mtr880',
      headers: { cookie: planner.cookie },
    });
    const mtrRun = runsRes.json().items[0];
    expect(mtrRun.method).toBe('SEASONAL_NAIVE_7D');

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/forecast-runs/${mtrRun.id}`,
      headers: { cookie: planner.cookie },
    });
    const firstDate = detailRes.json().points[0].horizon_date;

    const ovRes = await app.inject({
      method: 'POST',
      url: `/api/v1/forecast-runs/${mtrRun.id}/versions`,
      headers: { cookie: planner.cookie, 'x-csrf-token': planner.csrfToken },
      payload: {
        baseRevision: mtrRun.revision,
        reason: 'Customer expedited assembly batch for week 51.',
        edits: [{ horizonDate: firstDate, newValue: 9 }],
      },
    });
    expect(ovRes.statusCode).toBe(201);
    expect(ovRes.json().run.status).toBe('SUBMITTED');

    const pubRes = await app.inject({
      method: 'POST',
      url: `/api/v1/forecast-runs/${mtrRun.id}/publish`,
      headers: { cookie: approver.cookie, 'x-csrf-token': approver.csrfToken },
      payload: { expectedRevision: ovRes.json().run.revision },
    });
    expect(pubRes.statusCode).toBe(200);
    expect(pubRes.json().run.status).toBe('PUBLISHED');

    // CSV import with 1 accepted & 1 rejected row, then replay
    const csvRes = await app.inject({
      method: 'POST',
      url: '/api/v1/imports',
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrfToken },
      payload: {
        entityType: 'products',
        filename: 'products_batch1.csv',
        csvText: 'sku,name,category,base_uom,unit_cost\nSKU-NEW-777,Precision Shaft 777,Shafts,EA,980\n,Missing SKU Row,Shafts,EA,100\n',
      },
    });
    expect(csvRes.statusCode).toBe(202);
    const batch = csvRes.json().batch;
    expect(batch.accepted_rows).toBe(1);
    expect(batch.rejected_rows).toBe(1);

    const commitRes = await app.inject({
      method: 'POST',
      url: `/api/v1/imports/${batch.id}/commit`,
      headers: {
        cookie: admin.cookie,
        'x-csrf-token': admin.csrfToken,
        'idempotency-key': 'idem-imp-commit-1',
      },
      payload: { expectedRevision: batch.revision },
    });
    expect(commitRes.statusCode).toBe(200);
    expect(commitRes.json().batch.committed_rows).toBe(1);

    // Outbox job retry without duplicate changes
    const { jobId } = await enqueueOutboxJob(db, {
      orgId: 'org-apex-pilot',
      jobType: 'RISK_SCAN',
      dedupeKey: 'test-job-retry-1',
      correlationId: 'corr-1',
      payload: { asOf: '2026-12-15T07:20:00Z' },
      createdBy: admin.userId,
    });
    await db.execute("UPDATE outbox_jobs SET status = 'FAILED', last_error = 'Simulated transient error' WHERE id = ?", [jobId]);

    const retryRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/jobs/${jobId}/retry`,
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrfToken },
    });
    expect(retryRes.statusCode).toBe(200);
    expect(retryRes.json().status).toBe('COMPLETED');
    expect(retryRes.json().result.created).toBe(0);
  });

  it('Concurrent receipts, duplicate/replay CSV imports, sparse forecast fallback, stale revision 409, and scoped export isolation', async () => {
    const wh = await loginAs(app, 'warehouse@apex-pilot.local');
    const admin = await loginAs(app, 'admin@apex-pilot.local');
    const planner = await loginAs(app, 'planner@apex-pilot.local');
    const buyer = await loginAs(app, 'buyer@apex-pilot.local');
    const cheUser = await loginAs(app, 'che.analyst@apex-pilot.local');

    // 1. Concurrent receipts: two simultaneous 60-unit receipts on 100-unit PO-2026-108
    const [c1, c2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/v1/receipts',
        headers: { cookie: wh.cookie, 'x-csrf-token': wh.csrfToken, 'idempotency-key': 'conc-1' },
        payload: {
          siteId: 'site-blr-01',
          poId: 'po-2026-108',
          receiptRef: 'GRN-CONC-1',
          receivedAt: '2026-12-15T08:00:00Z',
          lines: [{ poLineId: 'pol-po-2026-108', acceptedQty: 60, quarantinedQty: 0 }],
        },
      }),
      app.inject({
        method: 'POST',
        url: '/api/v1/receipts',
        headers: { cookie: wh.cookie, 'x-csrf-token': wh.csrfToken, 'idempotency-key': 'conc-2' },
        payload: {
          siteId: 'site-blr-01',
          poId: 'po-2026-108',
          receiptRef: 'GRN-CONC-2',
          receivedAt: '2026-12-15T08:00:01Z',
          lines: [{ poLineId: 'pol-po-2026-108', acceptedQty: 60, quarantinedQty: 0 }],
        },
      }),
    ]);
    const statuses = [c1.statusCode, c2.statusCode].sort();
    expect(statuses).toEqual([201, 422]);

    // 2. Duplicate import & corrected replay linked to predecessor batch
    const badBatch = await app.inject({
      method: 'POST',
      url: '/api/v1/imports',
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrfToken },
      payload: {
        entityType: 'products',
        filename: 'dup_and_bad.csv',
        csvText: 'sku,name,category,base_uom,unit_cost\nSKU-BRG-420,Duplicate Bearing,Bearings,EA,2400\n,Missing SKU,Bearings,EA,100\n',
      },
    });
    expect(badBatch.json().batch.duplicate_rows).toBe(1);
    expect(badBatch.json().batch.rejected_rows).toBe(1);

    const replayBatch = await app.inject({
      method: 'POST',
      url: '/api/v1/imports',
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrfToken },
      payload: {
        entityType: 'products',
        filename: 'replay_fixed.csv',
        predecessorBatchId: badBatch.json().batch.id,
        csvText: 'sku,name,category,base_uom,unit_cost\nSKU-REPLAY-888,Fixed Shaft,Shafts,EA,500\n',
      },
    });
    expect(replayBatch.json().batch.predecessor_batch_id).toBe(badBatch.json().batch.id);
    expect(replayBatch.json().batch.accepted_rows).toBe(1);

    // 3. Sparse 10-day forecast fallback (SKU-SNS-019)
    const sparseRes = await app.inject({
      method: 'POST',
      url: '/api/v1/forecast-runs',
      headers: { cookie: planner.cookie, 'x-csrf-token': planner.csrfToken },
      payload: { siteId: 'site-blr-01', productId: 'prod-sns019', cutoffDate: '2026-12-14' },
    });
    expect(sparseRes.statusCode).toBe(201);
    expect(sparseRes.json().run.method).toBe('RECENT_AVERAGE_FALLBACK');
    expect(sparseRes.json().run.confidence_level).toBe('LOW');

    // 4. Stale revision conflict (409 STALE_REVISION)
    const stalePoRes = await app.inject({
      method: 'POST',
      url: '/api/v1/purchase-orders/po-2026-104/transitions',
      headers: { cookie: buyer.cookie, 'x-csrf-token': buyer.csrfToken },
      payload: { action: 'acknowledge', expectedRevision: 999 },
    });
    expect(stalePoRes.statusCode).toBe(409);
    expect(stalePoRes.json().code).toBe('STALE_REVISION');

    // 5. Scoped CSV export download isolation
    const exportJobRes = await app.inject({
      method: 'POST',
      url: '/api/v1/reports/exports',
      headers: { cookie: buyer.cookie, 'x-csrf-token': buyer.csrfToken },
      payload: { reportType: 'exceptions', siteId: 'site-blr-01' },
    });
    expect(exportJobRes.statusCode).toBe(202);
    const jobId2 = exportJobRes.json().id;
    const dlBlocked = await app.inject({
      method: 'GET',
      url: `/api/v1/reports/exports/${jobId2}/download`,
      headers: { cookie: cheUser.cookie },
    });
    expect(dlBlocked.statusCode).toBe(403);
  });

  it('Phase 1 Buyer Journey: site-filtered Control Tower counts match queue, 30-unit shortage links to inventory & PO, out-of-scope URL returns 404', async () => {
    const blrBuyer = await loginAs(app, 'blr.buyer@apex-pilot.local');

    // 1. Control Tower summary for BLR-01
    const dashRes = await app.inject({
      method: 'GET',
      url: '/api/v1/dashboard/summary?site_id=site-blr-01',
      headers: { cookie: blrBuyer.cookie },
    });
    expect(dashRes.statusCode).toBe(200);
    const dash = dashRes.json();

    // 2. Drilldown queue count matches KPI openCriticalHigh count
    const critHighQueue = await app.inject({
      method: 'GET',
      url: '/api/v1/exceptions?site_id=site-blr-01&severity=Critical,High&status=active',
      headers: { cookie: blrBuyer.cookie },
    });
    expect(critHighQueue.statusCode).toBe(200);
    expect(critHighQueue.json().items.length).toBe(dash.kpis.openCriticalHigh.value);

    // 3. Open the 30-unit shortage and verify linked inventory and PO records match
    const brgExc = critHighQueue.json().items.find((e: { sku: string }) => e.sku === 'SKU-BRG-420');
    expect(brgExc).toBeDefined();
    expect(brgExc.shortage_qty).toBe(30);
    expect(brgExc.projected_supply).toBe(80);
    expect(brgExc.projected_demand).toBe(110);

    const excDetail = await app.inject({
      method: 'GET',
      url: `/api/v1/exceptions/${brgExc.id}`,
      headers: { cookie: blrBuyer.cookie },
    });
    expect(excDetail.statusCode).toBe(200);
    const linkedPoId = excDetail.json().exception.evidence.inboundPoRefs[0].poId;

    const invRes = await app.inject({
      method: 'GET',
      url: `/api/v1/inventory/site-blr-01/${excDetail.json().exception.product_id}`,
      headers: { cookie: blrBuyer.cookie },
    });
    expect(invRes.statusCode).toBe(200);
    expect(invRes.json().balance.available_qty).toBe(40);
    expect(invRes.json().balance.inbound_qty).toBe(40);

    const poRes = await app.inject({
      method: 'GET',
      url: `/api/v1/purchase-orders/${linkedPoId}`,
      headers: { cookie: blrBuyer.cookie },
    });
    expect(poRes.statusCode).toBe(200);
    expect(poRes.json().purchaseOrder.po_number).toBe('PO-2026-104');

    // 4. Out-of-scope CHE-03 exception & PO URLs return 404
    const cheExc = await db.queryOne<{ id: string }>("SELECT id FROM exceptions WHERE site_id = 'site-che-03' LIMIT 1");
    const deniedExc = await app.inject({
      method: 'GET',
      url: `/api/v1/exceptions/${cheExc!.id}`,
      headers: { cookie: blrBuyer.cookie },
    });
    expect(deniedExc.statusCode).toBe(404);
  });

  it('Phase 2 Gate & Material Change Revalidation: CSV import 100-unit PO -> 40-unit receipt + replay -> 60 open; material stock drop blocks approved transfer', async () => {
    const admin = await loginAs(app, 'admin@apex-pilot.local');
    const wh = await loginAs(app, 'warehouse@apex-pilot.local');
    const buyer = await loginAs(app, 'buyer@apex-pilot.local');
    const approver = await loginAs(app, 'approver@apex-pilot.local');

    // 1. Import 100-unit PO via CSV
    const poCsv =
      'external_id,po_number,line_no,site_code,supplier_code,sku,ordered_qty,unit_cost,currency,due_date,status\n' +
      'EXT-PO-301-1,PO-2026-301,1,BLR-01,SUP-HYD,SKU-VLV-110,100,4100,INR,2026-12-23,Issued\n';
    const previewRes = await app.inject({
      method: 'POST',
      url: '/api/v1/imports',
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrfToken },
      payload: { entityType: 'purchase_orders', filename: 'po_301.csv', csvText: poCsv },
    });
    expect(previewRes.statusCode).toBe(202);
    const batch = previewRes.json().batch;
    expect(batch.accepted_rows).toBe(1);

    const commitRes = await app.inject({
      method: 'POST',
      url: `/api/v1/imports/${batch.id}/commit`,
      headers: {
        cookie: admin.cookie,
        'x-csrf-token': admin.csrfToken,
        'idempotency-key': 'idem-po301-commit',
      },
      payload: { expectedRevision: batch.revision },
    });
    expect(commitRes.statusCode).toBe(200);

    // Find imported PO
    const posRes = await app.inject({
      method: 'GET',
      url: '/api/v1/purchase-orders?search=PO-2026-301',
      headers: { cookie: wh.cookie },
    });
    const impPo = posRes.json().items[0];
    expect(impPo.totalOrdered).toBe(100);

    const invBefore = await app.inject({
      method: 'GET',
      url: '/api/v1/inventory/site-blr-01/prod-vlv110',
      headers: { cookie: wh.cookie },
    });
    const usableBefore = invBefore.json().balance.usable_qty;

    // 2. Post 40-unit receipt & replay with same Idempotency-Key
    const rcptBody = {
      siteId: 'site-blr-01',
      poId: impPo.id,
      receiptRef: 'GRN-IMP-301',
      receivedAt: '2026-12-15T08:15:00Z',
      lines: [{ poLineId: impPo.lines[0].id, acceptedQty: 40, quarantinedQty: 0 }],
    };
    const r1 = await app.inject({
      method: 'POST',
      url: '/api/v1/receipts',
      headers: { cookie: wh.cookie, 'x-csrf-token': wh.csrfToken, 'idempotency-key': 'idem-imp-rcpt-301' },
      payload: rcptBody,
    });
    expect(r1.statusCode).toBe(201);
    expect(r1.json().purchaseOrder.lines[0].remaining_qty).toBe(60);

    const r2 = await app.inject({
      method: 'POST',
      url: '/api/v1/receipts',
      headers: { cookie: wh.cookie, 'x-csrf-token': wh.csrfToken, 'idempotency-key': 'idem-imp-rcpt-301' },
      payload: rcptBody,
    });
    expect(r2.statusCode).toBe(201);
    expect(r2.json().receiptId).toBe(r1.json().receiptId);

    const invAfter = await app.inject({
      method: 'GET',
      url: '/api/v1/inventory/site-blr-01/prod-vlv110',
      headers: { cookie: wh.cookie },
    });
    expect(invAfter.json().balance.usable_qty).toBe(usableBefore + 40);

    // 3. Material condition change after approval blocks transfer execution
    const excRes = await app.inject({
      method: 'GET',
      url: '/api/v1/exceptions?type=STOCK_SHORTAGE&severity=Critical',
      headers: { cookie: buyer.cookie },
    });
    const brgExc = excRes.json().items.find((e: { sku: string }) => e.sku === 'SKU-BRG-420');
    const draft = await app.inject({
      method: 'POST',
      url: `/api/v1/exceptions/${brgExc.id}/decisions`,
      headers: { cookie: buyer.cookie, 'x-csrf-token': buyer.csrfToken },
      payload: {
        optionType: 'TRANSFER_STOCK',
        optionTitle: 'Transfer 20 units from PUN-02',
        expectedArrival: '2026-12-16',
        qtyCovered: 20,
        remainingShortage: 10,
        knownCostInr: 18500,
        assumptions: 'PUN-02 has 20 units above protected min',
        rationale: 'Prevent BLR-01 line stop',
        optionPayload: { sourceSiteId: 'site-pun-02', sourceSiteCode: 'PUN-02' },
      },
    });
    const dec = draft.json().decision;
    await app.inject({
      method: 'POST',
      url: `/api/v1/decisions/${dec.id}/transitions`,
      headers: { cookie: buyer.cookie, 'x-csrf-token': buyer.csrfToken },
      payload: { action: 'submit', expectedRevision: dec.revision },
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/decisions/${dec.id}/transitions`,
      headers: { cookie: approver.cookie, 'x-csrf-token': approver.csrfToken },
      payload: { action: 'approve', expectedRevision: dec.revision, reason: 'Approved transfer' },
    });

    // Drop PUN-02 stock below transferable threshold before execution
    await db.execute("UPDATE stock_balances SET usable_qty = 60 WHERE site_id = 'site-pun-02' AND product_id = 'prod-brg420'");

    const blockedExec = await app.inject({
      method: 'POST',
      url: `/api/v1/decisions/${dec.id}/transitions`,
      headers: {
        cookie: buyer.cookie,
        'x-csrf-token': buyer.csrfToken,
        'idempotency-key': 'idem-blocked-exec',
      },
      payload: { action: 'confirm', expectedRevision: dec.revision, executionRef: 'STO-FAIL' },
    });
    expect(blockedExec.statusCode).toBe(409);
    expect(blockedExec.json().code).toBe('MATERIAL_CONDITION_CHANGED');
  });
});
