import { getDb, runMigrations } from './connection.js';

const db = getDb();
const applied = await runMigrations(db);
console.log(
  applied.length > 0
    ? `Applied ${db.dialect} migrations: ${applied.join(', ')}`
    : `All ${db.dialect} migrations already applied.`
);
await db.close();
