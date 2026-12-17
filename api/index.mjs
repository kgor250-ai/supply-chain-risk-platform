import { buildApp } from '../apps/api/dist/app.js';

let readyAppPromise = null;

async function getApp() {
  if (!readyAppPromise) {
    const app = buildApp();
    readyAppPromise = app.ready().then(() => app);
  }
  return readyAppPromise;
}

export default async function handler(req, res) {
  const app = await getApp();
  app.server.emit('request', req, res);
}
