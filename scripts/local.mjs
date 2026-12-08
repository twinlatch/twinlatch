// One command to try Twinlatch on this computer: local test chain + contract + engine + site.
// Nothing here touches a public network or real funds.
//   npm run local            fresh vault with a short demo history
//   npm run local -- --empty fresh vault with no history
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const win = process.platform === "win32";
const npm = win ? "npm.cmd" : "npm";
const PORT = process.env.PORT || "8796";
const empty = process.argv.includes("--empty");

function run(cwd, args, label) {
  const r = spawnSync(npm, args, { cwd: path.join(root, cwd), stdio: "inherit", shell: win });
  if (r.status !== 0) { console.error(`\n✗ ${label} failed`); process.exit(1); }
}

// 0. the site port must be free (a previous run that was killed can leave its engine behind)
const busy = await new Promise((res) => { const t = net.createServer().once("error", () => res(true)).once("listening", () => t.close(() => res(false))).listen(Number(PORT), "127.0.0.1"); });
if (busy) {
  console.error(`
✗ port ${PORT} is already in use, probably by an earlier Twinlatch run.`);
  console.error(win ? `  Find it:  netstat -ano | findstr :${PORT}   then stop it:  taskkill /PID <pid> /F` : `  Find it:  lsof -i :${PORT}   then stop it:  kill <pid>`);
  console.error(`  Or use another port:  PORT=8797 npm run local
`);
  process.exit(1);
}

// 1. dependencies (first run only) and builds
for (const d of ["sdk", "contracts", "engine", "web"]) if (!existsSync(path.join(root, d, "node_modules"))) { console.log(`• installing ${d}…`); run(d, ["install", "--silent"], `${d} install`); }
console.log("• compiling the contract…"); run("contracts", ["exec", "--", "hardhat", "compile"], "compile");
console.log("• building the site…"); run("web", ["run", "-s", "build"], "web build");

// 2. local chain (Hardhat node, 1 block per second) + fresh vault
const { startNode, deployAndPlay } = await import(pathToFileURL(path.join(root, "engine", "scripts", "devnet.mjs")).href);
console.log("• starting the local chain on :8545…");
const node = await startNode();
const chain = await deployAndPlay({ scenario: !empty });
console.log(`• vault deployed at ${chain.vault} (block ${chain.startBlock})`);

// 3. engine + site
const env = { ...process.env, PORT, RPC_URL: "http://127.0.0.1:8545", CHAIN_ID: "31337", VAULT_ADDRESS: chain.vault, START_BLOCK: String(chain.startBlock), DEV_TOKEN: chain.token,
  DB_PATH: path.join(root, "engine", "data", `local-${chain.vault.slice(2, 10).toLowerCase()}.db`), DEV_RPC_PROXY: "1", CONFIRMATIONS: "0", OFFLINE: process.env.OFFLINE || "", PARENT_PID: String(process.pid) };
const engine = spawn(process.execPath, ["src/main.mjs"], { cwd: path.join(root, "engine"), env, stdio: ["ignore", "inherit", "inherit"] });

// On Windows the node was started through a shell: kill the whole tree, not just the shell.
const killTree = (child) => { if (!child || child.exitCode !== null) return; if (win) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" }); else child.kill(); };
const pidFile = path.join(root, "engine", "data", "local.pid");
mkdirSync(path.dirname(pidFile), { recursive: true });
writeFileSync(pidFile, String(process.pid));
const stop = () => { killTree(engine); killTree(node); rmSync(pidFile, { force: true }); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
engine.on("exit", (c) => { console.error(`engine stopped (${c})`); killTree(node); process.exit(c ?? 1); });

setTimeout(() => console.log(`
  ✓ Twinlatch is running locally (test chain, no real money)

    Site      http://127.0.0.1:${PORT}/
    App       http://127.0.0.1:${PORT}/app/

  To try it with your own wallet (MetaMask, Rabby, Brave Wallet):
    1. Open the App and press "Connect wallet", then accept "add network" (chain 31337, RPC http://127.0.0.1:8545).
    2. Press "Get test funds": 10 ETH and 1,000 tUSD. They have no value and only exist on this computer.
    3. Deposit, save the record file, then withdraw with it.
  Restarting this command makes a NEW vault; old record files will not match it.
  If the wallet complains about a nonce after a restart, reset its activity for this network.

  Ctrl+C to stop (or, from another terminal: npm run local:stop).
`), 2500);
