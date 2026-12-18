import crypto from 'node:crypto';
import { Resend } from 'resend';
import { config } from '../config.js';
import type { DbClient } from '../db/client.js';

export type EmailProviderUsed = 'GMAIL_API' | 'RESEND' | 'NONE';

export interface EmailSendResult {
  delivered: boolean;
  provider: EmailProviderUsed;
  status: 'DELIVERED' | 'PROVIDER_NOT_CONFIGURED' | 'DELIVERY_FAILED' | 'TOKEN_REVOKED' | 'QUOTA_EXCEEDED';
  providerMessageId?: string;
  error?: string;
}

export type EmailTestTransport = (msg: {
  to: string;
  subject: string;
  html: string;
  otpForTestOnly: string;
  purpose?: string;
}) => Promise<Omit<EmailSendResult, 'provider'> & { provider?: EmailProviderUsed }>;

type FetchLike = typeof fetch;

let testTransport: EmailTestTransport | null = null;
let customFetch: FetchLike | null = null;
let cachedGmailAccessToken: { token: string; expiresAtMs: number } | null = null;

export function setEmailTransportForTesting(transport: EmailTestTransport | null): void {
  testTransport = transport;
}

export function setEmailFetchForTesting(fn: FetchLike | null): void {
  customFetch = fn;
}

export function resetEmailTokenCacheForTesting(): void {
  cachedGmailAccessToken = null;
}

function getFetch(): FetchLike {
  return customFetch ?? globalThis.fetch;
}

export function isGmailApiConfigured(): boolean {
  return Boolean(
    config.gmailClientId &&
      config.gmailClientSecret &&
      config.gmailRefreshToken &&
      (config.gmailSenderEmail || config.emailFrom)
  );
}

export function isResendConfigured(): boolean {
  return Boolean(config.resendApiKey && config.emailFrom);
}

export function isAnyEmailProviderConfigured(): boolean {
  if (config.emailProvider === 'gmail') return isGmailApiConfigured();
  if (config.emailProvider === 'resend') return isResendConfigured();
  return isGmailApiConfigured() || isResendConfigured();
}

export function getActiveEmailProvider(): EmailProviderUsed {
  if (config.emailProvider === 'gmail') return isGmailApiConfigured() ? 'GMAIL_API' : 'NONE';
  if (config.emailProvider === 'resend') return isResendConfigured() ? 'RESEND' : 'NONE';
  if (isGmailApiConfigured()) return 'GMAIL_API';
  if (isResendConfigured()) return 'RESEND';
  return 'NONE';
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildOtpEmailHtml(params: {
  otp: string;
  recipientEmail: string;
  expiresMinutes: number;
  purposeLabel?: string;
}): string {
  const safeEmail = escapeHtml(params.recipientEmail);
  const label = escapeHtml(params.purposeLabel ?? 'sign in or verify your account');
  return `
  <div style="font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background:#f8fafc; padding:32px 16px; color:#0f172a;">
    <div style="max-width:520px; margin:0 auto; background:#ffffff; border:1px solid #e2e8f0; border-radius:10px; overflow:hidden;">
      <div style="background:#0f172a; padding:20px 24px; color:#f8fafc;">
        <div style="font-size:12px; letter-spacing:0.08em; text-transform:uppercase; color:#5eead4; font-weight:600;">Apex Supply Chain Control Tower</div>
        <div style="font-size:18px; font-weight:700; margin-top:4px;">Your One-Time Verification Code</div>
      </div>
      <div style="padding:24px;">
        <p style="margin:0 0 14px 0; font-size:14px; line-height:1.5;">
          Use the 6-digit verification code below to ${label} for <strong>${safeEmail}</strong>:
        </p>
        <div style="background:#f1f5f9; border:1px solid #cbd5e1; border-radius:8px; padding:16px; text-align:center; margin:18px 0;">
          <span style="font-family:'JetBrains Mono', monospace; font-size:30px; letter-spacing:8px; font-weight:700; color:#0f766e;">${params.otp}</span>
        </div>
        <p style="margin:0 0 10px 0; font-size:13px; color:#475569;">
          This code expires in <strong>${params.expiresMinutes} minutes</strong> and can only be used once.
        </p>
        <p style="margin:0 0 16px 0; font-size:12.5px; color:#64748b;">
          <strong>Security Notice:</strong> Never share this code with anyone. Apex Supply Chain administrators will never ask for your verification code. If you did not request this email, please secure your account immediately.
        </p>
        <div style="border-top:1px solid #e2e8f0; padding-top:12px; font-size:12px; color:#64748b;">
          Support: <a href="mailto:${escapeHtml(config.supportEmail)}" style="color:#0f766e;">${escapeHtml(config.supportEmail)}</a>
        </div>
      </div>
    </div>
  </div>
  `.trim();
}

export function buildNotificationEmailHtml(params: {
  title: string;
  recipientEmail: string;
  bodyHtml: string;
}): string {
  return `
  <div style="font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background:#f8fafc; padding:32px 16px; color:#0f172a;">
    <div style="max-width:520px; margin:0 auto; background:#ffffff; border:1px solid #e2e8f0; border-radius:10px; overflow:hidden;">
      <div style="background:#0f172a; padding:20px 24px; color:#f8fafc;">
        <div style="font-size:12px; letter-spacing:0.08em; text-transform:uppercase; color:#5eead4; font-weight:600;">Apex Supply Chain Control Tower</div>
        <div style="font-size:18px; font-weight:700; margin-top:4px;">${escapeHtml(params.title)}</div>
      </div>
      <div style="padding:24px; font-size:14px; line-height:1.6;">
        ${params.bodyHtml}
        <p style="margin:18px 0 0 0; font-size:12px; color:#64748b; border-top:1px solid #e2e8f0; padding-top:12px;">
          Account: <strong>${escapeHtml(params.recipientEmail)}</strong> &middot;
          <a href="${escapeHtml(config.appUrl)}/login" style="color:#0f766e;">Open Control Tower</a>
        </p>
      </div>
    </div>
  </div>
  `.trim();
}

function encodeMimeMessage(params: { from: string; to: string; subject: string; html: string }): string {
  const encodedSubject = `=?UTF-8?B?${Buffer.from(params.subject, 'utf8').toString('base64')}?=`;
  const lines = [
    `From: ${params.from}`,
    `To: ${params.to}`,
    `Subject: ${encodedSubject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(params.html, 'utf8').toString('base64'),
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

async function fetchGmailAccessToken(forceRefresh = false): Promise<{
  ok: true;
  accessToken: string;
} | {
  ok: false;
  status: 'TOKEN_REVOKED' | 'DELIVERY_FAILED';
  error: string;
}> {
  if (!forceRefresh && cachedGmailAccessToken && cachedGmailAccessToken.expiresAtMs > Date.now() + 60_000) {
    return { ok: true, accessToken: cachedGmailAccessToken.token };
  }

  const f = getFetch();
  const body = new URLSearchParams({
    client_id: config.gmailClientId,
    client_secret: config.gmailClientSecret,
    refresh_token: config.gmailRefreshToken,
    grant_type: 'refresh_token',
  });

  try {
    const res = await f('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (!res.ok || !data.access_token) {
      cachedGmailAccessToken = null;
      const errCode = (data.error ?? '').toLowerCase();
      if (errCode === 'invalid_grant' || errCode === 'unauthorized_client') {
        return {
          ok: false,
          status: 'TOKEN_REVOKED',
          error: 'Gmail API OAuth refresh token has expired or been revoked. Re-authorize the sender account in Google Cloud.',
        };
      }
      return {
        ok: false,
        status: 'DELIVERY_FAILED',
        error: data.error_description || data.error || `Failed to refresh Gmail API access token (HTTP ${res.status}).`,
      };
    }

    const ttlMs = Math.max(60, Number(data.expires_in ?? 3500)) * 1000;
    cachedGmailAccessToken = {
      token: data.access_token,
      expiresAtMs: Date.now() + ttlMs,
    };
    return { ok: true, accessToken: data.access_token };
  } catch (err) {
    cachedGmailAccessToken = null;
    return {
      ok: false,
      status: 'DELIVERY_FAILED',
      error: err instanceof Error ? err.message : 'Unable to reach Google OAuth token endpoint for Gmail API.',
    };
  }
}

async function sendViaGmailApi(params: { to: string; subject: string; html: string }): Promise<EmailSendResult> {
  if (!isGmailApiConfigured()) {
    return {
      delivered: false,
      provider: 'GMAIL_API',
      status: 'PROVIDER_NOT_CONFIGURED',
      error: 'Gmail REST API is not configured. Set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, and GMAIL_SENDER_EMAIL.',
    };
  }

  const senderEmail = config.gmailSenderEmail || config.emailFrom;
  const fromHeader = senderEmail.includes('<') ? senderEmail : `Apex Supply Chain <${senderEmail}>`;
  const rawMime = encodeMimeMessage({
    from: fromHeader,
    to: params.to,
    subject: params.subject,
    html: params.html,
  });

  const f = getFetch();
  let attemptForceRefresh = false;

  for (let attempt = 0; attempt < 2; attempt++) {
    const tokenResult = await fetchGmailAccessToken(attemptForceRefresh);
    if (!tokenResult.ok) {
      return {
        delivered: false,
        provider: 'GMAIL_API',
        status: tokenResult.status,
        error: tokenResult.error,
      };
    }

    try {
      const res = await f('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenResult.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw: rawMime }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        id?: string;
        error?: { code?: number; message?: string; status?: string; errors?: Array<{ reason?: string }> };
      };

      if (res.status === 401 && attempt === 0) {
        // Access token might have been invalidated server-side; clear cache and retry once
        cachedGmailAccessToken = null;
        attemptForceRefresh = true;
        continue;
      }

      if (!res.ok || !payload.id) {
        const reason = payload.error?.errors?.[0]?.reason ?? '';
        const msg = payload.error?.message ?? `Gmail API returned HTTP ${res.status}.`;
        if (res.status === 429 || reason === 'rateLimitExceeded' || reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
          return {
            delivered: false,
            provider: 'GMAIL_API',
            status: 'QUOTA_EXCEEDED',
            error: 'Gmail API sending quota exceeded. Please try again later.',
          };
        }
        if (res.status === 401 || res.status === 403) {
          return {
            delivered: false,
            provider: 'GMAIL_API',
            status: 'DELIVERY_FAILED',
            error: `Gmail API authorization failed (${msg}). Verify gmail.send scope and sender permissions.`,
          };
        }
        return {
          delivered: false,
          provider: 'GMAIL_API',
          status: 'DELIVERY_FAILED',
          error: msg,
        };
      }

      return {
        delivered: true,
        provider: 'GMAIL_API',
        status: 'DELIVERED',
        providerMessageId: payload.id,
      };
    } catch (err) {
      return {
        delivered: false,
        provider: 'GMAIL_API',
        status: 'DELIVERY_FAILED',
        error: err instanceof Error ? err.message : 'Failed to connect to Gmail REST API.',
      };
    }
  }

  return {
    delivered: false,
    provider: 'GMAIL_API',
    status: 'DELIVERY_FAILED',
    error: 'Gmail API access token refresh failed after retry.',
  };
}

async function sendViaResend(params: { to: string; subject: string; html: string }): Promise<EmailSendResult> {
  if (!isResendConfigured()) {
    return {
      delivered: false,
      provider: 'RESEND',
      status: 'PROVIDER_NOT_CONFIGURED',
      error: 'Resend email delivery is not configured.',
    };
  }
  try {
    const resend = new Resend(config.resendApiKey);
    const { data, error } = await resend.emails.send({
      from: config.emailFrom,
      to: [params.to],
      subject: params.subject,
      html: params.html,
    });
    if (error || !data?.id) {
      return {
        delivered: false,
        provider: 'RESEND',
        status: 'DELIVERY_FAILED',
        error: error?.message ?? 'Resend rejected the email request.',
      };
    }
    return {
      delivered: true,
      provider: 'RESEND',
      status: 'DELIVERED',
      providerMessageId: data.id,
    };
  } catch (err) {
    return {
      delivered: false,
      provider: 'RESEND',
      status: 'DELIVERY_FAILED',
      error: err instanceof Error ? err.message : 'Failed to reach Resend API.',
    };
  }
}

async function persistEmailDeliveryLog(
  db: DbClient | undefined,
  params: { to: string; purpose: string; result: EmailSendResult }
): Promise<void> {
  if (!db) return;
  try {
    await db.execute(
      `INSERT INTO email_delivery_logs (id, provider, recipient_email, purpose, status, provider_message_id, error_message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        params.result.provider,
        params.to.trim().toLowerCase(),
        params.purpose,
        params.result.status,
        params.result.providerMessageId ?? null,
        params.result.error ?? null,
        new Date().toISOString(),
      ]
    );
  } catch {
    // Non-fatal if audit table not initialized in minimal unit test contexts
  }
}

export async function sendPlatformEmail(params: {
  db?: DbClient;
  to: string;
  subject: string;
  html: string;
  purpose: string;
  otpForTestOnly?: string;
}): Promise<EmailSendResult> {
  let result: EmailSendResult;

  if (testTransport) {
    const raw = await testTransport({
      to: params.to,
      subject: params.subject,
      html: params.html,
      otpForTestOnly: params.otpForTestOnly ?? '',
      purpose: params.purpose,
    });
    result = {
      ...raw,
      provider: raw.provider ?? 'GMAIL_API',
    };
  } else {
    const provider = getActiveEmailProvider();
    if (provider === 'GMAIL_API') {
      result = await sendViaGmailApi({ to: params.to, subject: params.subject, html: params.html });
    } else if (provider === 'RESEND') {
      result = await sendViaResend({ to: params.to, subject: params.subject, html: params.html });
    } else {
      result = {
        delivered: false,
        provider: 'NONE',
        status: 'PROVIDER_NOT_CONFIGURED',
        error:
          'Email delivery is not configured. Set Gmail API credentials (GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, GMAIL_SENDER_EMAIL) or optional Resend credentials.',
      };
    }
  }

  await persistEmailDeliveryLog(params.db, {
    to: params.to,
    purpose: params.purpose,
    result,
  });

  return result;
}

const PURPOSE_LABELS: Record<string, string> = {
  REGISTER: 'complete your account registration',
  LOGIN_2FA: 'verify your two-step email sign-in',
  PASSWORD_RESET: 'authorize your password reset request',
  AUTH: 'sign in to your workspace',
};

export async function sendOtpEmail(params: {
  db?: DbClient;
  to: string;
  otp: string;
  expiresMinutes?: number;
  purpose?: string;
}): Promise<EmailSendResult> {
  const expiresMinutes = params.expiresMinutes ?? 5;
  const purpose = params.purpose ?? 'AUTH';
  const subject = 'Your Apex Supply Chain Verification Code';
  const html = buildOtpEmailHtml({
    otp: params.otp,
    recipientEmail: params.to,
    expiresMinutes,
    purposeLabel: PURPOSE_LABELS[purpose] ?? PURPOSE_LABELS.AUTH,
  });

  return sendPlatformEmail({
    db: params.db,
    to: params.to,
    subject,
    html,
    purpose: `OTP:${purpose}`,
    otpForTestOnly: params.otp,
  });
}

export async function sendSecurityNotificationEmail(params: {
  db?: DbClient;
  to: string;
  title: string;
  subject: string;
  bodyHtml: string;
  purpose: 'PASSWORD_RESET_CONFIRMATION' | 'SECURITY_ALERT' | 'ACCOUNT_ACTIVATION';
}): Promise<EmailSendResult> {
  // Best-effort notification if email provider is configured; never fail caller unexpectedly on optional notifications unless explicitly inspected
  if (!testTransport && !isAnyEmailProviderConfigured()) {
    return {
      delivered: false,
      provider: 'NONE',
      status: 'PROVIDER_NOT_CONFIGURED',
      error: 'Email provider not configured.',
    };
  }
  const html = buildNotificationEmailHtml({
    title: params.title,
    recipientEmail: params.to,
    bodyHtml: params.bodyHtml,
  });
  return sendPlatformEmail({
    db: params.db,
    to: params.to,
    subject: params.subject,
    html,
    purpose: params.purpose,
  });
}
