import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS challenges (
      digest TEXT PRIMARY KEY, wallet TEXT NOT NULL, origin TEXT NOT NULL, expiry INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS challenge_wallet ON challenges(wallet);
    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY, wallet TEXT NOT NULL, expiry INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS requests (
      scope TEXT NOT NULL, subject TEXT NOT NULL, window INTEGER NOT NULL, count INTEGER NOT NULL,
      PRIMARY KEY (scope, subject, window)
    );
    CREATE TABLE IF NOT EXISTS enrollment (
      network TEXT NOT NULL, wallet TEXT NOT NULL, invite TEXT NOT NULL,
      funded INTEGER NOT NULL, grant TEXT NOT NULL, sweep TEXT, sweep_hash TEXT, sweep_raw TEXT,
      completed INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (network, wallet), UNIQUE (network, invite)
    );
    CREATE TABLE IF NOT EXISTS operator_operations (
      network TEXT NOT NULL, wallet TEXT NOT NULL, purpose TEXT NOT NULL, sender TEXT NOT NULL,
      nonce INTEGER NOT NULL, raw TEXT NOT NULL, hash TEXT NOT NULL,
      PRIMARY KEY (network, wallet, purpose), UNIQUE (network, sender, nonce)
    );
    CREATE TABLE IF NOT EXISTS quotes (
      network TEXT NOT NULL, digest TEXT NOT NULL, wallet TEXT NOT NULL,
      action TEXT NOT NULL, expiry INTEGER NOT NULL, nonce TEXT NOT NULL,
      PRIMARY KEY (network, digest)
    );
    CREATE INDEX IF NOT EXISTS quotes_wallet ON quotes(network, wallet);
    CREATE TABLE IF NOT EXISTS operations (
      network TEXT NOT NULL, hash TEXT NOT NULL, wallet TEXT NOT NULL, action TEXT NOT NULL,
      raw TEXT NOT NULL, nonce TEXT NOT NULL, record TEXT NOT NULL, updated INTEGER NOT NULL,
      status TEXT NOT NULL, last_attempt INTEGER NOT NULL,
      PRIMARY KEY (network, hash)
    );
    CREATE INDEX IF NOT EXISTS operations_wallet ON operations(network, wallet, updated);
    CREATE UNIQUE INDEX IF NOT EXISTS operations_pending_nonce ON operations(network, wallet, nonce) WHERE status='pending';
    CREATE TABLE IF NOT EXISTS receipts (
      network TEXT NOT NULL, hash TEXT NOT NULL, wallet TEXT NOT NULL,
      record TEXT NOT NULL, block INTEGER NOT NULL, canonical_approval INTEGER NOT NULL,
      settlement TEXT, PRIMARY KEY(network, hash)
    );
    CREATE INDEX IF NOT EXISTS receipts_wallet ON receipts(network, wallet, block);
    CREATE TABLE IF NOT EXISTS registrations (
      network TEXT NOT NULL, wallet TEXT NOT NULL, PRIMARY KEY(network, wallet)
    );
    CREATE TABLE IF NOT EXISTS rule_keys (
      network TEXT NOT NULL, target TEXT NOT NULL, selector TEXT NOT NULL,
      PRIMARY KEY(network, target, selector)
    );
    CREATE TABLE IF NOT EXISTS cursors (
      network TEXT PRIMARY KEY, block INTEGER NOT NULL
    );
  `);
  return db;
}

export function inTransaction<T>(db: DatabaseSync, apply: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = apply();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const globalCache = globalThis as typeof globalThis & { welcomeDatabase?: { path: string; db: DatabaseSync } };

export function database(path: string): DatabaseSync {
  if (globalCache.welcomeDatabase?.path === path) return globalCache.welcomeDatabase.db;
  const db = openDatabase(path);
  globalCache.welcomeDatabase = { path, db };
  return db;
}
