import { buildApp } from './app.js';
import { config } from './config.js';

const app = buildApp();

app.listen({ port: config.port, host: '0.0.0.0' })
  .then(() => {
    console.log(`Supply Chain Pilot API listening on http://localhost:${config.port}`);
  })
  .catch((err) => {
    console.error('Failed to start API server:', err);
    process.exit(1);
  });
