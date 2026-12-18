import { buildApp } from './app.js';
import { config } from './config.js';

async function main() {
  const app = await buildApp();
  await app.listen({ port: config.port, host: '0.0.0.0' });
  console.log(`Supply Chain Pilot API listening on http://localhost:${config.port}`);
}

main().catch((err) => {
  console.error('Failed to start API server:', err);
  process.exit(1);
});
