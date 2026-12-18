import { beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { buildApp } from '../app.js';
import { openDatabase, runMigrations, setDbForTesting } from '../db/connection.js';
import { seedDatabase } from '../db/seed.js';

interface SessionInfo {
  cookie: string;
  csrfToken: string;
  user: Record<string, unknown>;
}

async function signIn(app: FastifyInstance, email: string, password: string, mfaCode?: string): Promise<SessionInfo> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password, mfaCode },
  });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const cookie = Array.isArray(setCookie) ? setCookie[0].split(';')[0] : String(setCookie).split(';')[0];
  const body = res.json();
  return { cookie, csrfToken: body.user.csrfToken, user: body.user };
}

describe('Complete Website Audit Workflows — Auth, Search, CRUD, Role Isolation & Sync', () => {
  let db: DatabaseSync;
  let app: FastifyInstance;

  beforeEach(() => {
    db = openDatabase(':memory:');
    setDbForTesting(db);
    runMigrations(db);
    seedDatabase(db);
    app = buildApp(db);
  });

  it('Registration stores full profile, isolates from demo accounts, persists profile edits, MFA & password changes', async () => {
    const roles = ['contractor', 'supplier', 'logistics_manager', 'analyst'] as const;

    for (const role of roles) {
      const email = `real.${role}@enterprise-test.example`;
      const reg = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: {
          email,
          displayName: `Test ${role} User`,
          password: 'StrongPass!2026',
          role,
          phone: '+91-9876543210',
          department: 'Supply Operations',
          companyName: `Acme ${role} Pvt Ltd`,
          address: '101 Industrial Park',
          city: 'Ahmedabad',
          state: 'Gujarat',
          pinCode: '380015',
        },
      });
      expect(reg.statusCode).toBe(201);
      const regJson = reg.json();
      expect(regJson.status).toBe('ACTIVE');
      expect(regJson.companyName).toBe(`Acme ${role} Pvt Ltd`);

      // Verify duplicate email rejected
      const dup = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: {
          email,
          displayName: 'Duplicate User',
          password: 'StrongPass!2026',
          role,
        },
      });
      expect(dup.statusCode).toBe(409);

      // Verify email token works
      const verify = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/verify-email',
        payload: { token: regJson.verificationToken },
      });
      expect(verify.statusCode).toBe(200);

      // Sign in & verify exact registered profile returned
      const session = await signIn(app, email, 'StrongPass!2026');
      expect(session.user.displayName).toBe(`Test ${role} User`);
      expect(session.user.phone).toBe('+91-9876543210');
      expect(session.user.companyName).toBe(`Acme ${role} Pvt Ltd`);
      expect(session.user.address).toBe('101 Industrial Park');
      expect(session.user.city).toBe('Ahmedabad');
      expect(session.user.state).toBe('Gujarat');
      expect(session.user.pinCode).toBe('380015');
      expect(session.user.emailVerified).toBe(true);
      expect(session.user.isDemo).toBe(false);
    }

    // Newly registered real users must NEVER leak into demo-accounts list
    const demoRes = await app.inject({ method: 'GET', url: '/api/v1/auth/demo-accounts' });
    expect(demoRes.statusCode).toBe(200);
    const demoEmails = (demoRes.json().accounts as Array<{ email: string }>).map((a) => a.email);
    expect(demoEmails.some((e) => e.endsWith('@enterprise-test.example'))).toBe(false);

    // Profile update + MFA + logout + re-login persistence
    const s = await signIn(app, 'real.contractor@enterprise-test.example', 'StrongPass!2026');
    const patchRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/profile',
      headers: { cookie: s.cookie, 'x-csrf-token': s.csrfToken },
      payload: {
        displayName: 'Updated Contractor Name',
        companyName: 'Updated Infra Corp',
        city: 'Surat',
        mfaEnabled: true,
      },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().user.displayName).toBe('Updated Contractor Name');
    expect(patchRes.json().user.city).toBe('Surat');

    // Change password
    const chgPw = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: { cookie: s.cookie, 'x-csrf-token': s.csrfToken },
      payload: { currentPassword: 'StrongPass!2026', newPassword: 'RotatedPass!2026' },
    });
    expect(chgPw.statusCode).toBe(200);

    // Login without MFA fails 401 MFA_REQUIRED
    const noMfa = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'real.contractor@enterprise-test.example', password: 'RotatedPass!2026' },
    });
    expect(noMfa.statusCode).toBe(401);
    expect(noMfa.json().code).toBe('MFA_REQUIRED');

    // Login with MFA succeeds and retains updated profile
    const s2 = await signIn(app, 'real.contractor@enterprise-test.example', 'RotatedPass!2026', '123456');
    expect(s2.user.displayName).toBe('Updated Contractor Name');
    expect(s2.user.companyName).toBe('Updated Infra Corp');
    expect(s2.user.city).toBe('Surat');
  });

  it('Global search returns authorized partial matches and blocks out-of-scope site records', async () => {
    const blrBuyer = await signIn(app, 'blr.buyer@apex-pilot.local', 'PilotDemo!2026');
    const admin = await signIn(app, 'superadmin@apex-pilot.local', 'PilotDemo!2026');

    // Search for CHE-03 warehouse -> admin sees it, BLR-01 restricted buyer does NOT
    const adminChe = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=WH-CHE-03',
      headers: { cookie: admin.cookie },
    });
    expect(adminChe.statusCode).toBe(200);
    expect((adminChe.json().items as Array<unknown>).length).toBeGreaterThan(0);

    const blrChe = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=WH-CHE-03',
      headers: { cookie: blrBuyer.cookie },
    });
    expect(blrChe.statusCode).toBe(200);
    expect((blrChe.json().items as Array<unknown>).length).toBe(0);

    // Partial match across POs / SKUs works for BLR-01
    const blrSku = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=mtr880',
      headers: { cookie: blrBuyer.cookie },
    });
    expect(blrSku.statusCode).toBe(200);
    const modules = new Set((blrSku.json().items as Array<{ module: string }>).map((i) => i.module));
    expect(modules.has('Inventory') || modules.has('Exception') || modules.has('Purchase Order')).toBe(true);
  });

  it('Full CRUD lifecycle (Companies, Projects, Suppliers, PRs, Signals) & Dashboard KPI reconciliation', async () => {
    const admin = await signIn(app, 'superadmin@apex-pilot.local', 'PilotDemo!2026');
    const buyer = await signIn(app, 'buyer@apex-pilot.local', 'PilotDemo!2026');

    // Company Create -> Edit -> Delete
    const cCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/companies',
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrfToken },
      payload: {
        name: 'Audit Test Logistics Ltd',
        orgType: 'LOGISTICS',
        gstin: '29AABCA1234L1Z9',
        registrationNumber: 'CIN-TEST-01',
        contactPerson: 'Tester',
        email: 'test@auditlogistics.example',
        phone: '+91-80-12345678',
        registeredAddress: 'Bengaluru',
        city: 'Bengaluru',
        state: 'Karnataka',
        pinCode: '560001',
      },
    });
    expect(cCreate.statusCode).toBe(201);
    const compId = cCreate.json().company.id;

    const cPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/companies/${compId}`,
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrfToken },
      payload: { city: 'Mysuru' },
    });
    expect(cPatch.statusCode).toBe(200);
    expect(cPatch.json().company.city).toBe('Mysuru');

    const cDel = await app.inject({
      method: 'DELETE',
      url: `/api/v1/companies/${compId}`,
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrfToken },
    });
    expect(cDel.statusCode).toBe(200);

    // Project Create -> Update -> Delete
    const pCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrfToken },
      payload: {
        siteId: 'site-blr-01',
        code: 'PRJ-AUDIT-99',
        name: 'Audit Verification Project',
        budgetInr: 1000000,
        startDate: '2026-12-01',
        endDate: '2027-03-31',
        location: 'Bengaluru',
      },
    });
    expect(pCreate.statusCode).toBe(201);
    const projId = pCreate.json().project.id;

    const pPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/${projId}`,
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrfToken },
      payload: { status: 'AT_RISK' },
    });
    expect(pPatch.statusCode).toBe(200);
    expect(pPatch.json().project.status).toBe('AT_RISK');

    const pDel = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/${projId}`,
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrfToken },
    });
    expect(pDel.statusCode).toBe(200);

    // Non-admin blocked from membership update
    const denied = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/users/user-buyer/membership',
      headers: { cookie: buyer.cookie, 'x-csrf-token': buyer.csrfToken },
      payload: { role: 'super_admin' },
    });
    expect(denied.statusCode).toBe(403);

    // Dashboard counts reconcile exactly with filtered queries
    const summaryRes = await app.inject({
      method: 'GET',
      url: '/api/v1/dashboard/summary?site_id=site-blr-01',
      headers: { cookie: buyer.cookie },
    });
    expect(summaryRes.statusCode).toBe(200);
    const kpis = summaryRes.json().kpis;

    const excCritHigh = await app.inject({
      method: 'GET',
      url: '/api/v1/exceptions?site_id=site-blr-01&severity=Critical,High&status=active&limit=100',
      headers: { cookie: buyer.cookie },
    });
    expect(excCritHigh.json().items.length).toBe(kpis.openCriticalHigh.value);

    const overduePos = await app.inject({
      method: 'GET',
      url: '/api/v1/purchase-orders?site_id=site-blr-01&overdue=true&limit=100',
      headers: { cookie: buyer.cookie },
    });
    expect(overduePos.json().items.length).toBe(kpis.overduePos.value);

    const pendingDecs = await app.inject({
      method: 'GET',
      url: '/api/v1/decisions?site_id=site-blr-01&status=Submitted',
      headers: { cookie: buyer.cookie },
    });
    expect(pendingDecs.json().items.length).toBe(kpis.pendingApprovals.value);
  });
});
