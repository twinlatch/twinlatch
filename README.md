<p align="center"><a href="https://twinlatch.cloud"><img src="x-kit/twinlatch-banner-1500x500.png" alt="Twinlatch: a stolen wallet alone moves nothing" width="100%"></a></p>

# Twinlatch

<p><a href="https://twinlatch.cloud">twinlatch.cloud</a> · <a href="https://x.com/twinlatchvault">X @twinlatchvault</a> · <a href="https://robinhoodchain.blockscout.com/address/0xA03589c19BCdFf1c222F53Aa31a2564FEA5F1083?tab=contract">verified contract</a></p>

A two-factor withdrawal vault for Robinhood Chain. Moving funds out needs **your wallet** and **a 32-byte secret that never leaves your device** until it is used. A stolen wallet alone moves nothing, and cannot even freeze the account.

> Experimental software. The contract has been reviewed internally and is covered by tests, but it has **not** been audited by an outside firm. Use amounts you can afford to lose.

## How it works

1. **Deposit & commit.** Your browser (or the CLI) makes a random secret `s` and saves it to a record file encrypted with your password (scrypt + AES-256-GCM). Only a hash goes on chain:
   `head = keccak^128(keccak(TAG_LINK, s))`, `C = keccak(TAG_COMMIT, head, you, nonce, vault, chainId)`.
2. **Announce.** The wallet reveals the next unused link of the secret's hash chain and pins a plan hash
   `I = keccak(TAG_INTENT, s, asset, recipient, amount, C_next, nonce, you, vault, chainId)`.
   Every link works once, so a thief holding the wallet and reading old links from the chain still cannot announce. A live plan cannot be replaced for 24 h.
3. **Execute.** A moment later the secret is revealed. It must match the commitment and the pinned plan. The account then always rotates to `C_next`; if the recipient refuses the funds they are parked for it to `claim`, so a revealed secret never keeps guarding money.

| If this happens | Hot wallet | Twinlatch |
|---|---|---|
| Seed phrase phished | gone | safe: no secret, no announcement |
| Malicious approval signed | drained | safe: the vault never gives allowances |
| Record file stolen | n/a | safe while the wallet is safe; rotate the secret |
| Wallet and current secret stolen | gone | gone: two keys, not magic |
| Wallet drained and gas swept by a bot | stuck | sign the announcement (no gas), any wallet relays it |

## Repository

| Folder | What |
|---|---|
| `contracts/` | `TwinlatchVault.sol` (no owner, no admin, no upgrade, no fee) and its tests (Hardhat 3, viem, node:test) |
| `sdk/` | npm package `twinlatch`: key math, encrypted record files, and the `twinlatch` CLI |
| `engine/` | Node indexer + HTTP API + static site server (SQLite) |
| `web/` | Landing page and the `/app/` dApp (plain HTML/CSS, esbuild bundles) |
| `deploy/` | systemd units (memory/CPU capped), nginx site, daily backup timer |
| `scripts/local.mjs` | one command to run everything on a local test chain |

## Run it locally (no real money)

Needs Node.js 22 or newer.

```bash
npm run local            # local chain + vault with a short demo history
npm run local -- --empty # same, without the demo history
```

Then open http://127.0.0.1:8796/app/, connect a wallet, accept the "add network" prompt (chain 31337, RPC http://127.0.0.1:8545) and press **Get 10 test ETH**.

## Tests

```bash
npm test                     # contract (20) + engine (9)
cd sdk && npm test           # CLI end to end (6), needs the local chain from `npm run local`
```

## Public API (engine)

All read-only, JSON, rate-limited per IP.

| Path | What |
|---|---|
| `/api/stats`, `/api/series?days=N` | Vault totals and history |
| `/api/activity`, `/api/stream` | Latest events, and the same as a live stream (SSE) |
| `/api/account/:address` | A vault account: balances, nonce, pending plan |
| `/api/wallet/:address` | Wallet check: plain wallet, contract, or EIP-7702 delegation (and its target), ETH balance, sent count, vault account |
| `/api/assets`, `/api/gas`, `/api/config` | Asset list with prices, live gas cost, chain config |

## Mainnet deployment

| | |
|---|---|
| Network | Robinhood Chain (chain ID 4663) |
| TwinlatchVault (v3, sealed announce, older seal takes back a hijacked plan) | `0xA03589c19BCdFf1c222F53Aa31a2564FEA5F1083` |
| Deploy tx | `0x7e6e91b4011c5b6346ea301a8719bd4455e51f1fd1924c121aac23f495f077e7` |
| Block | 133488821 |
| Retired (v2, emptied) | `0x00c5a1a1e25bf6381fa015dbb907dd62e692a202` |
| Retired (v1, no seal step, emptied) | `0x20da991836a645e2481bf1b8a5399b2127221efe` |

The on-chain runtime code matches `contracts/artifacts` byte for byte. The contract has not had an external audit.

## Deploying

1. **Contract** (by the key owner):
   ```bash
   cd contracts
   npx hardhat keystore set ROBINHOOD_DEPLOYER_KEY
   npx hardhat run scripts/deploy.ts --network robinhood
   npx hardhat verify --network robinhood <address>
   ```
2. **Engine + site** on a server: copy the repo to `/opt/twinlatch`, run `npm ci` in `sdk`, `engine`, `web` and `npm run build` in `web`, put `.env.example` (filled in) at `/etc/twinlatch/engine.env`, install the files in `deploy/`, then `certbot --nginx`.

## License

MIT
