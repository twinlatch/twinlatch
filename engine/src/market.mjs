// Market data for the project token: price, liquidity, volume and recent candles of its main pool,
// read from GeckoTerminal's public API. One fetch per minute at most, shared by every visitor; when the API
// is down or rate limited the last good answer is kept and its age is reported, never a made-up number.

const API = "https://api.geckoterminal.com/api/v2";
const NETWORK = "robinhood";

export function makeMarket({ log = () => {}, fetchImpl = globalThis.fetch, ttl = 60_000 } = {}) {
  let cache = null; // { ca, t, v }
  let inflight = null;

  async function get(path) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const r = await fetchImpl(API + path, { headers: { accept: "application/json" }, signal: ctrl.signal });
      if (!r.ok) throw new Error(`geckoterminal ${r.status}`);
      return await r.json();
    } finally { clearTimeout(timer); }
  }

  async function load(ca, poolHint) {
    let pool = poolHint;
    if (!pool) {
      const p = await get(`/networks/${NETWORK}/tokens/${ca}/pools?page=1`);
      // the deepest pool is the market
      const best = (p.data || []).slice().sort((a, b) => Number(b.attributes?.reserve_in_usd || 0) - Number(a.attributes?.reserve_in_usd || 0))[0];
      if (!best) return null;
      pool = best.attributes.address;
    }
    const [pd, oh] = await Promise.all([
      get(`/networks/${NETWORK}/pools/${pool}`),
      get(`/networks/${NETWORK}/pools/${pool}/ohlcv/minute?aggregate=5&limit=288&currency=usd&token=base`),
    ]);
    const a = pd?.data?.attributes;
    if (!a) return null;
    const num = (x) => (x == null || x === "" || !Number.isFinite(Number(x)) ? null : Number(x));
    const candles = (oh?.data?.attributes?.ohlcv_list || []).map((c) => c.map(Number)).filter((c) => c.every(Number.isFinite)).sort((x, y) => x[0] - y[0]);
    const tx = a.transactions?.h24 || {};
    return {
      pool, name: a.name ?? null, dex: pd.data.relationships?.dex?.data?.id ?? null,
      priceUsd: num(a.base_token_price_usd), fdvUsd: num(a.fdv_usd), liquidityUsd: num(a.reserve_in_usd),
      volume24hUsd: num(a.volume_usd?.h24), change24hPct: num(a.price_change_percentage?.h24), change1hPct: num(a.price_change_percentage?.h1),
      buys24h: num(tx.buys), sells24h: num(tx.sells), traders24h: num(tx.unique_traders), createdAt: a.pool_created_at ?? null,
      candles: candles.map(([t, o, h, l, c]) => [t, o, h, l, c]),
      url: `https://www.geckoterminal.com/${NETWORK}/pools/${pool}`, source: "GeckoTerminal",
    };
  }

  /** Market data for `ca`, at most `ttl` old; stale data (with its age) when the API fails; null when never loaded. */
  async function market(ca, poolHint) {
    if (!ca) return null;
    const key = ca.toLowerCase();
    if (cache && cache.ca === key && Date.now() - cache.t < ttl) return { ...cache.v, fetchedAt: cache.t };
    if (!inflight) {
      inflight = load(key, poolHint)
        .then((v) => { if (v) cache = { ca: key, t: Date.now(), v }; return v; })
        .catch((e) => { log(`market: ${e.message}`); return null; })
        .finally(() => { inflight = null; });
    }
    await inflight;
    return cache && cache.ca === key ? { ...cache.v, fetchedAt: cache.t, stale: Date.now() - cache.t >= ttl } : null;
  }

  return { market };
}
