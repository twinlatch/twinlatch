// Follows the vault's events from the chain and keeps accounts/balances in sync.
// Every row in the database can be traced back to a (block, logIndex, tx) on chain.
import { decodeEventLog, keccak256, toHex } from "viem";
const SEALED = keccak256(toHex("Sealed(bytes32)"));
import { vaultAbi } from "twinlatch";
import { tx, meta } from "./db.mjs";

const ZERO32 = "0x" + "00".repeat(32);
const lc = (a) => (a ? String(a).toLowerCase() : a);

export function decode(log) {
  const d = decodeEventLog({ abi: vaultAbi, data: log.data, topics: log.topics });
  return { name: d.eventName, args: d.args };
}

/** Apply one decoded event. Returns false when it was already applied (idempotent by block+logIndex). */
export function applyEvent(db, ev) {
  const { block, li, txHash, ts, name, args } = ev;
  // Parked/Claimed concern a recipient, not a vault account: they are stored under the recipient's address.
  const dep = lc(args.depositor ?? args.recipient);
  const row = { kind: name, asset: null, recipient: null, amount: null, nonce: null, intent: null, prev: null, next: null, replaceable_at: null };
  if (name === "CommitmentSet") Object.assign(row, { prev: args.previous, next: args.next, nonce: Number(args.nonce) });
  else if (name === "Deposited") Object.assign(row, { asset: lc(args.asset), amount: args.amount.toString() });
  else if (name === "Announced") Object.assign(row, { intent: args.intent, nonce: Number(args.nonce), replaceable_at: Number(args.replaceableAt) });
  else if (name === "Executed") Object.assign(row, { asset: lc(args.asset), recipient: lc(args.recipient), amount: args.amount.toString(), nonce: Number(args.nonce) });
  else if (name === "Parked") Object.assign(row, { asset: lc(args.asset), recipient: dep, amount: args.amount.toString() });
  else if (name === "Claimed") Object.assign(row, { asset: lc(args.asset), recipient: lc(args.to), amount: args.amount.toString() });
  else return false;

  const ins = db.prepare(`INSERT OR IGNORE INTO events (block, li, tx, ts, kind, depositor, asset, recipient, amount, nonce, intent, prev, next, replaceable_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(block, li, lc(txHash), ts, row.kind, dep, row.asset, row.recipient, row.amount, row.nonce, row.intent, row.prev, row.next, row.replaceable_at);
  if (!ins.changes) return false;

  if (name === "Parked" || name === "Claimed") {
    addTo(db, "claimable", "recipient", dep, row.asset, name === "Parked" ? args.amount : -args.amount);
    return true;
  }

  const acct = db.prepare("SELECT * FROM accounts WHERE depositor = ?").get(dep);
  if (!acct) db.prepare("INSERT INTO accounts (depositor, status, opened_ts, opened_block, last_ts) VALUES (?, 'active', ?, ?, ?)").run(dep, ts, block, ts);
  else db.prepare("UPDATE accounts SET last_ts = ? WHERE depositor = ?").run(ts, dep);

  if (name === "CommitmentSet") {
    const closed = args.next === ZERO32;
    // a reopened account (new first commitment after a close) starts a new life
    if (acct && acct.status === "closed" && !closed) db.prepare("UPDATE accounts SET opened_ts = ?, opened_block = ? WHERE depositor = ?").run(ts, block, dep);
    db.prepare("UPDATE accounts SET commitment = ?, nonce = ?, status = ? WHERE depositor = ?").run(closed ? null : args.next, Number(args.nonce), closed ? "closed" : "active", dep);
  } else if (name === "Deposited") {
    addBalance(db, dep, row.asset, args.amount);
  } else if (name === "Announced") {
    db.prepare("UPDATE accounts SET intent = ?, announced_ts = ?, announced_block = ?, replaceable_at = ? WHERE depositor = ?").run(args.intent, ts, block, Number(args.replaceableAt), dep);
  } else if (name === "Executed") {
    if (args.amount > 0n) addBalance(db, dep, row.asset, -args.amount);
    db.prepare("UPDATE accounts SET intent = NULL, announced_ts = NULL, announced_block = NULL, replaceable_at = NULL, moves = moves + 1 WHERE depositor = ?").run(dep);
  }
  return true;
}

const addBalance = (db, dep, asset, delta) => addTo(db, "balances", "depositor", dep, asset, delta);

// The chain cannot produce a negative balance; if the history is incomplete (START_BLOCK set too late) the row is
// clamped at zero and flagged instead of stopping the indexer for good.
function addTo(db, table, col, who, asset, delta) {
  const cur = BigInt(db.prepare(`SELECT amount FROM ${table} WHERE ${col} = ? AND asset = ?`).get(who, asset)?.amount ?? "0");
  let next = cur + delta;
  if (next < 0n) { meta.set(db, "warning", `negative ${table} for ${who} ${asset}: history before START_BLOCK is missing`); next = 0n; }
  if (next === 0n) db.prepare(`DELETE FROM ${table} WHERE ${col} = ? AND asset = ?`).run(who, asset);
  else db.prepare(`INSERT INTO ${table} (${col}, asset, amount) VALUES (?, ?, ?) ON CONFLICT(${col}, asset) DO UPDATE SET amount = excluded.amount`).run(who, asset, next.toString());
}

export function makeIndexer({ db, rpc, config, bus, log = () => {} }) {
  const state = { head: null, synced: null, lastTickAt: null, lastError: null, running: false };
  const tsCache = db.prepare("SELECT ts FROM block_ts WHERE block = ?");
  const tsPut = db.prepare("INSERT OR IGNORE INTO block_ts (block, ts) VALUES (?, ?)");

  async function blockTs(n) {
    const hit = tsCache.get(n);
    if (hit) return hit.ts;
    const b = await rpc.call("eth_getBlockByNumber", ["0x" + n.toString(16), false]);
    const ts = parseInt(b.timestamp, 16);
    tsPut.run(n, ts);
    return ts;
  }

  // The database must belong to this chain and this deployment. A local test chain restarted with the same vault
  // address, or a database copied from elsewhere, would otherwise skip every new event forever.
  // On a mismatch the derived tables are rebuilt from the chain; token metadata is kept.
  let identityChecked = false;
  async function checkIdentity(tip) {
    const anchorBlock = Math.max(0, Number(config.startBlock || 0));
    const b = anchorBlock <= tip ? await rpc.call("eth_getBlockByNumber", ["0x" + anchorBlock.toString(16), false]) : null;
    const id = `${config.chainId}:${config.vault}:${anchorBlock}:${b?.hash ?? "?"}`;
    const saved = meta.get(db, "identity");
    const synced = Number(meta.get(db, "synced") ?? -1);
    if ((saved && saved !== id) || synced > tip) {
      log(`index does not match the chain (${saved ? "different chain or deployment" : `synced ${synced} > head ${tip}`}): rebuilding it`);
      tx(db, () => {
        for (const t of ["events", "accounts", "claimable", "balances", "block_ts"]) db.prepare(`DELETE FROM ${t}`).run();
        db.prepare("DELETE FROM meta WHERE k IN ('synced', 'warning', 'deployTx')").run();
      });
      state.synced = null;
    }
    meta.set(db, "identity", id);
    identityChecked = true;
  }

  async function step() {
    if (!config.vault) return;
    const tip = await rpc.blockNumber();
    if (!identityChecked) await checkIdentity(tip);
    state.head = tip;
    const head = tip - (config.confirmations || 0); // stay a few blocks behind the tip: no reorg rewrites
    let from = Number(meta.get(db, "synced") ?? config.startBlock - 1) + 1;
    while (from <= head) {
      const to = Math.min(head, from + config.logChunk - 1);
      const logs = await rpc.getLogs({ address: config.vault }, from, to);
      logs.sort((a, b) => parseInt(a.blockNumber, 16) - parseInt(b.blockNumber, 16) || parseInt(a.logIndex, 16) - parseInt(b.logIndex, 16));
      const decoded = [];
      for (const l of logs) {
        if (l.topics?.[0] === SEALED) continue; // seals are cheap and carry nothing to index: skip before any lookup
        let d;
        try { d = decode(l); } catch { continue; } // not one of ours
        const block = parseInt(l.blockNumber, 16);
        const raw = l.blockTimestamp ? parseInt(l.blockTimestamp, 16) : 0;
        decoded.push({ block, li: parseInt(l.logIndex, 16), txHash: l.transactionHash, ts: raw > 0 ? raw : await blockTs(block), ...d });
      }
      const fresh = tx(db, () => {
        const out = decoded.filter((ev) => applyEvent(db, ev));
        meta.set(db, "synced", to);
        return out;
      });
      state.synced = to;
      for (const ev of fresh) bus?.emit("event", ev);
      if (decoded.length) log(`indexed ${decoded.length} events in ${from}..${to}`);
      from = to + 1;
    }
    state.synced = head;
    state.lastTickAt = Date.now();
  }

  async function loop() {
    state.running = true;
    while (state.running) {
      try { await step(); state.lastError = null; } catch (e) { state.lastError = e.message; log(`indexer: ${e.message}`); }
      await new Promise((r) => setTimeout(r, config.pollMs));
    }
  }
  return { state, step, start: () => loop(), stop: () => { state.running = false; } };
}
