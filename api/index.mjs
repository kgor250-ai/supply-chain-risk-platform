import { buildApp } from '../apps/api/dist/app.js';

let readyAppPromise = null;

async function getApp() {
  if (!readyAppPromise) {
    readyAppPromise = buildApp()
      .then(async (app) => {
        await app.ready();
        return app;
      })
      .catch((err) => {
        readyAppPromise = null;
        throw err;
      });
  }
  return readyAppPromise;
}

export default async function handler(req, res) {
  try {
    const app = await getApp();
    app.server.emit('request', req, res);
  } catch (err) {
    const status = typeof err?.statusCode === 'number' ? err.statusCode : 503;
    const code = err?.code || 'SERVER_UNAVAILABLE';
    const message = err instanceof Error ? err.message : 'Service dependency not configured.';
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ code, message }));
  }
}
