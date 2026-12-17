import { config } from './config.js';
import { getDb, runMigrations } from './db/connection.js';
import { enqueueOutboxJob, processPendingJobs } from './domain/jobs.js';

const db = getDb();
runMigrations(db);

console.log('Supply Chain Pilot Worker started (polling outbox_jobs; hourly risk catch-up enabled).');

function tick() {
  try {
    const processed = processPendingJobs(db, 10);
    if (processed > 0) {
      console.log(`[worker] Processed ${processed} outbox job(s) at ${new Date().toISOString()}`);
    }
  } catch (err) {
    console.error('[worker] Job tick error:', err);
  }
}

// Hourly catch-up risk scan
setInterval(() => {
  const hourKey = new Date().toISOString().slice(0, 13);
  enqueueOutboxJob(db, {
    orgId: 'org-apex-pilot',
    jobType: 'RISK_SCAN',
    dedupeKey: `hourly_risk_scan:${hourKey}`,
    correlationId: `cron:${hourKey}`,
    payload: { asOf: config.demoAsOf },
    createdBy: 'user-admin',
  });
  tick();
}, 60 * 60 * 1000);

// Poll outbox every 2s
tick();
setInterval(tick, 2000);
