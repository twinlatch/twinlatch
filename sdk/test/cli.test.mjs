// End to end: the CLI against a local Hardhat node (real transactions). Needs the node on :8545
// (`npm run local` or engine/scripts/devnet.mjs). Keys below are Hardhat's public test keys, worthless anywhere else.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPublicClient, http, parseEther } from "viem";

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
