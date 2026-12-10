import { EventEmitter } from "node:events";
import { config } from "./config.mjs";
import { openDb } from "./db.mjs";
import { makeRpc } from "./rpc.mjs";
import { makeIndexer } from "./indexer.mjs";
import { makeAssets } from "./assets.mjs";
import { makeApi } from "./api.mjs";
import { makeToken } from "./token.mjs";

const log = (m) => console.log(`${new Date().toISOString()} ${m}`);
const db = openDb(config.dbPath);
const rpc = makeRpc({ priority: 1 }); // indexer: own queue, first at the shared gate
// Page requests get their own queue with a hard cap, so a flood of /api/wallet or /api/token lookups
// is refused with 503 instead of piling up in front of the indexer.
const apiRpcRaw = makeRpc({ priority: 3 });
let apiPending = 0;
const API_RPC_MAX = Number(process.env.API_RPC_MAX || 12);
const apiRpc = { ...apiRpcRaw, call(m, p) {
  if (apiPending >= API_RPC_MAX) return Promise.reject(Object.assign(new Error("busy"), { busy: true }));
  apiPending++;
  return apiRpcRaw.call(m, p).finally(() => { apiPending--; });
} };
const bus = new EventEmitter();
bus.setMaxListeners(50);
const assets = makeAssets({ db, rpc: apiRpc, config, log });
const indexer = makeIndexer({ db, rpc, config, bus, log });
if (config.devToken && config.chainId !== 4663) assets.ensure(config.devToken).catch(() => {});
// tokens whose metadata could not be read yet (RPC hiccup) are retried every few minutes
setInterval(() => {
  for (const { asset } of db.prepare("SELECT DISTINCT b.asset FROM balances b LEFT JOIN assets a ON a.address = b.asset WHERE b.asset != ? AND a.decimals IS NULL").all("0x0000000000000000000000000000000000000000")) assets.ensure(asset).catch(() => {});
}, 300_000).unref();
bus.on("event", (ev) => { if (ev.args?.asset && ev.args.asset !== "0x0000000000000000000000000000000000000000") assets.ensure(ev.args.asset).catch(() => {}); });
const token = makeToken({ db, config, rpc: apiRpc, assets, log });
const api = makeApi({ db, config, indexer, assets, bus, rpc: apiRpc, token, log });

api.server.listen(config.port, config.host, () => log(`api on http://${config.host}:${config.port} vault=${config.vault ?? "(not set)"} rpc=${(() => { try { return new URL(config.rpcUrl).host; } catch { return "(invalid)"; } })()}`));
async function refresh() {
  try { const n = await assets.syncRegistry(); if (n) log(`registry: ${n} stock tokens`); } catch (e) { log(`registry: ${e.message}`); }
  await assets.syncPrices();
}
refresh();
setInterval(() => assets.syncRegistry().catch((e) => log(`registry: ${e.message}`)), 6 * 3600_000).unref();
setInterval(() => assets.syncPrices(), 60_000).unref();
indexer.start();

for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { indexer.stop(); api.server.close(); db.close(); process.exit(0); });

// Local runs only: stop when the launcher that started us is gone (a killed launcher must not leave the port taken).
if (process.env.PARENT_PID) {
  const parent = Number(process.env.PARENT_PID);
  setInterval(() => { try { process.kill(parent, 0); } catch { log("launcher gone, stopping"); process.exit(0); } }, 2000).unref();
}
