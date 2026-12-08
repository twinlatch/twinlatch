// Record files: the depositor's current secret plus public context, always encrypted with a password
// (scrypt N=2^17 r=8 p=1, 128 MiB per guess, + AES-256-GCM via WebCrypto: browsers and Node >= 19).
import { isAddress, isHex, getAddress } from "viem";
import { scryptAsync } from "@noble/hashes/scrypt";
import { commitmentFromSecret } from "./index.mjs";

export const MIN_PASSWORD = 12;
const KDF = { N: 2 ** 17, r: 8, p: 1 };
const te = new TextEncoder(), td = new TextDecoder();
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const subtle = () => globalThis.crypto.subtle;

async function keyFrom(password, salt, { N, r, p }) {
  const raw = await scryptAsync(te.encode(password.normalize("NFKC")), salt, { N, r, p, dkLen: 32, maxmem: 2 ** 28 });
  return subtle().importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/** Why a password is too weak, or null. */
export function passwordProblem(pw) {
  if (typeof pw !== "string" || pw.length < MIN_PASSWORD) return `use at least ${MIN_PASSWORD} characters`;
  if (new Set(pw).size < 5) return "too repetitive";
  return null;
}

/**
 * Build a record. `pending` (optional) carries the announced-but-not-executed move that produced this
 * record, so a closed tab can resume step 2: { secret, asset, recipient, amount, next, nonce }.
 */
export async function makeRecord({ secret, depositor, nonce, vault, chainId, password, pending = null, note = "" }) {
  const weak = passwordProblem(password);
  if (weak) throw new Error(`password: ${weak}`);
  const commitment = commitmentFromSecret({ secret, depositor, nonce, vault, chainId });
  const pub = { app: "twinlatch", v: 1, chainId: Number(chainId), vault: getAddress(vault), depositor: getAddress(depositor), nonce: Number(nonce), commitment, created: new Date().toISOString(), note: String(note).slice(0, 80) };
  const inner = JSON.stringify({ secret, pending: pending && { ...pending, amount: String(pending.amount) } });
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFrom(password, salt, KDF);
  const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv, additionalData: te.encode(pub.commitment) }, key, te.encode(inner)));
  return { ...pub, enc: { kdf: "scrypt", ...KDF, salt: b64(salt), iv: b64(iv), alg: "AES-256-GCM", ct: b64(ct) } };
}

/** Validate the public fields of a parsed record file. Throws with a readable message. */
export function checkRecord(r) {
  if (!r || r.app !== "twinlatch") throw new Error("not a record file from this vault");
  if (r.v !== 1) throw new Error("record from an older version of the vault");
  if (!isAddress(r.vault) || !isAddress(r.depositor)) throw new Error("record has a bad address");
  if (!Number.isSafeInteger(r.nonce) || r.nonce < 0 || !Number.isSafeInteger(r.chainId)) throw new Error("record has a bad nonce or chain");
  if (!isHex(r.commitment) || r.commitment.length !== 66) throw new Error("record has a bad commitment");
  const e = r.enc;
  if (!e || e.kdf !== "scrypt" || e.alg !== "AES-256-GCM") throw new Error("record is not encrypted the expected way");
  if (!(e.N >= 2 ** 15 && e.N <= 2 ** 20 && e.r === 8 && e.p >= 1 && e.p <= 4)) throw new Error("record has unusual encryption settings");
  return r;
}

export const isEncrypted = (r) => !!r?.enc;

/** Open a record: returns { secret, pending }. Verifies the secret against the stored commitment. */
export async function openRecord(r, password) {
  checkRecord(r);
  if (!password) throw new Error("this record is password protected");
  const e = r.enc;
  const key = await keyFrom(password, unb64(e.salt), e);
  let inner;
  try {
    inner = JSON.parse(td.decode(await subtle().decrypt({ name: "AES-GCM", iv: unb64(e.iv), additionalData: te.encode(r.commitment) }, key, unb64(e.ct))));
  } catch { throw new Error("wrong password (or the file was changed)"); }
  if (!isHex(inner.secret) || inner.secret.length !== 66) throw new Error("record secret is malformed");
  const c = commitmentFromSecret({ secret: inner.secret, depositor: r.depositor, nonce: r.nonce, vault: r.vault, chainId: r.chainId });
  if (c !== r.commitment) throw new Error("record secret does not match its commitment");
  if (inner.pending) inner.pending.amount = BigInt(inner.pending.amount);
  return inner;
}

export const recordFileName = (r) => `twinlatch-${r.depositor.slice(2, 8).toLowerCase()}-n${r.nonce}-${r.commitment.slice(2, 8)}.json`;
