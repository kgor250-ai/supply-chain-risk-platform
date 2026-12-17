import fs from 'node:fs';
import { config } from '../config.js';
import { openDatabase, runMigrations } from './connection.js';
import { seedDatabase } from './seed.js';

if (fs.existsSync(config.sqliteDbPath)) {
  fs.unlinkSync(config.sqliteDbPath);
}
const db = openDatabase(config.sqliteDbPath);
runMigrations(db);
const res = seedDatabase(db);
console.log('Database reset and seeded:', JSON.stringify(res));
