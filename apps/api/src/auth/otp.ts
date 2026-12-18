import crypto from 'node:crypto';
import { config } from '../config.js';
import type { DbClient } from '../db/client.js';
import { AppError } from '../domain/types.js';
import { sendOtpEmail } from '../services/email.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_TTL_MS = 5 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;

const ipBuckets = new Map<string, { count: number; resetAt: number }>();

function checkIpRateLimit(ip: string): void {
  const now = Date.now();
  const cur = ipBuckets.get(ip);
  if (cur && cur.resetAt > now) {
    if (cur.count >= 30) {
      throw new AppError(429, 'RATE_LIMITED', 'Too many verification requests from this network. Please wait and retry.');
    }
    cur.count += 1;
  } else {
    ipBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
  }
}

export function hashOtp(email: string, otp: string): string {
  return crypto
    .createHmac('sha256', config.otpSecret)
    .update(`${email.trim().toLowerCase()}:${otp.trim()}`)
    .digest('hex');
}

export async function recordLoginAttempt(
  db: DbClient,
  params: {
    email: string;
    ipAddress: string;
    userAgent: string;
    otpRequestStatus: string;
    emailDeliveryStatus: string;
    verificationStatus: string;
    outcome: string;
    reason?: string;
    userId?: string | null;
    orgId?: string | null;
  }
): Promise<string> {
  const id = crypto.randomUUID();
  await db.execute(
    `INSERT INTO login_attempts (
      id, email, ip_address, user_agent, otp_request_status, email_delivery_status,
      verification_status, outcome, reason, user_id, org_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      params.email,
      params.ipAddress,
      params.userAgent,
      params.otpRequestStatus,
      params.emailDeliveryStatus,
      params.verificationStatus,
      params.outcome,
      params.reason ?? null,
      params.userId ?? null,
      params.orgId ?? null,
      new Date().toISOString(),
    ]
  );
  return id;
}

export async function requestEmailOtp(
  db: DbClient,
  params: { email: string; ipAddress: string; userAgent: string; purpose?: 'AUTH' | 'REGISTER' | 'LOGIN_2FA' | 'PASSWORD_RESET' }
): Promise<{
  attemptId: string;
  email: string;
  expiresInSeconds: number;
  resendCooldownSeconds: number;
  message: string;
}> {
  const email = params.email.trim().toLowerCase();
  if (!EMAIL_REGEX.test(email)) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Enter a valid email address.', {
      email: 'Invalid email address format.',
    });
  }

  checkIpRateLimit(params.ipAddress);

  const now = new Date();
  const nowIso = now.toISOString();
  const windowStartIso = new Date(now.getTime() - 15 * 60_000).toISOString();

  const recentCountRow = await db.queryOne<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM email_otps WHERE email = ? AND created_at >= ?',
    [email, windowStartIso]
  );
  if (Number(recentCountRow?.cnt ?? 0) >= 8) {
    await recordLoginAttempt(db, {
      email,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      otpRequestStatus: 'RATE_LIMITED',
      emailDeliveryStatus: 'SKIPPED',
      verificationStatus: 'BLOCKED',
      outcome: 'RATE_LIMITED',
      reason: 'Exceeded 15-minute email OTP request threshold',
    });
    throw new AppError(429, 'RATE_LIMITED', 'Too many OTP requests for this email. Please try again in 15 minutes.');
  }

  const latest = await db.queryOne<{ resend_available_at: string; consumed_at: string | null; invalidated_at: string | null }>(
    `SELECT resend_available_at, consumed_at, invalidated_at
     FROM email_otps
     WHERE email = ? AND consumed_at IS NULL AND invalidated_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [email]
  );
  if (latest && latest.resend_available_at > nowIso) {
    const waitSec = Math.max(1, Math.ceil((Date.parse(latest.resend_available_at) - now.getTime()) / 1000));
    throw new AppError(429, 'RESEND_COOLDOWN', `Please wait ${waitSec}s before requesting another code.`);
  }

  const existingUser = await db.queryOne<{ id: string; active: number; org_id: string | null }>(
    `SELECT u.id, u.active, m.org_id
     FROM users u
     LEFT JOIN memberships m ON m.user_id = u.id
     WHERE LOWER(u.email) = ?
     LIMIT 1`,
    [email]
  );

  if (existingUser && !existingUser.active) {
    await recordLoginAttempt(db, {
      email,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      otpRequestStatus: 'BLOCKED',
      emailDeliveryStatus: 'SKIPPED',
      verificationStatus: 'SUSPENDED',
      outcome: 'LOCKED',
      reason: 'Account is suspended',
      userId: existingUser.id,
      orgId: existingUser.org_id,
    });
    throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Account is suspended. Contact your administrator.');
  }

  // Generate 6-digit OTP solely on backend and store only keyed hash
  const otp = String(crypto.randomInt(100000, 1000000));
  const otpHash = hashOtp(email, otp);
  const otpId = crypto.randomUUID();
  const expiresAt = new Date(now.getTime() + OTP_TTL_MS).toISOString();
  const resendAvailableAt = new Date(now.getTime() + RESEND_COOLDOWN_MS).toISOString();

  await db.transaction(async (tx) => {
    await tx.execute(
      `UPDATE email_otps SET invalidated_at = ?
       WHERE email = ? AND consumed_at IS NULL AND invalidated_at IS NULL`,
      [nowIso, email]
    );
    await tx.execute(
      `INSERT INTO email_otps (
        id, email, otp_hash, purpose, expires_at, resend_available_at, attempts, max_attempts, ip_address, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      [otpId, email, otpHash, params.purpose ?? 'AUTH', expiresAt, resendAvailableAt, MAX_OTP_ATTEMPTS, params.ipAddress, nowIso]
    );
  });

  const delivery = await sendOtpEmail({
    db,
    to: email,
    otp,
    expiresMinutes: 5,
    purpose: params.purpose ?? 'AUTH',
  });

  if (!delivery.delivered) {
    await db.execute('UPDATE email_otps SET invalidated_at = ? WHERE id = ?', [new Date().toISOString(), otpId]);
    await recordLoginAttempt(db, {
      email,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      otpRequestStatus: 'GENERATED',
      emailDeliveryStatus: delivery.status,
      verificationStatus: 'FAILED',
      outcome: 'DELIVERY_FAILED',
      reason: delivery.error,
      userId: existingUser?.id ?? null,
      orgId: existingUser?.org_id ?? null,
    });
    const statusCode =
      delivery.status === 'PROVIDER_NOT_CONFIGURED' || delivery.status === 'TOKEN_REVOKED'
        ? 503
        : delivery.status === 'QUOTA_EXCEEDED'
          ? 429
          : 502;
    throw new AppError(
      statusCode,
      delivery.status === 'PROVIDER_NOT_CONFIGURED'
        ? 'EMAIL_PROVIDER_NOT_CONFIGURED'
        : delivery.status === 'TOKEN_REVOKED'
          ? 'EMAIL_TOKEN_REVOKED'
          : delivery.status === 'QUOTA_EXCEEDED'
            ? 'EMAIL_QUOTA_EXCEEDED'
            : 'EMAIL_DELIVERY_FAILED',
      delivery.error ?? 'Unable to deliver verification email.'
    );
  }

  const attemptId = await recordLoginAttempt(db, {
    email,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
    otpRequestStatus: params.purpose ? `SENT:${params.purpose}` : 'SENT',
    emailDeliveryStatus: 'DELIVERED',
    verificationStatus: 'PENDING',
    outcome: 'OTP_SENT',
    reason: delivery.providerMessageId ? `Provider ID: ${delivery.providerMessageId}` : 'OTP delivered',
    userId: existingUser?.id ?? null,
    orgId: existingUser?.org_id ?? null,
  });

  return {
    attemptId,
    email,
    expiresInSeconds: 300,
    resendCooldownSeconds: 60,
    message: 'If your email is eligible, a 6-digit verification code has been sent.',
  };
}

export async function verifyEmailOtp(
  db: DbClient,
  params: { email: string; otp: string; ipAddress: string; userAgent: string }
): Promise<{ email: string }> {
  const email = params.email.trim().toLowerCase();
  const otp = params.otp.trim();

  if (!EMAIL_REGEX.test(email) || !/^[0-9]{6}$/.test(otp)) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Valid email and 6-digit OTP are required.');
  }

  checkIpRateLimit(params.ipAddress);

  const row = await db.queryOne<{
    id: string;
    otp_hash: string;
    expires_at: string;
    attempts: number;
    max_attempts: number;
    consumed_at: string | null;
    invalidated_at: string | null;
  }>(
    `SELECT id, otp_hash, expires_at, attempts, max_attempts, consumed_at, invalidated_at
     FROM email_otps
     WHERE email = ?
     ORDER BY created_at DESC LIMIT 1`,
    [email]
  );

  if (!row) {
    await recordLoginAttempt(db, {
      email,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      otpRequestStatus: 'VERIFY',
      emailDeliveryStatus: 'N/A',
      verificationStatus: 'NO_ACTIVE_OTP',
      outcome: 'FAILED',
      reason: 'No active OTP found',
    });
    throw new AppError(401, 'OTP_INVALID', 'No active verification code found. Request a new code.');
  }

  if (row.consumed_at) {
    throw new AppError(401, 'OTP_ALREADY_USED', 'Verification code has already been used. Request a new code.');
  }

  if (row.attempts >= row.max_attempts) {
    throw new AppError(429, 'OTP_ATTEMPTS_EXCEEDED', 'Maximum verification attempts exceeded. Request a new code.');
  }

  if (row.invalidated_at) {
    throw new AppError(401, 'OTP_INVALID', 'Verification code is no longer active. Request a new code.');
  }

  const nowIso = new Date().toISOString();
  if (row.expires_at < nowIso) {
    await db.execute('UPDATE email_otps SET invalidated_at = ? WHERE id = ?', [nowIso, row.id]);
    await recordLoginAttempt(db, {
      email,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      otpRequestStatus: 'VERIFY',
      emailDeliveryStatus: 'DELIVERED',
      verificationStatus: 'EXPIRED',
      outcome: 'FAILED',
      reason: 'OTP expired',
    });
    throw new AppError(401, 'OTP_EXPIRED', 'Verification code has expired. Request a new code.');
  }

  if (row.attempts >= row.max_attempts) {
    await db.execute('UPDATE email_otps SET invalidated_at = ? WHERE id = ?', [nowIso, row.id]);
    throw new AppError(429, 'OTP_ATTEMPTS_EXCEEDED', 'Maximum verification attempts exceeded. Request a new code.');
  }

  const expectedHash = hashOtp(email, otp);
  const actualBuf = Buffer.from(row.otp_hash, 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  const matched = actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);

  if (!matched) {
    const nextAttempts = row.attempts + 1;
    await db.execute(
      `UPDATE email_otps SET attempts = ?, invalidated_at = CASE WHEN ? >= max_attempts THEN ? ELSE invalidated_at END WHERE id = ?`,
      [nextAttempts, nextAttempts, nowIso, row.id]
    );
    await recordLoginAttempt(db, {
      email,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      otpRequestStatus: 'VERIFY',
      emailDeliveryStatus: 'DELIVERED',
      verificationStatus: 'INVALID_CODE',
      outcome: 'FAILED',
      reason: `Invalid OTP attempt ${nextAttempts}/${row.max_attempts}`,
    });
    if (nextAttempts >= row.max_attempts) {
      throw new AppError(429, 'OTP_ATTEMPTS_EXCEEDED', 'Maximum verification attempts exceeded. Request a new code.');
    }
    throw new AppError(401, 'OTP_INVALID', `Invalid verification code (${row.max_attempts - nextAttempts} attempts remaining).`);
  }

  // Atomic single-use consumption check (prevents concurrent replay)
  const consumed = await db.execute(
    `UPDATE email_otps SET consumed_at = ?, attempts = attempts + 1
     WHERE id = ? AND consumed_at IS NULL AND invalidated_at IS NULL`,
    [nowIso, row.id]
  );
  if (consumed.changes !== 1) {
    throw new AppError(401, 'OTP_ALREADY_USED', 'Verification code has already been used.');
  }

  return { email };
}
