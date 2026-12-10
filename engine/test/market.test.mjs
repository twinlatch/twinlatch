import { test } from "node:test";
import assert from "node:assert/strict";
import { makeMarket } from "../src/market.mjs";

const CA = "0x4f648459c758bb175516dd927f9546e8812ff42b";
const POOL = "0x4ccbf23e79da87e5e60008116762e5272221e1fd";
const poolDoc = { data: { attributes: { address: POOL, name: "TWIN / WETH", base_token_price_usd: "0.0000062", fdv_usd: "6200", reserve_in_usd: "5600",
  volume_usd: { h24: "5200" }, price_change_percentage: { h1: "12.5", h24: "145.3" }, transactions: { h24: { buys: 85, sells: 47, unique_traders: 75 } },
  pool_created_at: "2026-12-10T16:05:39Z" }, relationships: { dex: { data: { id: "pons-v2" } } } } };
const ohlcv = { data: { attributes: { ohlcv_list: [[1796919300, 4, 5, 3, 4.5, 10], [1796919000, 3, 4, 2, 3.5, 9], [1796919600, 4.5, "x", 4, 5, 1]] } } };
const tokenPools = { data: [{ attributes: { address: "0xsmall", reserve_in_usd: "10" } }, { attributes: { address: POOL, reserve_in_usd: "5600" } }] };

function fakeFetch(routes, calls) {
  return async (url) => {
    calls.push(url);
    for (const [k, v] of Object.entries(routes)) if (url.includes(k)) return v === 429 ? { ok: false, status: 429 } : { ok: true, json: async () => v };
    return { ok: false, status: 404 };
  };
}

test("market: picks the deepest pool, maps fields, drops bad candles, sorts them", async () => {
  const calls = [];
  const { market } = makeMarket({ fetchImpl: fakeFetch({ "/ohlcv/": ohlcv, [`/tokens/${CA}/pools`]: tokenPools, [`/pools/${POOL}`]: poolDoc }, calls) });
  const m = await market(CA);
  assert.equal(m.pool, POOL);
  assert.equal(m.priceUsd, 0.0000062);
  assert.equal(m.liquidityUsd, 5600);
  assert.equal(m.change24hPct, 145.3);
  assert.equal(m.buys24h, 85);
  assert.equal(m.dex, "pons-v2");
  assert.deepEqual(m.candles.map((c) => c[0]), [1796919000, 1796919300]);
  assert.equal(m.source, "GeckoTerminal");
});

test("market: caches for the ttl, keeps the last good answer when the API fails", async () => {
  const calls = [];
  const routes = { "/ohlcv/": ohlcv, [`/pools/${POOL}`]: poolDoc };
  const { market } = makeMarket({ fetchImpl: fakeFetch(routes, calls), ttl: 50 });
  const a = await market(CA, POOL);
  const n = calls.length;
  await market(CA, POOL);
  assert.equal(calls.length, n, "second call inside the ttl hits the cache");
  routes[`/pools/${POOL}`] = 429;
  await new Promise((r) => setTimeout(r, 60));
  const b = await market(CA, POOL);
  assert.equal(b.priceUsd, a.priceUsd);
  assert.equal(b.stale, true);
});

test("market: no data at all is null, not a guess", async () => {
  const { market } = makeMarket({ fetchImpl: fakeFetch({}, []) });
  assert.equal(await market(CA), null);
  assert.equal(await market(null), null);
});
