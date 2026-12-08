// Stops a running `npm run local` (launcher, engine and the test chain it started), and nothing else.
import { readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pidFile = path.join(root, "engine", "data", "local.pid");
let pid;
try { pid = Number(readFileSync(pidFile, "utf8")); } catch { console.log("Twinlatch is not running locally (no pid file)."); process.exit(0); }
if (!Number.isInteger(pid) || pid <= 0) { rmSync(pidFile, { force: true }); process.exit(0); }
if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
else { try { process.kill(-pid); } catch { try { process.kill(pid); } catch {} } }
rmSync(pidFile, { force: true });
console.log(`stopped the local Twinlatch run (pid ${pid}).`);
