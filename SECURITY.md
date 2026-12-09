# Security

Twinlatch holds user funds. If you find a vulnerability in the contract, the engine, the web app or the CLI, report it privately through GitHub's "Report a vulnerability" (Security tab of this repository). Do not open a public issue, and do not test against other people's vault accounts.

## Status

- The contract is verified (exact match) on Sourcify and has no owner, no admin key, no upgrade path and no fee switch. Nobody can change it or pause it.
- It has not had an external audit yet. Use small amounts.
- Internal review so far: two independent automated security reviews of the contract, engine, app and CLI. Every finding was fixed or is listed under "Known limits" below.

## Scope

In scope:

- `contracts/contracts/TwinlatchVault.sol` at the deployed address listed in the README
- the web app at https://twinlatch.cloud and its API (`/api/*`)
- the `twinlatch` npm package (CLI + SDK)

Highest priority: anything that lets someone move funds out of a vault account without BOTH the depositor's wallet and the current secret, or that locks a depositor's funds for good.

Out of scope: attacks that need the depositor's wallet key AND their record file with its password; phishing sites; rate limits and denial of service against the public RPC or our server; missing headers without a concrete exploit; issues in third-party wallets.

## Known limits

- Someone holding the wallet key can delay a withdrawal by announcing their own plan on a link they copied, but the depositor's older seal takes the plan back (contract v3); they can never pin a plan of their own once the depositor has sealed first.
- The secret is only as safe as the record file and its password.
- Robinhood stock tokens are held as raw tokens; wallets may display them times a dividend multiplier.

## Rewards

Bug bounty: **[AMOUNT / TIERS TO BE DECIDED BY THE MAINTAINER]**. Until a reward pool is announced here, valid reports are credited publicly (with your permission) in the release notes.

## Response

We aim to acknowledge a report within 72 hours and to keep you posted until it is fixed. Please give us reasonable time to fix before any public disclosure.
