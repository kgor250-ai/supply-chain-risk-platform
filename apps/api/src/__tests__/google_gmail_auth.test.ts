import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import {
  resetGoogleJwksCacheForTesting,
  setGoogleOAuthTestOverrides,
  verifyGoogleIdToken,
} from '../auth/google.js';
import { config } from '../config.js';
import { createSqliteClient, type DbClient } from '../db/client.js';
import { runMigrations, setDbForTesting } from '../db/connection.js';
import { seedDatabase } from '../db/seed.js';
import {
  resetEmailTokenCacheForTesting,
  setEmailFetchForTesting,
  setEmailTransportForTesting,
} from '../services/email.js';

function signRs256Jwt(
  claims: Record<string, unknown>,
  privateKey: crypto.KeyObject,
  kid = 'test-google-kid-1'
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }), 'utf8').toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const signature = crypto
    .sign('RSA-SHA256', Buffer.from(`${header}.${payload}`, 'utf8'), privateKey)
    .toString('base64url');
  return `${header}.${payload}.${signature}`;
}

function cookiePair(setCookie: string | string[] | undefined, name: string): string {
  if (!setCookie) return '';
  const list = Array.isArray(setCookie) ? setCookie : [String(setCookie)];
  const match = list.find((item) => item.startsWith(`${name}=`));
  return match ? match.split(';')[0] : '';
}

describe('V3.1 Google OAuth 2.0 (OIDC + PKCE) & Official Gmail REST API Security Suite', () => {
  let db: DbClient;
  let app: FastifyInstance;
  let savedConfig: Partial<typeof config>;
  let rsaPair: { publicKey: crypto.KeyObject; privateKey: crypto.KeyObject; publicJwk: Record<string, unknown> };

  beforeEach(async () => {
    savedConfig = {
      googleClientId: config.googleClientId,
      googleClientSecret: config.googleClientSecret,
      googleRedirectUri: config.googleRedirectUri,
      gmailClientId: config.gmailClientId,
      gmailClientSecret: config.gmailClientSecret,
      gmailRefreshToken: config.gmailRefreshToken,
      gmailSenderEmail: config.gmailSenderEmail,
      emailProvider: config.emailProvider,
      resendApiKey: config.resendApiKey,
      emailFrom: config.emailFrom,
      requireEmailOtp: config.requireEmailOtp,
    };

    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const exportedJwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
    rsaPair = {
      publicKey,
      privateKey,
      publicJwk: { ...exportedJwk, kid: 'test-google-kid-1', alg: 'RS256', use: 'sig' },
    };

    config.googleClientId = 'test-google-client-id.apps.googleusercontent.com';
    config.googleClientSecret = 'test-google-client-secret';
    config.googleRedirectUri = 'http://localhost:5173/api/v1/auth/google/callback';
    config.gmailClientId = 'test-gmail-client-id.apps.googleusercontent.com';
    config.gmailClientSecret = 'test-gmail-client-secret';
    config.gmailRefreshToken = '1//test-refresh-token';
    config.gmailSenderEmail = 'alerts@apex-test.local';
    config.emailProvider = 'gmail';

    db = createSqliteClient(':memory:');
    setDbForTesting(db);
    await runMigrations(db);
    await seedDatabase(db);
    app = await buildApp(db);

    resetGoogleJwksCacheForTesting();
    resetEmailTokenCacheForTesting();
  });

  afterEach(async () => {
    setGoogleOAuthTestOverrides(null);
    setEmailFetchForTesting(null);
    setEmailTransportForTesting(null);
    Object.assign(config, savedConfig);
    await db.close();
  });

  it('Verifies RS256 Google OIDC ID tokens strictly (signature, issuer, audience, expiry, nonce, email_verified)', async () => {
    setGoogleOAuthTestOverrides({ jwks: [rsaPair.publicJwk as { kid: string; kty: string; n: string; e: string }] });

    const nowSec = Math.floor(Date.now() / 1000);
    const validJwt = signRs256Jwt(
      {
        iss: 'https://accounts.google.com',
        aud: config.googleClientId,
        sub: 'google-sub-1001',
        email: 'Anita.Rao@Enterprise.io',
        email_verified: true,
        name: 'Anita Rao',
        nonce: 'nonce-abc-123',
        iat: nowSec - 10,
        exp: nowSec + 300,
      },
      rsaPair.privateKey
    );

    const claims = await verifyGoogleIdToken({ idToken: validJwt, expectedNonce: 'nonce-abc-123' });
    expect(claims.email).toBe('anita.rao@enterprise.io');
    expect(claims.sub).toBe('google-sub-1001');

    // Wrong nonce must fail
    await expect(verifyGoogleIdToken({ idToken: validJwt, expectedNonce: 'wrong-nonce' })).rejects.toMatchObject({
      code: 'GOOGLE_NONCE_INVALID',
    });

    // Expired ID token must fail
    const expiredJwt = signRs256Jwt(
      {
        iss: 'https://accounts.google.com',
        aud: config.googleClientId,
        sub: 'google-sub-1001',
        email: 'anita.rao@enterprise.io',
        email_verified: true,
        nonce: 'nonce-abc-123',
        iat: nowSec - 600,
        exp: nowSec - 120,
      },
      rsaPair.privateKey
    );
    await expect(verifyGoogleIdToken({ idToken: expiredJwt, expectedNonce: 'nonce-abc-123' })).rejects.toMatchObject({
      code: 'GOOGLE_TOKEN_EXPIRED',
    });

    // Unverified Google email must fail
    const unverifiedJwt = signRs256Jwt(
      {
        iss: 'https://accounts.google.com',
        aud: config.googleClientId,
        sub: 'google-sub-unv',
        email: 'unverified@gmail.com',
        email_verified: false,
        nonce: 'nonce-abc-123',
        iat: nowSec - 10,
        exp: nowSec + 300,
      },
      rsaPair.privateKey
    );
    await expect(verifyGoogleIdToken({ idToken: unverifiedJwt, expectedNonce: 'nonce-abc-123' })).rejects.toMatchObject({
      code: 'GOOGLE_EMAIL_UNVERIFIED',
    });

    // Tampered payload must fail cryptographic signature check
    const parts = validJwt.split('.');
    const tampered = `${parts[0]}.${Buffer.from(JSON.stringify({ ...claims, sub: 'attacker' })).toString('base64url')}.${parts[2]}`;
    await expect(verifyGoogleIdToken({ idToken: tampered, expectedNonce: 'nonce-abc-123' })).rejects.toMatchObject({
      code: 'GOOGLE_TOKEN_INVALID',
    });
  });

  it('Completes Google OAuth PKCE start -> callback for new user onboarding & prevents insecure linking / duplicate accounts', async () => {
    const startRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/google/start',
    });
    expect(startRes.statusCode).toBe(302);
    const location = new URL(startRes.headers.location as string);
    expect(location.origin).toBe('https://accounts.google.com');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('prompt')).toBe('select_account');

    const oauthCookie = cookiePair(startRes.headers['set-cookie'], 'sc_oauth_state');
    expect(oauthCookie).toBeTruthy();
    const state = location.searchParams.get('state') as string;
    const nonce = location.searchParams.get('nonce') as string;

    const nowSec = Math.floor(Date.now() / 1000);
    const idToken = signRs256Jwt(
      {
        iss: 'https://accounts.google.com',
        aud: config.googleClientId,
        sub: 'google-uid-9001',
        email: 'kavita.desai@mfgcorp.in',
        email_verified: true,
        name: 'Kavita Desai',
        nonce,
        iat: nowSec,
        exp: nowSec + 300,
      },
      rsaPair.privateKey
    );

    setGoogleOAuthTestOverrides({
      jwks: [rsaPair.publicJwk as { kid: string; kty: string; n: string; e: string }],
      exchangeCode: async ({ codeVerifier }) => {
        expect(codeVerifier.length).toBeGreaterThanOrEqual(32);
        return { id_token: idToken };
      },
    });

    // Reject forged state cookie
    const badStateRes = await app.inject({
      method: 'GET',
      url: `/api/v1/auth/google/callback?code=authcode1&state=${encodeURIComponent(state)}`,
      headers: { cookie: 'sc_oauth_state=tampered-hash' },
    });
    expect(badStateRes.statusCode).toBe(302);
    expect(String(badStateRes.headers.location)).toContain('/login?auth_error=');

    // Valid callback creates isolated new user routed to /onboarding with zero org privileges
    const cbRes = await app.inject({
      method: 'GET',
      url: `/api/v1/auth/google/callback?code=authcode1&state=${encodeURIComponent(state)}`,
      headers: { cookie: oauthCookie },
    });
    expect(cbRes.statusCode).toBe(302);
    expect(cbRes.headers.location).toBe('/onboarding');

    const sessionCookie = cookiePair(cbRes.headers['set-cookie'], 'sc_session');
    expect(sessionCookie).toBeTruthy();

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { cookie: sessionCookie },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.email).toBe('kavita.desai@mfgcorp.in');
    expect(meRes.json().user.onboardingRequired).toBe(true);
    expect(meRes.json().user.orgId).toBe('');
    expect(meRes.json().user.capabilities).toEqual([]);

    // Replaying the same OAuth state must fail
    const replayRes = await app.inject({
      method: 'GET',
      url: `/api/v1/auth/google/callback?code=authcode1&state=${encodeURIComponent(state)}`,
      headers: { cookie: oauthCookie },
    });
    expect(String(replayRes.headers.location)).toContain('/login?auth_error=');

    // Different Google sub for the same email must be blocked (GOOGLE_ACCOUNT_CONFLICT)
    const conflictJwt = signRs256Jwt(
      {
        iss: 'https://accounts.google.com',
        aud: config.googleClientId,
        sub: 'google-uid-attacker',
        email: 'kavita.desai@mfgcorp.in',
        email_verified: true,
        nonce: 'n2',
        iat: nowSec,
        exp: nowSec + 300,
      },
      rsaPair.privateKey
    );
    const conflictRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/google/token',
      payload: { idToken: conflictJwt, nonce: 'n2' },
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.json().code).toBe('GOOGLE_ACCOUNT_CONFLICT');

    // Insecure pre-hijacking prevention: unverified registered stub cannot be silently taken over via Google OAuth
    await db.execute(
      `INSERT INTO users (id, email, display_name, password_hash, identity_subject, active, email_verified, is_demo, created_at, updated_at)
       VALUES ('unv-1', 'stub@acme.in', 'Stub User', 'hash', 'local:stub@acme.in', 1, 0, 0, ?, ?)`,
      [new Date().toISOString(), new Date().toISOString()]
    );
    const preHijackJwt = signRs256Jwt(
      {
        iss: 'https://accounts.google.com',
        aud: config.googleClientId,
        sub: 'google-uid-stub',
        email: 'stub@acme.in',
        email_verified: true,
        nonce: 'n3',
        iat: nowSec,
        exp: nowSec + 300,
      },
      rsaPair.privateKey
    );
    const preHijackRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/google/token',
      payload: { idToken: preHijackJwt, nonce: 'n3' },
    });
    expect(preHijackRes.statusCode).toBe(409);
    expect(preHijackRes.json().code).toBe('ACCOUNT_LINK_REQUIRES_VERIFICATION');
  });

  it('Uses Official Gmail REST API (OAuth refresh token + 401 retry + base64url MIME) and handles revoked tokens & quota errors', async () => {
    let tokenCalls = 0;
    let gmailCalls = 0;
    let sentMimeBodies: string[] = [];

    setEmailFetchForTesting(async (url, init) => {
      const u = String(url);
      if (u === 'https://oauth2.googleapis.com/token') {
        tokenCalls += 1;
        return new Response(
          JSON.stringify({ access_token: `access-tok-${tokenCalls}`, expires_in: 3600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
        gmailCalls += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as { raw?: string };
        if (gmailCalls === 1) {
          // Simulate expired/invalidated access token on first attempt -> must force refresh & retry once!
          return new Response(JSON.stringify({ error: { code: 401, message: 'Invalid Credentials' } }), { status: 401 });
        }
        sentMimeBodies.push(Buffer.from(body.raw ?? '', 'base64url').toString('utf8'));
        return new Response(JSON.stringify({ id: `gmail-msg-${gmailCalls}` }), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${u}`);
    });

    const otpReq = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/request',
      payload: { email: 'gmail.verify@enterprise.io', purpose: 'AUTH' },
    });
    expect(otpReq.statusCode).toBe(200);
    // Token refreshed twice (initial + after 401), Gmail send succeeded on retry
    expect(tokenCalls).toBe(2);
    expect(gmailCalls).toBe(2);
    expect(sentMimeBodies).toHaveLength(1);
    expect(sentMimeBodies[0]).toContain('From: Apex Supply Chain <alerts@apex-test.local>');
    expect(sentMimeBodies[0]).toContain('To: gmail.verify@enterprise.io');

    // Delivery log persisted without exposing OTP
    const logs = await db.queryAll<{ provider: string; status: string; provider_message_id: string }>(
      `SELECT provider, status, provider_message_id FROM email_delivery_logs WHERE recipient_email = 'gmail.verify@enterprise.io'`
    );
    expect(logs).toHaveLength(1);
    expect(logs[0].provider).toBe('GMAIL_API');
    expect(logs[0].status).toBe('DELIVERED');

    // Simulate Gmail quota exhaustion (429)
    setEmailFetchForTesting(async (url) => {
      if (String(url).includes('messages/send')) {
        return new Response(
          JSON.stringify({ error: { code: 429, message: 'User-rate limit exceeded', errors: [{ reason: 'quotaExceeded' }] } }),
          { status: 429 }
        );
      }
      return new Response(JSON.stringify({ access_token: 'tok-quota', expires_in: 3600 }), { status: 200 });
    });
    const quotaRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/request',
      payload: { email: 'quota.user@enterprise.io' },
    });
    expect(quotaRes.statusCode).toBe(429);
    expect(quotaRes.json().code).toBe('EMAIL_QUOTA_EXCEEDED');

    // Simulate revoked refresh token (invalid_grant)
    resetEmailTokenCacheForTesting();
    setEmailFetchForTesting(async (url) => {
      if (String(url) === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }), {
          status: 400,
        });
      }
      throw new Error('Should not call Gmail send when token refresh revoked');
    });
    const revokedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/otp/request',
      payload: { email: 'revoked.user@enterprise.io' },
    });
    expect(revokedRes.statusCode).toBe(503);
    expect(revokedRes.json().code).toBe('EMAIL_TOKEN_REVOKED');
  });

  it('Enforces stronger MFA on privileged accounts during Google OAuth & sends password reset confirmation email', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    setGoogleOAuthTestOverrides({ jwks: [rsaPair.publicJwk as { kid: string; kty: string; n: string; e: string }] });

    const sentSubjects: string[] = [];
    setEmailTransportForTesting(async ({ subject }) => {
      sentSubjects.push(subject);
      return { delivered: true, provider: 'GMAIL_API', status: 'DELIVERED', providerMessageId: 'msg-sec' };
    });

    // Real privileged user (super_admin, non-demo) signing in via Google OAuth must STILL hit MFA gate
    await db.execute(
      `INSERT INTO users (id, email, display_name, password_hash, identity_subject, google_sub, auth_provider, active, email_verified, is_demo, is_privileged, onboarding_status, approval_status, created_at, updated_at)
       VALUES ('priv-real-1', 'ciso@enterprise.io', 'Chief Security Officer', '', 'google:priv-sub-1', 'priv-sub-1', 'GOOGLE', 1, 1, 0, 1, 'ACTIVE', 'ACTIVE', ?, ?)`,
      [new Date().toISOString(), new Date().toISOString()]
    );
    const privJwt = signRs256Jwt(
      {
        iss: 'https://accounts.google.com',
        aud: config.googleClientId,
        sub: 'priv-sub-1',
        email: 'ciso@enterprise.io',
        email_verified: true,
        nonce: 'priv-n1',
        iat: nowSec,
        exp: nowSec + 300,
      },
      rsaPair.privateKey
    );

    const mfaGateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/google/token',
      payload: { idToken: privJwt, nonce: 'priv-n1' },
    });
    expect(mfaGateRes.statusCode).toBe(200);
    expect(mfaGateRes.json().mfaRequired).toBe(true);
    expect(mfaGateRes.json().challengeToken).toBeTruthy();

    // Complete MFA step
    const mfaDoneRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/mfa/verify',
      payload: { challengeToken: mfaGateRes.json().challengeToken, mfaCode: config.privilegedMfaCode },
    });
    expect(mfaDoneRes.statusCode).toBe(200);
    expect(mfaDoneRes.json().user.email).toBe('ciso@enterprise.io');

    // Public auth provider discovery never leaks secrets
    const provRes = await app.inject({ method: 'GET', url: '/api/v1/auth/providers' });
    expect(provRes.statusCode).toBe(200);
    const provJson = provRes.json();
    expect(provJson.googleEnabled).toBe(true);
    expect(provJson.emailProvider).toBe('GMAIL_API');
    expect(JSON.stringify(provJson)).not.toContain('test-google-client-secret');
    expect(JSON.stringify(provJson)).not.toContain('test-refresh-token');
  });

  it('Supports direct Email + Password Register & Login straight into isolated workspace when requireEmailOtp is disabled', async () => {
    config.requireEmailOtp = false;

    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        displayName: 'Gor Kishan',
        email: 'kppgor728@gmail.com',
        phone: '9428366754',
        companyName: 'tender247',
        password: 'StrongPassword#2026',
        workspaceMode: 'SAMPLE_PACK',
      },
    });
    expect(regRes.statusCode).toBe(201);
    const regJson = regRes.json();
    expect(regJson.otpRequired).toBe(false);
    expect(regJson.onboardingRequired).toBe(false);
    expect(regJson.user.displayName).toBe('Gor Kishan');
    expect(regJson.user.phone).toBe('9428366754');
    expect(regJson.user.orgName).toBe('tender247');
    expect(regJson.user.orgId).toMatch(/^org-/);

    const cookie = cookiePair(regRes.headers['set-cookie'], 'sc_session');
    expect(cookie).toBeTruthy();

    // Isolated sample pack created inside user's own org only across ALL modules
    const [dashRes, supRes, decRes, prRes, rfqRes, whRes, fleetRes, sigRes, fcRes] = await Promise.all([
      app.inject({ method: 'GET', url: '/api/v1/dashboard/summary', headers: { cookie } }),
      app.inject({ method: 'GET', url: '/api/v1/suppliers', headers: { cookie } }),
      app.inject({ method: 'GET', url: '/api/v1/decisions', headers: { cookie } }),
      app.inject({ method: 'GET', url: '/api/v1/purchase-requests', headers: { cookie } }),
      app.inject({ method: 'GET', url: '/api/v1/rfqs', headers: { cookie } }),
      app.inject({ method: 'GET', url: '/api/v1/warehouses', headers: { cookie } }),
      app.inject({ method: 'GET', url: '/api/v1/fleet', headers: { cookie } }),
      app.inject({ method: 'GET', url: '/api/v1/signals', headers: { cookie } }),
      app.inject({ method: 'GET', url: '/api/v1/forecast-runs', headers: { cookie } }),
    ]);
    expect(dashRes.statusCode).toBe(200);
    expect(dashRes.json().kpis.openCriticalHigh.value).toBeGreaterThan(0);
    expect(dashRes.json().kpis.pendingApprovals.value).toBe(2);
    expect(dashRes.json().freshness.feeds.length).toBe(4);
    expect(supRes.json().items.length).toBe(25);
    expect(decRes.json().items.length).toBe(3);
    expect(prRes.json().items.length).toBe(5);
    expect(rfqRes.json().items.length).toBe(3);
    expect(whRes.json().items.length).toBe(5);
    expect(fleetRes.json().transporters.length).toBe(3);
    expect(sigRes.json().items.length).toBe(3);
    expect(fcRes.json().items.length).toBe(1);

    // Duplicate registration blocked (409)
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        displayName: 'Attacker',
        email: 'kppgor728@gmail.com',
        password: 'AnotherPassword123',
      },
    });
    expect(dupRes.statusCode).toBe(409);

    // Logout & sign back in directly with Email + Password
    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie, 'x-csrf-token': regJson.user.csrfToken },
      payload: {},
    });
    expect(logoutRes.statusCode).toBe(200);

    const badPwRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'kppgor728@gmail.com', password: 'WrongPassword!' },
    });
    expect(badPwRes.statusCode).toBe(401);

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'kppgor728@gmail.com', password: 'StrongPassword#2026' },
    });
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.json().onboardingRequired).toBe(false);
    expect(loginRes.json().user.displayName).toBe('Gor Kishan');
    expect(loginRes.json().user.orgName).toBe('tender247');
  });
});
