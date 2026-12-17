import { onStart, type Config } from '@netlify/server';
import { buildApp } from '../../apps/api/src/app.js';

export const config: Config = {
  path: '/api/*',
  includedFiles: ['../../apps/api/migrations/*.sql'],
};

onStart(async () => {
  const app = buildApp();
  await app.listen({ port: Number(process.env.PORT) || 4000, host: '0.0.0.0' });
});
