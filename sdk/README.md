# twinlatch

SDK and CLI for **Twinlatch**, a two-factor withdrawal vault on Robinhood Chain: moving funds needs your wallet **and** a secret that never leaves your device. Works with any RPC endpoint, no website needed.

> Experimental, not externally audited. Use amounts you can afford to lose.

## CLI

```bash
npx twinlatch help
```

```bash
# on Robinhood Chain mainnet the vault defaults to 0xA03589c19BCdFf1c222F53Aa31a2564FEA5F1083
# keys and passwords: environment, or asked with hidden input
twinlatch open --amount 0.5                         # first deposit, writes an encrypted record file
twinlatch status 0xYourAddress
twinlatch withdraw --record twinlatch-....json --to 0xRecipient --amount 0.2
twinlatch resume --record <next-record>.json        # finish a withdrawal that stopped halfway
twinlatch rotate --record <record>.json             # new secret, nothing moves
twinlatch check <record>.json
```

**Gas-swept wallet?** The drained wallet only signs; another wallet pays:

```bash
TWINLATCH_PAYER_KEY=0x... twinlatch rescue --record <record>.json --to 0xSafeAddress --amount 0.5
```

The signed plan fixes the recipient, so whoever pays the gas cannot change where the funds go.

Every move writes the **next** record first, reads it back and opens it with the password before anything is sent.

| Variable | Meaning |
|---|---|
| `TWINLATCH_RPC` | RPC URL (default `https://rpc.mainnet.chain.robinhood.com`) |
| `TWINLATCH_VAULT` | vault address |
| `TWINLATCH_KEY` | depositor wallet private key |
| `TWINLATCH_PAYER_KEY` | `rescue`/`resume` only: wallet that pays gas |
| `TWINLATCH_PASSWORD` | record password (12+ characters) |

## SDK

```js
import { newSecret, commitmentFromSecret, planMove, makeRecord, openRecord, vaultAbi } from "twinlatch";

const secret = newSecret();
const commitment = commitmentFromSecret({ secret, depositor, nonce: 0n, vault, chainId: 4663 });
const record = await makeRecord({ secret, depositor, nonce: 0n, vault, chainId: 4663, password });

// later: one move = seal(plan.announce.seal), then announce(link, intent) in a later block, then execute(...)
const plan = planMove({ secret, depositor, nonce, vault, chainId, asset, recipient, amount, lastLink });
```

All functions are pure and mirror the contract exactly (the test suite checks every hash against it).

## License

MIT
