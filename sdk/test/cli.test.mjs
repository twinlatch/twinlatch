// End to end: the CLI against a local Hardhat node (real transactions). Needs the node on :8545
// (`npm run local` or engine/scripts/devnet.mjs). Keys below are Hardhat's public test keys, worthless anywhere else.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPublicClient, createWalletClient, http, parseEther, defineChain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { writeFileSync, readFileSync } from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "..", "bin", "twinlatch.mjs");
const RPC = "http://127.0.0.1:8545";
const OWNER = { key: "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356", addr: "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955" };
const PAYER = { key: "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97", addr: "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f" };
const TO = "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720";
const PW = "Correct-Horse-42";

let vault, out, pc;
before(async () => {
  const { startNode, deployAndPlay } = await import(pathToFileURL(path.join(here, "..", "..", "engine", "scripts", "devnet.mjs")).href);
  await startNode();
  vault = (await deployAndPlay({ scenario: false })).vault;
  out = mkdtempSync(path.join(tmpdir(), "twinlatch-cli-"));
  pc = createPublicClient({ transport: http(RPC) });
});

function run(args, env = {}) {
  const r = spawnSync(process.execPath, [cli, ...args, "--rpc", RPC, "--vault", vault, "--out", out, "--yes"], {
    env: { ...process.env, TWINLATCH_KEY: OWNER.key, TWINLATCH_PASSWORD: PW, ...env }, encoding: "utf8", timeout: 180_000,
  });
  return { code: r.status, out: r.stdout + r.stderr };
}
const records = () => readdirSync(out).filter((f) => f.endsWith(".json")).sort((a, b) => Number(a.match(/-n(\d+)-/)[1]) - Number(b.match(/-n(\d+)-/)[1]));
const latest = () => path.join(out, records().at(-1));
const bal = (a) => pc.getBalance({ address: a });

test("open, status, check", () => {
  const r = run(["open", "--amount", "1"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /saved and verified/);
  assert.equal(records().length, 1);
  const s = run(["status", OWNER.addr]);
  assert.match(s.out, /nonce 0/);
  assert.match(s.out, /in vault 1\b/);
  assert.match(run(["check", latest()]).out, /current/);
  assert.equal(run(["open", "--amount", "1"]).code, 1, "a second open is refused");
});

test("weak password refused before anything is sent", () => {
  assert.equal(run(["topup", "--amount", "0.1"]).code, 1, "topup without a record is refused");
  const r = run(["topup", "--record", latest(), "--amount", "0.1"], { TWINLATCH_PASSWORD: "short" }); // topup needs no password: fine
  assert.equal(r.code, 0, r.out);
  const w = spawnSync(process.execPath, [cli, "open", "--amount", "1", "--rpc", RPC, "--vault", vault, "--out", out, "--yes"], {
    env: { ...process.env, TWINLATCH_KEY: PAYER.key, TWINLATCH_PASSWORD: "short" }, encoding: "utf8" });
  assert.equal(w.status, 1);
  assert.match(w.stderr, /at least 12/);
});

test("withdraw: next record first, then announce + execute", async () => {
  const first = latest();
  const before = await bal(TO);
  const r = run(["withdraw", "--record", first, "--to", TO, "--amount", "0.25"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(await bal(TO) - before, parseEther("0.25"));
  assert.match(run(["check", first]).out, /used up/);
  assert.match(run(["check", latest()]).out, /current/);
  assert.equal(run(["withdraw", "--record", first, "--to", TO, "--amount", "0.1"]).code, 1, "a used record is refused");
});

test("rescue: the owner only signs, another wallet pays gas", async () => {
  const ownerBefore = await bal(OWNER.addr), toBefore = await bal(TO);
  const r = run(["rescue", "--record", latest(), "--to", TO, "--amount", "0.1"], { TWINLATCH_PAYER_KEY: PAYER.key });
  assert.equal(r.code, 0, r.out);
  assert.equal(await bal(OWNER.addr), ownerBefore, "the owner spent no gas");
  assert.equal(await bal(TO) - toBefore, parseEther("0.1"));
});

test("rotate moves nothing; status shows nonce 3", () => {
  const r = run(["rotate", "--record", latest()]);
  assert.equal(r.code, 0, r.out);
  assert.match(run(["status", OWNER.addr]).out, /nonce 3/);
  assert.match(run(["status", OWNER.addr]).out, /in vault 0.75\b/);
});

test("help and bad input", () => {
  assert.equal(spawnSync(process.execPath, [cli], { encoding: "utf8" }).status, 0);
  assert.equal(run(["nope"]).code, 1);
  assert.match(run(["withdraw", "--record", latest(), "--to", "0x123", "--amount", "1"]).out, /--to <address> is required/);
});

test("resume takes the plan back when a key thief pinned his own plan on the same link", async () => {
  const { openRecord, planMove, makeRecord, recordFileName, sealOf, vaultAbi, NATIVE } = await import(pathToFileURL(path.join(here, "..", "src", "index.mjs")).href);
  const chainId = await pc.getChainId();
  const chain = defineChain({ id: chainId, name: "local", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
  const key = createWalletClient({ chain, transport: http(RPC), account: privateKeyToAccount(OWNER.key) }); // the owner, and the thief: same key
  const other = createWalletClient({ chain, transport: http(RPC), account: privateKeyToAccount(PAYER.key) });
  const tick = async () => { await pc.request({ method: "evm_increaseTime", params: [3] }); await pc.request({ method: "evm_mine", params: [] }); };
  const wait = (hash) => pc.waitForTransactionReceipt({ hash });

  const rec = JSON.parse(readFileSync(latest(), "utf8"));
  const inner = await openRecord(rec, PW);
  const [, nonce, , , link] = await pc.readContract({ address: vault, abi: vaultAbi, functionName: "accountOf", args: [OWNER.addr] });
  const plan = planMove({ secret: inner.secret, depositor: OWNER.addr, nonce, vault, chainId, recipient: TO, amount: parseEther("0.01"), lastLink: link });
  // the owner writes the next record and seals first ...
  const pending = { secret: inner.secret, asset: NATIVE, recipient: TO, amount: plan.execute.amount.toString(), next: plan.execute.next, nonce: Number(nonce) };
  const next = await makeRecord({ secret: plan.nextSecret, depositor: OWNER.addr, nonce: plan.nextNonce, vault, chainId, password: PW, pending, note: "after withdrawal" });
  const file = path.join(out, recordFileName(next));
  writeFileSync(file, JSON.stringify(next, null, 2));
  await wait(await key.writeContract({ address: vault, abi: vaultAbi, functionName: "seal", args: [plan.announce.seal] }));
  await tick();
  // ... the thief drops her announce (same key) and pins junk on the link he read from it
  const junk = "0x" + "66".repeat(32);
  await wait(await other.writeContract({ address: vault, abi: vaultAbi, functionName: "seal", args: [sealOf({ depositor: OWNER.addr, link: plan.announce.link, intent: junk })] }));
  await tick();
  await wait(await key.writeContract({ address: vault, abi: vaultAbi, functionName: "announce", args: [plan.announce.link, junk] }));
  assert.equal((await pc.readContract({ address: vault, abi: vaultAbi, functionName: "accountOf", args: [OWNER.addr] }))[2], junk);

  const b0 = await bal(TO);
  const r = run(["resume", "--record", file]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /your seal is older/);
  assert.equal(await bal(TO) - b0, parseEther("0.01"));
  assert.equal(await pc.readContract({ address: vault, abi: vaultAbi, functionName: "nonces", args: [OWNER.addr] }), nonce + 1n);
});

test("--print: no depositor key, prints seal + announce; the wallet sends them, resume executes", async () => {
  const { vaultAbi } = await import(pathToFileURL(path.join(here, "..", "src", "index.mjs")).href);
  const chainId = await pc.getChainId();
  const chain = defineChain({ id: chainId, name: "local", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
  const hw = createWalletClient({ chain, transport: http(RPC), account: privateKeyToAccount(OWNER.key) }); // stands in for the hardware wallet
  const before = records().length;
  const r = run(["withdraw", "--record", latest(), "--to", TO, "--amount", "0.02", "--print"], { TWINLATCH_KEY: "" });
  assert.equal(r.code, 0, r.out);
  assert.equal(records().length, before + 1, "the next record is written first");
  const data = [...r.out.matchAll(/data:\s+(0x[0-9a-f]+)/g)].map((m) => m[1]);
  assert.equal(data.length, 2);
  const wait = (hash) => pc.waitForTransactionReceipt({ hash });
  await wait(await hw.sendTransaction({ to: vault, data: data[0] }));
  await pc.request({ method: "evm_increaseTime", params: [2] }); await pc.request({ method: "evm_mine", params: [] });
  await wait(await hw.sendTransaction({ to: vault, data: data[1] }));
  const b0 = await bal(TO);
  const fin = run(["resume", "--record", latest()], { TWINLATCH_KEY: "", TWINLATCH_PAYER_KEY: PAYER.key });
  assert.equal(fin.code, 0, fin.out);
  assert.equal(await bal(TO) - b0, parseEther("0.02"));
  assert.equal(/secret/i.test(r.out.split("data:")[1] ?? ""), false);
});
