import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createWalletClient, http, defineChain, parseAbi, parseEther } from "viem";
import { openDb } from "../src/db.mjs";
import { makeIndexer } from "../src/indexer.mjs";
import { makeAssets } from "../src/assets.mjs";
import { makeApi } from "../src/api.mjs";
import { makeRpc } from "../src/rpc.mjs";
import { makeToken, burnFromReceipt, boughtFromReceipt, DEAD } from "../src/token.mjs";
import { startNode, deployAndPlay } from "../scripts/devnet.mjs";

const T = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const tp = (a) => "0x" + a.slice(2).toLowerCase().padStart(64, "0");
const TK = "0x00000000000000000000000000000000000000c0", ME = "0x00000000000000000000000000000000000000aa", POOL = "0x00000000000000000000000000000000000000bb";
const log = (addr, from, to, v) => ({ address: addr, topics: [T, tp(from), tp(to)], data: "0x" + v.toString(16).padStart(64, "0") });

test("receipt parsers: burns to 0x…dEaD / 0x0 by the sender only, buys reaching the buyer only", () => {
  const rc = { logs: [log(TK, ME, DEAD, 70n), log(TK, POOL, DEAD, 5n), log(POOL, ME, DEAD, 9n), log(TK, ME, POOL, 1n)] };
  assert.deepEqual(burnFromReceipt(rc, TK, ME), { amount: 70n, to: DEAD });
  assert.equal(burnFromReceipt({ logs: [log(TK, ME, "0x" + "0".repeat(40), 3n)] }, TK, ME).to, "0x0000000000000000000000000000000000000000");
  assert.equal(burnFromReceipt({ logs: [] }, TK, ME).amount, 0n);
  assert.equal(boughtFromReceipt({ logs: [log(TK, POOL, ME, 500n), log(TK, POOL, POOL, 9n), log(POOL, POOL, ME, 7n)] }, TK, ME), 500n);
});

let node, chain, srv, base, alice, bob, chainDef, TOKEN;
before(async () => {
  node = await startNode();
  chain = await deployAndPlay({ scenario: false });
  const db = openDb(":memory:");
  const art = JSON.parse(readFileSync(new URL("../../contracts/artifacts/contracts/test/Mocks.sol/TestBurnToken.json", import.meta.url), "utf8"));
  const accts = await chain.pc.request({ method: "eth_accounts" });
  chainDef = defineChain({ id: 31337, name: "t", nativeCurrency: { name: "E", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } } });
  [alice, bob] = accts.slice(0, 2).map((a) => createWalletClient({ chain: chainDef, transport: http("http://127.0.0.1:8545"), account: a }));
  TOKEN = (await chain.pc.waitForTransactionReceipt({ hash: await alice.deployContract({ abi: art.abi, bytecode: art.bytecode }) })).contractAddress;
  for (const w of [alice, bob]) await chain.pc.waitForTransactionReceipt({ hash: await alice.writeContract({ address: TOKEN, abi: art.abi, functionName: "mint", args: [w.account.address, 1000n * 10n ** 18n] }) });
  const config = { vault: chain.vault.toLowerCase(), startBlock: chain.startBlock, logChunk: 1000, chainId: 31337, explorer: "", offline: true, pollMs: 1000,
    webDir: new URL("../../web", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), trustProxy: false, confirmations: 0, publicRpcUrl: "https://public.example",
    siteUrl: "https://twinlatch.example/", rpcUrl: "http://127.0.0.1:8545", adminAddress: accts[0].toLowerCase() };
  const rpc = makeRpc({ url: "http://127.0.0.1:8545", minGapMs: 0 });
  const bus = new EventEmitter();
  const assets = makeAssets({ db, rpc, config });
  const indexer = makeIndexer({ db, rpc, config, bus });
  const token = makeToken({ db, config, rpc, assets });
  srv = makeApi({ db, config, indexer, assets, bus, rpc, token }).server.listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => { srv?.close(); node?.kill(); });

const ORIGIN = "https://twinlatch.example";
const post = (p, body, origin = ORIGIN) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, body: await r.json() }));
const get = (p) => fetch(base + p).then(async (r) => ({ status: r.status, body: await r.json() }));
async function act(wallet, action, payload) {
  const p = await post("/api/admin/prepare", { action, payload });
  const signature = await wallet.signMessage({ message: p.body.message });
  return post("/api/admin/action", { action, payload, nonce: p.body.nonce, signature });
}

test("admin: only the admin wallet, only same-origin, each signature once", async () => {
  assert.equal((await get("/api/token-info")).body.ca, null);
  assert.equal((await post("/api/admin/prepare", { action: "setCa", payload: {} }, null)).status, 403, "no Origin header");
  assert.equal((await post("/api/admin/prepare", { action: "setCa", payload: {} }, "https://evil.example")).status, 403);
  assert.equal((await post("/api/admin/prepare", { action: "drop", payload: {} })).status, 400);
  assert.equal((await act(bob, "setCa", { ca: TOKEN })).status, 401, "another wallet");
  // a signature for one payload cannot be replayed with another
  const p = await post("/api/admin/prepare", { action: "setCa", payload: { ca: chain.vault } });
  const sig = await alice.signMessage({ message: p.body.message });
  assert.equal((await post("/api/admin/action", { action: "setCa", payload: { ca: TOKEN }, nonce: p.body.nonce, signature: sig })).status, 401);
  assert.equal((await post("/api/admin/action", { action: "setCa", payload: { ca: chain.vault }, nonce: p.body.nonce, signature: sig })).status, 401, "nonce used up");
  assert.match((await act(alice, "setCa", { ca: chain.vault })).body.error, /ERC-20/, "the vault is not a token");
  const ok = await act(alice, "setCa", { ca: TOKEN });
  assert.equal(ok.status, 200);
  const info = (await get("/api/token-info")).body;
  assert.equal(info.ca, TOKEN.toLowerCase());
  assert.equal(info.symbol, "tBURN");
  assert.equal(info.totalSupplyUnits, 2000);
  assert.equal(info.burnedUnits, 0);
});

test("burns are read from the chain: admin sender, sink address, no double listing", async () => {
  const abi = parseAbi(["function transfer(address,uint256) returns (bool)"]);
  const send = async (w, to, amt) => { const h = await w.writeContract({ address: TOKEN, abi, functionName: "transfer", args: [to, amt] }); await chain.pc.waitForTransactionReceipt({ hash: h }); return h; };
  const burn = await send(alice, DEAD, 250n * 10n ** 18n);
  const preview = await get(`/api/admin/check-burn?tx=${burn}`);
  assert.equal(preview.body.burned, String(250n * 10n ** 18n));
  assert.equal((await act(alice, "record", { burnTx: burn })).status, 200);
  assert.match((await act(alice, "record", { burnTx: burn })).body.error, /already listed/);
  const notBurn = await send(alice, "0x00000000000000000000000000000000000000bb", 1n);
  assert.match((await act(alice, "record", { burnTx: notBurn })).body.error, /no tokens were burned/);
  const bobBurn = await send(bob, DEAD, 5n * 10n ** 18n);
  assert.match((await act(alice, "record", { burnTx: bobBurn })).body.error, /not sent by the admin/);
  assert.match((await get(`/api/admin/check-buy?tx=${burn}`)).body.error, /no tokens reached|not paid in ETH/);
  const info = (await get("/api/token-info")).body;
  assert.equal(info.burnedUnits, 255, "0x…dEaD balance counts every burn, the admin's and bob's");
  assert.equal(info.moves.length, 1);
  assert.equal(info.moves[0].kind, "burn");
  assert.equal((await act(alice, "remove", { id: info.moves[0].id })).status, 200);
  assert.equal((await get("/api/token-info")).body.moves.length, 0);
});

test("buyback & burn: ETH paid and tokens bought come from the buy tx, burn() shrinks supply", async () => {
  const abi = parseAbi(["function buy() payable", "function burn(uint256)"]);
  const buy = await alice.writeContract({ address: TOKEN, abi, functionName: "buy", value: parseEther("0.01") });
  await chain.pc.waitForTransactionReceipt({ hash: buy });
  const chk = (await get(`/api/admin/check-buy?tx=${buy}`)).body;
  assert.equal(chk.eth, 0.01);
  assert.equal(chk.boughtUnits, 10, "0.01 ETH x 1000");
  assert.equal(chk.usd, null, "no ETH price offline: shown as unknown, never guessed");
  const big = await alice.writeContract({ address: TOKEN, abi, functionName: "burn", args: [11n * 10n ** 18n] });
  await chain.pc.waitForTransactionReceipt({ hash: big });
  assert.match((await act(alice, "record", { burnTx: big, buyTx: buy })).body.error, /larger than what that buy received/);
  const burn = await alice.writeContract({ address: TOKEN, abi, functionName: "burn", args: [10n * 10n ** 18n] });
  await chain.pc.waitForTransactionReceipt({ hash: burn });
  assert.equal((await act(alice, "record", { burnTx: burn, buyTx: buy })).status, 200);
  assert.match((await act(alice, "record", { burnTx: big, buyTx: buy })).body.error, /buy is already listed/);
  const info = (await get("/api/token-info")).body;
  const bb = info.moves.find((x) => x.kind === "buyback");
  assert.equal(bb.eth, 0.01);
  assert.equal(bb.burnedUnits, 10);
  assert.equal(info.buyback.count, 1);
  // 255 sent to 0x…dEaD + the 10 listed burn() burn; the unlisted 11 from `big` only counts once someone lists it
  assert.equal(info.burnedUnits, 265);
  assert.equal((await act(alice, "clearCa", {})).status, 200);
  assert.equal((await get("/api/token-info")).body.ca, null);
});
