import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openDb(file) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
    -- every vault event, raw and decoded (amounts as decimal strings: they are uint256)
    CREATE TABLE IF NOT EXISTS events (
      block INTEGER NOT NULL, li INTEGER NOT NULL, tx TEXT NOT NULL, ts INTEGER, kind TEXT NOT NULL,
      depositor TEXT NOT NULL, asset TEXT, recipient TEXT, amount TEXT, nonce INTEGER, intent TEXT, prev TEXT, next TEXT,
      replaceable_at INTEGER, PRIMARY KEY (block, li)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS events_dep ON events(depositor, block);
    CREATE INDEX IF NOT EXISTS events_kind ON events(kind, block);
    CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
    -- current state per account, derived from the events
    CREATE TABLE IF NOT EXISTS accounts (
      depositor TEXT PRIMARY KEY, commitment TEXT, nonce INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL,
      opened_ts INTEGER, opened_block INTEGER, last_ts INTEGER, intent TEXT, announced_ts INTEGER, announced_block INTEGER,
      replaceable_at INTEGER, moves INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS accounts_status ON accounts(status);
    CREATE TABLE IF NOT EXISTS claimable (recipient TEXT, asset TEXT, amount TEXT NOT NULL, PRIMARY KEY (recipient, asset)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS balances (depositor TEXT, asset TEXT, amount TEXT NOT NULL, PRIMARY KEY (depositor, asset)) WITHOUT ROWID;
    -- token metadata (symbol/decimals from the chain, logo/price from the official registry)
    CREATE TABLE IF NOT EXISTS assets (
      address TEXT PRIMARY KEY, symbol TEXT, name TEXT, decimals INTEGER, logo TEXT, kind TEXT, usd REAL, usd_ts INTEGER, updated INTEGER);
    CREATE TABLE IF NOT EXISTS block_ts (block INTEGER PRIMARY KEY, ts INTEGER) WITHOUT ROWID;
  `);
  return db;
}

export function tx(db, fn) {
  db.exec("BEGIN");
  try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
}
export const meta = {
  get: (db, k) => db.prepare("SELECT v FROM meta WHERE k = ?").get(k)?.v ?? null,
  set: (db, k, v) => db.prepare("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, String(v)),
};
