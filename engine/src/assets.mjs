// Asset metadata and prices. Symbols/decimals come from the token contract itself; stock-token list and quotes
// from Robinhood's public registry; ETH/USD from CoinGecko. Anything we cannot source stays null (shown as "—").
import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";

export const NATIVE = "0x0000000000000000000000000000000000000000";
const erc20 = parseAbi(["function symbol() view returns (string)", "function name() view returns (string)", "function decimals() view returns (uint8)"]);
// Robinhood's registry serves one generic image for every stock token; company logos come from FMP by US ticker.
// Checked earlier against all tokens: these three were wrong/unclear there and get the ticker lettermark instead.
const LOGO_SKIP = new Set(["MOD", "OKLO", "TSEM"]);
const companyLogo = (s) => (LOGO_SKIP.has(s) || !/^[A-Z0-9.]{1,10}$/.test(s) ? null : `https://financialmodelingprep.com/image-stock/${encodeURIComponent(s)}.png`);
const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : null; };

async function getJson(url, fetchImpl = fetch) {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(15000), headers: { accept: "application/json", "user-agent": "twinlatch-engine/0.1" } });
  if (!r.ok) throw new Error(`${new URL(url).host} -> HTTP ${r.status}`);
  return r.json();
}

export function makeAssets({ db, rpc, config, fetchImpl = fetch, log = () => {} }) {
  const up = db.prepare(`INSERT INTO assets (address, symbol, name, decimals, logo, kind, usd, usd_ts, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(address) DO UPDATE SET symbol = COALESCE(excluded.symbol, symbol), name = COALESCE(excluded.name, name),
    decimals = COALESCE(excluded.decimals, decimals), logo = COALESCE(excluded.logo, logo), kind = COALESCE(excluded.kind, kind),
    usd = COALESCE(excluded.usd, usd), usd_ts = COALESCE(excluded.usd_ts, usd_ts), updated = excluded.updated`);
  const get = db.prepare("SELECT * FROM assets WHERE address = ?");
  up.run(NATIVE, "ETH", "Ether", 18, "/assets/eth.svg", "native", null, null, Date.now());
  const stocks = new Map(); // address -> {symbol, name, logo, multiplier}

  async function readToken(address) {
    const call = async (fn) => {
      const data = encodeFunctionData({ abi: erc20, functionName: fn });
      const res = await rpc.call("eth_call", [{ to: address, data }, "latest"]);
      return decodeFunctionResult({ abi: erc20, functionName: fn, data: res });
    };
    // a revert or undecodable answer means "not an ERC-20"; a network/RPC failure is thrown so it is retried later
    const notToken = (e) => /revert|decode|returned no data|invalid/i.test(String(e?.shortMessage || e?.message || e)) ? null : Promise.reject(e);
    const [symbol, name, decimals] = await Promise.all([call("symbol").catch(() => null), call("name").catch(() => null), call("decimals").catch(notToken)]);
    return { symbol: symbol ? String(symbol).slice(0, 24) : null, name: name ? String(name).slice(0, 64) : null, decimals: decimals == null ? null : Number(decimals) };
  }

  /** Metadata for a token, from cache or the chain. */
  // addresses known not to be ERC-20s (or in flight), so repeated lookups never reach the RPC again
  const misses = new Map(), inflight = new Map();
  async function ensure(address) {
    const a = address.toLowerCase();
    let row = get.get(a);
    if (row && row.decimals != null) return row;
    if ((misses.get(a) ?? 0) > Date.now()) return null;
    if (inflight.has(a)) return inflight.get(a);
    const p = load(a).catch((e) => { // RPC trouble: try again in a minute, not in an hour
      if (!e?.busy) misses.set(a, Date.now() + 60_000); throw e; }).finally(() => inflight.delete(a));
    inflight.set(a, p);
    return p;
  }
  async function load(a) {
    const t = await readToken(a);
    if (t.decimals == null || t.decimals > 36) { // not an ERC-20
      if (misses.size > 20_000) misses.clear();
      misses.set(a, Date.now() + 3_600_000);
      return null;
    }
    const s = stocks.get(a);
    up.run(a, t.symbol, s?.name ?? t.name, t.decimals, s?.logo ?? null, s ? "stock" : "token", null, null, Date.now());
    return get.get(a);
  }

  async function syncRegistry() {
    if (config.offline) return 0;
    const j = await getJson(`${config.rhApi}/assets`, fetchImpl);
    for (const x of j.assets || []) {
      const dep = (x.deployments || []).find((d) => Number(d.chainId) === 4663); // the registry only lists Robinhood Chain mainnet
      if (!dep?.contractAddress || !x.tokenSymbol || x.status !== "ASSET_STATUS_ACTIVE") continue;
      const address = dep.contractAddress.toLowerCase();
      const name = (x.tokenName || "").replace(/\s*•\s*Robinhood Token$/, "");
      stocks.set(address, { symbol: x.tokenSymbol, name, logo: companyLogo(x.tokenSymbol), multiplier: num(x.currentMultiplier) ?? 1 });
      up.run(address, x.tokenSymbol, name, null, companyLogo(x.tokenSymbol), "stock", null, null, Date.now());
    }
    return stocks.size;
  }

  async function syncPrices() {
    if (config.offline) return;
    const now = Date.now();
    try {
      const cg = await getJson("https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd", fetchImpl);
      const eth = num(cg?.ethereum?.usd);
      if (eth) db.prepare("UPDATE assets SET usd = ?, usd_ts = ? WHERE address = ?").run(eth, now, NATIVE);
    } catch (e) { log(`eth price: ${e.message}`); }
    try {
      const j = await getJson(`${config.rhApi}/prices`, fetchImpl);
      const bySym = new Map([...stocks].map(([a, s]) => [s.symbol, a]));
      const set = db.prepare("UPDATE assets SET usd = ?, usd_ts = ? WHERE address = ?");
      for (const q of j.quotes || []) {
        const a = bySym.get(q.tokenSymbol);
        const bid = num(q.tokenBid), ask = num(q.tokenAsk);
        if (!a || q.isTradingHalt || !(bid > 0 && ask > 0)) continue;
        const mid = (bid + ask) / 2;
        if ((ask - bid) / mid > 0.02) continue; // wide placeholder quotes are not a price
        set.run(mid, now, a);
      }
    } catch (e) { log(`stock prices: ${e.message}`); }
  }

  return { ensure, syncRegistry, syncPrices, stocks, get: (a) => get.get(a.toLowerCase()) };
}
