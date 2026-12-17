import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../../');

export const config = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 4000),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  sqliteDbPath: process.env.SQLITE_DB_PATH
    ? path.resolve(process.env.SQLITE_DB_PATH)
    : path.join(rootDir, 'data', 'pilot.db'),
  storageDir: process.env.STORAGE_DIR
    ? path.resolve(process.env.STORAGE_DIR)
    : path.join(rootDir, 'data', 'storage'),
  sessionSecret: process.env.SESSION_SECRET ?? 'dev-local-pilot-session-secret-change-in-prod',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  defaultTimezone: process.env.DEFAULT_TIMEZONE ?? 'Asia/Kolkata',
  defaultCurrency: process.env.DEFAULT_CURRENCY ?? 'INR',
  demoAsOf: process.env.DEMO_AS_OF ?? '2026-12-15T07:20:00Z',
  enableDemoLogin: process.env.ENABLE_DEMO_LOGIN !== 'false',
  migrationsDir: path.resolve(__dirname, '../migrations'),
};
