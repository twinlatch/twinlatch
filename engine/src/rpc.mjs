// Minimal JSON-RPC client for the public Robinhood Chain node: one request at a time with a minimum gap
// (the node answers 429 above ~4 req/s), retries with backoff, and eth_getLogs range splitting.
import { config } from "./config.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One gate for every client in the process: the node limits per IP, not per client. Lower priority numbers go
// first (the live tail before page requests, page requests before background scans). RPC_GLOBAL_GAP_MS=0 turns it off.
const gate = { last: 0, busy: false, queue: [], seq: 0 };
function acquire(priority) {
  if (!config.rpcGlobalGapMs) return Promise.resolve();
  return new Promise((res) => {
    gate.queue.push({ priority, seq: gate.seq++, res });
    gate.queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
    pump();
  });
}
async function pump() {
  if (gate.busy) return;
  gate.busy = true;
  while (gate.queue.length) {
    const wait = gate.last + config.rpcGlobalGapMs - Date.now();
    if (wait > 0) await sleep(wait);
    gate.last = Date.now();
    gate.queue.shift().res();
  }
  gate.busy = false;
}
export const rpcGateDepth = () => gate.queue.length;
// for raw batch requests made outside makeRpc: take one gate turn per item
export async function rpcTurns(n, priority = 4) { for (let i = 0; i < n; i++) await acquire(priority); }

export function makeRpc({ url = config.rpcUrl, minGapMs = config.rpcMinGapMs, fetchImpl = fetch, priority = 2 } = {}) {
  let chain = Promise.resolve();
  let last = 0;
  let nextId = 0;
  const stats = { calls: 0, errors: 0, retries: 0 };

  async function once(method, params) {
    const wait = last + minGapMs - Date.now();
    if (wait > 0) await sleep(wait);
    if (fetchImpl === fetch) await acquire(priority);
    last = Date.now();
    stats.calls++;
    const r = await fetchImpl(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method, params }),
      signal: AbortSignal.timeout(30_000),
    });
    if (r.status === 429 || r.status >= 500) { const e = new Error(`HTTP ${r.status}`); e.retry = true; throw e; }
    const j = await r.json();
    if (j.error) { const e = new Error(j.error.message || "rpc error"); e.code = j.error.code; throw e; }
    return j.result;
  }

  async function call(method, params = []) {
    const run = async () => {
      for (let i = 0; ; i++) {
        try { return await once(method, params); } catch (e) {
          const transient = e.retry || e.name === "TimeoutError" || e.name === "TypeError" || /fetch failed|ECONN|socket/i.test(e.message);
          if (!transient || i >= 5) { stats.errors++; throw e; }
          stats.retries++;
          await sleep(800 * 2 ** i);
        }
      }
    };
    const p = chain.then(run, run);
    chain = p.catch(() => {});
    return p;
  }

  const TOO_BIG = /exceed|too many|block range|are allowed|response size|limit|narrow/i;
  // the public node allows at most 10,000,000 blocks per eth_getLogs: chunk up front instead of failing first
  const MAX_SPAN = 10_000_000;
  // budget (optional): { maxLogs, deadline } shared across the sub-calls; exceeding it throws an error with .budget = true
  async function getLogs(filter, from, to, budget = null) {
    const spend = (logs) => {
      if (!budget) return logs;
      budget.seen = (budget.seen || 0) + logs.length;
      if ((budget.maxLogs && budget.seen > budget.maxLogs) || (budget.deadline && Date.now() > budget.deadline)) throw Object.assign(new Error("log budget exceeded"), { budget: true });
      return logs;
    };
    if (budget?.deadline && Date.now() > budget.deadline) throw Object.assign(new Error("log budget exceeded"), { budget: true });
    if (to - from + 1 > MAX_SPAN) {
      let out = [];
      for (let a = from; a <= to; a += MAX_SPAN) out = out.concat(await getLogs(filter, a, Math.min(to, a + MAX_SPAN - 1), budget));
      return out;
    }
    let logs;
    try {
      logs = await call("eth_getLogs", [{ ...filter, fromBlock: hex(from), toBlock: hex(to) }]);
    } catch (e) {
      if (to <= from || !TOO_BIG.test(e.message)) throw e;
      const mid = Math.floor((from + to) / 2);
      const a = await getLogs(filter, from, mid, budget);
      const b = await getLogs(filter, mid + 1, to, budget);
      return a.concat(b);
    }
    return spend(logs);
  }

  return { call, getLogs, stats, blockNumber: async () => parseInt(await call("eth_blockNumber"), 16) };
}

export const hex = (n) => "0x" + Number(n).toString(16);
