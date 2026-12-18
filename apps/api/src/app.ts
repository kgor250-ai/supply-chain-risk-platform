import crypto from 'node:crypto';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { config } from './config.js';
import type { DbClient } from './db/client.js';
import { getDb, runMigrations } from './db/connection.js';
import { seedDatabase } from './db/seed.js';
import { registerRealtimeClient } from './domain/realtime.js';
import { AppError } from './domain/types.js';
import { loadSessionContext, SESSION_COOKIE_NAME, validateSessionToken } from './auth/session.js';
import { isGoogleOAuthConfigured } from './auth/google.js';
import { getActiveEmailProvider, isAnyEmailProviderConfigured } from './services/email.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerControlTowerRoutes } from './routes/controlTower.js';
import { registerIntelligenceRoutes } from './routes/intelligence.js';
import { registerMasterRoutes } from './routes/master.js';
import { registerOnboardingRoutes } from './routes/onboarding.js';
import { registerOperationsRoutes } from './routes/operations.js';
import { registerOrganizationRoutes } from './routes/organizations.js';
import { registerSearchRoutes } from './routes/search.js';
import { registerV1ModuleRoutes } from './routes/v1Modules.js';

export async function buildApp(customDb?: DbClient): Promise<FastifyInstance> {
  const db = customDb ?? (await getDb());
  if (!customDb) {
    await runMigrations(db);
    // Never automatically seed or reset demo data during production serverless requests
    if (!(config.isProduction && db.dialect === 'postgres')) {
      await seedDatabase(db);
    }
  }

  const app = Fastify({ logger: false });

  await app.register(cors, {
    origin: config.webOrigin,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'Idempotency-Key', 'X-Correlation-Id'],
  });

  await app.register(cookie);
  await app.register(websocket);

  app.addHook('onRequest', async (req) => {
    const cid = (req.headers['x-correlation-id'] as string) || crypto.randomUUID();
    req.correlationId = cid;
  });

  app.setErrorHandler((err, req, reply) => {
    const requestId = req.correlationId ?? crypto.randomUUID();
    if (err instanceof AppError) {
      reply.code(err.statusCode).send({
        code: err.code,
        message: err.message,
        fieldErrors: err.fieldErrors ?? null,
        requestId,
      });
      return;
    }
    const status =
      typeof (err as { statusCode?: number }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
    reply.code(status).send({
      code: status === 400 ? 'BAD_REQUEST' : 'INTERNAL_ERROR',
      message: err instanceof Error ? err.message : 'Unexpected server error.',
      fieldErrors: null,
      requestId,
    });
  });

  app.get('/api/v1/health', async () => {
    try {
      await db.queryOne('SELECT 1 AS ok');
      return {
        status: 'ok',
        service: 'supply-chain-pilot-api',
        version: '3.1.0',
        dialect: db.dialect,
        emailConfigured: isAnyEmailProviderConfigured(),
        emailProvider: getActiveEmailProvider(),
        googleOAuthConfigured: isGoogleOAuthConfigured(),
        asOf: config.demoAsOf,
      };
    } catch {
      throw new AppError(503, 'DB_UNAVAILABLE', 'Database dependency unavailable.');
    }
  });

  await app.register(async (wsApp) => {
    wsApp.get('/api/v1/ws', { websocket: true }, async (socket, req) => {
      try {
        const token = req.cookies?.[SESSION_COOKIE_NAME];
        const payload = await validateSessionToken(db, token);
        if (!payload) {
          socket.close(1008, 'Authentication required');
          return;
        }
        const ctx = await loadSessionContext(db, payload.userId, payload.orgId, payload.csrfToken, payload.sid);
        if (ctx.orgId) {
          registerRealtimeClient(socket, ctx.orgId, ctx.userId);
        }
      } catch {
        socket.close(1008, 'Unauthorized');
      }
    });
  });

  app.get('/api/v1/openapi.json', async () => ({
    openapi: '3.0.3',
    info: {
      title: 'Supply Chain Management & Risk Intelligence Platform V3.0 API',
      version: '3.0.0',
      description:
        'Multi-tenant enterprise supply chain control tower API with Neon PostgreSQL, Passwordless Email OTP authentication, 7-step enterprise onboarding, isolated industry sample packs, RBAC, and CSV/Excel/PDF reporting.',
    },
    servers: [{ url: '/api/v1' }],
    paths: {
      '/health': { get: { summary: 'Health & database connectivity check' } },
      '/ws': { get: { summary: 'Authenticated WebSocket live event stream' } },
      '/auth/otp/request': { post: { summary: 'Request single-use 6-digit Email OTP' } },
      '/auth/otp/verify': { post: { summary: 'Verify 6-digit Email OTP and establish DB session' } },
      '/auth/logout': { post: { summary: 'Revoke current session' } },
      '/auth/logout-all': { post: { summary: 'Revoke all active user sessions' } },
      '/auth/profile': { patch: { summary: 'Update profile & MFA toggle' } },
      '/onboarding/state': { get: { summary: 'Get 7-step onboarding progress & choices' } },
      '/onboarding/draft': { post: { summary: 'Save onboarding wizard step draft' } },
      '/onboarding/submit': { post: { summary: 'Complete onboarding: create/join org + optional sample pack' } },
      '/admin/auth-activity': { get: { summary: 'Platform admin authentication attempt & session monitoring' } },
      '/companies': { get: { summary: 'List registered companies & branches' }, post: { summary: 'Register company with GSTIN validation' } },
      '/projects': { get: { summary: 'List scoped projects' }, post: { summary: 'Create project' } },
      '/signals': { get: { summary: 'List external weather/price/economic signals' }, post: { summary: 'Record external signal' } },
      '/purchase-requests': { get: { summary: 'List PRs' }, post: { summary: 'Create PR' } },
      '/rfqs': { get: { summary: 'List RFQs & supplier quotations' } },
      '/warehouses': { get: { summary: 'List warehouses, zones, rack/bins & activities' } },
      '/fleet': { get: { summary: 'List transporters, vehicles, drivers & routes' } },
      '/reports/exports': { post: { summary: 'Generate scoped CSV, Excel (.xlsx), or PDF (.pdf) report' } },
    },
  }));

  registerAuthRoutes(app, db);
  registerOnboardingRoutes(app, db);
  registerOrganizationRoutes(app, db);
  registerSearchRoutes(app, db);
  registerMasterRoutes(app, db);
  registerOperationsRoutes(app, db);
  registerControlTowerRoutes(app, db);
  registerIntelligenceRoutes(app, db);
  registerV1ModuleRoutes(app, db);

  return app;
}
