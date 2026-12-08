// Consistent online copy of the engine database (safe while the engine runs), keeping the newest N.
//   node scripts/backup.mjs /var/lib/twinlatch/engine.db /var/backups/twinlatch 14
// The database only mirrors public chain data: it can always be rebuilt from START_BLOCK.
import { DatabaseSync, backup } from "node:sqlite";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

const [src, dir, keepArg] = process.argv.slice(2);
if (!src || !dir) { console.error("usage: backup.mjs <db> <dir> [keep=14]"); process.exit(2); }
const keep = Number(keepArg) || 14;
mkdirSync(dir, { recursive: true });
const name = `engine-${new Date().toISOString().slice(0, 10)}.db`;
const db = new DatabaseSync(src, { readOnly: true });
await backup(db, path.join(dir, name));
db.close();
const old = readdirSync(dir).filter((f) => /^engine-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().reverse().slice(keep);
for (const f of old) rmSync(path.join(dir, f));
console.log(`backup ${name} written, ${old.length} old removed`);
