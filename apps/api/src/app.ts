import crypto from 'node:crypto';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { getDb, runMigrations } from './db/connection.js';
import { seedDatabase } from './db/seed.js';
import { registerRealtimeClient } from './domain/realtime.js';
import { AppError } from './domain/types.js';
import { loadSessionContext, SESSION_COOKIE_NAME, verifySessionToken } from './auth/session.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerControlTowerRoutes } from './routes/controlTower.js';
import { registerIntelligenceRoutes } from './routes/intelligence.js';
import { registerMasterRoutes } from './routes/master.js';
import { registerOperationsRoutes } from './routes/operations.js';
import { registerOrganizationRoutes } from './routes/organizations.js';
import { registerSearchRoutes } from './routes/search.js';
import { registerV1ModuleRoutes } from './routes/v1Modules.js';

export function buildApp(customDb?: DatabaseSync): FastifyInstance {
  const db = customDb ?? getDb();
  if (!customDb) {
    runMigrations(db);
    seedDatabase(db);
  }

  const app = Fastify({ logger: false });

  app.register(cors, {
    origin: config.webOrigin,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'Idempotency-Key', 'X-Correlation-Id'],
  });

  app.register(cookie);
  app.register(websocket);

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
      db.prepare('SELECT 1 AS ok').get();
      return { status: 'ok', service: 'supply-chain-pilot-api', version: '1.0.0', asOf: config.demoAsOf };
    } catch {
      throw new AppError(503, 'DB_UNAVAILABLE', 'Database dependency unavailable.');
    }
  });

  app.register(async (wsApp) => {
    wsApp.get('/api/v1/ws', { websocket: true }, (socket, req) => {
      try {
        const token = req.cookies?.[SESSION_COOKIE_NAME];
        const payload = verifySessionToken(token);
        if (!payload) {
          socket.close(1008, 'Authentication required');
          return;
        }
        const ctx = loadSessionContext(db, payload.userId, payload.orgId, payload.csrfToken);
        registerRealtimeClient(socket, ctx.orgId, ctx.userId);
      } catch {
        socket.close(1008, 'Unauthorized');
      }
    });
  });

  app.get('/api/v1/openapi.json', async () => ({
    openapi: '3.0.3',
    info: {
      title: 'Supply Chain Management & Risk Intelligence Platform V1.0 API',
      version: '1.0.0',
      description: 'Enterprise supply chain control tower API with 6 V1.0 roles, granular RBAC, companies/GSTIN/projects, PR/RFQ/quotations, WMS, TMS/fleet, WebSocket events, and CSV/Excel/PDF reporting.',
    },
    servers: [{ url: '/api/v1' }],
    paths: {
      '/health': { get: { summary: 'Health check' } },
      '/ws': { get: { summary: 'Authenticated WebSocket live event stream' } },
      '/auth/login': { post: { summary: 'Sign in with email & password' } },
      '/auth/register': { post: { summary: 'User registration (Gov accounts require admin approval)' } },
      '/auth/verify-email': { post: { summary: 'Verify email token' } },
      '/auth/forgot-password': { post: { summary: 'Request password reset token' } },
      '/auth/reset-password': { post: { summary: 'Reset password with token' } },
      '/auth/profile': { patch: { summary: 'Update profile & MFA toggle' } },
      '/auth/login-history': { get: { summary: 'View login history' } },
      '/companies': { get: { summary: 'List registered companies & branches' }, post: { summary: 'Register company with GSTIN validation' } },
      '/companies/{id}/verify': { post: { summary: 'Verify/Reject/Suspend company workflow' } },
      '/projects': { get: { summary: 'List scoped projects' }, post: { summary: 'Create project' } },
      '/signals': { get: { summary: 'List external weather/price/economic signals' }, post: { summary: 'Record external signal' } },
      '/purchase-requests': { get: { summary: 'List PRs' }, post: { summary: 'Create PR' } },
      '/rfqs': { get: { summary: 'List RFQs & supplier quotations' } },
      '/rfqs/{id}/award': { post: { summary: 'Award quotation & create GST PO' } },
      '/warehouses': { get: { summary: 'List warehouses, zones, rack/bins & activities' } },
      '/fleet': { get: { summary: 'List transporters, vehicles, drivers & routes' } },
      '/reports/exports': { post: { summary: 'Generate scoped CSV, Excel (.xlsx), or PDF (.pdf) report' } },
    },
  }));

  registerAuthRoutes(app, db);
  registerOrganizationRoutes(app, db);
  registerSearchRoutes(app, db);
  registerMasterRoutes(app, db);
  registerOperationsRoutes(app, db);
  registerControlTowerRoutes(app, db);
  registerIntelligenceRoutes(app, db);
  registerV1ModuleRoutes(app, db);

  return app;
}
