// All settings come from the environment; defaults target the public Robinhood Chain node.
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const int = (v, d) => (v == null || v === "" ? d : Number.parseInt(v, 10));
const addr = (v) => (v && /^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : null);

export const config = {
  port: int(env.PORT, 8796),
  host: env.HOST || "127.0.0.1",
  rpcUrl: env.RPC_URL || "https://rpc.mainnet.chain.robinhood.com",
  chainId: int(env.CHAIN_ID, 4663),
  // what browsers are told to add to their wallet: never a keyed/private RPC_URL
  // Shown to browsers: never derived from RPC_URL, which may carry a provider key.
  publicRpcUrl: env.PUBLIC_RPC_URL || (int(env.CHAIN_ID, 4663) === 4663 ? "https://rpc.mainnet.chain.robinhood.com" : "http://127.0.0.1:8545"),
  confirmations: int(env.CONFIRMATIONS, 2),
  vault: addr(env.VAULT_ADDRESS),
  startBlock: int(env.START_BLOCK, 0),
  dbPath: env.DB_PATH || path.join(here, "..", "data", "engine.db"),
  webDir: env.WEB_DIR || path.join(here, "..", "..", "web"),
  explorer: env.EXPLORER_URL ?? (int(env.CHAIN_ID, 4663) === 4663 ? "https://robinhoodchain.blockscout.com" : ""),
  rhApi: env.RH_API || "https://api.robinhood.com/rhj",
  pollMs: int(env.POLL_MS, 4000),
  logChunk: int(env.LOG_CHUNK, 500_000),
  rpcMinGapMs: int(env.RPC_MIN_GAP_MS, 120),
  rpcGlobalGapMs: int(env.RPC_GLOBAL_GAP_MS, 260),
  trustProxy: env.TRUST_PROXY === "1",
  siteUrl: env.SITE_URL || "",
  tokenCa: addr(env.TOKEN_CA), // the project token shown on the site; the admin panel can replace it
  tokenPool: addr(env.TOKEN_POOL), // its main pool (optional: found on GeckoTerminal when empty)
  adminAddress: addr(env.ADMIN_ADDRESS), // the only wallet that may publish the token CA and list burns/buybacks
  devToken: /^0x[0-9a-fA-F]{40}$/.test(env.DEV_TOKEN || "") ? env.DEV_TOKEN.toLowerCase() : null, // local test token (never on mainnet)
  devRpcProxy: env.DEV_RPC_PROXY === "1", // never on mainnet (also checked at use)
  offline: env.OFFLINE === "1", // tests: no outside calls (prices/registry)
};
export const CHAIN_ID = config.chainId;
