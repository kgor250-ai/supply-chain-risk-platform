import { config } from './config.js';
import { getDb, runMigrations } from './db/connection.js';
import { enqueueOutboxJob, processPendingJobs } from './domain/jobs.js';

async function main() {
  const db = await getDb();
  await runMigrations(db);

  console.log('Supply Chain Pilot Worker started (polling outbox_jobs; hourly risk catch-up enabled).');

  const tick = async () => {
    try {
      const processed = await processPendingJobs(db, 10);
      if (processed > 0) {
        console.log(`[worker] Processed ${processed} outbox job(s) at ${new Date().toISOString()}`);
      }
    } catch (err) {
      console.error('[worker] Job tick error:', err);
    }
  };

  setInterval(() => {
    const hourKey = new Date().toISOString().slice(0, 13);
    void enqueueOutboxJob(db, {
      orgId: 'org-apex-pilot',
      jobType: 'RISK_SCAN',
      dedupeKey: `hourly_risk_scan:${hourKey}`,
      correlationId: `cron:${hourKey}`,
      payload: { asOf: config.demoAsOf },
      createdBy: 'user-admin',
    }).then(() => tick());
  }, 60 * 60 * 1000);

  await tick();
  setInterval(() => {
    void tick();
  }, 2000);
}

main().catch((err) => {
  console.error('[worker] Fatal startup error:', err);
  process.exit(1);
});
