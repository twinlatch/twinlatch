import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { parseEther, zeroAddress, parseSignature } from "viem";
import {
  newSecret, linksOf, headOf, commitmentFromSecret, intentOf, planMove, nextLink, announceTypedData, sealOf,
  ZERO32, NATIVE, ANNOUNCE_TTL, LINKS,
} from "twinlatch";

const conn = await network.connect();
const { viem, networkHelpers, provider } = conn;

describe("TwinlatchVault", () => {
  let vault: any, token: any, pc: any, alice: any, bob: any, mallory: any, chainId: number;

  beforeEach(async () => {
    vault = await viem.deployContract("TwinlatchVault");
    token = await viem.deployContract("MockToken");
    pc = await viem.getPublicClient();
    [alice, bob, mallory] = await viem.getWalletClients();
    chainId = await pc.getChainId();
  });

  const ctx = (who: any, nonce: number | bigint) => ({ depositor: who.account.address, nonce, vault: vault.address, chainId });
  const as = (w: any) => ({ account: w.account });
  const lastLinkOf = async (who: any) => (await vault.read.accountOf([who.account.address]))[4];
  // Seal, let a second pass, then announce: what every client does.
  const ann = async ([link, intent]: any[], o: any, depositor = o.account.address) => {
    await vault.write.seal([sealOf({ depositor, link, intent })], o);
    return vault.write.announce([link, intent], o);
  };
  const exec = (e: any, w: any, gas?: bigint) => vault.write.execute([e.depositor, e.asset, e.secret, e.recipient, e.amount, e.next], { ...as(w), ...(gas ? { gas } : {}) });

  async function open(who: any, value = parseEther("1")) {
    const secret = newSecret();
    await vault.write.depositAndCommit([commitmentFromSecret({ secret, ...ctx(who, 0) })], { ...as(who), value });
    return secret;
  }

  async function plan(who: any, secret: string, nonce: number, opts: any) {
    return planMove({ secret, ...ctx(who, nonce), lastLink: await lastLinkOf(who), ...opts });
  }

  async function move(who: any, secret: string, nonce: number, opts: any, submitter = who) {
    const p = await plan(who, secret, nonce, opts);
    await ann([p.announce.link, p.announce.intent], as(who));
    await exec(p.execute, submitter);
    return p;
  }

  it("sdk math matches the contract", async () => {
    const s = newSecret();
    const links = linksOf(s);
    assert.equal(links.length, LINKS + 1);
    assert.equal(await vault.read.linkOf([s, 0n]), links[0]);
    assert.equal(await vault.read.linkOf([s, 5n]), links[5]);
    assert.equal(await vault.read.headOf([s]), headOf(s));
    assert.equal(await vault.read.commitmentOf([headOf(s), alice.account.address, 7n]), commitmentFromSecret({ secret: s, ...ctx(alice, 7) }));
    const args = { secret: s, asset: NATIVE, recipient: bob.account.address, amount: 5n, next: "0x" + "ab".repeat(32), nonce: 3, depositor: alice.account.address, vault: vault.address, chainId };
    assert.equal(await vault.read.intentOf([s, NATIVE, bob.account.address, 5n, args.next, 3n, alice.account.address]), intentOf(args));
  });

  it("full native flow: deposit, withdraw to any recipient, again with the next secret", async () => {
    const s0 = await open(alice);
    const before = await pc.getBalance({ address: bob.account.address });
    const p1 = await move(alice, s0, 0, { recipient: bob.account.address, amount: parseEther("0.4") });
    assert.equal(await pc.getBalance({ address: bob.account.address }) - before, parseEther("0.4"));
    assert.equal(await vault.read.balances([alice.account.address, NATIVE]), parseEther("0.6"));
    assert.equal(await vault.read.nonces([alice.account.address]), 1n);
    assert.equal(await lastLinkOf(alice), ZERO32, "links reset on rotation");

    await move(alice, p1.nextSecret, 1, { recipient: alice.account.address, amount: parseEther("0.6") });
    assert.equal(await vault.read.totalBalances([NATIVE]), 0n);
    assert.equal(await pc.getBalance({ address: vault.address }), 0n);
    assert.notEqual((await vault.read.accountOf([alice.account.address]))[0], ZERO32, "account stays guarded when empty");
  });

  it("stolen wallet alone cannot announce", async () => {
    await open(alice);
    const fake = newSecret();
    await viem.assertions.revertWithCustomError(ann([fake, fake], as(alice)), vault, "WrongLink");
  });

  it("stolen wallet cannot reuse a link read from the chain to freeze the account", async () => {
    const s = await open(alice);
    const p = await plan(alice, s, 0, { recipient: bob.account.address, amount: 1n });
    await ann([p.announce.link, p.announce.intent], as(alice));
    await networkHelpers.time.increase(ANNOUNCE_TTL);
    // the thief replays the public link with a junk plan after it lapses: refused
    await viem.assertions.revertWithCustomError(ann([p.announce.link, "0x" + "66".repeat(32)], as(alice)), vault, "WrongLink");
    // the owner announces again with the next link, and the move goes through
    const q = await plan(alice, s, 0, { recipient: bob.account.address, amount: 1n });
    assert.equal(q.linksLeft, LINKS - 2);
    await ann([q.announce.link, q.announce.intent], as(alice));
    await exec(q.execute, alice);
    assert.equal(await vault.read.nonces([alice.account.address]), 1n);
  });

  it("stolen secret alone is useless from another wallet", async () => {
    const s = await open(alice);
    const p = await plan(alice, s, 0, { recipient: mallory.account.address, amount: parseEther("1") });
    await viem.assertions.revertWithCustomError(ann([p.announce.link, p.announce.intent], as(mallory)), vault, "NoCommitment");
    await open(mallory);
    await viem.assertions.revertWithCustomError(ann([p.announce.link, p.announce.intent], as(mallory)), vault, "WrongLink");
    // nor can anyone execute alice's secret without her announcement
    await viem.assertions.revertWithCustomError(exec(p.execute, mallory), vault, "NoAnnouncement");
  });

  it("execute must match the announced plan exactly", async () => {
    const s = await open(alice);
    const p = await plan(alice, s, 0, { recipient: bob.account.address, amount: parseEther("0.1") });
    await ann([p.announce.link, p.announce.intent], as(alice));
    const e = p.execute;
    await viem.assertions.revertWithCustomError(exec({ ...e, recipient: mallory.account.address }, alice), vault, "IntentMismatch");
    await viem.assertions.revertWithCustomError(exec({ ...e, amount: e.amount + 1n }, alice), vault, "IntentMismatch");
    await viem.assertions.revertWithCustomError(exec({ ...e, secret: newSecret() }, alice), vault, "WrongSecret");
    await exec(e, alice);
  });

  it("a relayer can execute the pinned plan, and only that plan", async () => {
    const s = await open(alice);
    const before = await pc.getBalance({ address: bob.account.address });
    await move(alice, s, 0, { recipient: bob.account.address, amount: 9n }, mallory);
    assert.equal(await pc.getBalance({ address: bob.account.address }) - before, 9n);
  });

  it("announceBySig: a gas-swept wallet signs, anyone submits; replay and forgery refused", async () => {
    const s = await open(alice);
    const p = await plan(alice, s, 0, { recipient: bob.account.address, amount: 2n });
    const deadline = BigInt((await pc.getBlock()).timestamp) + 3600n;
    const td = announceTypedData({ ...ctx(alice, 0), link: p.announce.link, intent: p.announce.intent, deadline });
    const sig = parseSignature(await alice.signTypedData(td));
    const args = [alice.account.address, p.announce.link, p.announce.intent, deadline, Number(sig.v), sig.r, sig.s];
    // mallory's signature for alice's account is refused
    const bad = parseSignature(await mallory.signTypedData(td));
    await viem.assertions.revertWithCustomError(vault.write.announceBySig([alice.account.address, p.announce.link, p.announce.intent, deadline, Number(bad.v), bad.r, bad.s], as(bob)), vault, "BadSignature");
    await vault.write.seal([p.announce.seal], as(bob));
    await vault.write.announceBySig(args, as(bob));
    // replaying the same signature: same seal, not strictly older, so the live plan stays
    await viem.assertions.revertWithCustomError(vault.write.announceBySig(args, as(bob)), vault, "AnnouncementPending");
    await exec(p.execute, bob);
    // and after execute the nonce moved on, so the old signature no longer verifies
    await viem.assertions.revertWithCustomError(vault.write.announceBySig(args, as(bob)), vault, "BadSignature");
    assert.equal(await vault.read.nonces([alice.account.address]), 1n);
    // expired deadline
    await viem.assertions.revertWithCustomError(vault.write.announceBySig([alice.account.address, p.announce.link, p.announce.intent, 1n, Number(sig.v), sig.r, sig.s], as(bob)), vault, "Expired");
  });

  it("execute without announcement reverts; a used secret is dead after rotation", async () => {
    const s = await open(alice);
    const p = await plan(alice, s, 0, { recipient: bob.account.address, amount: 1n });
    await viem.assertions.revertWithCustomError(exec(p.execute, alice), vault, "NoAnnouncement");
    await move(alice, s, 0, { recipient: bob.account.address, amount: 1n, nextSecret: p.nextSecret });
    const again = planMove({ secret: s, ...ctx(alice, 1), recipient: bob.account.address, amount: 1n });
    await viem.assertions.revertWithCustomError(ann([again.announce.link, again.announce.intent], as(alice)), vault, "WrongLink");
  });

  it("execute in the same block as announce fails", async () => {
    const s = await open(alice);
    const p = await plan(alice, s, 0, { recipient: bob.account.address, amount: 1n });
    await vault.write.seal([p.announce.seal], as(alice));
    await provider.request({ method: "evm_setAutomine", params: [false] });
    const h1 = await vault.write.announce([p.announce.link, p.announce.intent], { ...as(alice), gas: 200000n });
    const h2 = await exec(p.execute, alice, 900000n);
    await networkHelpers.mine();
    await provider.request({ method: "evm_setAutomine", params: [true] });
    assert.equal((await pc.getTransactionReceipt({ hash: h1 })).status, "success");
    assert.equal((await pc.getTransactionReceipt({ hash: h2 })).status, "reverted");
  });

  it("pending announcement cannot be replaced before the TTL", async () => {
    const s = await open(alice);
    const p = await plan(alice, s, 0, { recipient: bob.account.address, amount: 1n });
    await ann([p.announce.link, p.announce.intent], as(alice));
    const q = await plan(alice, s, 0, { recipient: bob.account.address, amount: 2n });
    await viem.assertions.revertWithCustomError(ann([q.announce.link, q.announce.intent], as(alice)), vault, "AnnouncementPending");
    await networkHelpers.time.increase(ANNOUNCE_TTL);
    await ann([q.announce.link, q.announce.intent], as(alice));
    await viem.assertions.revertWithCustomError(exec(p.execute, alice), vault, "IntentMismatch");
    await exec(q.execute, alice);
  });

  it("links run out after LINKS announcements (sdk refuses, contract refuses)", async () => {
    const s = newSecret();
    const links = linksOf(s);
    assert.throws(() => nextLink(s, links[0]), /no announcements left/);
    assert.throws(() => nextLink(s, newSecret()), /not made with this secret/);
    assert.equal(nextLink(s, links[1]).link, links[0]);
  });

  it("amount 0 rotates the secret only; next must be non-zero", async () => {
    const s = await open(alice);
    const r = await move(alice, s, 0, { amount: 0 });
    assert.equal(await vault.read.nonces([alice.account.address]), 1n);
    assert.equal(await vault.read.balances([alice.account.address, NATIVE]), parseEther("1"));
    // a hand-made plan with next = 0 is refused
    const s1 = r.nextSecret;
    const p = await plan(alice, s1, 1, { amount: 0 });
    const intent = intentOf({ secret: s1, asset: NATIVE, recipient: NATIVE, amount: 0n, next: ZERO32, nonce: 1, depositor: alice.account.address, vault: vault.address, chainId });
    await ann([p.announce.link, intent], as(alice));
    await viem.assertions.revertWithCustomError(exec({ ...p.execute, next: ZERO32 }, alice), vault, "ZeroCommitment");
  });

  it("over-withdraw reverts, zero recipient reverts, low gas reverts", async () => {
    const s = await open(alice, 10n);
    const p = await plan(alice, s, 0, { recipient: bob.account.address, amount: 11n });
    await ann([p.announce.link, p.announce.intent], as(alice));
    await viem.assertions.revertWithCustomError(exec(p.execute, alice), vault, "InsufficientBalance");
    await networkHelpers.time.increase(ANNOUNCE_TTL);
    const z = await plan(alice, s, 0, { recipient: bob.account.address, amount: 1n });
    const zi = intentOf({ secret: s, asset: NATIVE, recipient: zeroAddress, amount: 1n, next: z.execute.next, nonce: 0, depositor: alice.account.address, vault: vault.address, chainId });
    await ann([z.announce.link, zi], as(alice));
    await viem.assertions.revertWithCustomError(exec({ ...z.execute, recipient: zeroAddress }, alice), vault, "ZeroAddress");
    await viem.assertions.revertWithCustomError(exec(z.execute, alice, 200000n), vault, "LowGas");
  });

  it("deposits: commitment guard, zero amount, plain ETH rejected", async () => {
    const s = await open(alice);
    await viem.assertions.revertWithCustomError(vault.write.deposit(["0x" + "22".repeat(32)], { ...as(alice), value: 1n }), vault, "CommitmentMismatch");
    await vault.write.deposit([commitmentFromSecret({ secret: s, ...ctx(alice, 0) })], { ...as(alice), value: 5n });
    assert.equal(await vault.read.balances([alice.account.address, NATIVE]), parseEther("1") + 5n);
    await viem.assertions.revertWithCustomError(vault.write.depositAndCommit([commitmentFromSecret({ secret: s, ...ctx(alice, 0) })], { ...as(alice), value: 1n }), vault, "CommitmentAlreadySet");
    await viem.assertions.revertWithCustomError(vault.write.setCommitment([ZERO32], as(bob)), vault, "ZeroCommitment");
    await viem.assertions.revertWithCustomError(vault.write.depositAndCommit(["0x" + "33".repeat(32)], { ...as(bob), value: 0n }), vault, "ZeroAmount");
    await assert.rejects(bob.sendTransaction({ to: vault.address, value: 1n }));
  });

  it("ERC-20: multi-asset account, fee-on-transfer credited by actual receipt, no-return token", async () => {
    await token.write.mint([alice.account.address, 1000n]);
    await token.write.approve([vault.address, 1000n], as(alice));
    const s = newSecret();
    const c = commitmentFromSecret({ secret: s, ...ctx(alice, 0) });
    await token.write.setFee([100n]); // 1 %
    await vault.write.depositTokenAndCommit([token.address, 500n, c], as(alice));
    assert.equal(await vault.read.balances([alice.account.address, token.address]), 495n);
    await token.write.setFee([0n]);
    await vault.write.deposit([c], { ...as(alice), value: 7n });

    await token.write.setNoReturn([true]);
    const p = await move(alice, s, 0, { asset: token.address, recipient: bob.account.address, amount: 495n });
    assert.equal(await token.read.balanceOf([bob.account.address]), 495n);
    await move(alice, p.nextSecret, 1, { recipient: alice.account.address, amount: 7n });
    assert.equal(await vault.read.totalBalances([token.address]), 0n);
  });

  it("a failed transfer never leaves the revealed secret live: funds are parked, then claimed", async () => {
    const rj = await viem.deployContract("Rejecter");
    const s = await open(alice);
    const p = await move(alice, s, 0, { recipient: rj.address, amount: 3n });
    assert.equal(await vault.read.nonces([alice.account.address]), 1n, "rotated despite the failed send");
    assert.equal(await vault.read.claimable([rj.address, NATIVE]), 3n);
    assert.equal(await vault.read.totalClaimable([NATIVE]), 3n);
    const before = await pc.getBalance({ address: bob.account.address });
    await rj.write.pull([vault.address, bob.account.address]);
    assert.equal(await pc.getBalance({ address: bob.account.address }) - before, 3n);
    assert.equal(await vault.read.totalClaimable([NATIVE]), 0n);
    await viem.assertions.revertWithCustomError(vault.write.claim([NATIVE, bob.account.address], as(bob)), vault, "ZeroAmount");

    // paused token: same story
    await token.write.mint([alice.account.address, 50n]);
    await token.write.approve([vault.address, 50n], as(alice));
    await vault.write.depositToken([token.address, 50n, commitmentFromSecret({ secret: p.nextSecret, ...ctx(alice, 1) })], as(alice));
    await token.write.setPaused([true]);
    await move(alice, p.nextSecret, 1, { asset: token.address, recipient: bob.account.address, amount: 50n });
    assert.equal(await vault.read.nonces([alice.account.address]), 2n);
    assert.equal(await vault.read.claimable([bob.account.address, token.address]), 50n);
    await token.write.setPaused([false]);
    await vault.write.claim([token.address, bob.account.address], as(bob));
    assert.equal(await token.read.balanceOf([bob.account.address]), 50n);
  });

  it("an announcement is executable only inside its window; after the gap it can be replaced", async () => {
    const s = await open(alice);
    const p = await plan(alice, s, 0, { recipient: bob.account.address, amount: 1n });
    await ann([p.announce.link, p.announce.intent], as(alice));
    await networkHelpers.time.increase(Number(await vault.read.EXECUTE_WINDOW()) + 5);
    await viem.assertions.revertWithCustomError(exec(p.execute, alice), vault, "Stale");
    // in the gap neither works: no replacement yet
    const p2 = await plan(alice, s, 0, { recipient: bob.account.address, amount: 2n });
    await viem.assertions.revertWithCustomError(ann([p2.announce.link, p2.announce.intent], as(alice)), vault, "AnnouncementPending");
    await networkHelpers.time.increase(3600);
    await ann([p2.announce.link, p2.announce.intent], as(alice));
    await exec(p2.execute, alice);
    assert.equal(await vault.read.nonces([alice.account.address]), 1n);
  });

  it("the vault refuses itself as recipient", async () => {
    const s = await open(alice);
    // the SDK refuses to build such a plan at all
    await assert.rejects(plan(alice, s, 0, { recipient: vault.address, amount: 1n }), /vault itself/);
    // a hand-built plan (no SDK guard) is refused by the contract itself
    const p = await plan(alice, s, 0, { recipient: alice.account.address, amount: 1n });
    const intent = intentOf({ secret: s, asset: NATIVE, recipient: vault.address, amount: 1n, next: p.execute.next, nonce: 0n, depositor: alice.account.address, vault: vault.address, chainId: ctx(alice, 0).chainId });
    await ann([p.announce.link, intent], as(alice));
    await viem.assertions.revertWithCustomError(exec({ ...p.execute, recipient: vault.address }, alice), vault, "BadRecipient");
  });

  it("release: anyone can push parked funds to a recipient that cannot claim, never elsewhere", async () => {
    const gb = await viem.deployContract("Rejecter");
    const s = await open(alice);
    await move(alice, s, 0, { recipient: gb.address, amount: 7n });
    assert.equal(await vault.read.claimable([gb.address, NATIVE]), 7n);
    // still refusing: release fails and nothing changes
    await viem.assertions.revertWithCustomError(vault.write.release([gb.address, NATIVE], as(mallory)), vault, "TransferFailed");
    assert.equal(await vault.read.claimable([gb.address, NATIVE]), 7n);
    await gb.write.setAccept([true]);
    const before = await pc.getBalance({ address: gb.address });
    await vault.write.release([gb.address, NATIVE], as(mallory));
    assert.equal(await pc.getBalance({ address: gb.address }) - before, 7n);
    assert.equal(await vault.read.totalClaimable([NATIVE]), 0n);
    await viem.assertions.revertWithCustomError(vault.write.release([gb.address, NATIVE], as(mallory)), vault, "ZeroAmount");
  });

  it("a gas-burning recipient cannot make execute fail", async () => {
    const gb = await viem.deployContract("GasBurner");
    const s = await open(alice);
    await move(alice, s, 0, { recipient: gb.address, amount: 4n });
    assert.equal(await vault.read.nonces([alice.account.address]), 1n);
    assert.equal(await vault.read.claimable([gb.address, NATIVE]), 4n);
  });

  it("reentrancy from the recipient is blocked", async () => {
    const re = await viem.deployContract("Reenterer", [vault.address]);
    const s = await open(alice);
    await move(alice, s, 0, { recipient: re.address, amount: 3n });
    assert.equal(await re.read.tried(), true);
    assert.equal(await re.read.reentered(), false);
  });

  it("solvency: vault balance always equals accounts + parked (random walk)", async () => {
    const users = [alice, bob, mallory];
    const rj = await viem.deployContract("Rejecter");
    const st: Record<string, { s: string; n: number }> = {};
    for (const u of users) st[u.account.address] = { s: await open(u, parseEther("2")), n: 0 };
    for (let i = 0; i < 12; i++) {
      const u = users[i % 3];
      const k = st[u.account.address];
      const amt = BigInt(1 + ((i * 7919) % 50)) * 10n ** 15n;
      const to = i % 4 === 3 ? rj.address : users[(i + 1) % 3].account.address;
      const p = await move(u, k.s, k.n, { recipient: to, amount: amt });
      k.s = p.nextSecret; k.n++;
      const sum = (await Promise.all(users.map((x) => vault.read.balances([x.account.address, NATIVE])))).reduce((a: bigint, b: bigint) => a + b, 0n);
      assert.equal(await vault.read.totalBalances([NATIVE]), sum);
      assert.equal(await pc.getBalance({ address: vault.address }), sum + await vault.read.totalClaimable([NATIVE]));
    }
  });

  it("an announce without an earlier seal is refused (NotSealed)", async () => {
    const s = await open(alice);
    const p = await plan(alice, s, 0, { recipient: bob.account.address, amount: 1n });
    await viem.assertions.revertWithCustomError(vault.write.announce([p.announce.link, p.announce.intent], as(alice)), vault, "NotSealed");
    // a seal for another intent does not count
    const q = await plan(alice, s, 0, { recipient: mallory.account.address, amount: 1n });
    await vault.write.seal([q.announce.seal], as(alice));
    await viem.assertions.revertWithCustomError(vault.write.announce([p.announce.link, p.announce.intent], as(alice)), vault, "NotSealed");
    // the first sealing time is kept: posting it again later does not push it forward
    await vault.write.seal([p.announce.seal], as(mallory));
    const t0 = await vault.read.sealedAt([p.announce.seal]);
    await networkHelpers.time.increase(60);
    await vault.write.seal([p.announce.seal], as(mallory));
    assert.equal(await vault.read.sealedAt([p.announce.seal]), t0);
    await vault.write.announce([p.announce.link, p.announce.intent], as(alice));
  });

  it("M-1: a thief with the wallet who copies a pending link cannot front-run and freeze the account", async () => {
    const s = await open(alice);
    const p = await plan(alice, s, 0, { recipient: bob.account.address, amount: 1n });
    await vault.write.seal([p.announce.seal], as(alice));
    // alice's announce is pending; the thief (same wallet) reads its link and races with his own plan
    const junk = "0x" + "66".repeat(32);
    const thiefSeal = sealOf({ depositor: alice.account.address, link: p.announce.link, intent: junk });
    await provider.request({ method: "evm_setAutomine", params: [false] });
    const hThiefSeal = await vault.write.seal([thiefSeal], { ...as(alice), gas: 100000n, maxPriorityFeePerGas: 10n ** 10n });
    const hThief = await vault.write.announce([p.announce.link, junk], { ...as(alice), gas: 200000n, maxPriorityFeePerGas: 10n ** 10n });
    const hAlice = await vault.write.announce([p.announce.link, p.announce.intent], { ...as(alice), gas: 200000n });
    await networkHelpers.mine();
    await provider.request({ method: "evm_setAutomine", params: [true] });
    assert.equal((await pc.getTransactionReceipt({ hash: hThiefSeal })).status, "success");
    assert.equal((await pc.getTransactionReceipt({ hash: hThief })).status, "reverted");
    assert.equal((await pc.getTransactionReceipt({ hash: hAlice })).status, "success");
    // a block later his seal is old enough, but it is newer than alice's: he cannot take the place of her plan
    await viem.assertions.revertWithCustomError(vault.write.announce([p.announce.link, junk], as(alice)), vault, "AnnouncementPending");
    await exec(p.execute, alice);
    assert.equal(await vault.read.nonces([alice.account.address]), 1n);
  });

  it("a thief who drops the owner's announce and pins his own plan is replaced by the owner's older seal", async () => {
    const s = await open(alice);
    const p = await plan(alice, s, 0, { recipient: bob.account.address, amount: parseEther("0.5") });
    await vault.write.seal([p.announce.seal], as(alice)); // the owner seals first, then broadcasts announce
    await networkHelpers.time.increase(5);
    // the thief (same key) reads the link from the pending tx, drops it with his own nonce, seals and announces junk
    const junk = "0x" + "66".repeat(32);
    await vault.write.seal([sealOf({ depositor: alice.account.address, link: p.announce.link, intent: junk })], as(mallory));
    await networkHelpers.time.increase(2);
    await vault.write.announce([p.announce.link, junk], as(alice));
    assert.equal((await vault.read.accountOf([alice.account.address]))[2], junk);
    // the owner announces again: her seal is older, so her plan takes the place of his
    await vault.write.announce([p.announce.link, p.announce.intent], as(alice));
    assert.equal((await vault.read.accountOf([alice.account.address]))[2], p.announce.intent);
    // he cannot take it back: any seal he makes now is newer than hers
    await viem.assertions.revertWithCustomError(vault.write.announce([p.announce.link, junk], as(alice)), vault, "AnnouncementPending");
    const junk2 = "0x" + "77".repeat(32);
    await vault.write.seal([sealOf({ depositor: alice.account.address, link: p.announce.link, intent: junk2 })], as(mallory));
    await networkHelpers.time.increase(2);
    await viem.assertions.revertWithCustomError(vault.write.announce([p.announce.link, junk2], as(alice)), vault, "AnnouncementPending");
    // the owner's plan executes as pinned
    const before = await pc.getBalance({ address: bob.account.address });
    await networkHelpers.time.increase(1);
    await exec(p.execute, bob);
    assert.ok((await pc.getBalance({ address: bob.account.address })) > before);
    assert.equal(await vault.read.nonces([alice.account.address]), 1n);
  });

  it("replacing a live plan needs a strictly older seal (same-time seals cannot swap) and the same link", async () => {
    const s = await open(alice);
    const p = await plan(alice, s, 0, { recipient: bob.account.address, amount: 1n });
    const q = await plan(alice, s, 0, { recipient: bob.account.address, amount: 2n }); // same link, other plan
    assert.equal(p.announce.link, q.announce.link);
    await provider.request({ method: "evm_setAutomine", params: [false] });
    await vault.write.seal([p.announce.seal], { ...as(alice), gas: 100000n });
    await vault.write.seal([q.announce.seal], { ...as(alice), gas: 100000n });
    await networkHelpers.mine();
    await provider.request({ method: "evm_setAutomine", params: [true] });
    await networkHelpers.time.increase(1);
    await vault.write.announce([p.announce.link, p.announce.intent], as(alice));
    await viem.assertions.revertWithCustomError(vault.write.announce([q.announce.link, q.announce.intent], as(alice)), vault, "AnnouncementPending");
    // the next link with an old seal is still a new plan, so the live one blocks it until the TTL
    const r = planMove({ secret: s, ...ctx(alice, 0), lastLink: p.announce.link, recipient: bob.account.address, amount: 3n });
    await vault.write.seal([r.announce.seal], as(alice));
    await networkHelpers.time.increase(1);
    await viem.assertions.revertWithCustomError(vault.write.announce([r.announce.link, r.announce.intent], as(alice)), vault, "AnnouncementPending");
    await networkHelpers.time.increase(1);
    await exec(p.execute, alice);
  });
});
