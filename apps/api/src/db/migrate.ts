import { getDb, runMigrations } from './connection.js';

const db = getDb();
const applied = runMigrations(db);
console.log(
  applied.length > 0
    ? `Applied migrations: ${applied.join(', ')}`
    : 'All migrations already applied.'
);
