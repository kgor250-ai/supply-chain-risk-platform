import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = import.meta.dirname
  ? import.meta.dirname
  : import.meta.url
    ? path.dirname(fileURLToPath(import.meta.url))
    : process.cwd();

const rootDir = path.resolve(currentDir, '../../../');
const isNetlifyRuntime =
  process.env.NETLIFY === 'true' ||
  Boolean(process.env.NETLIFY_SITE_ID) ||
  currentDir.startsWith('/opt/user') ||
  fs.existsSync('/opt/user');
const isVercelRuntime =
  process.env.VERCEL === '1' ||
  Boolean(process.env.VERCEL_ENV) ||
  Boolean(process.env.VERCEL_URL) ||
  currentDir.startsWith('/var/task') ||
  fs.existsSync('/var/task');
const isServerlessRuntime = isNetlifyRuntime || isVercelRuntime;

const candidateMigrations = [
  path.resolve(currentDir, '../migrations'),
  path.resolve(currentDir, '../../apps/api/migrations'),
  path.resolve(process.cwd(), 'apps/api/migrations'),
  '/opt/user/apps/api/migrations',
  '/var/task/apps/api/migrations',
];
const migrationsDir = candidateMigrations.find((p) => fs.existsSync(p)) ?? candidateMigrations[2];

const candidatePgMigrations = [
  path.resolve(currentDir, '../migrations_pg'),
  path.resolve(currentDir, '../../apps/api/migrations_pg'),
  path.resolve(process.cwd(), 'apps/api/migrations_pg'),
  '/var/task/apps/api/migrations_pg',
];
const pgMigrationsDir = candidatePgMigrations.find((p) => fs.existsSync(p)) ?? candidatePgMigrations[2];

const nodeEnv = process.env.NODE_ENV ?? 'development';
const isProduction = isServerlessRuntime || nodeEnv === 'production';

const appUrl = (
  process.env.APP_URL ??
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL}`
      : 'http://localhost:5173')
)
  .trim()
  .replace(/\/+$/, '');

export const config = {
  nodeEnv,
  isProduction,
  isVercelRuntime,
  isServerlessRuntime,
  port: Number(process.env.PORT ?? 4000),
  webOrigin: isServerlessRuntime ? true : (process.env.WEB_ORIGIN ?? 'http://localhost:5173'),
  appUrl,
  databaseUrl: (process.env.DATABASE_URL ?? '').trim(),
  sqliteDbPath: process.env.SQLITE_DB_PATH
    ? path.resolve(process.env.SQLITE_DB_PATH)
    : path.join(rootDir, 'data', 'pilot.db'),
  storageDir: process.env.STORAGE_DIR
    ? path.resolve(process.env.STORAGE_DIR)
    : isServerlessRuntime
      ? '/tmp/storage'
      : path.join(rootDir, 'data', 'storage'),
  sessionSecret: process.env.SESSION_SECRET ?? process.env.AUTH_SECRET ?? 'dev-local-pilot-session-secret-change-in-prod',
  otpSecret: process.env.OTP_SECRET ?? process.env.SESSION_SECRET ?? process.env.AUTH_SECRET ?? 'dev-local-pilot-otp-secret-change-in-prod',
  privilegedMfaCode: (process.env.PRIVILEGED_MFA_CODE ?? '123456').trim(),
  googleClientId: (process.env.GOOGLE_CLIENT_ID ?? '').trim(),
  googleClientSecret: (process.env.GOOGLE_CLIENT_SECRET ?? '').trim(),
  googleRedirectUri: (process.env.GOOGLE_REDIRECT_URI ?? `${appUrl}/api/v1/auth/google/callback`).trim(),
  gmailClientId: (process.env.GMAIL_CLIENT_ID ?? '').trim(),
  gmailClientSecret: (process.env.GMAIL_CLIENT_SECRET ?? '').trim(),
  gmailRefreshToken: (process.env.GMAIL_REFRESH_TOKEN ?? '').trim(),
  gmailSenderEmail: (process.env.GMAIL_SENDER_EMAIL ?? process.env.EMAIL_FROM ?? '').trim(),
  emailProvider: (process.env.EMAIL_PROVIDER ?? 'auto').trim().toLowerCase(),
  requireEmailOtp:
    process.env.REQUIRE_EMAIL_OTP === 'true'
      ? true
      : process.env.REQUIRE_EMAIL_OTP === 'false'
        ? false
        : nodeEnv === 'test' || Boolean((process.env.GMAIL_REFRESH_TOKEN ?? '').trim() || (process.env.RESEND_API_KEY ?? '').trim()),
  resendApiKey: (process.env.RESEND_API_KEY ?? '').trim(),
  emailFrom: (process.env.EMAIL_FROM ?? '').trim(),
  supportEmail: (process.env.SUPPORT_EMAIL ?? 'support@apex-supplychain.example').trim(),
  cookieSecure: process.env.COOKIE_SECURE === 'true' || isServerlessRuntime,
  defaultTimezone: process.env.DEFAULT_TIMEZONE ?? 'Asia/Kolkata',
  defaultCurrency: process.env.DEFAULT_CURRENCY ?? 'INR',
  demoAsOf: process.env.DEMO_AS_OF ?? '2026-12-15T07:20:00Z',
  // Demo authentication is strictly restricted to isolated development/test environments
  enableDemoLogin:
    (!isProduction && process.env.ENABLE_DEMO_LOGIN !== 'false') ||
    process.env.ALLOW_ISOLATED_DEMO_SANDBOX === 'true',
  migrationsDir,
  pgMigrationsDir,
};
