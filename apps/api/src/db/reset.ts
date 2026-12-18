import fs from 'node:fs';
import { config } from '../config.js';
import { openDatabase, runMigrations } from './connection.js';
import { seedDatabase } from './seed.js';

if (config.databaseUrl) {
  throw new Error('reset:db is restricted to local SQLite development. Refusing to wipe remote DATABASE_URL.');
}

if (fs.existsSync(config.sqliteDbPath)) {
  fs.unlinkSync(config.sqliteDbPath);
}
const db = openDatabase(config.sqliteDbPath);
await runMigrations(db);
const result = await seedDatabase(db);
console.log('Database reset & seeded:', result);
await db.close();
