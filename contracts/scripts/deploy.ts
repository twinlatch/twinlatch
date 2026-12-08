// Deploys TwinlatchVault. Run by the owner of the deployer key, never by a bot:
//   npx hardhat keystore set ROBINHOOD_DEPLOYER_KEY
//   npx hardhat run scripts/deploy.ts --network robinhood
// Prints the address and block for the engine's VAULT_ADDRESS and START_BLOCK.
import { network } from "hardhat";
import { formatEther } from "viem";

const { viem } = await network.connect();
const pc = await viem.getPublicClient();
const [deployer] = await viem.getWalletClients();
const chainId = await pc.getChainId();
const bal = await pc.getBalance({ address: deployer.account.address });
console.log(`chain ${chainId}, deployer ${deployer.account.address}, balance ${formatEther(bal)} ETH`);
if (bal === 0n) throw new Error("the deployer has no ETH for gas");

// Send the deployment ourselves: the hash comes back at once, and a load-balanced
// RPC that has not seen the tx yet only makes us wait instead of throwing.
const artifact = await import("../artifacts/contracts/TwinlatchVault.sol/TwinlatchVault.json", { with: { type: "json" } });
const hash = await deployer.deployContract({ abi: artifact.default.abi, bytecode: artifact.default.bytecode as `0x${string}` });
console.log(`deploy tx ${hash}`);
const rc = await pc.waitForTransactionReceipt({ hash, retryCount: 30, pollingInterval: 2_000, timeout: 180_000 });
if (rc.status !== "success" || !rc.contractAddress) throw new Error("deployment reverted");
const vault = { address: rc.contractAddress };
const deploymentTransaction = { hash };
const code = await pc.getCode({ address: vault.address });
if (!code || code === "0x") throw new Error("no code at the new address");
console.log(`
TwinlatchVault deployed
  VAULT_ADDRESS=${vault.address}
  START_BLOCK=${rc.blockNumber}
  DEPLOY_TX=${deploymentTransaction.hash}
`);
console.log(`Verify the source on Blockscout:
  npx hardhat verify --network robinhood ${vault.address}`);
