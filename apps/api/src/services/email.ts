import { Resend } from 'resend';
import { config } from '../config.js';

export interface EmailSendResult {
  delivered: boolean;
  status: 'DELIVERED' | 'PROVIDER_NOT_CONFIGURED' | 'DELIVERY_FAILED';
  providerMessageId?: string;
  error?: string;
}

export type EmailTestTransport = (msg: {
  to: string;
  subject: string;
  html: string;
  otpForTestOnly: string;
}) => Promise<EmailSendResult>;

let testTransport: EmailTestTransport | null = null;

export function setEmailTransportForTesting(transport: EmailTestTransport | null): void {
  testTransport = transport;
}

export function buildOtpEmailHtml(params: { otp: string; recipientEmail: string; expiresMinutes: number }): string {
  return `
  <div style="font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background:#f8fafc; padding:32px 16px; color:#0f172a;">
    <div style="max-width:520px; margin:0 auto; background:#ffffff; border:1px solid #e2e8f0; border-radius:10px; overflow:hidden;">
      <div style="background:#0f172a; padding:20px 24px; color:#f8fafc;">
        <div style="font-size:12px; letter-spacing:0.08em; text-transform:uppercase; color:#5eead4; font-weight:600;">Apex Supply Chain Platform</div>
        <div style="font-size:18px; font-weight:700; margin-top:4px;">Your One-Time Verification Code</div>
      </div>
      <div style="padding:24px;">
        <p style="margin:0 0 14px 0; font-size:14px; line-height:1.5;">
          Use the 6-digit verification code below to sign in or verify <strong>${params.recipientEmail}</strong>:
        </p>
        <div style="background:#f1f5f9; border:1px solid #cbd5e1; border-radius:8px; padding:16px; text-align:center; margin:18px 0;">
          <span style="font-family:'JetBrains Mono', monospace; font-size:30px; letter-spacing:8px; font-weight:700; color:#0f766e;">${params.otp}</span>
        </div>
        <p style="margin:0 0 10px 0; font-size:13px; color:#475569;">
          This code expires in <strong>${params.expiresMinutes} minutes</strong> and can only be used once.
        </p>
        <p style="margin:0 0 16px 0; font-size:12.5px; color:#64748b;">
          <strong>Security Notice:</strong> Never share this code with anyone. Apex Supply Chain staff will never ask for your verification code. If you did not request this email, you can safely ignore it.
        </p>
        <div style="border-top:1px solid #e2e8f0; padding-top:12px; font-size:12px; color:#64748b;">
          Need help? Contact support at <a href="mailto:${config.supportEmail}" style="color:#0f766e;">${config.supportEmail}</a>.
        </div>
      </div>
    </div>
  </div>
  `.trim();
}

export async function sendOtpEmail(params: { to: string; otp: string; expiresMinutes?: number }): Promise<EmailSendResult> {
  const expiresMinutes = params.expiresMinutes ?? 5;
  const subject = 'Your Apex Supply Chain Verification Code';
  const html = buildOtpEmailHtml({ otp: params.otp, recipientEmail: params.to, expiresMinutes });

  if (testTransport) {
    return testTransport({ to: params.to, subject, html, otpForTestOnly: params.otp });
  }

  if (!config.resendApiKey || !config.emailFrom) {
    return {
      delivered: false,
      status: 'PROVIDER_NOT_CONFIGURED',
      error: 'Email delivery service is not configured. Set RESEND_API_KEY and EMAIL_FROM in environment variables.',
    };
  }

  try {
    const resend = new Resend(config.resendApiKey);
    const { data, error } = await resend.emails.send({
      from: config.emailFrom,
      to: [params.to],
      subject,
      html,
    });
    if (error || !data?.id) {
      return {
        delivered: false,
        status: 'DELIVERY_FAILED',
        error: error?.message ?? 'Email provider rejected the verification email.',
      };
    }
    return {
      delivered: true,
      status: 'DELIVERED',
      providerMessageId: data.id,
    };
  } catch (err) {
    return {
      delivered: false,
      status: 'DELIVERY_FAILED',
      error: err instanceof Error ? err.message : 'Failed to reach email delivery provider.',
    };
  }
}
