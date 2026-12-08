// Local test chain for development: starts a Hardhat node, deploys TwinlatchVault and plays a short scenario
// with real transactions (deposit, announce, execute, a parked transfer) so the engine has something to index.
// Prints the env to start the engine against it. Nothing here touches a public network.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, http, parseEther, defineChain } from "viem";
import { commitmentFromSecret, newSecret, planMove, vaultAbi } from "twinlatch";

const here = path.dirname(fileURLToPath(import.meta.url));
const contracts = path.join(here, "..", "..", "contracts");
const RPC = process.env.DEVNET_RPC || "http://127.0.0.1:8545";
const chain = defineChain({ id: 31337, name: "devnet", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });

async function up() { try { const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' }); return r.ok; } catch { return false; } }

export async function startNode() {
  if (await up()) return null;
  const child = spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["hardhat", "node"], { cwd: contracts, stdio: "ignore", shell: process.platform === "win32", windowsHide: true });
  for (let i = 0; i < 120 && !(await up()); i++) await new Promise((r) => setTimeout(r, 500));
  if (!(await up())) throw new Error("hardhat node did not start");
  // real chains produce blocks on their own; make the test node do the same (1 block/s)
  await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"evm_setIntervalMining","params":[1000]}' });
  return child;
}

export async function deployAndPlay({ scenario = true } = {}) {
  const art = JSON.parse(readFileSync(path.join(contracts, "artifacts", "contracts", "TwinlatchVault.sol", "TwinlatchVault.json"), "utf8"));
  const pc = createPublicClient({ chain, transport: http(RPC) });
  // the node's own unlocked test accounts
  const accts = await pc.request({ method: "eth_accounts" });
  const [alice, bob, carol] = accts.slice(0, 3).map((a) => createWalletClient({ chain, transport: http(RPC), account: a }));
  const deployTx = await alice.deployContract({ abi: art.abi, bytecode: art.bytecode });
  const rc = await pc.waitForTransactionReceipt({ hash: deployTx });
  const vault = rc.contractAddress;
  const startBlock = Number(rc.blockNumber);
  // a test dollar token (6 decimals) so deposits of an ERC-20 can be tried locally; every test account gets 10,000
  const tk = JSON.parse(readFileSync(path.join(contracts, "artifacts", "contracts", "test", "Mocks.sol", "TestUSD.json"), "utf8"));
  const token = (await pc.waitForTransactionReceipt({ hash: await alice.deployContract({ abi: tk.abi, bytecode: tk.bytecode }) })).contractAddress;
  for (const a of accts.slice(0, 10)) await pc.waitForTransactionReceipt({ hash: await alice.writeContract({ address: token, abi: tk.abi, functionName: "mint", args: [a, 10_000n * 10n ** 6n] }) });
  if (!scenario) return { vault, startBlock, deployTx, pc, token };

  const w = async (wc, fn, args, value) => pc.waitForTransactionReceipt({ hash: await wc.writeContract({ address: vault, abi: vaultAbi, functionName: fn, args, value }) });
  const ctx = (wc, nonce) => ({ depositor: wc.account.address, nonce, vault, chainId: 31337 });
  const run = async (wc, p) => {
    await w(wc, "seal", [p.announce.seal]);
    await w(wc, "announce", [p.announce.link, p.announce.intent]);
    const e = p.execute;
    await w(wc, "execute", [e.depositor, e.asset, e.secret, e.recipient, e.amount, e.next]);
  };
  const sA = newSecret(), sB = newSecret(), sC = newSecret();
  await w(alice, "depositAndCommit", [commitmentFromSecret({ secret: sA, ...ctx(alice, 0) })], parseEther("1.5"));
  await w(bob, "depositAndCommit", [commitmentFromSecret({ secret: sB, ...ctx(bob, 0) })], parseEther("0.25"));
  await w(carol, "depositAndCommit", [commitmentFromSecret({ secret: sC, ...ctx(carol, 0) })], parseEther("0.05"));
  const pA = planMove({ secret: sA, ...ctx(alice, 0), recipient: bob.account.address, amount: parseEther("0.4") });
  await run(alice, pA);
  // carol sends everything to a contract that refuses ETH: the vault parks it for that address to claim
  const rj = JSON.parse(readFileSync(path.join(contracts, "artifacts", "contracts", "test", "Mocks.sol", "Rejecter.json"), "utf8"));
  const rjAddr = (await pc.waitForTransactionReceipt({ hash: await carol.deployContract({ abi: rj.abi, bytecode: rj.bytecode }) })).contractAddress;
  await run(carol, planMove({ secret: sC, ...ctx(carol, 0), recipient: rjAddr, amount: parseEther("0.05") }));
  const pB = planMove({ secret: sB, ...ctx(bob, 0), recipient: bob.account.address, amount: parseEther("0.1") });
  await w(bob, "seal", [pB.announce.seal]);
  await w(bob, "announce", [pB.announce.link, pB.announce.intent]); // left pending on purpose
  return { vault, startBlock, deployTx, pc, rejecter: rjAddr, token };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const child = await startNode();
  const r = await deployAndPlay();
  console.log(`devnet ready\n  RPC_URL=${RPC} CHAIN_ID=31337 VAULT_ADDRESS=${r.vault} START_BLOCK=${r.startBlock} DEV_TOKEN=${r.token}`);
  if (child) { console.log("hardhat node running (Ctrl+C to stop)"); process.on("SIGINT", () => { child.kill(); process.exit(0); }); }
}
