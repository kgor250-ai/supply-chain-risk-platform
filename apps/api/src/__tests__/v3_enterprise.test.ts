import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { createSqliteClient, type DbClient } from '../db/client.js';
import { runMigrations, setDbForTesting } from '../db/connection.js';
import { seedDatabase } from '../db/seed.js';
import { setEmailTransportForTesting } from '../services/email.js';

interface CapturedOtp {
  to: string;
  otp: string;
}

function cookieFromSetHeader(setCookie: string | string[] | undefined): string {
  if (!setCookie) return '';
  const first = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
  return first.split(';')[0];
}

describe('V3.0 Enterprise Multi-Tenant, Passwordless Email OTP & Onboarding Suite', () => {
  let db: DbClient;
  let app: FastifyInstance;
  let sentOtps: CapturedOtp[];

  beforeEach(async () => {
    db = createSqliteClient(':memory:');
    setDbForTesting(db);
    await runMigrations(db);
    await seedDatabase(db);
    app = await buildApp(db);

    sentOtps = [];
    setEmailTransportForTesting(async ({ to, otpForTestOnly }) => {
      sentOtps.push({ to, otp: otpForTestOnly });
      return { delivered: true, status: 'DELIVERED', providerMessageId: `test-msg-${sentOtps.length}` };
    });
  });

  afterEach(async () => {
    setEmailTransportForTesting(null);
    await db.close();
  });

  async function signInWithEmailOtp(email: string, ip = '10.10.0.1') {
    const reqRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/request',
      remoteAddress: ip,
      payload: { email },
    });
    expect(reqRes.statusCode).toBe(200);
    // OTP must NEVER be exposed in the API response
    expect(JSON.stringify(reqRes.json())).not.toMatch(/\b\d{6}\b/);

    const captured = [...sentOtps].reverse().find((x) => x.to === email.toLowerCase());
    expect(captured).toBeTruthy();

    const verRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/verify',
      remoteAddress: ip,
      payload: { email, otp: captured!.otp },
    });
    return { reqRes, verRes, otp: captured!.otp };
  }

  it('OTP security: never exposes OTP, rejects delivery failure, enforces cooldown, single-use & max 5 attempts', async () => {
    // 1. Honest email delivery failure returns 502 and records FAILED in login_attempts
    setEmailTransportForTesting(async () => ({
      delivered: false,
      status: 'DELIVERY_FAILED',
      error: 'Resend SMTP rejected sender',
    }));
    const failRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/request',
      payload: { email: 'delivery.fail@tenant-a.example' },
    });
    expect(failRes.statusCode).toBe(502);
    expect(failRes.json().code).toBe('EMAIL_DELIVERY_FAILED');
    const failedAttempt = await db.queryOne<{ email_delivery_status: string; outcome: string }>(
      "SELECT email_delivery_status, outcome FROM login_attempts WHERE email = 'delivery.fail@tenant-a.example' ORDER BY created_at DESC LIMIT 1"
    );
    expect(failedAttempt?.email_delivery_status).toBe('DELIVERY_FAILED');

    // Restore working email transport
    setEmailTransportForTesting(async ({ to, otpForTestOnly }) => {
      sentOtps.push({ to, otp: otpForTestOnly });
      return { delivered: true, status: 'DELIVERED', providerMessageId: `ok-${sentOtps.length}` };
    });

    const email = 'otp.security@tenant-a.example';
    const r1 = await app.inject({ method: 'POST', url: '/api/v1/auth/otp/request', payload: { email } });
    expect(r1.statusCode).toBe(200);
    const otp1 = sentOtps[sentOtps.length - 1].otp;

    // 2. Immediate resend hits 60s cooldown
    const cooldownRes = await app.inject({ method: 'POST', url: '/api/v1/auth/otp/request', payload: { email } });
    expect(cooldownRes.statusCode).toBe(429);
    expect(cooldownRes.json().code).toBe('RESEND_COOLDOWN');

    // 3. 5 wrong OTP attempts lock out that OTP
    for (let i = 0; i < 5; i++) {
      const bad = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/otp/verify',
        payload: { email, otp: '000000' },
      });
      expect([401, 429]).toContain(bad.statusCode);
    }
    const locked = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/verify',
      payload: { email, otp: otp1 },
    });
    expect(locked.statusCode).toBe(429);
    expect(locked.json().code).toBe('OTP_ATTEMPTS_EXCEEDED');

    // 4. Bypass cooldown cleanly in DB for fresh OTP test & verify single-use replay protection
    await db.execute('UPDATE email_otps SET resend_available_at = ? WHERE email = ?', ['2020-01-01T00:00:00Z', email]);
    const r2 = await app.inject({ method: 'POST', url: '/api/v1/auth/otp/request', payload: { email } });
    expect(r2.statusCode).toBe(200);
    const otp2 = sentOtps[sentOtps.length - 1].otp;

    const okRes = await app.inject({ method: 'POST', url: '/api/v1/auth/otp/verify', payload: { email, otp: otp2 } });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().onboardingRequired).toBe(true);
    // Single-use replay rejected
    const replayRes = await app.inject({ method: 'POST', url: '/api/v1/auth/otp/verify', payload: { email, otp: otp2 } });
    expect(replayRes.statusCode).toBe(401);
  });

  it('7-Step Enterprise Onboarding: New user is NOT assigned to org-apex-pilot, supports Clean vs Sample Pack, strict isolation & sample removal', async () => {
    // Tenant A -> Clean Workspace
    const aLogin = await signInWithEmailOtp('founder.a@alpha-mfg.example');
    expect(aLogin.verRes.statusCode).toBe(200);
    const aBody = aLogin.verRes.json();
    expect(aBody.onboardingRequired).toBe(true);
    expect(aBody.user.orgId).toBe('');
    const aCookie = cookieFromSetHeader(aLogin.verRes.headers['set-cookie']);
    const aCsrf = aBody.user.csrfToken as string;

    // Protected dashboard routes block onboarding-incomplete users with ONBOARDING_REQUIRED
    const blockedDash = await app.inject({
      method: 'GET',
      url: '/api/v1/dashboard/summary',
      headers: { cookie: aCookie },
    });
    expect(blockedDash.statusCode).toBe(403);
    expect(blockedDash.json().code).toBe('ONBOARDING_REQUIRED');

    // Save onboarding draft & verify persistence across /onboarding/state reload
    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/v1/onboarding/draft',
      headers: { cookie: aCookie, 'x-csrf-token': aCsrf },
      payload: {
        step: 3,
        draft: {
          personalInfo: { fullName: 'Aarav Mehta', phone: '+91-9811112222', jobTitle: 'COO', department: 'Ops' },
          orgAction: 'CREATE',
          companyProfile: { companyName: 'Alpha Clean Manufacturing Ltd' },
        },
      },
    });
    expect(draftRes.statusCode).toBe(200);

    const stateRes = await app.inject({ method: 'GET', url: '/api/v1/onboarding/state', headers: { cookie: aCookie } });
    expect(stateRes.statusCode).toBe(200);
    expect(stateRes.json().draft.companyProfile.companyName).toBe('Alpha Clean Manufacturing Ltd');

    // Submit Clean Workspace
    const aSubmit = await app.inject({
      method: 'POST',
      url: '/api/v1/onboarding/submit',
      headers: { cookie: aCookie, 'x-csrf-token': aCsrf },
      payload: {
        personalInfo: { fullName: 'Aarav Mehta', phone: '+91-9811112222', jobTitle: 'COO', department: 'Ops' },
        orgAction: 'CREATE',
        companyProfile: {
          companyName: 'Alpha Clean Manufacturing Ltd',
          orgType: 'MANUFACTURER',
          gstin: '29AABCA1234F1Z5',
          registrationNumber: 'CIN-ALPHA-01',
          city: 'Bengaluru',
          state: 'Karnataka',
          pinCode: '560001',
        },
        industry: 'Manufacturing',
        interests: ['Supplier Management', 'Inventory Management'],
        workspaceMode: 'CLEAN',
      },
    });
    expect(aSubmit.statusCode).toBe(200);
    expect(aSubmit.json().status).toBe('ACTIVE');
    const aOrgId = aSubmit.json().orgId as string;
    expect(aOrgId).not.toBe('org-apex-pilot');
    const aSessionCookie = cookieFromSetHeader(aSubmit.headers['set-cookie']);
    const aSessionCsrf = aSubmit.json().user.csrfToken as string;

    // Clean workspace shows true ZERO state (never leaks org-apex-pilot records)
    const aDash = await app.inject({ method: 'GET', url: '/api/v1/dashboard/summary', headers: { cookie: aSessionCookie } });
    expect(aDash.statusCode).toBe(200);
    expect(aDash.json().modules.totalSuppliers).toBe(0);
    expect(aDash.json().modules.totalPurchaseOrders).toBe(0);
    expect(aDash.json().kpis.openCriticalHigh.value).toBe(0);
    expect(aDash.json().workspace.orgName).toBe('Alpha Clean Manufacturing Ltd');

    // Create 1 real supplier in Org A -> dashboard count reconciles to 1!
    const aSup = await app.inject({
      method: 'POST',
      url: '/api/v1/suppliers',
      headers: { cookie: aSessionCookie, 'x-csrf-token': aSessionCsrf },
      payload: { supplierCode: 'ALP-SUP-1', name: 'Alpha Exclusive Supplier', qualificationStatus: 'QUALIFIED' },
    });
    expect(aSup.statusCode).toBe(201);
    const aDashAfter = await app.inject({ method: 'GET', url: '/api/v1/dashboard/summary', headers: { cookie: aSessionCookie } });
    expect(aDashAfter.json().modules.totalSuppliers).toBe(1);

    // Tenant B -> Industry Starter Sample Pack (Pharmaceuticals)
    const bLogin = await signInWithEmailOtp('founder.b@beta-pharma.example', '10.10.0.2');
    const bCookie = cookieFromSetHeader(bLogin.verRes.headers['set-cookie']);
    const bCsrf = bLogin.verRes.json().user.csrfToken as string;
    const bSubmit = await app.inject({
      method: 'POST',
      url: '/api/v1/onboarding/submit',
      headers: { cookie: bCookie, 'x-csrf-token': bCsrf },
      payload: {
        personalInfo: { fullName: 'Dr. Ritu Sharma', jobTitle: 'Supply Director' },
        orgAction: 'CREATE',
        companyProfile: { companyName: 'Beta Pharma Labs Pvt Ltd', orgType: 'MANUFACTURER', city: 'Hyderabad', state: 'Telangana' },
        industry: 'Pharmaceuticals',
        interests: ['Supply Chain Risk Prediction', 'Demand Forecasting'],
        workspaceMode: 'SAMPLE_PACK',
      },
    });
    expect(bSubmit.statusCode).toBe(200);
    const bCookie2 = cookieFromSetHeader(bSubmit.headers['set-cookie']);
    const bCsrf2 = bSubmit.json().user.csrfToken as string;

    const bDash = await app.inject({ method: 'GET', url: '/api/v1/dashboard/summary', headers: { cookie: bCookie2 } });
    expect(bDash.statusCode).toBe(200);
    expect(bDash.json().modules.totalSuppliers).toBe(25);
    expect(bDash.json().modules.totalPurchaseOrders).toBe(30);
    expect(bDash.json().modules.totalWarehouses).toBe(5);
    expect(bDash.json().modules.totalProjects).toBe(10);
    expect(bDash.json().workspace.hasActiveSamplePack).toBe(true);

    // Cross-tenant isolation: Org A search cannot find Org B's Pharma sample data OR Apex Pilot data!
    const aSearchB = await app.inject({ method: 'GET', url: '/api/v1/search?q=SMP-PHM', headers: { cookie: aSessionCookie } });
    expect(aSearchB.statusCode).toBe(200);
    expect(aSearchB.json().items.length).toBe(0);

    const aSearchApex = await app.inject({ method: 'GET', url: '/api/v1/search?q=PO-2026-104', headers: { cookie: aSessionCookie } });
    expect(aSearchApex.json().items.length).toBe(0);

    // Add 1 real non-sample supplier to Org B, then remove Sample Pack -> real supplier survives, 25 sample suppliers deleted!
    const bRealSup = await app.inject({
      method: 'POST',
      url: '/api/v1/suppliers',
      headers: { cookie: bCookie2, 'x-csrf-token': bCsrf2 },
      payload: { supplierCode: 'BETA-REAL-01', name: 'Real GMP Vial Partner', qualificationStatus: 'QUALIFIED' },
    });
    expect(bRealSup.statusCode).toBe(201);

    const removeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/organizations/sample-pack/remove',
      headers: { cookie: bCookie2, 'x-csrf-token': bCsrf2 },
      payload: {},
    });
    expect(removeRes.statusCode).toBe(200);

    const bDashAfter = await app.inject({ method: 'GET', url: '/api/v1/dashboard/summary', headers: { cookie: bCookie2 } });
    expect(bDashAfter.json().modules.totalSuppliers).toBe(1);
    expect(bDashAfter.json().modules.totalPurchaseOrders).toBe(0);
    expect(bDashAfter.json().workspace.hasActiveSamplePack).toBe(false);
  });

  it('Invitations, Admin Membership Approval, Auth Activity Monitoring & Logout-All revocation', async () => {
    // Admin in Apex Pilot generates an invite code for a teammate
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'admin@apex-pilot.local', password: 'PilotDemo!2026' },
    });
    const adminCookie = cookieFromSetHeader(adminLogin.headers['set-cookie']);
    const adminCsrf = adminLogin.json().user.csrfToken as string;

    const invRes = await app.inject({
      method: 'POST',
      url: '/api/v1/onboarding/invitations',
      headers: { cookie: adminCookie, 'x-csrf-token': adminCsrf },
      payload: { email: 'teammate@apex-pilot.local', role: 'buyer' },
    });
    expect(invRes.statusCode).toBe(201);
    const inviteCode = invRes.json().invitation.inviteCode as string;

    // New user verifies email via OTP and joins using inviteCode -> PENDING_APPROVAL
    const teammate = await signInWithEmailOtp('teammate@apex-pilot.local', '10.10.0.5');
    const tCookie = cookieFromSetHeader(teammate.verRes.headers['set-cookie']);
    const tCsrf = teammate.verRes.json().user.csrfToken as string;

    const joinRes = await app.inject({
      method: 'POST',
      url: '/api/v1/onboarding/submit',
      headers: { cookie: tCookie, 'x-csrf-token': tCsrf },
      payload: {
        personalInfo: { fullName: 'Nisha Teammate' },
        orgAction: 'JOIN',
        inviteCode,
      },
    });
    expect(joinRes.statusCode).toBe(200);
    expect(joinRes.json().status).toBe('PENDING_APPROVAL');
    const joinedCookie = cookieFromSetHeader(joinRes.headers['set-cookie']);
    const joinedCsrf = (joinRes.json().csrfToken as string) || tCsrf;

    // Pending member cannot open protected dashboard before Admin approval
    const pendingDash = await app.inject({
      method: 'GET',
      url: '/api/v1/dashboard/summary',
      headers: { cookie: joinedCookie },
    });
    expect(pendingDash.statusCode).toBe(403);
    expect(pendingDash.json().code).toBe('ACCOUNT_PENDING_APPROVAL');

    // Admin inspects membership + auth activity monitor (no OTP leaks) & approves membership
    const overviewRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/overview',
      headers: { cookie: adminCookie },
    });
    const pendingMem = (overviewRes.json().memberships as Array<Record<string, unknown>>).find(
      (m) => m.email === 'teammate@apex-pilot.local'
    );
    expect(pendingMem?.status).toBe('PENDING_APPROVAL');

    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/memberships/${pendingMem!.membership_id}/decision`,
      headers: { cookie: adminCookie, 'x-csrf-token': adminCsrf },
      payload: { decision: 'APPROVE' },
    });
    expect(approveRes.statusCode).toBe(200);

    // Approved member now accesses dashboard + logout-all revokes session
    const activeDash = await app.inject({
      method: 'GET',
      url: '/api/v1/dashboard/summary',
      headers: { cookie: joinedCookie },
    });
    expect(activeDash.statusCode).toBe(200);

    const authAct = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/auth-activity',
      headers: { cookie: adminCookie },
    });
    expect(authAct.statusCode).toBe(200);
    expect(JSON.stringify(authAct.json())).not.toContain(teammate.otp);

    const logoutAllRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout-all',
      headers: { cookie: joinedCookie, 'x-csrf-token': joinedCsrf },
      payload: {},
    });
    expect(logoutAllRes.statusCode).toBe(200);
    const revokedMe = await app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie: joinedCookie } });
    expect(revokedMe.statusCode).toBe(401);
  });

  it('Register + Sign In with Email + Password requires 6-digit Email OTP verification before session issuance', async () => {
    const email = 'twofactor.user@tenant-twofa.example';

    // 1. Register sends OTP to inbox; password alone cannot log in without OTP
    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        displayName: 'Kishan Enterprise User',
        email,
        phone: '+91-9876500011',
        companyName: 'Kishan Supply Chain Ltd',
        password: 'MyStrongPassword!2026',
      },
    });
    expect(regRes.statusCode).toBe(201);
    expect(regRes.json().otpRequired).toBe(true);
    const regOtp = sentOtps[sentOtps.length - 1].otp;

    // Verify registration OTP -> marks email_verified = 1
    const regVerRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register/verify-otp',
      payload: { email, otp: regOtp },
    });
    expect(regVerRes.statusCode).toBe(200);
    expect(regVerRes.json().onboardingRequired).toBe(true);

    // Clear cooldown for immediate test of Sign In -> Email + Password -> Email OTP
    await db.execute('UPDATE email_otps SET resend_available_at = ? WHERE email = ?', ['2020-01-01T00:00:00Z', email]);

    // 2. Sign In with Email + Password returns otpRequired + challengeToken (does NOT grant session cookie yet)
    const loginStep1 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: 'MyStrongPassword!2026' },
    });
    expect(loginStep1.statusCode).toBe(200);
    expect(loginStep1.json().otpRequired).toBe(true);
    expect(loginStep1.json().challengeToken).toBeTruthy();
    expect(loginStep1.headers['set-cookie']).toBeUndefined();

    const loginOtp = sentOtps[sentOtps.length - 1].otp;
    const loginStep2 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login/verify-otp',
      payload: { email, challengeToken: loginStep1.json().challengeToken, otp: loginOtp },
    });
    expect(loginStep2.statusCode).toBe(200);
    expect(loginStep2.headers['set-cookie']).toBeTruthy();
    expect(loginStep2.json().user.displayName).toBe('Kishan Enterprise User');
    expect(loginStep2.json().user.email).toBe(email);
  });
});
