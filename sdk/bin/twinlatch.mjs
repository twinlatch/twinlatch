#!/usr/bin/env node
// Twinlatch command-line tool: everything the website does, with any RPC endpoint, no website needed.
// Keys and passwords come from the environment or a hidden prompt; they are never written to disk or logged.
import { readFile, writeFile, access } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { createPublicClient, createWalletClient, http, defineChain, parseUnits, formatUnits, getAddress, isAddress, parseAbi, parseSignature, encodeFunctionData } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  vaultAbi, NATIVE, ZERO32, ANNOUNCE_TTL, canReveal, newSecret, planMove, intentOf, announceTypedData, nextLink, linksOf, sealOf,
  makeRecord, openRecord, checkRecord, recordFileName, passwordProblem,
} from "../src/index.mjs";

const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)", "function decimals() view returns (uint8)", "function symbol() view returns (string)"]);

const HELP = `twinlatch: two-factor withdrawal vault (wallet + secret) on Robinhood Chain

Usage: twinlatch <command> [options]

  status <address>                 account on chain: nonce, pending plan, balances, parked funds
  check <record.json>              is this record current, used up, or a next-record with a plan pending
  open --amount <n> [--token <addr>]            first deposit: makes a secret + encrypted record
  topup --record <f> --amount <n> [--token <addr>]  add funds under the current commitment
  withdraw --record <f> --to <addr> --amount <n> [--token <addr>]
                                   step 1 + step 2; writes the next record first
  rotate --record <f>              change the secret, move nothing
  withdraw|rotate ... --print      hardware wallet: no key here; writes the next record and prints
                                   the seal + announce transactions to send from your Ledger etc.,
                                   then finish with resume
  resume --record <next.json>      finish step 2 from a next-record (tab closed, network error…)
  rescue --record <f> --to <addr> --amount <n> [--token <addr>]
                                   for a wallet whose gas is swept: it only signs (no gas);
                                   TWINLATCH_PAYER_KEY pays for and sends both transactions
  claim --token <addr|eth> --to <addr>          pull funds parked for this wallet

Options
  --rpc <url>     RPC endpoint      (env TWINLATCH_RPC, default https://rpc.mainnet.chain.robinhood.com)
  --vault <addr>  vault contract    (env TWINLATCH_VAULT, default: the mainnet vault on chain 4663)
  --out <dir>     where new record files go (default: current folder)
  --yes           do not ask for confirmation

Secrets
  TWINLATCH_KEY        private key of the depositor wallet (otherwise asked, hidden)
  TWINLATCH_PAYER_KEY  rescue only: wallet that pays gas
  TWINLATCH_PASSWORD   record password (otherwise asked, hidden; new records ask twice)
`;

// ------------------------------------------------------------------ args & prompts
function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) { const k = a.slice(2); const v = argv[i + 1]; if (v == null || v.startsWith("--")) o[k] = true; else { o[k] = v; i++; } }
    else o._.push(a);
  }
  return o;
}

function ask(q, { hidden = false } = {}) {
  if (!process.stdin.isTTY) throw new Error(`${q.trim()} needed: set it in the environment (no terminal to ask in)`);
  return new Promise((res) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(s); };
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write("\n"); res(a); });
  });
}
async function secretEnv(name, q) { return process.env[name] || (await ask(q, { hidden: true })); }
async function newPassword() {
  const env = process.env.TWINLATCH_PASSWORD;
  if (env) { const w = passwordProblem(env); if (w) throw new Error(`TWINLATCH_PASSWORD: ${w}`); return env; }
  for (;;) {
    const a = await ask("Password for the new record: ", { hidden: true });
    const w = passwordProblem(a); if (w) { console.log(`  ${w}`); continue; }
    if ((await ask("Same password again: ", { hidden: true })) === a) return a;
    console.log("  passwords do not match");
  }
}
async function confirm(o, text) {
  if (o.yes) return;
  const a = (await ask(`${text} [y/N] `)).trim().toLowerCase();
  if (a !== "y" && a !== "yes") throw new Error("cancelled");
}
const say = (...a) => console.log(...a);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

// ------------------------------------------------------------------ chain
const MAINNET_VAULT = "0x00c5a1a1e25bf6381fa015dbb907dd62e692a202"; // Twinlatch v2, Robinhood Chain (4663)
async function setup(o) {
  const rpc = o.rpc || process.env.TWINLATCH_RPC || "https://rpc.mainnet.chain.robinhood.com";
  const probe = createPublicClient({ transport: http(rpc) });
  const id = await probe.getChainId();
  // On Robinhood Chain mainnet the official vault is the default; elsewhere it must be given.
  const vaultArg = o.vault || process.env.TWINLATCH_VAULT || (id === 4663 ? MAINNET_VAULT : undefined);
  if (!vaultArg || !isAddress(vaultArg)) throw new Error("no vault address: pass --vault or set TWINLATCH_VAULT");
  const chain = defineChain({ id, name: id === 4663 ? "Robinhood Chain" : `chain ${id}`, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
  const pc = createPublicClient({ chain, transport: http(rpc) });
  const vault = getAddress(vaultArg);
  if (!(await pc.getCode({ address: vault }))) throw new Error(`no contract at ${vault} on chain ${id}`);
  return { rpc, chain, pc, vault, chainId: id };
}
async function signer(ctx, envName = "TWINLATCH_KEY", label = "Private key of the depositor wallet: ") {
  let k = (await secretEnv(envName, label)).trim();
  if (!k.startsWith("0x")) k = "0x" + k;
  const account = privateKeyToAccount(k);
  return { account, wc: createWalletClient({ account, chain: ctx.chain, transport: http(ctx.rpc) }) };
}
async function accountOf(ctx, who) {
  const [commitment, nonce, intent, announcedAt, link] = await ctx.pc.readContract({ address: ctx.vault, abi: vaultAbi, functionName: "accountOf", args: [who] });
  return { commitment, nonce, intent, announcedAt: Number(announcedAt), link };
}
async function asset(ctx, token) {
  if (!token || token === "eth" || token === "ETH" || BigInt(token) === 0n) return { address: NATIVE, symbol: "ETH", decimals: 18 };
  const address = getAddress(token);
  const [decimals, symbol] = await Promise.all([
    ctx.pc.readContract({ address, abi: erc20, functionName: "decimals" }),
    ctx.pc.readContract({ address, abi: erc20, functionName: "symbol" }).catch(() => short(address)),
  ]);
  return { address, symbol, decimals: Number(decimals) };
}
function amountOf(o, a) {
  if (o.amount == null || o.amount === true) throw new Error("--amount is required");
  const v = parseUnits(String(o.amount), a.decimals);
  if (v <= 0n) throw new Error("--amount must be above zero");
  return v;
}
async function send(ctx, wc, req) {
  const { request } = await ctx.pc.simulateContract({ account: wc.account, ...req });
  const gas = await ctx.pc.estimateContractGas({ account: wc.account, ...req });
  const hash = await wc.writeContract({ ...request, gas: gas + gas / 5n });
  say(`  tx ${hash}`);
  const rc = await ctx.pc.waitForTransactionReceipt({ hash });
  // viem follows a replaced transaction to the replacement's receipt: that one is not ours
  if (rc.transactionHash?.toLowerCase() !== hash.toLowerCase()) throw new Error(`transaction ${hash} was replaced by ${rc.transactionHash} from the same wallet. If that was not you, the key is compromised: run again with TWINLATCH_PAYER_KEY set to a different wallet.`);
  if (rc.status !== "success") throw new Error(`transaction reverted: ${hash}`);
  return rc;
}

// ------------------------------------------------------------------ records
async function loadRecord(file) {
  const text = await readFile(file, "utf8");
  if (text.length > 64 * 1024) throw new Error("that file is too big to be a record");
  return checkRecord(JSON.parse(text));
}
async function unlock(file) {
  const rec = await loadRecord(file);
  const pw = await secretEnv("TWINLATCH_PASSWORD", "Record password: ");
  return { rec, pw, inner: await openRecord(rec, pw) };
}
// Write, read back and open: a record that cannot be opened must never guard funds.
async function saveRecord(o, rec, pw) {
  const file = path.resolve(o.out || ".", recordFileName(rec));
  try { await access(file); throw new Error(`${file} already exists; refusing to overwrite`); } catch (e) { if (e.code !== "ENOENT") throw e; }
  await writeFile(file, JSON.stringify(rec, null, 2), { flag: "wx", mode: 0o600 });
  const back = await loadRecord(file);
  if (back.commitment !== rec.commitment) throw new Error("record file did not read back the same");
  await openRecord(back, pw);
  say(`  saved and verified ${file}`);
  say("  keep a second copy off this computer. Without it and its password the funds cannot be moved.");
  return file;
}
function sameVault(ctx, rec, me) {
  if (getAddress(rec.vault) !== ctx.vault || rec.chainId !== ctx.chainId) throw new Error("this record is for another vault or chain");
  if (me && getAddress(rec.depositor) !== me) throw new Error(`this record belongs to ${rec.depositor}, the key is for ${me}`);
}

// ------------------------------------------------------------------ the two steps
async function finish(ctx, wc, depositor, p) {
  say("step 2: execute");
  const on = await accountOf(ctx, depositor);
  if (on.intent === ZERO32) throw new Error("no plan pending on chain; nothing was revealed");
  const want = intentOf({ ...p, depositor, vault: ctx.vault, chainId: ctx.chainId });
  if (on.intent !== want) throw new Error("the plan pending on chain is not this one; nothing was revealed");
  for (let k = 0; Number((await ctx.pc.getBlock()).timestamp) <= on.announcedAt; k++) {
    if (k > 120) throw new Error("no new block for 2 minutes; nothing was revealed. Run `resume` later.");
    await new Promise((r) => setTimeout(r, 1000));
  }
  const now = Math.max(Number((await ctx.pc.getBlock()).timestamp), Math.floor(Date.now() / 1000));
  if (!canReveal(on.announcedAt, now)) throw new Error("this plan is too old to execute safely; nothing was revealed. Once it can be replaced (24 h after it was announced), announce again.");
  await send(ctx, wc, { address: ctx.vault, abi: vaultAbi, functionName: "execute", args: [depositor, p.asset, p.secret, p.recipient, BigInt(p.amount), p.next] });
  const after = await ctx.pc.readContract({ address: ctx.vault, abi: vaultAbi, functionName: "nonces", args: [depositor] });
  if (after <= on.nonce) throw new Error("execute landed but the account did not move on, and the secret is now public: run `resume` again at once, with TWINLATCH_PAYER_KEY set to a different wallet");
  say("done. From now on only the new record opens the vault.");
}

async function move(o, { rotate = false, rescue = false } = {}) {
  if (!o.record) throw new Error("--record is required");
  const print = !!o.print;
  if (print && rescue) throw new Error("--print is for withdraw and rotate; rescue needs the depositor key to sign");
  const ctx = await setup(o);
  const { rec, pw, inner } = await unlock(o.record);
  // --print: no depositor key here at all. The hardware wallet sends seal and announce; `resume` sends execute.
  const owner = print ? null : await signer(ctx);
  const me = print ? getAddress(rec.depositor) : owner.account.address;
  sameVault(ctx, rec, me);
  const on = await accountOf(ctx, me);
  if (BigInt(rec.nonce) !== on.nonce || rec.commitment !== on.commitment) {
    throw new Error(inner.pending ? "this is a next-record with a plan pending: use `resume`" : `this record is not the current one (record nonce ${rec.nonce}, account ${on.nonce})`);
  }
  if (on.intent !== ZERO32 && on.announcedAt + ANNOUNCE_TTL > Math.max(Date.now() / 1000, Number((await ctx.pc.getBlock()).timestamp))) throw new Error("a plan is already pending on chain; finish it with `resume` or wait for it to expire");
  const a = rotate ? { address: NATIVE, symbol: "ETH", decimals: 18 } : await asset(ctx, o.token);
  const amount = rotate ? 0n : amountOf(o, a);
  const recipient = rotate ? undefined : o.to && isAddress(o.to) ? getAddress(o.to) : (() => { throw new Error("--to <address> is required"); })();
  if (!rotate) {
    const bal = await ctx.pc.readContract({ address: ctx.vault, abi: vaultAbi, functionName: "balances", args: [me, a.address] });
    if (amount > bal) throw new Error(`the vault holds ${formatUnits(bal, a.decimals)} ${a.symbol} for this account`);
  }
  const plan = planMove({ secret: inner.secret, depositor: me, nonce: on.nonce, vault: ctx.vault, chainId: ctx.chainId, asset: a.address, recipient, amount, lastLink: on.link });
  say(rotate ? "plan: change the secret, move nothing" : `plan: send ${formatUnits(amount, a.decimals)} ${a.symbol} to ${recipient}`);
  say(`  announcements left for this secret after this one: ${plan.linksLeft}`);
  const payer = rescue ? await signer(ctx, "TWINLATCH_PAYER_KEY", "Private key of the wallet that pays gas: ") : owner;
  await confirm(o, print ? "Write the next record and print the two transactions?" : "Continue?");

  const pending = { secret: inner.secret, asset: plan.execute.asset, recipient: plan.execute.recipient, amount: plan.execute.amount, next: plan.execute.next, nonce: Number(on.nonce) };
  say("next record (written before anything is sent):");
  const nextPw = process.env.TWINLATCH_PASSWORD ? pw : (await ask("Same password for the next record? [Y/n] ")).trim().toLowerCase() === "n" ? await newPassword() : pw;
  const nextRec = await makeRecord({ secret: plan.nextSecret, depositor: me, nonce: plan.nextNonce, vault: ctx.vault, chainId: ctx.chainId, password: nextPw, pending, note: rotate ? "after secret change" : "after withdrawal" });
  await saveRecord(o, nextRec, nextPw);

  if (print) return printSteps(ctx, me, plan, o);

  // step 0: the seal hides the link; announce is accepted only once the seal is older than its block
  say("step 0: seal");
  if (!Number(await ctx.pc.readContract({ address: ctx.vault, abi: vaultAbi, functionName: "sealedAt", args: [plan.announce.seal] }))) {
    await send(ctx, payer.wc, { address: ctx.vault, abi: vaultAbi, functionName: "seal", args: [plan.announce.seal] });
  }
  const sealT = Number(await ctx.pc.readContract({ address: ctx.vault, abi: vaultAbi, functionName: "sealedAt", args: [plan.announce.seal] }));
  for (let k = 0; Number((await ctx.pc.getBlock()).timestamp) <= sealT; k++) {
    if (k > 120) throw new Error("no new block for 2 minutes; nothing was revealed, run withdraw again later");
    await new Promise((r) => setTimeout(r, 1000));
  }

  say("step 1: announce");
  if (rescue) {
    const deadline = BigInt((await ctx.pc.getBlock()).timestamp) + 3600n;
    const sig = parseSignature(await owner.account.signTypedData(announceTypedData({ depositor: me, link: plan.announce.link, intent: plan.announce.intent, nonce: on.nonce, deadline, vault: ctx.vault, chainId: ctx.chainId })));
    say(`  signed by ${short(me)} (no gas), sent by ${short(payer.account.address)}`);
    await send(ctx, payer.wc, { address: ctx.vault, abi: vaultAbi, functionName: "announceBySig", args: [me, plan.announce.link, plan.announce.intent, deadline, Number(sig.v), sig.r, sig.s] });
  } else {
    await send(ctx, owner.wc, { address: ctx.vault, abi: vaultAbi, functionName: "announce", args: [plan.announce.link, plan.announce.intent] });
  }
  await finish(ctx, payer.wc, me, pending);
}

// --print: everything the hardware wallet must send, in order. Neither transaction reveals the secret: the link is
// one-way, and the secret only goes on chain in execute, which `resume` sends once announce has landed.
function printSteps(ctx, me, plan, o) {
  const seal = encodeFunctionData({ abi: vaultAbi, functionName: "seal", args: [plan.announce.seal] });
  const ann = encodeFunctionData({ abi: vaultAbi, functionName: "announce", args: [plan.announce.link, plan.announce.intent] });
  const steps = [
    { step: "seal", from: "any wallet (seal is not tied to a sender)", to: ctx.vault, value: "0", data: seal },
    { step: "announce", from: me, to: ctx.vault, value: "0", data: ann, note: "send at least one block after the seal" },
  ];
  say("");
  say(`Send these two transactions on chain ${ctx.chainId}, in order, from your hardware wallet (${short(me)}).`);
  say("Nothing below reveals the secret. Wait for the seal to confirm before sending announce.");
  for (const [i, x] of steps.entries()) {
    say("");
    say(`${i + 1}. ${x.step}   from: ${x.from}`);
    say(`   to:    ${x.to}`);
    say(`   value: 0`);
    say(`   data:  ${x.data}`);
  }
  say("");
  say("With Foundry and a Ledger, for example:");
  say(`  cast send ${ctx.vault} ${seal} --ledger --rpc-url ${ctx.rpc}`);
  say(`  cast send ${ctx.vault} ${ann} --ledger --rpc-url ${ctx.rpc}`);
  say("");
  say("Then finish with the next record (any wallet with a little gas can send execute; it moves funds only as pinned):");
  say("  TWINLATCH_PAYER_KEY=<gas wallet> twinlatch resume --record <the next record just written>");
}

// If another plan sits on our link (someone with the wallet key dropped our announce and pinned his own), and
// our seal is older, announce ours again: the contract lets an older seal take the live plan's place.
async function reclaim(ctx, wc, dep, p, on, viaPayer) {
  const want = intentOf({ ...p, depositor: dep, vault: ctx.vault, chainId: ctx.chainId });
  if (on.intent === want || on.intent === ZERO32) return;
  const mine = Number(await ctx.pc.readContract({ address: ctx.vault, abi: vaultAbi, functionName: "sealedAt", args: [sealOf({ depositor: dep, link: on.link, intent: want })] }));
  let live = 0;
  try { live = Number((await ctx.pc.readContract({ address: ctx.vault, abi: vaultAbi, functionName: "announcements", args: [dep] }))[2] ?? 0); } catch {}
  if (!mine || !live || mine >= live) throw new Error("the plan pending on chain is not this one, and it cannot be replaced by it; nothing was revealed");
  say("another plan took the place of yours on the same link; your seal is older, so announcing yours again");
  if (!viaPayer && getAddress(wc.account.address) === dep) {
    await send(ctx, wc, { address: ctx.vault, abi: vaultAbi, functionName: "announce", args: [on.link, want] });
  } else {
    const owner = await signer(ctx);
    if (getAddress(owner.account.address) !== dep) throw new Error(`TWINLATCH_KEY must be the depositor ${dep} to sign the announcement`);
    const deadline = BigInt((await ctx.pc.getBlock()).timestamp) + 3600n;
    const sig = parseSignature(await owner.account.signTypedData(announceTypedData({ depositor: dep, link: on.link, intent: want, nonce: on.nonce, deadline, vault: ctx.vault, chainId: ctx.chainId })));
    await send(ctx, wc, { address: ctx.vault, abi: vaultAbi, functionName: "announceBySig", args: [dep, on.link, want, deadline, Number(sig.v), sig.r, sig.s] });
  }
}

// ------------------------------------------------------------------ commands
const commands = {
  async status(o) {
    const ctx = await setup(o);
    const who = o._[1];
    if (!who || !isAddress(who)) throw new Error("usage: twinlatch status <address>");
    const me = getAddress(who);
    const on = await accountOf(ctx, me);
    say(`vault   ${ctx.vault} on chain ${ctx.chainId}`);
    say(`account ${me}`);
    if (on.commitment === ZERO32) say("  no vault yet");
    else {
      say(`  nonce ${on.nonce}`);
      if (on.intent === ZERO32) say("  no plan pending");
      else {
        const left = on.announcedAt + ANNOUNCE_TTL - Math.floor(Date.now() / 1000);
        say(`  plan pending since ${new Date(on.announcedAt * 1000).toISOString()} (${left > 0 ? `${Math.ceil(left / 3600)} h until it can be replaced` : "expired, can be replaced"})`);
      }
      say(`  announcement links used this nonce: ${on.link === ZERO32 ? 0 : "≥1"}`);
    }
    const tokens = [NATIVE, ...String(o.tokens || "").split(",").filter(isAddress)];
    for (const t of tokens) {
      const a = await asset(ctx, t);
      const [b, c] = await Promise.all([
        ctx.pc.readContract({ address: ctx.vault, abi: vaultAbi, functionName: "balances", args: [me, a.address] }),
        ctx.pc.readContract({ address: ctx.vault, abi: vaultAbi, functionName: "claimable", args: [me, a.address] }),
      ]);
      say(`  ${a.symbol.padEnd(8)} in vault ${formatUnits(b, a.decimals)}${c > 0n ? `   parked for this address ${formatUnits(c, a.decimals)} (run claim)` : ""}`);
    }
    if (!o.tokens) say("  (add --tokens 0xA,0xB to list token balances)");
  },

  async check(o) {
    const file = o._[1];
    if (!file) throw new Error("usage: twinlatch check <record.json>");
    const rec = await loadRecord(file);
    const ctx = await setup(o);
    say(`record for ${rec.depositor}, nonce ${rec.nonce}, made ${rec.created}`);
    if (getAddress(rec.vault) !== ctx.vault || rec.chainId !== ctx.chainId) { say("  ✗ for another vault or chain"); return; }
    const on = await accountOf(ctx, getAddress(rec.depositor));
    if (on.commitment === rec.commitment && on.nonce === BigInt(rec.nonce)) say("  ✓ current: this record opens the vault");
    else if (BigInt(rec.nonce) < on.nonce) say(`  used up: the account is at nonce ${on.nonce}`);
    else if (BigInt(rec.nonce) === on.nonce + 1n && on.intent !== ZERO32) say("  next-record: a plan is pending on chain. If it is this record's plan, `twinlatch resume --record` finishes it; resume checks before revealing anything");
    else say("  ✗ does not match the chain");
  },

  async open(o) {
    const ctx = await setup(o);
    const { account, wc } = await signer(ctx);
    const on = await accountOf(ctx, account.address);
    if (on.commitment !== ZERO32) throw new Error("this wallet already has a vault: use topup");
    const a = await asset(ctx, o.token);
    const amount = amountOf(o, a);
    say(`open a vault for ${account.address} with ${formatUnits(amount, a.decimals)} ${a.symbol}`);
    await confirm(o, "Continue?");
    const pw = await newPassword();
    const rec = await makeRecord({ secret: newSecret(), depositor: account.address, nonce: on.nonce, vault: ctx.vault, chainId: ctx.chainId, password: pw, note: "first deposit" });
    await saveRecord(o, rec, pw);
    if (a.address === NATIVE) await send(ctx, wc, { address: ctx.vault, abi: vaultAbi, functionName: "depositAndCommit", args: [rec.commitment], value: amount });
    else {
      await approve(ctx, wc, a, amount);
      await send(ctx, wc, { address: ctx.vault, abi: vaultAbi, functionName: "depositTokenAndCommit", args: [a.address, amount, rec.commitment] });
    }
    say("vault open.");
  },

  async topup(o) {
    const ctx = await setup(o);
    const { account, wc } = await signer(ctx);
    const on = await accountOf(ctx, account.address);
    if (on.commitment === ZERO32) throw new Error("no vault for this wallet yet: use open");
    // only add funds under a commitment the user holds a record for: a thief with this key could have opened it first
    if (!o.record) throw new Error("--record <your latest record.json> is required: it proves the vault's commitment is yours (no password needed)");
    const rec = await loadRecord(o.record);
    sameVault(ctx, rec, account.address);
    if (rec.commitment !== on.commitment) throw new Error("this record's commitment is not the vault's current one: load your latest record. If you never opened this vault, do not top it up.");
    const a = await asset(ctx, o.token);
    const amount = amountOf(o, a);
    await confirm(o, `Add ${formatUnits(amount, a.decimals)} ${a.symbol}?`);
    if (a.address === NATIVE) await send(ctx, wc, { address: ctx.vault, abi: vaultAbi, functionName: "deposit", args: [on.commitment], value: amount });
    else {
      await approve(ctx, wc, a, amount);
      await send(ctx, wc, { address: ctx.vault, abi: vaultAbi, functionName: "depositToken", args: [a.address, amount, on.commitment] });
    }
    say("deposited.");
  },

  withdraw: (o) => move(o),
  rotate: (o) => move(o, { rotate: true }),
  rescue: (o) => move(o, { rescue: true }),

  async resume(o) {
    if (!o.record) throw new Error("--record <next-record.json> is required");
    const ctx = await setup(o);
    const { rec, inner } = await unlock(o.record);
    if (!inner.pending) throw new Error("this record carries no pending plan; it is a normal record (use withdraw)");
    const payerFromEnv = !!process.env.TWINLATCH_PAYER_KEY;
    const { wc } = payerFromEnv ? await signer(ctx, "TWINLATCH_PAYER_KEY") : await signer(ctx);
    sameVault(ctx, rec);
    const dep = getAddress(rec.depositor);
    const on = await accountOf(ctx, dep);
    if (on.nonce !== BigInt(inner.pending.nonce)) throw new Error("the account has moved on; this plan is no longer pending");
    await reclaim(ctx, wc, dep, inner.pending, on, payerFromEnv);
    await finish(ctx, wc, dep, inner.pending);
  },

  async claim(o) {
    const ctx = await setup(o);
    const { account, wc } = await signer(ctx);
    const a = await asset(ctx, o.token);
    const to = o.to && isAddress(o.to) ? getAddress(o.to) : account.address;
    const c = await ctx.pc.readContract({ address: ctx.vault, abi: vaultAbi, functionName: "claimable", args: [account.address, a.address] });
    if (c === 0n) throw new Error(`nothing parked for ${account.address} in ${a.symbol}`);
    await confirm(o, `Claim ${formatUnits(c, a.decimals)} ${a.symbol} to ${to}?`);
    await send(ctx, wc, { address: ctx.vault, abi: vaultAbi, functionName: "claim", args: [a.address, to] });
    say("claimed.");
  },
};

async function approve(ctx, wc, a, amount) {
  const have = await ctx.pc.readContract({ address: a.address, abi: erc20, functionName: "allowance", args: [wc.account.address, ctx.vault] });
  if (have >= amount) return;
  say(`approve the vault for ${formatUnits(amount, a.decimals)} ${a.symbol}`);
  await send(ctx, wc, { address: a.address, abi: erc20, functionName: "approve", args: [ctx.vault, amount] });
}




const o = parseArgs(process.argv.slice(2));
const cmd = o._[0];
// exitCode, not process.exit(): exiting while sockets are still closing crashes Node on Windows
if (!cmd || o.help || cmd === "help" || !commands[cmd]) { process.stdout.write(HELP); process.exitCode = cmd && !commands[cmd] && cmd !== "help" ? 1 : 0; }
else {
  try { await commands[cmd](o); }
  catch (e) {
    const m = e?.shortMessage || e?.message || String(e);
    console.error(`✗ ${m.replace(/\s+/g, " ").slice(0, 400)}`);
    process.exitCode = 1;
  }
}
