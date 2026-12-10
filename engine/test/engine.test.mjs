import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { openDb } from "../src/db.mjs";
import { applyEvent, makeIndexer } from "../src/indexer.mjs";
import { makeAssets } from "../src/assets.mjs";
import { makeApi, units } from "../src/api.mjs";
import { makeRpc } from "../src/rpc.mjs";
import { startNode, deployAndPlay } from "../scripts/devnet.mjs";
import { vaultAbi } from "twinlatch";

const Z = "0x" + "00".repeat(32);
const A = "0x00000000000000000000000000000000000000aa";
const ETH = "0x0000000000000000000000000000000000000000";
const B = "0x00000000000000000000000000000000000000bb";

test("units() is exact for large uint256 values", () => {
  assert.equal(units("1500000000000000000", 18), 1.5);
  assert.equal(units("1", 6), 0.000001);
  assert.equal(units(null, 18), null);
});

test("applyEvent: idempotent, parked/claimed, a broken history never stops the indexer", () => {
  const db = openDb(":memory:");
  const ev = (block, li, name, args) => ({ block, li, txHash: "0x" + String(block).padStart(64, "0"), ts: 1000 + block, name, args: { depositor: A, ...args } });
  assert.equal(applyEvent(db, ev(1, 0, "CommitmentSet", { previous: Z, next: "0x" + "11".repeat(32), nonce: 0n })), true);
  assert.equal(applyEvent(db, ev(1, 1, "Deposited", { asset: ETH, amount: 10n })), true);
  assert.equal(applyEvent(db, ev(1, 1, "Deposited", { asset: ETH, amount: 10n })), false, "replayed log is ignored");
  assert.equal(db.prepare("SELECT amount FROM balances").get().amount, "10");
  applyEvent(db, ev(2, 0, "Announced", { intent: "0x" + "22".repeat(32), nonce: 0n, link: "0x" + "44".repeat(32), replaceableAt: 99999n }));
  assert.ok(db.prepare("SELECT intent FROM accounts").get().intent);
  applyEvent(db, ev(3, 0, "CommitmentSet", { previous: "0x" + "11".repeat(32), next: "0x" + "33".repeat(32), nonce: 1n }));
  applyEvent(db, ev(3, 1, "Executed", { asset: ETH, recipient: B, amount: 10n, nonce: 0n }));
  const p = (block, li, name, args) => ({ block, li, txHash: "0x" + String(block).padStart(64, "0"), ts: 1000 + block, name, args });
  applyEvent(db, p(3, 2, "Parked", { recipient: B, asset: ETH, amount: 10n }));
  const acct = db.prepare("SELECT * FROM accounts").get();
  assert.equal(acct.status, "active");
  assert.equal(acct.intent, null);
  assert.equal(acct.moves, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM accounts").get().n, 1, "a parked recipient is not a vault account");
  assert.equal(db.prepare("SELECT amount FROM claimable WHERE recipient = ?").get(B).amount, "10");
  applyEvent(db, p(4, 0, "Claimed", { recipient: B, asset: ETH, to: A, amount: 10n }));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM claimable").get().n, 0);
  // an event that would go negative (history missing) is clamped and flagged, not thrown forever
  assert.equal(applyEvent(db, ev(5, 0, "Executed", { asset: ETH, recipient: A, amount: 1n, nonce: 1n })), true);
  assert.match(db.prepare("SELECT v FROM meta WHERE k = 'warning'").get().v, /negative/);
});

// ---- end to end against a local Hardhat node: real transactions, real logs
let node, chain, srv, base, db, indexer, rpc, config;
before(async () => {
  node = await startNode();
  chain = await deployAndPlay();
  db = openDb(":memory:");
  config = { vault: chain.vault.toLowerCase(), startBlock: chain.startBlock, logChunk: 3, chainId: 31337, explorer: "", offline: true, pollMs: 1000, webDir: new URL("../../web", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), trustProxy: false, confirmations: 0, publicRpcUrl: "https://public.example", siteUrl: "https://twinlatch.example/", devRpcProxy: true, rpcUrl: "http://127.0.0.1:8545" };
  rpc = makeRpc({ url: "http://127.0.0.1:8545", minGapMs: 0 });
  const bus = new EventEmitter();
  const assets = makeAssets({ db, rpc, config });
  indexer = makeIndexer({ db, rpc, config, bus });
  await indexer.step();
  const api = makeApi({ db, config, indexer, assets, bus, rpc });
  srv = api.server.listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => { srv?.close(); node?.kill(); });

const get = (p) => fetch(base + p).then(async (r) => ({ status: r.status, body: await r.json() }));

test("indexed totals equal the contract's own totals", async () => {
  const onChain = await chain.pc?.readContract?.({ address: chain.vault, abi: vaultAbi, functionName: "totalBalances", args: [ETH] });
  const s = (await get("/api/stats")).body;
  const eth = s.assets.find((a) => a.address === ETH);
  if (onChain != null) assert.equal(BigInt(eth.amount), onChain);
  assert.equal(eth.amount, "1350000000000000000"); // 1.5 + 0.25 + 0.05 - 0.4 - 0.05
  assert.deepEqual(s.accounts, { active: 3, closed: 0, total: 3 });
  assert.equal(s.parked[0].amount, "50000000000000000", "carol's refused transfer is parked");
  const c = (await get(`/api/account/${chain.rejecter}`)).body;
  assert.equal(c.exists, false);
  assert.equal(c.claimable[0].amount, "50000000000000000");
  assert.equal(s.pending, 1);
  assert.equal(s.allTime.executions, 2);
  assert.equal(s.tvlUsd, null, "no price source offline -> unknown, not zero");
});

test("account endpoint shows the pending announcement and the timeline", async () => {
  const { body } = await get("/api/activity?kind=Announced&limit=1");
  const who = body.items[0].depositor;
  const a = (await get(`/api/account/${who}`)).body;
  assert.equal(a.exists, true);
  assert.ok(a.pending && a.pending.secondsLeft > 86000);
  assert.ok(a.timeline.length >= 3);
  assert.equal((await get("/api/account/0x0000000000000000000000000000000000000001")).body.exists, false);
});

test("bad input is rejected, unknown routes 404", async () => {
  assert.equal((await get("/api/activity?kind=Nope")).status, 400);
  assert.equal((await get("/api/activity?depositor=xyz")).status, 400);
  assert.equal((await get("/api/nothing")).status, 404);
  const r = await fetch(base + "/api/stats", { method: "POST" });
  assert.equal(r.status, 405);
});

test("re-running the indexer adds nothing (no double counting)", async () => {
  const n = db.prepare("SELECT COUNT(*) n FROM events").get().n;
  await indexer.step();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM events").get().n, n);
});

test("an index from another chain or run is rebuilt, not trusted", async () => {
  const n = db.prepare("SELECT COUNT(*) n FROM events").get().n;
  const sums = db.prepare("SELECT asset, amount FROM balances ORDER BY depositor, asset").all();
  db.prepare("INSERT INTO meta (k, v) VALUES ('synced', '999999') ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(); // as after a chain restart
  db.prepare("UPDATE meta SET v = 'other' WHERE k = 'identity'").run();
  const again = makeIndexer({ db, rpc, config, bus: null });
  await again.step();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM events").get().n, n, "same events after the rebuild");
  assert.deepEqual(db.prepare("SELECT asset, amount FROM balances ORDER BY depositor, asset").all(), sums);
});

const status = (p) => new Promise((res) => http.get(base + p, (x) => { x.resume(); res(x.statusCode); }));

test("static: only the public site is served, never tooling or node_modules", async () => {
  assert.notEqual(await status("/..%2f..%2fpackage.json"), 200);
  assert.equal(await status("/package.json"), 404);
  assert.equal(await status("/build.mjs"), 404);
  assert.equal(await status("/node_modules/viem/package.json"), 404);
  assert.equal(await status("/src/app.mjs"), 404);
  assert.equal(await status("/%E0%A4%A"), 404, "malformed escapes do not crash");
  assert.equal(await status("/"), 200);
  assert.equal(await status("/app/"), 200);
  assert.equal(await status("/app"), 301);
});

const fetchPage = (p, headers = {}) => new Promise((res) => http.get(base + p, { headers }, (x) => { let b = ""; x.on("data", (c) => (b += c)); x.on("end", () => res({ status: x.statusCode, body: b, type: x.headers["content-type"] })); }));
const post = (p, body, headers) => new Promise((res) => { const r = http.request(base + p, { method: "POST", headers }, (x) => { x.resume(); res(x.statusCode); }); r.end(body); });

test("link previews get absolute URLs; unknown pages get the 404 page", async () => {
  const home = await fetchPage("/");
  assert.match(home.body, /<meta property="og:image" content="https:\/\/twinlatch\.example\/assets\/og\.png\?v=3">/);
  assert.doesNotMatch(home.body, /%SITE_URL%/);
  const nf = await fetchPage("/nope", { accept: "text/html" });
  assert.equal(nf.status, 404);
  assert.match(nf.type, /text\/html/);
  assert.equal((await fetchPage("/nope")).type.startsWith("application/json"), true);
});

test("wallet check: plain wallet, contract, EIP-7702 delegation, vault account", async () => {
  const j = async (p) => (await fetch(base + p)).json();
  const alice = (await rpc.call("eth_accounts", []))[0];
  const w = await j(`/api/wallet/${alice}`);
  assert.equal(w.kind, "wallet");
  assert.equal(w.vault.exists, true, "alice opened a vault in the scenario");
  assert.ok(w.eth > 0 && Number.isInteger(w.txCount));
  assert.equal((await j(`/api/wallet/${chain.vault}`)).kind, "contract");
  const victim = "0x00000000000000000000000000000000000c0de1";
  await rpc.call("hardhat_setCode", [victim, "0xef0100" + chain.vault.slice(2).toLowerCase()]); // as a 7702 delegation leaves it
  const d = await j(`/api/wallet/${victim}`);
  assert.equal(d.kind, "delegated");
  assert.equal(d.delegate, chain.vault.toLowerCase());
  assert.equal(d.delegateHasCode, true);
});

test("dev RPC proxy: same-origin JSON, wallet methods only", async () => {
  const j = { "content-type": "application/json" };
  const body = (method) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] });
  assert.equal(await post("/devrpc", body("eth_chainId"), j), 200);
  assert.equal(await post("/devrpc", body("eth_chainId"), { "content-type": "text/plain" }), 403, "no-cors simple request refused");
  assert.equal(await post("/devrpc", body("eth_chainId"), { ...j, origin: "https://evil.example" }), 403, "cross-site refused");
  assert.equal(await post("/devrpc", body("hardhat_setBalance"), j), 403, "node admin methods refused");
  assert.equal(await post("/devrpc", JSON.stringify([{ method: "eth_chainId" }, { method: "evm_mine" }]), j), 403, "batch with an admin method refused");
});

test("activity pages by (block, logIndex): nothing skipped, nothing repeated", async () => {
  const all = (await get("/api/activity?limit=100")).body.items;
  const seen = [];
  let cur = "";
  for (let i = 0; i < 50; i++) {
    const { body } = await get(`/api/activity?limit=2${cur ? "&before=" + cur : ""}`);
    seen.push(...body.items);
    if (!body.next) break;
    cur = body.next;
  }
  assert.deepEqual(seen.map((e) => `${e.block}:${e.logIndex}`), all.map((e) => `${e.block}:${e.logIndex}`));
});

test("public endpoints leak no internals", async () => {
  const h = (await get("/api/health")).body;
  assert.equal("lastError" in h, false);
  assert.equal((await get("/api/config")).body.rpcUrl, "https://public.example");
});

test("alert feed: Atom per address, escaped, only that address", async () => {
  const { body } = await get("/api/activity?kind=Deposited&limit=1");
  const who = body.items[0].depositor;
  const r = await fetch(`${base}/api/feed/${who}`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /atom\+xml/);
  const x = await r.text();
  assert.match(x, /^<\?xml/);
  assert.match(x, /<entry>/);
  assert.match(x, /Deposit: /);
  assert.equal(/<script/i.test(x), false);
  const empty = await (await fetch(`${base}/api/feed/0x0000000000000000000000000000000000000001`)).text();
  assert.equal(/<entry>/.test(empty), false);
  assert.equal((await fetch(`${base}/api/feed/not-an-address`)).status, 404);
});
