import { defineConfig, configVariable } from "hardhat/config";
import hardhatToolboxViem from "@nomicfoundation/hardhat-toolbox-viem";

export default defineConfig({
  plugins: [hardhatToolboxViem],
  solidity: {
    version: "0.8.28",
    settings: { optimizer: { enabled: true, runs: 10000 }, evmVersion: "cancun" },
  },
  networks: {
    // Robinhood Chain mainnet. The deployer key lives in Hardhat's encrypted keystore:
    //   npx hardhat keystore set ROBINHOOD_DEPLOYER_KEY
    robinhood: {
      type: "http",
      chainType: "generic",
      chainId: 4663,
      url: "https://rpc.mainnet.chain.robinhood.com",
      accounts: [configVariable("ROBINHOOD_DEPLOYER_KEY")],
    },
  },
  chainDescriptors: {
    4663: {
      name: "Robinhood Chain",
      blockExplorers: {
        blockscout: { name: "Blockscout", url: "https://robinhoodchain.blockscout.com", apiUrl: "https://robinhoodchain.blockscout.com/api" },
      },
    },
  },
  verify: { blockscout: { enabled: true }, etherscan: { enabled: false } },
});
