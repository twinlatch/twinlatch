// Key math for TwinlatchVault v2. Pure functions, no network. Mirrors the contract exactly.
import { encodeAbiParameters, keccak256, toHex, stringToHex, isAddress, isHex, getAddress } from "viem";
import { vaultAbi } from "./abi.mjs";

export { vaultAbi };
export const NATIVE = "0x0000000000000000000000000000000000000000";
export const ZERO32 = "0x" + "00".repeat(32);
export const LINKS = 128;
export const TAG_LINK = keccak256(stringToHex("TwinlatchVault.link.v1"));
export const TAG_COMMIT = keccak256(stringToHex("TwinlatchVault.commitment.v1"));
export const TAG_INTENT = keccak256(stringToHex("TwinlatchVault.intent.v1"));
export const TAG_SEAL = keccak256(stringToHex("TwinlatchVault.seal.v1"));
export const ANNOUNCE_TTL = 86400;
/** The contract executes a plan only during this part of its announcement (the last hour is a gap). */
export const EXECUTE_WINDOW = ANNOUNCE_TTL - 3600;
/** Clients stop revealing the secret this long before the window closes, so a slow inclusion still lands. */
export const REVEAL_MARGIN = 600;
/** True while it is safe to send execute for a plan announced at `announcedAt` (seconds). Pass the later of
 *  the local clock and the latest block time as `now`. */
export const canReveal = (announcedAt, now) => Number(now) < Number(announcedAt) + EXECUTE_WINDOW - REVEAL_MARGIN;

const b32 = { type: "bytes32" };
const addr = { type: "address" };
const u256 = { type: "uint256" };

function need32(x, name) {
  if (!isHex(x) || x.length !== 66) throw new Error(`${name} must be 32 bytes hex`);
  return x.toLowerCase();
}
function needAddr(x, name) {
  if (!isAddress(x)) throw new Error(`${name} must be an address`);
  return getAddress(x);
}

/** Fresh 32-byte secret from a CSPRNG (browser or Node >= 19). */
export function newSecret() {
  const b = new Uint8Array(32);
  globalThis.crypto.getRandomValues(b);
  if (b.every((x) => x === 0)) throw new Error("RNG returned zeros");
  return toHex(b);
}

/** All links of a secret: links[0] = keccak(TAG_LINK, s), links[i+1] = keccak(links[i]), links[LINKS] = head. */
export function linksOf(secret) {
  const out = [keccak256(encodeAbiParameters([b32, b32], [TAG_LINK, need32(secret, "secret")]))];
  for (let i = 0; i < LINKS; i++) out.push(keccak256(out[i]));
  return out;
}
export const linkOf = (secret, index) => linksOf(secret)[index];
export const headOf = (secret) => linksOf(secret)[LINKS];

export function commitmentOf({ head, depositor, nonce, vault, chainId }) {
  return keccak256(
    encodeAbiParameters([b32, b32, addr, u256, addr, u256], [
      TAG_COMMIT, need32(head, "head"), needAddr(depositor, "depositor"), BigInt(nonce), needAddr(vault, "vault"), BigInt(chainId),
    ]),
  );
}

/** Commitment straight from the secret. */
export function commitmentFromSecret({ secret, depositor, nonce, vault, chainId }) {
  return commitmentOf({ head: headOf(secret), depositor, nonce, vault, chainId });
}

export function intentOf({ secret, asset, recipient, amount, next, nonce, depositor, vault, chainId }) {
  return keccak256(
    encodeAbiParameters([b32, b32, addr, addr, u256, b32, u256, addr, addr, u256], [
      TAG_INTENT, need32(secret, "secret"), needAddr(asset, "asset"), needAddr(recipient, "recipient"), BigInt(amount),
      need32(next, "next"), BigInt(nonce), needAddr(depositor, "depositor"), needAddr(vault, "vault"), BigInt(chainId),
    ]),
  );
}

/**
 * The link to reveal in the next announce, given the account's `lastLink` on chain (ZERO32 = none yet).
 * Throws if `lastLink` is not from this secret, or if every link has been used (rotate from a fresh record).
 */
export function nextLink(secret, lastLink = ZERO32) {
  const links = linksOf(secret);
  if (!lastLink || BigInt(lastLink) === 0n) return { link: links[LINKS - 1], index: LINKS - 1, left: LINKS - 1 };
  const i = links.indexOf(need32(lastLink, "lastLink"));
  if (i < 0) throw new Error("the last announcement on chain was not made with this secret");
  if (i === 0) throw new Error("this secret has no announcements left");
  return { link: links[i - 1], index: i - 1, left: i - 1 };
}

/**
 * Everything needed for one move: step-1 args, step-2 args and the next secret.
 * `lastLink` is accountOf(depositor).link on chain. `amount = 0` rotates the secret only.
 */
export function planMove({ secret, depositor, nonce, vault, chainId, asset = NATIVE, recipient, amount, nextSecret, lastLink = ZERO32 }) {
  const n = BigInt(nonce);
  const dep = needAddr(depositor, "depositor");
  const ns = nextSecret ?? newSecret();
  if (need32(ns, "nextSecret") === need32(secret, "secret")) throw new Error("next secret must differ");
  const next = commitmentFromSecret({ secret: ns, depositor: dep, nonce: n + 1n, vault, chainId });
  const rcpt = BigInt(amount) === 0n && !recipient ? NATIVE : needAddr(recipient, "recipient");
  if (BigInt(amount) > 0n && BigInt(rcpt) === 0n) throw new Error("recipient required");
  if (BigInt(rcpt) === BigInt(vault)) throw new Error("the vault itself cannot be the recipient");
  const intent = intentOf({ secret, asset, recipient: rcpt, amount, next, nonce: n, depositor: dep, vault, chainId });
  const { link, left } = nextLink(secret, lastLink);
  return {
    announce: { link, intent, seal: sealOf({ depositor: dep, link, intent }) },
    execute: { depositor: dep, asset: getAddress(asset), secret, recipient: getAddress(rcpt), amount: BigInt(amount), next },
    nextSecret: ns,
    nextNonce: n + 1n,
    linksLeft: left,
  };
}

/**
 * The seal posted before an announce: it hides the link, so a pending announce cannot be copied by someone who
 * holds the wallet but not the secret. The contract needs it at an earlier timestamp than the announce.
 */
export function sealOf({ depositor, link, intent }) {
  return keccak256(encodeAbiParameters([b32, addr, b32, b32], [TAG_SEAL, needAddr(depositor, "depositor"), need32(link, "link"), need32(intent, "intent")]));
}

/** EIP-712 typed data for announceBySig (sign with the depositor wallet; anyone can submit). */
export function announceTypedData({ depositor, link, intent, nonce, deadline, vault, chainId }) {
  return {
    domain: { name: "TwinlatchVault", version: "1", chainId: Number(chainId), verifyingContract: needAddr(vault, "vault") },
    types: { Announce: [
      { name: "depositor", type: "address" }, { name: "link", type: "bytes32" }, { name: "intent", type: "bytes32" },
      { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" },
    ] },
    primaryType: "Announce",
    message: { depositor: needAddr(depositor, "depositor"), link: need32(link, "link"), intent: need32(intent, "intent"), nonce: BigInt(nonce), deadline: BigInt(deadline) },
  };
}

export { makeRecord, openRecord, checkRecord, isEncrypted, recordFileName, MIN_PASSWORD, passwordProblem } from "./record.mjs";
