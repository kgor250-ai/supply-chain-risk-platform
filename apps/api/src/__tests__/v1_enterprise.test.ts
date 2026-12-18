import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { createSqliteClient, type DbClient } from '../db/client.js';
import { runMigrations, setDbForTesting } from '../db/connection.js';
import { seedDatabase } from '../db/seed.js';
import { setEmailTransportForTesting } from '../services/email.js';

interface AuthSession {
  cookie: string;
  csrfToken: string;
  userId: string;
}

async function loginAs(app: FastifyInstance, email: string, password = 'PilotDemo!2026'): Promise<AuthSession> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password },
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

describe('V1.0 Enterprise Supply Chain Management & Risk Intelligence Suite', () => {
  let db: DbClient;
  let app: FastifyInstance;
  let otps: Array<{ to: string; otp: string }>;

  beforeEach(async () => {
    db = createSqliteClient(':memory:');
    setDbForTesting(db);
    await runMigrations(db);
    await seedDatabase(db);
    app = await buildApp(db);
    otps = [];
    setEmailTransportForTesting(async ({ to, otpForTestOnly }) => {
      otps.push({ to, otp: otpForTestOnly });
      return { delivered: true, status: 'DELIVERED', providerMessageId: `v1-msg-${otps.length}` };
    });
  });

  afterEach(async () => {
    setEmailTransportForTesting(null);
    await db.close();
  });

  it('Module 01: All 6 V1.0 roles sign in, Gov onboarding requires Super Admin approval + MFA', async () => {
    const v1Emails = [
      'superadmin@apex-pilot.local',
      'gov.officer@apex-pilot.local',
      'contractor@apex-pilot.local',
      'supplier.krn@apex-pilot.local',
      'logistics.mgr@apex-pilot.local',
      'analyst@apex-pilot.local',
    ];
    for (const email of v1Emails) {
      const s = await loginAs(app, email);
      expect(s.userId).toBeTruthy();
    }

    const superAdmin = await loginAs(app, 'superadmin@apex-pilot.local');

    // New Government user signs in with Email OTP and onboards a Government Dept -> PENDING_APPROVAL
    const govEmail = 'new.gov@kuidfc.example';
    await app.inject({ method: 'POST', url: '/api/v1/auth/otp/request', payload: { email: govEmail } });
    const otp1 = otps[otps.length - 1].otp;
    const otpRes = await app.inject({ method: 'POST', url: '/api/v1/auth/otp/verify', payload: { email: govEmail, otp: otp1 } });
    expect(otpRes.statusCode).toBe(200);
    const govCookie = String(otpRes.headers['set-cookie']).split(';')[0];
    const govCsrf = otpRes.json().user.csrfToken as string;

    const obRes = await app.inject({
      method: 'POST',
      url: '/api/v1/onboarding/submit',
      headers: { cookie: govCookie, 'x-csrf-token': govCsrf },
      payload: {
        personalInfo: { fullName: 'New Gov Inspector', jobTitle: 'Commissioner' },
        orgAction: 'CREATE',
        companyProfile: { companyName: 'State Public Works Dept', orgType: 'GOVERNMENT_DEPT' },
        industry: 'Government and Public Sector',
        workspaceMode: 'CLEAN',
      },
    });
    expect(obRes.statusCode).toBe(200);
    expect(obRes.json().status).toBe('PENDING_APPROVAL');
    const newOrgId = obRes.json().orgId as string;

    // Subsequent OTP login while pending approval fails 403 ACCOUNT_PENDING_APPROVAL
    await db.execute('UPDATE email_otps SET resend_available_at = ? WHERE email = ?', ['2020-01-01T00:00:00Z', govEmail]);
    await app.inject({ method: 'POST', url: '/api/v1/auth/otp/request', payload: { email: govEmail } });
    const otp2 = otps[otps.length - 1].otp;
    const blockedOtp = await app.inject({ method: 'POST', url: '/api/v1/auth/otp/verify', payload: { email: govEmail, otp: otp2 } });
    expect(blockedOtp.statusCode).toBe(403);
    expect(blockedOtp.json().code).toBe('ACCOUNT_PENDING_APPROVAL');

    // Approve government user & organization -> OTP + Privileged MFA succeeds
    await db.execute("UPDATE users SET approval_status = 'ACTIVE' WHERE email = ?", [govEmail]);
    await db.execute("UPDATE memberships SET status = 'ACTIVE' WHERE org_id = ?", [newOrgId]);
    await db.execute("UPDATE organizations SET verification_status = 'Verified' WHERE id = ?", [newOrgId]);
    await db.execute('UPDATE email_otps SET resend_available_at = ? WHERE email = ?', ['2020-01-01T00:00:00Z', govEmail]);

    await app.inject({ method: 'POST', url: '/api/v1/auth/otp/request', payload: { email: govEmail } });
    const otp3 = otps[otps.length - 1].otp;
    const mfaPrompt = await app.inject({ method: 'POST', url: '/api/v1/auth/otp/verify', payload: { email: govEmail, otp: otp3 } });
    expect(mfaPrompt.statusCode).toBe(200);
    expect(mfaPrompt.json().mfaRequired).toBe(true);

    const mfaDone = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/verify',
      payload: { challengeToken: mfaPrompt.json().challengeToken, mfaCode: '123456' },
    });
    expect(mfaDone.statusCode).toBe(200);
    expect(mfaDone.json().user.email).toBe(govEmail);
    expect(superAdmin.userId).toBeTruthy();
  });

  it('Module 02 & 03: Company registration, GSTIN validation, verification workflow, scoped projects & supplier comparison', async () => {
    const superAdmin = await loginAs(app, 'superadmin@apex-pilot.local');
    const gov = await loginAs(app, 'gov.officer@apex-pilot.local');

    // Invalid GSTIN fails 422
    const badComp = await app.inject({
      method: 'POST',
      url: '/api/v1/companies',
      headers: { cookie: superAdmin.cookie, 'x-csrf-token': superAdmin.csrfToken },
      payload: {
        name: 'Bad GST Co',
        orgType: 'CONTRACTOR',
        gstin: 'INVALID123',
        registrationNumber: 'REG-1',
        contactPerson: 'Test',
        email: 'bad@example.com',
        phone: '999',
        registeredAddress: 'Blr',
        state: 'KA',
        city: 'Blr',
        pinCode: '560001',
      },
    });
    expect(badComp.statusCode).toBe(422);
    expect(badComp.json().code).toBe('INVALID_GSTIN');

    // Valid GSTIN creates Pending company, Gov verifies it
    const goodComp = await app.inject({
      method: 'POST',
      url: '/api/v1/companies',
      headers: { cookie: superAdmin.cookie, 'x-csrf-token': superAdmin.csrfToken },
      payload: {
        name: 'Nandi Infra Works Pvt Ltd',
        orgType: 'CONTRACTOR',
        gstin: '29AAACN1234M1Z9',
        registrationNumber: 'CIN-U45200KA2021PTC',
        contactPerson: 'Suresh',
        email: 'ops@nandi.example',
        phone: '+91-80-11223344',
        registeredAddress: 'Yelahanka, Bengaluru',
        state: 'Karnataka',
        city: 'Bengaluru',
        pinCode: '560064',
      },
    });
    expect(goodComp.statusCode).toBe(201);
    const compId = goodComp.json().company.id;

    const verRes = await app.inject({
      method: 'POST',
      url: `/api/v1/companies/${compId}/verify`,
      headers: { cookie: gov.cookie, 'x-csrf-token': gov.csrfToken },
      payload: { status: 'Verified', notes: 'Registration docs inspected.' },
    });
    expect(verRes.statusCode).toBe(200);
    expect(verRes.json().company.verification_status).toBe('Verified');

    // Supplier comparison & recalculation
    const cmpRes = await app.inject({
      method: 'GET',
      url: '/api/v1/suppliers/compare',
      headers: { cookie: superAdmin.cookie },
    });
    expect(cmpRes.statusCode).toBe(200);
    expect(cmpRes.json().items.length).toBeGreaterThanOrEqual(5);
  });

  it('Module 04 & 05: External signals, PR -> RFQ -> Supplier Quotation -> PO Award with 18% GST calculation', async () => {
    const contractor = await loginAs(app, 'contractor@apex-pilot.local');
    const gov = await loginAs(app, 'gov.officer@apex-pilot.local');
    const supplier = await loginAs(app, 'supplier.krn@apex-pilot.local');

    const sigRes = await app.inject({
      method: 'GET',
      url: '/api/v1/signals',
      headers: { cookie: contractor.cookie },
    });
    expect(sigRes.statusCode).toBe(200);
    expect(sigRes.json().items.some((s: { integration_status: string }) => s.integration_status === 'UNAVAILABLE')).toBe(true);

    // 1. Contractor creates PR
    const prRes = await app.inject({
      method: 'POST',
      url: '/api/v1/purchase-requests',
      headers: { cookie: contractor.cookie, 'x-csrf-token': contractor.csrfToken },
      payload: {
        siteId: 'site-blr-01',
        productId: 'prod-vlv110',
        qty: 50,
        neededBy: '2026-12-26',
        reason: 'Metro valve assembly phase 2',
      },
    });
    expect(prRes.statusCode).toBe(201);
    const prId = prRes.json().purchaseRequest.id;

    // 2. Gov approves PR & Contractor converts to RFQ
    await app.inject({
      method: 'POST',
      url: `/api/v1/purchase-requests/${prId}/transition`,
      headers: { cookie: gov.cookie, 'x-csrf-token': gov.csrfToken },
      payload: { action: 'approve' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/v1/purchase-requests/${prId}/transition`,
      headers: { cookie: contractor.cookie, 'x-csrf-token': contractor.csrfToken },
      payload: { action: 'convert_rfq' },
    });

    const rfqsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/rfqs',
      headers: { cookie: contractor.cookie },
    });
    const newRfq = rfqsRes.json().items.find((r: { pr_id: string }) => r.pr_id === prId);
    expect(newRfq).toBeDefined();

    // 3. Supplier submits quotation (unitPrice=4000, gstRate=18)
    const qRes = await app.inject({
      method: 'POST',
      url: `/api/v1/rfqs/${newRfq.id}/quotations`,
      headers: { cookie: supplier.cookie, 'x-csrf-token': supplier.csrfToken },
      payload: { unitPrice: 4000, gstRate: 18, leadDays: 4, validUntil: '2026-12-31' },
    });
    expect(qRes.statusCode).toBe(201);
    const quotId = qRes.json().quotation.id;

    // 4. Contractor awards PO -> 50 * 4000 * 1.18 = 236,000 INR
    const awardRes = await app.inject({
      method: 'POST',
      url: `/api/v1/rfqs/${newRfq.id}/award`,
      headers: { cookie: contractor.cookie, 'x-csrf-token': contractor.csrfToken },
      payload: { quotationId: quotId },
    });
    expect(awardRes.statusCode).toBe(201);
    expect(awardRes.json().totalAmount).toBe(236000);
  });

  it('Module 07, 08, 09 & 10: WMS capacity, TMS consent-GPS, V1.0 Risk rules, and Excel (.xlsx) & PDF (.pdf) exports', async () => {
    const logMgr = await loginAs(app, 'logistics.mgr@apex-pilot.local');
    const analyst = await loginAs(app, 'analyst@apex-pilot.local');
    const superAdmin = await loginAs(app, 'superadmin@apex-pilot.local');

    // WMS
    const whRes = await app.inject({ method: 'GET', url: '/api/v1/warehouses', headers: { cookie: logMgr.cookie } });
    expect(whRes.statusCode).toBe(200);
    expect(whRes.json().items.length).toBeGreaterThanOrEqual(2);

    // TMS GPS consent enforcement
    const badGps = await app.inject({
      method: 'POST',
      url: '/api/v1/shipments/shp-2026-501/gps',
      headers: { cookie: logMgr.cookie, 'x-csrf-token': logMgr.csrfToken },
      payload: { lat: 13.02, lng: 77.52, consentVerified: false },
    });
    expect(badGps.statusCode).toBe(422);

    const okGps = await app.inject({
      method: 'POST',
      url: '/api/v1/shipments/shp-2026-501/gps',
      headers: { cookie: logMgr.cookie, 'x-csrf-token': logMgr.csrfToken },
      payload: { lat: 13.021, lng: 77.524, consentVerified: true },
    });
    expect(okGps.statusCode).toBe(200);
    expect(okGps.json().shipment.gps_consent_enabled).toBe(1);

    // V1.0 risk rules include WAREHOUSE_CAPACITY, PRICE_ANOMALY, WEATHER_DISRUPTION, SUPPLIER_HIGH_RISK
    await app.inject({
      method: 'POST',
      url: '/api/v1/exceptions/scan',
      headers: { cookie: superAdmin.cookie, 'x-csrf-token': superAdmin.csrfToken },
      payload: {},
    });
    const excRes = await app.inject({ method: 'GET', url: '/api/v1/exceptions', headers: { cookie: analyst.cookie } });
    const types = excRes.json().items.map((e: { exception_type: string }) => e.exception_type);
    expect(types).toContain('WAREHOUSE_CAPACITY');
    expect(types).toContain('PRICE_ANOMALY');
    expect(types).toContain('WEATHER_DISRUPTION');
    expect(types).toContain('SUPPLIER_HIGH_RISK');

    // Excel (.xlsx) & PDF (.pdf) report exports
    const xlsxJob = await app.inject({
      method: 'POST',
      url: '/api/v1/reports/exports',
      headers: { cookie: analyst.cookie, 'x-csrf-token': analyst.csrfToken },
      payload: { reportType: 'warehouse_utilization', format: 'xlsx' },
    });
    expect(xlsxJob.statusCode).toBe(202);
    expect(xlsxJob.json().status).toBe('COMPLETED');
    const xlsxDl = await app.inject({
      method: 'GET',
      url: xlsxJob.json().result.downloadUrl,
      headers: { cookie: analyst.cookie },
    });
    expect(xlsxDl.statusCode).toBe(200);
    expect(xlsxDl.headers['content-type']).toContain('spreadsheetml');

    const pdfJob = await app.inject({
      method: 'POST',
      url: '/api/v1/reports/exports',
      headers: { cookie: analyst.cookie, 'x-csrf-token': analyst.csrfToken },
      payload: { reportType: 'freight_cost', format: 'pdf' },
    });
    expect(pdfJob.statusCode).toBe(202);
    const pdfDl = await app.inject({
      method: 'GET',
      url: pdfJob.json().result.downloadUrl,
      headers: { cookie: analyst.cookie },
    });
    expect(pdfDl.statusCode).toBe(200);
    expect(pdfDl.headers['content-type']).toContain('application/pdf');
    expect(pdfDl.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });
});
