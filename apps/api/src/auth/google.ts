import crypto from 'node:crypto';
import { config } from '../config.js';
import type { DbClient } from '../db/client.js';
import { recordAuditEvent } from '../domain/audit.js';
import { AppError } from '../domain/types.js';
import { sendSecurityNotificationEmail } from '../services/email.js';
import { recordLoginAttempt } from './otp.js';

export interface GoogleIdTokenClaims {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
  picture?: string;
  iss: string;
  aud: string | string[];
  azp?: string;
  nonce?: string;
  exp: number;
  iat: number;
}

interface GoogleJwk {
  kid: string;
  kty: string;
  alg?: string;
  use?: string;
  n: string;
  e: string;
}

interface GoogleOAuthTestOverrides {
  exchangeCode?: (params: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }) => Promise<{ id_token: string; access_token?: string }>;
  verifyIdToken?: (params: { idToken: string; expectedNonce?: string }) => Promise<GoogleIdTokenClaims>;
  jwks?: GoogleJwk[];
}

let testOverrides: GoogleOAuthTestOverrides | null = null;
let cachedJwks: { keys: GoogleJwk[]; expiresAtMs: number } | null = null;

export function setGoogleOAuthTestOverrides(overrides: GoogleOAuthTestOverrides | null): void {
  testOverrides = overrides;
}

export function resetGoogleJwksCacheForTesting(): void {
  cachedJwks = null;
}

export function isGoogleOAuthConfigured(): boolean {
  return Boolean(config.googleClientId && config.googleClientSecret);
}

function sha256Hex(val: string): string {
  return crypto.createHash('sha256').update(val).digest('hex');
}

function sha256Base64Url(val: string): string {
  return crypto.createHash('sha256').update(val).digest('base64url');
}

export async function createGoogleAuthorizationUrl(
  db: DbClient,
  params: { redirectUri: string; ipAddress: string; userAgent: string; redirectAfter?: string }
): Promise<{ url: string; stateCookieValue: string }> {
  if (!isGoogleOAuthConfigured()) {
    throw new AppError(
      503,
      'GOOGLE_OAUTH_NOT_CONFIGURED',
      'Google OAuth 2.0 is not configured on the server. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.'
    );
  }

  const state = crypto.randomBytes(24).toString('base64url');
  const nonce = crypto.randomBytes(24).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = sha256Base64Url(codeVerifier);
  const stateHash = sha256Hex(state);
  const now = Date.now();

  await db.execute(
    `INSERT INTO oauth_states (
      id, provider, state_hash, nonce, code_verifier, redirect_after, ip_address, user_agent, expires_at, created_at
    ) VALUES (?, 'GOOGLE', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      stateHash,
      nonce,
      codeVerifier,
      params.redirectAfter ?? '/',
      params.ipAddress,
      params.userAgent,
      new Date(now + 10 * 60_000).toISOString(),
      new Date(now).toISOString(),
    ]
  );

  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', config.googleClientId);
  authUrl.searchParams.set('redirect_uri', params.redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', 'openid email profile');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('nonce', nonce);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('prompt', 'select_account');

  return { url: authUrl.toString(), stateCookieValue: stateHash };
}

export async function consumeOAuthState(
  db: DbClient,
  params: { state: string; stateCookieHash?: string }
): Promise<{ nonce: string; codeVerifier: string; redirectAfter: string }> {
  const stateHash = sha256Hex(params.state);
  if (params.stateCookieHash) {
    const a = Buffer.from(stateHash);
    const b = Buffer.from(params.stateCookieHash);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new AppError(403, 'OAUTH_STATE_MISMATCH', 'Google sign-in state check failed. Please retry from the login page.');
    }
  }

  const nowIso = new Date().toISOString();
  const row = await db.queryOne<{
    id: string;
    nonce: string;
    code_verifier: string;
    redirect_after: string | null;
    expires_at: string;
    consumed_at: string | null;
  }>(
    `SELECT id, nonce, code_verifier, redirect_after, expires_at, consumed_at
     FROM oauth_states
     WHERE state_hash = ? AND provider = 'GOOGLE'
     LIMIT 1`,
    [stateHash]
  );

  if (!row || row.consumed_at || row.expires_at < nowIso) {
    throw new AppError(401, 'OAUTH_STATE_INVALID', 'Google sign-in session expired or already used. Please try again.');
  }

  const consumed = await db.execute(
    'UPDATE oauth_states SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL',
    [nowIso, row.id]
  );
  if (consumed.changes !== 1) {
    throw new AppError(401, 'OAUTH_STATE_INVALID', 'Google sign-in callback was already processed.');
  }

  return {
    nonce: row.nonce,
    codeVerifier: row.code_verifier,
    redirectAfter: row.redirect_after ?? '/',
  };
}

async function fetchGoogleJwks(forceRefresh = false): Promise<GoogleJwk[]> {
  if (testOverrides?.jwks) {
    return testOverrides.jwks;
  }
  if (!forceRefresh && cachedJwks && cachedJwks.expiresAtMs > Date.now()) {
    return cachedJwks.keys;
  }

  const res = await fetch('https://www.googleapis.com/oauth2/v3/certs');
  if (!res.ok) {
    throw new AppError(502, 'GOOGLE_JWKS_ERROR', 'Unable to retrieve Google signing keys to validate ID token.');
  }
  const cacheControl = res.headers.get('cache-control') ?? '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600;
  const body = (await res.json()) as { keys?: GoogleJwk[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  cachedJwks = { keys, expiresAtMs: Date.now() + ttlSec * 1000 };
  return keys;
}

export async function verifyGoogleIdToken(params: {
  idToken: string;
  expectedNonce?: string;
}): Promise<GoogleIdTokenClaims> {
  if (testOverrides?.verifyIdToken) {
    return testOverrides.verifyIdToken(params);
  }

  const parts = params.idToken.split('.');
  if (parts.length !== 3) {
    throw new AppError(401, 'GOOGLE_TOKEN_INVALID', 'Malformed Google ID token.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  let header: { alg?: string; kid?: string; typ?: string };
  let claims: GoogleIdTokenClaims;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
      typ?: string;
    };
    claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as GoogleIdTokenClaims;
  } catch {
    throw new AppError(401, 'GOOGLE_TOKEN_INVALID', 'Unable to decode Google ID token.');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new AppError(401, 'GOOGLE_TOKEN_INVALID', 'Unsupported Google ID token algorithm or missing key ID.');
  }

  let keys = await fetchGoogleJwks(false);
  let jwk = keys.find((k) => k.kid === header.kid && k.kty === 'RSA');
  if (!jwk) {
    keys = await fetchGoogleJwks(true);
    jwk = keys.find((k) => k.kid === header.kid && k.kty === 'RSA');
  }
  if (!jwk) {
    throw new AppError(401, 'GOOGLE_TOKEN_INVALID', 'Matching Google signing key not found.');
  }

  const publicKey = crypto.createPublicKey({ key: jwk as unknown as crypto.JsonWebKey, format: 'jwk' });
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
  const signature = Buffer.from(signatureB64, 'base64url');
  const signatureOk = crypto.verify('RSA-SHA256', signingInput, publicKey, signature);
  if (!signatureOk) {
    throw new AppError(401, 'GOOGLE_TOKEN_INVALID', 'Google ID token signature verification failed.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') {
    throw new AppError(401, 'GOOGLE_TOKEN_INVALID', 'Invalid Google token issuer.');
  }

  const expectedAud = config.googleClientId;
  const audValid = Array.isArray(claims.aud)
    ? claims.aud.includes(expectedAud) && claims.azp === expectedAud
    : claims.aud === expectedAud;
  if (!expectedAud || !audValid) {
    throw new AppError(401, 'GOOGLE_TOKEN_INVALID', 'Google ID token audience does not match this application.');
  }

  if (!claims.exp || claims.exp < nowSec - 60) {
    throw new AppError(401, 'GOOGLE_TOKEN_EXPIRED', 'Google ID token has expired.');
  }

  if (params.expectedNonce) {
    if (!claims.nonce) {
      throw new AppError(401, 'GOOGLE_NONCE_INVALID', 'Missing nonce in Google ID token.');
    }
    const a = Buffer.from(claims.nonce);
    const b = Buffer.from(params.expectedNonce);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new AppError(401, 'GOOGLE_NONCE_INVALID', 'Google ID token nonce mismatch.');
    }
  }

  const emailVerified = claims.email_verified === true || String(claims.email_verified) === 'true';
  if (!emailVerified || !claims.email || !claims.sub) {
    throw new AppError(403, 'GOOGLE_EMAIL_UNVERIFIED', 'Your Google account email is not verified.');
  }

  return {
    ...claims,
    email: claims.email.trim().toLowerCase(),
    email_verified: true,
  };
}

export async function exchangeGoogleAuthorizationCode(params: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<{ id_token: string; access_token?: string }> {
  if (testOverrides?.exchangeCode) {
    return testOverrides.exchangeCode(params);
  }

  const body = new URLSearchParams({
    code: params.code,
    client_id: config.googleClientId,
    client_secret: config.googleClientSecret,
    redirect_uri: params.redirectUri,
    code_verifier: params.codeVerifier,
    grant_type: 'authorization_code',
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const data = (await res.json().catch(() => ({}))) as {
    id_token?: string;
    access_token?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !data.id_token) {
    throw new AppError(
      401,
      'GOOGLE_TOKEN_EXCHANGE_FAILED',
      data.error_description || data.error || 'Failed to exchange Google authorization code.'
    );
  }
  return { id_token: data.id_token, access_token: data.access_token };
}

export async function resolveGoogleAuthenticatedUser(
  db: DbClient,
  claims: GoogleIdTokenClaims,
  meta: { ip: string; ua: string }
): Promise<{
  user: {
    id: string;
    email: string;
    display_name: string;
    active: number;
    is_privileged: number;
    mfa_enabled: number;
    onboarding_status: string;
    approval_status: string;
  };
  isNewUser: boolean;
}> {
  const email = claims.email.trim().toLowerCase();
  const sub = claims.sub.trim();
  const now = new Date().toISOString();

  // 1. Check by unique Google subject identifier first
  const bySub = await db.queryOne<{
    id: string;
    email: string;
    display_name: string;
    active: number;
    is_demo: number;
    is_privileged: number;
    mfa_enabled: number;
    onboarding_status: string;
    approval_status: string;
    profile_image_url: string | null;
  }>(
    `SELECT id, email, display_name, active, is_demo, is_privileged, mfa_enabled, onboarding_status, approval_status, profile_image_url
     FROM users
     WHERE google_sub = ?
     LIMIT 1`,
    [sub]
  );

  if (bySub) {
    await db.execute(
      `UPDATE users
       SET last_login_at = ?,
           profile_image_url = COALESCE(profile_image_url, ?),
           updated_at = ?
       WHERE id = ?`,
      [now, claims.picture ?? null, now, bySub.id]
    );
    return { user: bySub, isNewUser: false };
  }

  // 2. Check by email to prevent duplicates & insecure pre-hijacking account linking
  const byEmail = await db.queryOne<{
    id: string;
    email: string;
    display_name: string;
    active: number;
    email_verified: number;
    is_demo: number;
    is_privileged: number;
    mfa_enabled: number;
    onboarding_status: string;
    approval_status: string;
    google_sub: string | null;
  }>(
    `SELECT id, email, display_name, active, email_verified, is_demo, is_privileged, mfa_enabled, onboarding_status, approval_status, google_sub
     FROM users
     WHERE LOWER(email) = ?
     LIMIT 1`,
    [email]
  );

  if (byEmail) {
    if (byEmail.is_demo === 1) {
      throw new AppError(403, 'DEMO_ACCOUNT_PROTECTED', 'Google Sign-In cannot link to internal demonstration accounts.');
    }
    if (byEmail.google_sub && byEmail.google_sub !== sub) {
      await recordLoginAttempt(db, {
        email,
        ipAddress: meta.ip,
        userAgent: meta.ua,
        otpRequestStatus: 'GOOGLE_OAUTH',
        emailDeliveryStatus: 'N/A',
        verificationStatus: 'CONFLICT',
        outcome: 'FAILED',
        reason: 'Google subject mismatch on existing account',
        userId: byEmail.id,
      });
      throw new AppError(409, 'GOOGLE_ACCOUNT_CONFLICT', 'This email is already linked to a different Google account.');
    }
    // Prevent linking onto an unverified local registration stub (pre-hijacking protection)
    if (byEmail.email_verified !== 1) {
      await recordLoginAttempt(db, {
        email,
        ipAddress: meta.ip,
        userAgent: meta.ua,
        otpRequestStatus: 'GOOGLE_OAUTH',
        emailDeliveryStatus: 'N/A',
        verificationStatus: 'UNVERIFIED_LINK_BLOCKED',
        outcome: 'FAILED',
        reason: 'Blocked insecure Google linking onto unverified local account',
        userId: byEmail.id,
      });
      throw new AppError(
        409,
        'ACCOUNT_LINK_REQUIRES_VERIFICATION',
        'An unverified registration exists for this email. Complete Email OTP verification first before linking Google Sign-In.'
      );
    }

    await db.execute(
      `UPDATE users
       SET google_sub = ?,
           profile_image_url = COALESCE(profile_image_url, ?),
           last_login_at = ?,
           updated_at = ?
       WHERE id = ?`,
      [sub, claims.picture ?? null, now, now, byEmail.id]
    );

    const mem = await db.queryOne<{ org_id: string }>(
      `SELECT org_id FROM memberships WHERE user_id = ? AND status = 'ACTIVE' LIMIT 1`,
      [byEmail.id]
    );
    if (mem?.org_id) {
      await recordAuditEvent(db, {
        orgId: mem.org_id,
        actorId: byEmail.id,
        action: 'GOOGLE_ACCOUNT_LINKED',
        entityType: 'user',
        entityId: byEmail.id,
        outcome: 'SUCCESS',
      });
    }

    void sendSecurityNotificationEmail({
      db,
      to: email,
      title: 'Google Sign-In Linked to Your Account',
      subject: 'Security Alert: Google Sign-In Linked',
      bodyHtml: `<p>Your verified Google account was linked to your Apex Supply Chain Control Tower profile on <strong>${now}</strong>.</p><p>If you did not perform this action, contact your organization administrator immediately.</p>`,
      purpose: 'SECURITY_ALERT',
    });

    return { user: byEmail, isNewUser: false };
  }

  // 3. Create brand-new verified Google OAuth user with NO org membership & NO privileged role
  const userId = crypto.randomUUID();
  const displayName = (claims.name?.trim() || email.split('@')[0]).slice(0, 80);
  await db.execute(
    `INSERT INTO users (
      id, email, display_name, password_hash, identity_subject, google_sub, auth_provider,
      active, email_verified, is_demo, is_privileged, onboarding_status, approval_status,
      profile_image_url, last_login_at, created_at, updated_at
    ) VALUES (?, ?, ?, '', ?, ?, 'GOOGLE', 1, 1, 0, 0, 'INCOMPLETE', 'ONBOARDING', ?, ?, ?, ?)`,
    [userId, email, displayName, `google:${sub}`, sub, claims.picture ?? null, now, now, now]
  );

  await recordLoginAttempt(db, {
    email,
    ipAddress: meta.ip,
    userAgent: meta.ua,
    otpRequestStatus: 'GOOGLE_OAUTH',
    emailDeliveryStatus: 'N/A',
    verificationStatus: 'VERIFIED',
    outcome: 'SUCCESS',
    reason: 'New Google user registered; starting onboarding',
    userId,
  });

  return {
    user: {
      id: userId,
      email,
      display_name: displayName,
      active: 1,
      is_privileged: 0,
      mfa_enabled: 0,
      onboarding_status: 'INCOMPLETE',
      approval_status: 'ONBOARDING',
    },
    isNewUser: true,
  };
}
