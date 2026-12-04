import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import config from '../config.js';

// One SQLite file (or :memory: in tests) for every A4 module: accounts, services,
// queues, history, and notifications. schema.sql is applied on first open.
let database;

export function getDatabase() {
  if (!database) {
    const path = config.databasePath === ':memory:' ? ':memory:' : resolve(config.databasePath);
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    database = new DatabaseSync(path);
    database.exec('PRAGMA foreign_keys = ON');
    database.exec(readFileSync(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8'));
    ensureReportingTimestampColumns(database);
  }
  return database;
}

function ensureReportingTimestampColumns(db) {
  const columns = [
    ['queue_entries', 'service_started_at'],
    ['queue_entries', 'served_at'],
    ['queue_history', 'service_started_at'],
    ['queue_history', 'served_at'],
  ];

  for (const [table, column] of columns) {
    const existing = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!existing.some(item => item.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
    }
  }
}

export function closeDatabase() {
  database?.close();
  database = undefined;
}

// Runs fn inside one transaction so a multi-step change is saved completely or not at all.
export function transaction(fn) {
  const db = getDatabase();
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
