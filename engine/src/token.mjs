// Project token: the CA the admin publishes, its burns and buybacks. Every number is read from the chain;
// the admin only points at transactions, the engine checks them (sender, token, amounts) before listing them.
import { createHash, randomBytes } from "node:crypto";
import { recoverMessageAddress } from "viem";
import { meta } from "./db.mjs";
import { NATIVE } from "./assets.mjs";
import { makeMarket } from "./market.mjs";

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const DEAD = "0x000000000000000000000000000000000000dead";
const SINKS = new Set([DEAD, NATIVE]); // 0x…dEaD and 0x0
const topicAddr = (t) => "0x" + String(t).slice(-40).toLowerCase();

export function migrateToken(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS token_moves (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('burn','buyback')),
    token TEXT NOT NULL,
    burn_tx TEXT NOT NULL UNIQUE,
    burn_to TEXT NOT NULL,
    burned TEXT NOT NULL,
    buy_tx TEXT UNIQUE,
    bought TEXT,
    eth_wei TEXT,
    eth_usd REAL,
    ts INTEGER NOT NULL,
    added INTEGER NOT NULL)`);
}

/** Tokens of `token` sent by `from` to 0x…dEaD or 0x0 in one receipt. */
export function burnFromReceipt(rc, token, from) {
  const t = token.toLowerCase(), f = from.toLowerCase();
  let amount = 0n, to = null;
  for (const l of rc.logs || []) {
    if (String(l.address).toLowerCase() !== t || l.topics?.[0] !== TRANSFER || l.topics.length < 3) continue;
    const a = topicAddr(l.topics[1]), b = topicAddr(l.topics[2]);
    if (a === f && SINKS.has(b)) { amount += BigInt(l.data); to = to && to !== b ? "mixed" : b; }
  }
  return { amount, to };
}

/** Tokens of `token` that reached `buyer` in one receipt (a DEX swap paid by the buyer). */
export function boughtFromReceipt(rc, token, buyer) {
  const t = token.toLowerCase(), b = buyer.toLowerCase();
  let amount = 0n;
  for (const l of rc.logs || []) {
    if (String(l.address).toLowerCase() !== t || l.topics?.[0] !== TRANSFER || l.topics.length < 3) continue;
    if (topicAddr(l.topics[2]) === b && topicAddr(l.topics[1]) !== b) amount += BigInt(l.data);
  }
  return amount;
}

export function makeToken({ db, config, rpc, assets, log = () => {}, market = config.offline ? async () => null : makeMarket({ log }).market }) {
  migrateToken(db);
  const admin = config.adminAddress || null;
  const call = (m, p) => Promise.race([rpc.call(m, p), new Promise((_, no) => setTimeout(() => no(new Error("rpc timeout")), 8000))]);
  const pad = (a) => a.slice(2).toLowerCase().padStart(64, "0");
  const ca = () => meta.get(db, "tokenCa") || config.tokenCa || null;

  // ---- admin auth: a one-time nonce, signed by the admin wallet, bound to the exact action + payload
  const nonces = new Map();
  function nonce() {
    const n = randomBytes(16).toString("hex");
    if (nonces.size > 200) for (const [k, v] of nonces) if (Date.now() - v > 600_000) nonces.delete(k);
    nonces.set(n, Date.now());
    return n;
  }
  const digest = (payload) => createHash("sha256").update(JSON.stringify(payload ?? {})).digest("hex").slice(0, 32);
  /** The exact text the admin wallet signs. */
  function message(action, payload, n) {
    return `Twinlatch admin\nAction: ${action}\nPayload: ${digest(payload)}\nNonce: ${n}\nSite: ${String(config.siteUrl || "local").replace(/\/+$/, "")}`;
  }
  async function verify(action, payload, n, signature) {
    if (!admin) return "no admin wallet is configured on the server";
    const t = nonces.get(String(n));
    if (!t || Date.now() - t > 600_000) return "login expired, sign again";
    nonces.delete(String(n)); // one use, even when the signature is wrong
    let who;
    try { who = await recoverMessageAddress({ message: message(action, payload, n), signature }); } catch { return "bad signature"; }
    return who.toLowerCase() === admin ? null : "this wallet is not the admin";
  }

  // ---- chain reads
  async function erc20(addr, sel, arg) {
    const r = await call("eth_call", [{ to: addr, data: sel + (arg ? pad(arg) : "") }, "latest"]);
    return r && r !== "0x" ? BigInt(r) : null;
  }
  let infoCache = null;
  async function info() {
    const c = ca();
    if (!c) return { ca: null };
    if (infoCache && infoCache.ca === c && Date.now() - infoCache.t < 15_000) return infoCache.v;
    const m = await assets.ensure(c);
    const pool = c === config.tokenCa ? config.tokenPool : null;
    const [supply, dead, zero, mk] = await Promise.all([erc20(c, "0x18160ddd"), erc20(c, "0x70a08231", DEAD), erc20(c, "0x70a08231", NATIVE),
      market(c, pool).catch(() => null)]);
    const rows = db.prepare("SELECT * FROM token_moves WHERE token = ? ORDER BY ts DESC, id DESC").all(c);
    // burns through burn() shrink totalSupply and leave no balance behind, so they are counted from the checked txs;
    // burns sent to 0x…dEaD or 0x0 are counted from those balances (which also include anyone else's burns)
    const viaBurnFn = rows.filter((x) => x.burn_to === "supply").reduce((s, x) => s + BigInt(x.burned), 0n);
    const burned = (dead ?? 0n) + (zero ?? 0n) + viaBurnFn;
    const minted = supply != null ? supply + viaBurnFn : null; // supply before burn() burns
    const ethUsd = assets.get(NATIVE)?.usd ?? null;
    const dec = m?.decimals ?? null;
    const u = (x) => (x == null || dec == null ? null : Number(BigInt(x) / 10n ** BigInt(dec)) + Number(BigInt(x) % 10n ** BigInt(dec)) / 10 ** dec);
    const moves = rows.map((x) => ({ id: x.id, kind: x.kind, burnTx: x.burn_tx, buyTx: x.buy_tx, burned: x.burned, burnedUnits: u(x.burned),
      bought: x.bought, boughtUnits: u(x.bought), eth: x.eth_wei != null ? Number(BigInt(x.eth_wei)) / 1e18 : null, usd: x.eth_usd, ts: x.ts,
      explorerBurn: config.explorer ? `${config.explorer}/tx/${x.burn_tx}` : null, explorerBuy: x.buy_tx && config.explorer ? `${config.explorer}/tx/${x.buy_tx}` : null }));
    const bb = moves.filter((x) => x.kind === "buyback");
    const v = {
      ca: c, symbol: m?.symbol ?? null, name: m?.name ?? null, decimals: dec, logo: m?.logo ?? null, priceUsd: m?.usd ?? null,
      totalSupply: supply?.toString() ?? null, totalSupplyUnits: u(supply),
      burned: burned.toString(), burnedUnits: u(burned), burnedPct: minted ? Number((burned * 1_000_000n) / minted) / 10_000 : null,
      buyback: { count: bb.length, eth: bb.reduce((s, x) => s + (x.eth ?? 0), 0), usd: bb.some((x) => x.usd != null) ? bb.reduce((s, x) => s + (x.usd ?? 0), 0) : null,
        tokensUnits: bb.reduce((s, x) => s + (x.burnedUnits ?? 0), 0) },
      market: mk, moves, ethUsd, admin, explorer: config.explorer ? `${config.explorer}/token/${c}` : null,
    };
    infoCache = { ca: c, t: Date.now(), v };
    return v;
  }

  async function receipt(hash) {
    const [rc, tx] = await Promise.all([call("eth_getTransactionReceipt", [hash]), call("eth_getTransactionByHash", [hash])]);
    if (!rc || !tx) return { error: "transaction not found (yet) on this chain" };
    if (rc.status !== "0x1") return { error: "that transaction failed on chain" };
    const blk = await call("eth_getBlockByNumber", [rc.blockNumber, false]);
    return { rc, tx, ts: blk ? parseInt(blk.timestamp, 16) : Math.floor(Date.now() / 1000) };
  }

  /** What a buy tx did: ETH the admin paid and tokens the admin received. Preview only, nothing stored. */
  async function checkBuy(hash) {
    const c = ca();
    if (!c) return { error: "publish the CA first" };
    if (!HASH.test(hash)) return { error: "not a transaction hash" };
    const r = await receipt(hash);
    if (r.error) return r;
    if (String(r.tx.from).toLowerCase() !== admin) return { error: "the buy was not sent by the admin wallet" };
    const bought = boughtFromReceipt(r.rc, c, admin);
    if (bought === 0n) return { error: "no tokens reached the admin wallet in that transaction" };
    const wei = BigInt(r.tx.value);
    if (wei === 0n) return { error: "the buy was not paid in ETH (paying with another token cannot be priced here)" };
    const m = assets.get(c), eth = Number(wei) / 1e18, ethUsd = assets.get(NATIVE)?.usd ?? null;
    return { buyTx: hash, ethWei: wei.toString(), bought: bought.toString(), boughtUnits: m?.decimals != null ? Number(bought) / 10 ** m.decimals : null, symbol: m?.symbol ?? null,
      eth, usd: ethUsd != null ? Math.round(eth * ethUsd * 100) / 100 : null, ethUsd, ts: r.ts };
  }

  async function checkBurn(hash) {
    const c = ca();
    if (!c) return { error: "publish the CA first" };
    if (!HASH.test(hash)) return { error: "not a transaction hash" };
    const r = await receipt(hash);
    if (r.error) return r;
    if (String(r.tx.from).toLowerCase() !== admin) return { error: "the burn was not sent by the admin wallet" };
    const b = burnFromReceipt(r.rc, c, admin);
    if (b.amount === 0n || b.to === "mixed") return { error: "no tokens were burned by the admin wallet in that transaction" };
    // Transfer to 0x0 from the token itself (burn()) shrinks totalSupply; to 0x…dEaD stays a balance
    return { burnTx: hash, burned: b.amount.toString(), burnTo: b.to === DEAD ? "dead" : "supply", ts: r.ts };
  }

  // ---- admin actions (called after verify())
  async function setCa(addr) {
    if (!ADDR.test(String(addr))) return { error: "not an address" };
    const a = addr.toLowerCase();
    const code = await call("eth_getCode", [a, "latest"]);
    if (!code || code === "0x") return { error: "no contract at that address on this chain" };
    const t = await assets.ensure(a);
    if (!t || t.decimals == null) return { error: "not an ERC-20 token" };
    meta.set(db, "tokenCa", a); infoCache = null;
    log(`admin: token CA set to ${a} (${t.symbol})`);
    return { ok: true, ca: a, symbol: t.symbol };
  }
  function clearCa() { db.prepare("DELETE FROM meta WHERE k = 'tokenCa'").run(); infoCache = null; log("admin: token CA cleared"); return { ok: true }; }

  async function record({ burnTx, buyTx }) {
    const c = ca();
    const b = await checkBurn(String(burnTx || ""));
    if (b.error) return b;
    if (db.prepare("SELECT 1 FROM token_moves WHERE burn_tx = ?").get(b.burnTx)) return { error: "that burn is already listed" };
    let buy = null;
    if (buyTx) {
      buy = await checkBuy(String(buyTx));
      if (buy.error) return buy;
      if (db.prepare("SELECT 1 FROM token_moves WHERE buy_tx = ?").get(buy.buyTx)) return { error: "that buy is already listed" };
      if (BigInt(b.burned) > BigInt(buy.bought)) return { error: "the burn is larger than what that buy received: list the extra as a plain burn" };
    }
    db.prepare("INSERT INTO token_moves (kind, token, burn_tx, burn_to, burned, buy_tx, bought, eth_wei, eth_usd, ts, added) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run(buy ? "buyback" : "burn", c, b.burnTx, b.burnTo, b.burned, buy?.buyTx ?? null, buy?.bought ?? null,
        buy?.ethWei ?? null,
        buy?.usd ?? null, b.ts, Math.floor(Date.now() / 1000));
    infoCache = null;
    log(`admin: listed ${buy ? "buyback" : "burn"} ${b.burnTx}`);
    return { ok: true };
  }
  function remove(id) {
    const n = db.prepare("DELETE FROM token_moves WHERE id = ?").run(Number(id)).changes;
    infoCache = null;
    return n ? { ok: true } : { error: "not found" };
  }

  return { info, nonce, message, verify, checkBuy, checkBurn, setCa, clearCa, record, remove, admin };
}
