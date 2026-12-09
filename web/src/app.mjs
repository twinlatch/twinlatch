// The vault app: connect, deposit, withdraw (announce → execute), check records, history.
import { createWalletClient, createPublicClient, custom, parseUnits, formatUnits, isAddress, getAddress, defineChain, parseAbi, maxUint256 } from "viem";
import { newSecret, planMove, intentOf, sealOf, vaultAbi, NATIVE, ZERO32, ANNOUNCE_TTL, canReveal, makeRecord, openRecord, checkRecord, recordFileName, passwordProblem, MIN_PASSWORD } from "twinlatch";
import * as alerts from "./alerts.mjs";
import { fx } from "./fx.mjs";
import { printPaper, askPaste } from "./paper.mjs";
import { $, $$, api, usd, amt, ago, dur, utc, short, esc, toast, setText, countTo, copyButtons } from "./shared.mjs";

const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)", "function approve(address,uint256) returns (bool)", "function decimals() view returns (uint8)"]);
const S = { cfg: null, chain: null, provider: null, wallet: null, pub: null, me: null, onchain: null, view: null, depAsset: null, assets: [], rec: null, opened: null, mode: "keep", busy: false };

// ---------------------------------------------------------------- wallet
const providers = [];
addEventListener("eip6963:announceProvider", (e) => { if (!providers.some((p) => p.info.uuid === e.detail.info.uuid)) providers.push(e.detail); });
dispatchEvent(new Event("eip6963:requestProvider"));

function pickProvider() {
  if (providers.length < 2) return Promise.resolve(providers[0]?.provider || window.ethereum || null);
  // More than one wallet extension: let the user choose instead of guessing.
  const dlg = $("#wallet-dlg"), list = $("#wallet-list");
  list.replaceChildren(...providers.map((p, i) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "wallet-opt"; b.dataset.i = i;
    if (/^data:image\//.test(p.info.icon || "")) { const img = document.createElement("img"); img.src = p.info.icon; img.alt = ""; img.width = 28; img.height = 28; b.append(img); }
    const t = document.createElement("span"); t.textContent = p.info.name || "Wallet"; b.append(t);
    return b;
  }));
  return new Promise((res) => {
    const done = (v) => { list.onclick = null; dlg.onclose = null; dlg.close(); res(v); };
    list.onclick = (e) => { const b = e.target.closest(".wallet-opt"); if (!b) return; const w = providers[+b.dataset.i]; try { localStorage.setItem(LAST, w.info.rdns || w.info.name); } catch {} done(w.provider); };
    dlg.onclose = () => res(null);
    dlg.showModal();
  });
}

const LAST = "twinlatch.wallet";
async function connect(given) {
  const p = given || await pickProvider();
  if (!p && providers.length > 1) return; // picker dismissed
  if (!p) { notice(`No browser wallet found. Install a wallet extension (Rabby, MetaMask, Brave Wallet) or open this page in a wallet's browser.`); return; }
  S.provider = p;
  const [acc] = await p.request({ method: "eth_requestAccounts" });
  S.me = getAddress(acc);
  S.wallet = createWalletClient({ chain: S.chain, transport: custom(p), account: S.me });
  S.pub = createPublicClient({ chain: S.chain, transport: custom(p) });
  if (!p._twinlatch) {
    p._twinlatch = true;
    p.on?.("accountsChanged", (a) => { // a pending record must never be sent from another account
      S.rec = null; S.opened = null; resetWithdraw();
      if (!a?.length) { S.me = null; render(); return; }
      S.me = getAddress(a[0]); S.wallet = createWalletClient({ chain: S.chain, transport: custom(p), account: S.me }); refresh();
    });
    p.on?.("chainChanged", () => refresh());
  }
  await ensureChain();
  await refresh();
}

async function ensureChain() {
  const id = parseInt(await S.provider.request({ method: "eth_chainId" }), 16);
  if (id === S.cfg.chainId) return true;
  try {
    await S.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x" + S.cfg.chainId.toString(16) }] });
  } catch (e) {
    if (e.code !== 4902 && !/unrecognized|not added/i.test(e.message)) throw e;
    await S.provider.request({ method: "wallet_addEthereumChain", params: [{ chainId: "0x" + S.cfg.chainId.toString(16), chainName: S.cfg.chainName, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: [S.cfg.rpcUrl], blockExplorerUrls: S.cfg.explorer ? [S.cfg.explorer] : [] }] });
  }
  return parseInt(await S.provider.request({ method: "eth_chainId" }), 16) === S.cfg.chainId;
}
async function onRightChain() { return S.provider && parseInt(await S.provider.request({ method: "eth_chainId" }), 16) === S.cfg.chainId; }

// ---------------------------------------------------------------- state
async function readOnchain() {
  const [commitment, nonce, intent, announcedAt, link] = await S.pub.readContract({ address: S.cfg.vault, abi: vaultAbi, functionName: "accountOf", args: [S.me] });
  return { commitment, nonce, intent, announcedAt: Number(announcedAt), link };
}

async function refresh() {
  if (!S.me || !S.cfg.vault) return render();
  try {
    if (!(await onRightChain())) { S.onchain = null; return render(); }
    S.onchain = await readOnchain();
    S.view = await api(`/api/account/${S.me}`).catch(() => null);
    await chainBalances();
  } catch (e) { toast(`Could not read the vault: ${e.shortMessage || e.message}`); }
  render();
  loadHistory();
}

// ---- commitments this browser has seen in the user's own records: top-ups only go under one of these
const ckKey = (a) => `twinlatch.commits.${String(a).toLowerCase()}`;
const commits = (a) => { try { return JSON.parse(localStorage.getItem(ckKey(a)) || "[]"); } catch { return []; } };
const knownCommit = (a, c) => !!a && commits(a).includes(c);
function rememberCommit(a, c) { try { localStorage.setItem(ckKey(a), JSON.stringify([...new Set([c, ...commits(a)])].slice(0, 20))); } catch {} }

// ---- destination check: saved addresses + look-alike (address poisoning) warning, all local
const bookKey = () => `twinlatch.to.${S.me?.toLowerCase()}`;
const book = () => { try { return JSON.parse(localStorage.getItem(bookKey()) || "[]").filter((x) => isAddress(x.a)); } catch { return []; } };
function rememberTo(a) {
  if (!S.me) return;
  const b = book().filter((x) => x.a.toLowerCase() !== a.toLowerCase());
  const old = book().find((x) => x.a.toLowerCase() === a.toLowerCase());
  b.unshift({ a: getAddress(a), n: (old?.n || 0) + 1, t: Date.now() });
  try { localStorage.setItem(bookKey(), JSON.stringify(b.slice(0, 12))); } catch {}
}
function addrCheck(to) {
  const t = to.toLowerCase();
  if (/^0x0{40}$/.test(t)) return { block: "Sending to the zero address burns the funds" };
  if (S.cfg?.vault && t === S.cfg.vault.toLowerCase()) return { block: "That is the vault itself, not a wallet" };
  const mine = S.me ? [{ a: S.me, own: true }] : [];
  const all = [...mine, ...book()];
  if (delegated.has(t)) return { risky: "delegated wallet (EIP-7702)" };
  const same = all.find((x) => x.a.toLowerCase() === t);
  if (same?.own) return { fresh: "Your connected wallet. If its key might be stolen, a thief can take the funds from there: send to a different wallet." };
  if (same) return { ok: `Used before (${same.n}×).` };
  const twin = all.find((x) => { const k = x.a.toLowerCase(); return k.slice(2, 6) === t.slice(2, 6) && k.slice(-4) === t.slice(-4); });
  if (twin) return { risky: `Looks like ${short(twin.a)}${twin.own ? " (your wallet)" : ""} but is a different address. This is how address poisoning steals funds: check the middle characters.` };
  return { fresh: "New address: you have not sent here from this browser before." };
}
const group = (a) => a.slice(2).match(/.{1,4}/g).join(" ");
let codeSeq = 0;
const delegated = new Set();
async function addrHint() {
  const el = $("#wd-to-check"), ack = $("#wd-ack-wrap"), to = $("#wd-to").value.trim();
  el.className = "hint addr-check"; el.textContent = ""; ack.hidden = true;
  if (S.mode === "rotate") return;
  if (!isAddress(to)) {
    if (isAddress(to, { strict: false })) { el.classList.add("bad"); el.textContent = "The capital letters do not match this address's checksum: one character is probably wrong. Copy it again from the source."; }
    else if (to.length > 2) { el.classList.add("warn"); el.textContent = /^0x[0-9a-fA-F]*$/.test(to) ? `${42 - to.length > 0 ? 42 - to.length + " characters missing" : "too long"}: an address is 0x + 40 characters.` : "Not an address: use 0x followed by 40 hex characters."; }
    return;
  }
  const c = addrCheck(to);
  if (c.block) { el.classList.add("bad"); el.textContent = c.block; return; }
  if (c.risky) { el.classList.add("bad"); el.textContent = c.risky; ack.hidden = false; }
  else if (c.fresh) { el.classList.add("warn"); el.textContent = `${c.fresh} 0x ${group(getAddress(to))}`; }
  else { el.classList.add("good"); el.textContent = c.ok; }
  const seq = ++codeSeq;
  try {
    const code = await S.pub?.getCode({ address: getAddress(to) });
    if (seq !== codeSeq) return;
    if (code && code.toLowerCase().startsWith("0xef0100")) {
      delegated.add(to.toLowerCase());
      el.className = "hint addr-check bad";
      el.textContent = `This wallet has delegated its code to ${short("0x" + code.slice(8, 48))} (EIP-7702). Sweeper bots use exactly this to drain whatever arrives: do not send here unless you set that delegation up yourself.`;
      $("#wd-ack-wrap").hidden = false; wdButton();
    } else if (code && code !== "0x") el.textContent += " It is a contract: if it refuses the transfer, the funds are parked in the vault for you to claim.";
  } catch {}
}
function renderRecent() {
  const box = $("#wd-recent"), b = book().filter((x) => x.a !== S.me).slice(0, 4);
  box.hidden = !b.length || S.mode === "rotate";
  box.innerHTML = b.map((x) => `<button type="button" class="chip mono" data-a="${x.a}" title="${x.a}">${short(x.a)}</button>`).join("");
}

const known = () => JSON.parse(localStorage.getItem(`twinlatch.intents.${S.me?.toLowerCase()}`) || "[]");
const remember = (i) => localStorage.setItem(`twinlatch.intents.${S.me.toLowerCase()}`, JSON.stringify([...new Set([...known(), i])].slice(-50)));

// the two keys, as they stand in this browser right now
function keys() {
  const w = !!(S.me && S.onchain), s = !!(S.opened && !S.opened.resume);
  $("#k-wallet").classList.toggle("on", w);
  $("#k-secret").classList.toggle("on", s);
  $("#k-wallet-s").textContent = !S.me ? "not connected" : w ? short(S.me) : "wrong network";
  $("#k-secret-s").textContent = s ? `record #${S.opened.nonce} unlocked` : S.rec ? "enter the password" : "record locked";
  const out = $("#k-out"), both = w && s;
  out.textContent = both ? "ready to move" : "nothing moves";
  out.classList.toggle("on", both);
}

function alertButton() {
  const b = $("#alert-me");
  if (!S.me) { b.hidden = true; return; }
  b.hidden = false;
  const on = alerts.isWatched(S.me);
  b.textContent = on ? "Alerts on · turn off" : "Alert me about my vault";
  b.classList.toggle("on", on);
}

function render() {
  keys(); alertButton();
  const who = $("#who"), btn = $("#connect");
  if (!S.cfg.vault) notice("The vault contract is not deployed yet, so deposits are off. Everything else on this page works the moment it is.");
  if (!S.me) {
    who.innerHTML = ""; btn.hidden = false; btn.innerHTML = `<span>Connect<span class="hide-xs"> wallet</span></span>`;
    $("#acct-state").textContent = "Not connected";
    ["#a-status", "#a-value", "#a-nonce", "#a-pending"].forEach((s) => ($(s).textContent = "—"));
    $("#balances").innerHTML = ""; $("#alarm").hidden = true;
    depButton(); return;
  }
  btn.hidden = true;
  const bad = !S.onchain;
  who.innerHTML = `<span class="net ${bad ? "bad" : ""}">${bad ? "wrong network" : esc(S.cfg.chainName)}</span><button class="copy mono" data-copy="${esc(S.me)}">${esc(short(S.me))}</button>`;
  if (bad) {
    $("#acct-state").textContent = "Switch network";
    who.querySelector(".net").outerHTML = `<button class="btn small red" id="switch">Switch to ${esc(S.cfg.chainName)}</button>`;
    $("#switch").onclick = () => ensureChain().then(refresh).catch((e) => toast(e.shortMessage || e.message));
    depButton(); return;
  }
  const o = S.onchain, open = o.commitment !== ZERO32;
  $("#acct-state").textContent = open ? "Vault open" : "No vault yet";
  setText($("#a-status"), open ? "Active" : "—");
  if (S.view?.valueUsd != null) countTo($("#a-value"), S.view.valueUsd, (v) => usd(v)); else setText($("#a-value"), open ? "—" : "$0");
  setText($("#a-nonce"), String(o.nonce));
  const now = Date.now() / 1000;
  if (o.intent !== ZERO32) {
    const left = o.announcedAt + ANNOUNCE_TTL - now;
    setText($("#a-pending"), left > 0 ? `${dur(left)} left` : "expired");
    const mine = known().includes(o.intent);
    $("#alarm").hidden = mine;
    if (!mine) $("#alarm").innerHTML = `<b>A withdrawal plan is pending that this browser did not create</b> (announced ${esc(utc(o.announcedAt))}). If you made it on another device, ignore this. If not, someone has your wallet <em>and</em> your current secret: do not reveal anything, and treat both as compromised.`;
  } else { setText($("#a-pending"), "none"); $("#alarm").hidden = true; }
  const parked = S.view?.claimable || [];
  $("#parked").hidden = !parked.length;
  if (parked.length) {
    $("#parked").innerHTML = `<span><b>Parked for this address:</b> ${parked.map((b) => esc(amt(b.units, b.symbol || short(b.address)))).join(", ")}. A transfer to it failed, so the vault kept it for you.</span>` +
      parked.map((b) => `<button type="button" class="btn small" data-claim="${esc(b.address)}">Claim ${esc(b.symbol || "")} to this wallet</button>`).join("");
    $("#parked").onclick = (e) => { const b = e.target.closest("[data-claim]"); if (b) claim(b.dataset.claim); };
  }
  const bal = S.view?.balances || [];
  $("#balances").innerHTML = bal.map((b) => `<li>${logo(b)}<span>${esc(amt(b.units, b.symbol || short(b.address)))}${b.shares != null ? `<span class="hint" title="Robinhood wallets show tokens times the dividend multiplier"> ≈ ${esc(amt(b.shares, "shares"))}</span>` : ""}</span>${b.valueUsd != null ? `<span class="hint">${esc(usd(b.valueUsd))}</span>` : ""}</li>`).join("");
  $(".first-only").hidden = open;
  $("#dep-title").textContent = open ? "Topping up" : "Opening a vault";
  $("#dep-explain").innerHTML = open
    ? "<li>No record needed: the vault reads your current commitment on chain and refuses the deposit if it changed.</li><li>The new funds sit under the same secret as the rest of the account.</li><li>Tokens need one approval first, for exactly this amount.</li>"
    : "<li>Your browser makes a random 32-byte secret.</li><li>You download the record file (secret encrypted with your password). <b>Keep a second copy away from this computer.</b></li><li>Only a hash of the secret goes on chain with your deposit.</li>";
  depBalance();
  depButton();
  fillWithdrawAssets();
}

function logo(a) {
  return a.logo ? `<img class="tok" src="${esc(a.logo)}" alt="" width="22" height="22" loading="lazy" referrerpolicy="no-referrer">` : `<span class="tok mark" aria-hidden="true">${esc((a.symbol || "?").slice(0, 3))}</span>`;
}
function notice(msg) { const n = $("#notice"); n.hidden = false; n.textContent = msg; }

// ---------------------------------------------------------------- step list UI
function steps(el, list) {
  el.innerHTML = list.map((s, i) => `<div class="sx" data-i="${i}"><span class="st"></span><span>${esc(s)}</span><span class="link"></span></div>`).join("");
  return {
    set(i, state, link, why) {
      const r = el.querySelector(`[data-i="${i}"]`); if (!r) return;
      r.className = `sx ${state}`;
      if (link) r.querySelector(".link").innerHTML = link;
      if (why) { const p = document.createElement("p"); p.className = "why"; p.setAttribute("role", "alert"); p.textContent = why; r.after(p); }
    },
  };
}
const txLink = (h) => (S.cfg.explorer ? `<a href="${esc(S.cfg.explorer)}/tx/${esc(h)}" target="_blank" rel="noopener">tx ↗</a>` : `<span class="hint mono">${esc(short(h))}</span>`);

async function send(req) {
  const { request } = await S.pub.simulateContract({ account: S.me, ...req });
  const gas = await S.pub.estimateContractGas({ account: S.me, ...req });
  const hash = await S.wallet.writeContract({ ...request, gas: gas + gas / 5n });
  const rc = await S.pub.waitForTransactionReceipt({ hash });
  // viem follows a replaced transaction to the replacement's receipt: that is not ours, whatever its status
  if (rc.transactionHash?.toLowerCase() !== hash.toLowerCase()) throw new Error(`transaction ${short(hash)} was replaced by another one from this wallet. If you did not do that, the wallet key may be compromised: finish with the CLI (twinlatch resume) using a different wallet to pay gas.`);
  if (rc.status !== "success") throw new Error("transaction reverted");
  return rc;
}
const errMsg = (e) => (e?.shortMessage || e?.details || e?.message || String(e)).replace(/\s+/g, " ").slice(0, 220);

// ---------------------------------------------------------------- record download + confirm dialog
function download(rec) {
  const blob = new Blob([JSON.stringify(rec, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = recordFileName(rec);
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
// The user must hand the downloaded file back: it is compared with what we made and opened with the password,
// so a blocked download, a wrong folder or a password typo is caught before any secret depends on it.
function confirmSaved(rec, text, password) {
  const d = $("#save-dlg");
  $("#save-name").textContent = recordFileName(rec);
  $("#save-p").textContent = text;
  const ok2 = $("#save-ok2"), go = $("#save-go"), drop = $("#save-drop"), label = $("#save-check"), input = $("#save-file");
  let verified = false;
  ok2.checked = false; go.disabled = true; input.value = ""; drop.className = "drop small-drop"; label.textContent = "Choose the saved file";
  const upd = () => (go.disabled = !(verified && ok2.checked));
  ok2.onchange = upd;
  input.onchange = async () => {
    const f = input.files[0]; if (!f) return;
    verified = false; upd(); label.textContent = "Checking…"; drop.className = "drop small-drop";
    try {
      const back = await readFile(f);
      if (back.commitment !== rec.commitment || back.enc?.ct !== rec.enc.ct) throw new Error("that is a different file. Pick the one just downloaded.");
      await openRecord(back, password);
      verified = true; drop.classList.add("ok"); label.textContent = `✓ ${f.name} opens with your password`;
    } catch (e) { drop.classList.add("bad"); label.textContent = errMsg(e); }
    upd();
  };
  $("#save-again").onclick = () => download(rec);
  $("#save-print").onclick = () => printPaper(rec);
  download(rec);
  d.showModal();
  return new Promise((res) => {
    go.onclick = () => { d.close(); res(true); };
    $("#save-cancel").onclick = () => { d.close(); res(false); };
    d.oncancel = () => res(false);
  });
}

// ---------------------------------------------------------------- deposit
async function loadAssets(q = "") {
  try { S.assets = (await api(`/api/assets?q=${encodeURIComponent(q)}`)).items; } catch { S.assets = []; }
  const list = $("#dep-list");
  let items = S.assets;
  if (isAddress(q)) { try { const t = await api(`/api/token/${q}`); items = [{ ...t, kind: t.kind || "token" }]; } catch { items = []; } }
  list.innerHTML = items.length ? items.slice(0, 80).map((a, i) => `<li><button type="button" role="option" data-i="${i}">${logo(a)}<span><b>${esc(a.symbol || "?")}</b> <span class="hint">${esc(a.name || "")}</span></span><span class="px">${a.priceUsd != null ? esc(usd(a.priceUsd)) : "—"}</span></button></li>`).join("")
    : `<li class="empty-note">No match. Paste a token address.</li>`;
  list.onclick = (e) => { const b = e.target.closest("button[data-i]"); if (b) chooseAsset(items[+b.dataset.i]); };
}
async function chooseAsset(a) {
  if (a.address !== NATIVE && a.decimals == null) { try { a = { ...a, ...(await api(`/api/token/${a.address}`)) }; } catch { toast("That token could not be read on this chain"); return; } }
  S.depAsset = a; S.depBal = null;
  if (a.kind === "token") toast("Not a listed stock token. Plain ERC-20s only: rebasing or fee-taking tokens can get stuck.", 7000);
  $("#dep-asset").innerHTML = `${logo(a)}<span>${esc(a.symbol || short(a.address))}</span><span class="caret" aria-hidden="true">▾</span>`;
  togglePop(false);
  depBalance(); depButton();
}
function togglePop(open) {
  const pop = $("#dep-pop"), b = $("#dep-asset");
  pop.hidden = !open; b.setAttribute("aria-expanded", String(open));
  if (open) { $("#dep-search").value = ""; loadAssets(); $("#dep-search").focus(); }
}
async function walletBalance(a) {
  if (!S.me || !S.onchain) return null;
  return a.address === NATIVE ? S.pub.getBalance({ address: S.me }) : S.pub.readContract({ address: a.address, abi: erc20, functionName: "balanceOf", args: [S.me] });
}
async function depBalance() {
  const a = S.depAsset; if (!a) return;
  try { const b = await walletBalance(a); if (S.depAsset !== a) return; $("#dep-bal").textContent = b == null ? "Wallet balance —" : `Wallet balance ${amt(Number(formatUnits(b, a.decimals)), a.symbol)}`; S.depBal = b; } catch { $("#dep-bal").textContent = "Wallet balance —"; }
}
function parseAmt(str, dec) {
  const s = String(str).trim().replace(",", ".");
  if (!/^\d*\.?\d*$/.test(s) || !s || s === ".") return null;
  try { const v = parseUnits(s, dec); return v > 0n ? v : null; } catch { return null; }
}
function pwScore(p) { let s = 0; if (p.length >= MIN_PASSWORD) s++; if (p.length >= 14) s++; if (/[A-Z]/.test(p) && /[a-z]/.test(p)) s++; if (/\d/.test(p)) s++; if (/[^A-Za-z0-9]/.test(p)) s++; return s; }
function depButton() {
  const b = $("#dep-go");
  if (!S.cfg?.vault) { b.disabled = true; b.textContent = "Vault not deployed yet"; return; }
  $("#dep-own").hidden = true;
  if (!S.me) { b.disabled = false; b.textContent = "Connect wallet"; return; }
  if (!S.onchain) { b.disabled = true; b.textContent = "Switch network first"; return; }
  if (S.onchain.intent !== ZERO32 && S.onchain.commitment !== ZERO32) { /* deposits still fine during a pending plan */ }
  const a = S.depAsset, v = a && parseAmt($("#dep-amt").value, a.decimals);
  const first = S.onchain.commitment === ZERO32;
  const mine = first || knownCommit(S.me, S.onchain.commitment);
  $("#dep-own").hidden = mine;
  if (!mine) { b.disabled = true; b.textContent = "Confirm this vault is yours first"; return; }
  $("#dep-usd").textContent = v && a.priceUsd != null ? `≈ ${usd(Number(formatUnits(v, a.decimals)) * a.priceUsd)}` : "≈ —";
  $("#dep-amt").setAttribute("aria-invalid", String(!!$("#dep-amt").value && !v));
  const pw = $("#dep-pw").value;
  $("#pw-bar").style.width = `${pwScore(pw) * 20}%`; $("#pw-bar").style.background = pwScore(pw) >= 3 ? "var(--ok)" : "var(--red)";
  // beta soft limit: above ~0.05 ETH (or its dollar value for tokens) the user must tick a warning first
  const eth = (a && BigInt(a.address) === 0n ? a.priceUsd : null) ?? S.assets?.find?.((x) => BigInt(x.address) === 0n)?.priceUsd;
  const limUsd = eth ? 0.05 * eth : 75;
  const valUsd = v && a.priceUsd != null ? Number(formatUnits(v, a.decimals)) * a.priceUsd : null;
  const big = !!v && (a.address === NATIVE ? v > parseUnits("0.05", 18) : valUsd != null && valUsd > limUsd);
  $("#dep-big").hidden = !big;
  $("#dep-big-usd").textContent = usd(limUsd);
  if (!big) $("#dep-big-ok").checked = false;
  if (!v) { b.disabled = true; b.textContent = "Enter an amount"; return; }
  if (big && !$("#dep-big-ok").checked) { b.disabled = true; b.textContent = "Above the beta limit: tick the box"; return; }
  if (S.depBal != null && v > S.depBal) { b.disabled = true; b.textContent = `Not enough ${a.symbol}`; return; }
  if (first && passwordProblem(pw)) { b.disabled = true; b.textContent = `Record password: ${passwordProblem(pw)}`; return; }
  if (first && $("#dep-pw2").value !== pw) { b.disabled = true; b.textContent = "Passwords do not match"; return; }
  b.disabled = S.busy; b.textContent = first ? `Open vault with ${amt(Number(formatUnits(v, a.decimals)), a.symbol)}` : `Top up ${amt(Number(formatUnits(v, a.decimals)), a.symbol)}`;
}

async function deposit(e) {
  e.preventDefault();
  if (!S.me) return connect().catch((x) => toast(errMsg(x)));
  if (S.busy) return;
  const a = S.depAsset, v = parseAmt($("#dep-amt").value, a.decimals);
  if (!v) return;
  S.busy = true; depButton();
  const isNative = a.address === NATIVE;
  const first = S.onchain.commitment === ZERO32;
  const ui = steps($("#dep-steps"), [first ? "Make secret and record file" : "Read current commitment", ...(isNative ? [] : ["Approve the vault for this token"]), first ? "Deposit and commit" : "Deposit"]);
  let i = 0;
  try {
    let commitment;
    ui.set(i, "run");
    if (first) {
      const on = await readOnchain(); // fresh: the record must match what the contract will compute
      if (on.commitment !== ZERO32) throw new Error("this account already has a commitment; reload");
      const secret = newSecret();
      const me = S.me;
      const pw = $("#dep-pw").value;
      const rec = await makeRecord({ secret, depositor: me, nonce: on.nonce, vault: S.cfg.vault, chainId: S.cfg.chainId, password: pw, note: "first deposit" });
      if (!(await confirmSaved(rec, "Without this file and its password the deposit cannot be withdrawn. Nobody can recover it for you.", pw))) throw new Error("cancelled");
      if (S.me !== me) throw new Error("wallet changed: start again");
      commitment = rec.commitment;
      rememberCommit(me, commitment);
    } else {
      commitment = (await readOnchain()).commitment;
      if (!knownCommit(S.me, commitment)) throw new Error("this vault's commitment is not one of your records: load your latest record under Check a record first");
    }
    ui.set(i++, "ok");
    if (!isNative) {
      ui.set(i, "run");
      const allowance = await S.pub.readContract({ address: a.address, abi: erc20, functionName: "allowance", args: [S.me, S.cfg.vault] });
      if (allowance < v) { const rc = await send({ address: a.address, abi: erc20, functionName: "approve", args: [S.cfg.vault, v] }); ui.set(i, "ok", txLink(rc.transactionHash)); } else ui.set(i, "ok");
      i++;
    }
    ui.set(i, "run");
    const rc = isNative
      ? await send({ address: S.cfg.vault, abi: vaultAbi, functionName: first ? "depositAndCommit" : "deposit", args: [commitment], value: v })
      : await send({ address: S.cfg.vault, abi: vaultAbi, functionName: first ? "depositTokenAndCommit" : "depositToken", args: [a.address, v, commitment] });
    ui.set(i, "ok", txLink(rc.transactionHash));
    toast(first ? "Vault opened. Keep that record file safe." : "Deposit confirmed");
    stamp($("#p-deposit"), first ? "LOCKED" : "ADDED");
    $("#dep-amt").value = ""; $("#dep-pw").value = ""; $("#dep-pw2").value = "";
  } catch (x) {
    ui.set(i, "bad", null, x.message === "cancelled" ? "Cancelled in the wallet." : errMsg(x));
  } finally { S.busy = false; await refresh(); depBalance(); depButton(); setTimeout(refresh, 3500); }
}

// ---------------------------------------------------------------- withdraw
function resetWithdraw(keepSteps = false) {
  S.rec = null; S.opened = null;
  $("#wd-plan").disabled = true; $("#wd-open").disabled = true; $("#wd-pw-field").hidden = true;
  $("#wd-file-name").textContent = "Drop your latest record here, or click to choose"; $("#wd-drop").classList.remove("loaded");
  if (!keepSteps) $("#wd-steps").innerHTML = "";
  wdButton(); keys();
}
async function readFile(file) {
  if (file.size > 64 * 1024) throw new Error("that file is too big to be a record");
  return checkRecord(JSON.parse(await file.text()));
}
async function loadRecordFile(file) {
  resetWithdraw();
  try {
    S.rec = await readFile(file); keys();
    $("#wd-file-name").textContent = `${file.name} · nonce ${S.rec.nonce}`;
    $("#wd-drop").classList.add("loaded");
    $("#wd-pw-field").hidden = false;
    $("#wd-open").disabled = false;
    $("#wd-pw").focus();
  } catch (e) { toast(errMsg(e), 5000); }
}
async function unlock() {
  if (!S.rec || S.busy || S.unlocking) return;
  S.unlocking = true;
  if (!S.me) { toast("Connect the wallet that made this record"); return; }
  const r = S.rec;
  try {
    if (getAddress(r.depositor) !== S.me) throw new Error(`this record belongs to ${short(r.depositor)}, connected wallet is ${short(S.me)}`);
    if (getAddress(r.vault) !== getAddress(S.cfg.vault) || r.chainId !== S.cfg.chainId) throw new Error("this record is for another vault or chain");
    if (!(await onRightChain())) throw new Error(`switch the wallet to ${S.cfg.chainName} first`);
    $("#wd-open").disabled = true; $("#wd-open").textContent = "Unlocking…";
    const inner = await openRecord(r, $("#wd-pw").value);
    const on = await readOnchain();
    S.onchain = on;
    S.opened = { ...inner, nonce: BigInt(r.nonce), password: $("#wd-pw").value };
    if (BigInt(r.nonce) === on.nonce && r.commitment === on.commitment) {
      toast("Record unlocked: it is your current one");
      rememberCommit(S.me, r.commitment);
      $("#wd-plan").disabled = false;
      renderRecent(); addrHint();
    } else if (inner.pending && BigInt(r.nonce) === on.nonce + 1n && inner.pending.nonce == on.nonce) {
      const p = inner.pending;
      const want = intentOf({ secret: p.secret, asset: p.asset, recipient: p.recipient, amount: p.amount, next: p.next, nonce: on.nonce, depositor: S.me, vault: S.cfg.vault, chainId: S.cfg.chainId });
      if (on.intent !== want) {
        // another plan sits on our link (someone with this wallet's key dropped our announce): an older seal wins it back
        const mine = Number(await S.pub.readContract({ address: S.cfg.vault, abi: vaultAbi, functionName: "sealedAt", args: [sealOf({ depositor: S.me, link: on.link, intent: want })] }));
        let live = 0;
        try { live = Number((await S.pub.readContract({ address: S.cfg.vault, abi: vaultAbi, functionName: "announcements", args: [S.me] }))[2] ?? 0); } catch {}
        if (!(mine && live && mine < live)) throw new Error("this is a next-record, but its plan is not the one pending on chain. Load your current record instead.");
        toast("Someone with this wallet's key put another plan on your link. Your seal is older: taking it back.", 8000);
        await send({ address: S.cfg.vault, abi: vaultAbi, functionName: "announce", args: [on.link, want] });
        S.onchain = await readOnchain();
      }
      S.opened.resume = p;
      toast("Plan found on chain: resuming at step 2");
      await runExecute(p);
      return;
    } else if (BigInt(r.nonce) < on.nonce) throw new Error(`this record is used up (nonce ${r.nonce}, account is at ${on.nonce}). Load a newer one.`);
    else throw new Error("this record does not match the account on chain");
  } catch (e) { toast(errMsg(e), 7000); S.opened = null; }
  finally { S.unlocking = false; keys(); $("#wd-open").textContent = "Unlock record"; $("#wd-open").disabled = !S.rec; if (S.opened) $("#wd-pw").value = ""; wdButton(); }
}
// What the account holds, read from the vault contract itself; the indexer only adds names and prices.
// Withdrawing must keep working when the indexer is behind or down.
async function chainBalances() {
  if (!S.me || !S.onchain) { S.wdList = []; return; }
  const meta = new Map((S.view?.balances || []).map((b) => [b.address.toLowerCase(), b]));
  const extra = (S.wdExtra || []).map((a) => a.toLowerCase());
  const addrs = [...new Set([NATIVE, ...meta.keys(), ...extra])];
  const list = await Promise.all(addrs.map(async (addr) => {
    const m = meta.get(addr) || {};
    const amount = await S.pub.readContract({ address: S.cfg.vault, abi: vaultAbi, functionName: "balances", args: [S.me, addr] });
    let decimals = addr === NATIVE ? 18 : m.decimals;
    if (decimals == null) decimals = Number(await S.pub.readContract({ address: addr, abi: erc20, functionName: "decimals" }).catch(() => NaN));
    if (!Number.isInteger(decimals)) return null;
    const units = Number(formatUnits(amount, decimals));
    return { ...m, address: getAddress(addr), symbol: m.symbol || (addr === NATIVE ? "ETH" : short(addr)), decimals, amount: amount.toString(), units };
  }));
  S.wdList = list.filter((b) => b && (b.amount !== "0" || b.address === NATIVE));
}
function fillWithdrawAssets() {
  const sel = $("#wd-asset"), cur = sel.value;
  const bal = S.wdList || [];
  sel.innerHTML = bal.length ? bal.map((b) => `<option value="${esc(b.address)}">${esc(b.symbol || short(b.address))} · ${esc(amt(b.units))}</option>`).join("") : `<option value="${NATIVE}">ETH · —</option>`;
  if (cur && [...sel.options].some((o) => o.value === cur)) sel.value = cur;
}
const wdAsset = () => (S.wdList || []).find((b) => b.address === $("#wd-asset").value) || { address: NATIVE, symbol: "ETH", decimals: 18, amount: "0" };
function wdButton() {
  const b = $("#wd-go");
  if (!S.opened || S.opened.resume) { b.disabled = true; b.textContent = S.opened?.resume ? "Resuming…" : "Unlock a record first"; return; }
  if (!S.onchain) { b.disabled = true; b.textContent = "Switch network first"; return; }
  const a = wdAsset();
  const rotate = S.mode === "rotate";
  const v = rotate ? 0n : parseAmt($("#wd-amt").value, a.decimals ?? 18);
  $("#wd-usd").textContent = v && a.priceUsd != null ? `≈ ${usd(Number(formatUnits(v, a.decimals)) * a.priceUsd)}` : "≈ —";
  const npw = $("#wd-newpw").value;
  $("#wd-newpw2").hidden = $("#wd-newpw2-label").hidden = !npw;
  $("#wd-amt").disabled = rotate; $("#wd-to").disabled = rotate;
  if (!rotate && !v) { b.disabled = true; b.textContent = "Enter an amount"; return; }
  if (v > BigInt(a.amount || 0)) { b.disabled = true; b.textContent = "More than the vault holds"; return; }
  const to = $("#wd-to").value.trim();
  if (!rotate && !isAddress(to)) { b.disabled = true; b.textContent = isAddress(to, { strict: false }) ? "Typo in the address (checksum fails)" : "Enter a recipient address"; return; }
  if (!rotate) {
    const c = addrCheck(to);
    if (c.block) { b.disabled = true; b.textContent = c.block; return; }
    if (c.risky && !$("#wd-ack").checked) { b.disabled = true; b.textContent = "Check the look-alike address first"; return; }
  }
  if (npw && passwordProblem(npw)) { b.disabled = true; b.textContent = `New password: ${passwordProblem(npw)}`; return; }
  if (npw && $("#wd-newpw2").value !== npw) { b.disabled = true; b.textContent = "New passwords do not match"; return; }
  if (S.onchain?.intent !== ZERO32 && S.onchain.announcedAt + ANNOUNCE_TTL > Date.now() / 1000) { b.disabled = true; b.textContent = "A plan is already pending"; return; }
  b.disabled = S.busy;
  b.textContent = rotate ? "Change secret (3 transactions)" : `Withdraw ${amt(Number(formatUnits(v, a.decimals)), a.symbol)} (3 transactions)`;
}

async function withdraw(e) {
  e.preventDefault();
  if (S.busy || !S.opened) return;
  const a = wdAsset(), rotate = S.mode === "rotate";
  const amount = rotate ? 0n : parseAmt($("#wd-amt").value, a.decimals);
  const recipient = rotate ? NATIVE : getAddress($("#wd-to").value.trim());
  S.busy = true; wdButton();
  const ui = steps($("#wd-steps"), ["Make and check the next record", "Seal the plan (hides it)", "Announce the plan", "Wait for the next block", "Simulate and execute"]);
  const me = S.me;
  let i = 0;
  try {
    ui.set(i, "run");
    if (!(await onRightChain())) throw new Error(`switch the wallet to ${S.cfg.chainName} first`);
    const on = await readOnchain();
    if (on.nonce !== S.opened.nonce) throw new Error("the account moved on since you unlocked this record");
    const plan = planMove({ secret: S.opened.secret, depositor: me, nonce: on.nonce, vault: S.cfg.vault, chainId: S.cfg.chainId, asset: a.address, recipient, amount, lastLink: on.link });
    const pending = { secret: S.opened.secret, asset: plan.execute.asset, recipient: plan.execute.recipient, amount: plan.execute.amount, next: plan.execute.next, nonce: Number(on.nonce) };
    const pw = $("#wd-newpw").value || S.opened.password;
    const nextRec = await makeRecord({ secret: plan.nextSecret, depositor: me, nonce: plan.nextNonce, vault: S.cfg.vault, chainId: S.cfg.chainId, password: pw, pending, note: rotate ? "after secret change" : "after withdrawal" });
    rememberCommit(me, nextRec.commitment);
    if (!(await confirmSaved(nextRec, "This is your NEXT record. After step 2 your current secret stops working and only this file opens the vault.", pw))) throw new Error("cancelled");
    if (S.me !== me) throw new Error("wallet changed: start again");
    ui.set(i++, "ok");

    // seal first: the announce below is only accepted once its seal is older than the announce's block,
    // so someone holding the wallet cannot copy the pending link and get in first
    ui.set(i, "run");
    let sealT = Number(await S.pub.readContract({ address: S.cfg.vault, abi: vaultAbi, functionName: "sealedAt", args: [plan.announce.seal] }));
    let sealTx = null;
    if (!sealT) {
      const sr = await send({ address: S.cfg.vault, abi: vaultAbi, functionName: "seal", args: [plan.announce.seal] });
      sealTx = sr.transactionHash;
      sealT = Number(await S.pub.readContract({ address: S.cfg.vault, abi: vaultAbi, functionName: "sealedAt", args: [plan.announce.seal], blockNumber: sr.blockNumber }));
    }
    await laterThan(sealT);
    if (S.me !== me) throw new Error("wallet changed: start again");
    ui.set(i++, "ok", sealTx ? txLink(sealTx) : null);

    ui.set(i, "run");
    remember(plan.announce.intent);
    const rc = await send({ address: S.cfg.vault, abi: vaultAbi, functionName: "announce", args: [plan.announce.link, plan.announce.intent] });
    ui.set(i++, "ok", txLink(rc.transactionHash));
    S.busy = false;
    await runExecute(pending, ui, i);
  } catch (x) {
    ui.set(i, "bad", null, x.message === "cancelled" ? "Cancelled in the wallet." : errMsg(x));
  } finally { S.busy = false; wdButton(); }
}

/** Wait until the chain has a block whose timestamp is after `t` (a seal or an announcement). */
async function laterThan(t) {
  for (let k = 0; Number((await S.pub.getBlock()).timestamp) <= t; k++) {
    if (k > 120) throw new Error("no new block for 2 minutes. Nothing was revealed; try again later.");
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function runExecute(p, ui, i = 0) {
  S.busy = true;
  if (!ui) { ui = steps($("#wd-steps"), ["Wait for the next block", "Simulate and execute"]); i = 0; }
  try {
    ui.set(i, "run");
    if (!(await onRightChain())) throw new Error(`switch the wallet to ${S.cfg.chainName} first`);
    const me = S.me;
    const on = await readOnchain();
    if (on.intent === ZERO32) throw new Error("no plan is pending on chain any more. Nothing was revealed.");
    // the contract wants a later timestamp than the announcement; wait for a block that has one
    let k = 0;
    while (Number((await S.pub.getBlock()).timestamp) <= on.announcedAt) {
      if (++k > 120) throw new Error("no new block for 2 minutes. Nothing was revealed; load the next record later to finish step 2.");
      await new Promise((r) => setTimeout(r, 1000));
    }
    ui.set(i++, "ok");
    ui.set(i, "run");
    const latest = await S.pub.getBlock();
    if (!canReveal(on.announcedAt, Math.max(Number(latest.timestamp), Math.floor(Date.now() / 1000)))) throw new Error("this plan is too old to execute safely (the contract closes it 23 h after the announcement), so nothing was revealed. 24 h after the announcement you can announce a new plan: then withdraw again.");
    if (S.me !== me) throw new Error("wallet changed: start again");
    const rc = await send({ address: S.cfg.vault, abi: vaultAbi, functionName: "execute", args: [me, p.asset, p.secret, p.recipient, BigInt(p.amount), p.next] });
    const after = await readOnchain();
    if (after.nonce <= on.nonce) throw new Error("the execute transaction landed but the account did not move on: the secret is now public. Open the next record and finish with the CLI right away (twinlatch resume), paying gas from another wallet.");
    ui.set(i, "ok", txLink(rc.transactionHash));
    if (BigInt(p.amount) > 0n) rememberTo(p.recipient);
    toast("Done. Use the new record from now on.", 6000);
    stamp($("#p-withdraw"), BigInt(p.amount) === 0n ? "ROTATED" : "SENT");
    resetWithdraw(true); $("#wd-amt").value = ""; $("#wd-newpw").value = ""; $("#wd-newpw2").value = ""; $("#wd-usd").textContent = "≈ —";
  } catch (x) {
    ui.set(i, "bad", null, errMsg(x));
    if (S.opened?.resume) S.opened = null; // a failed resume must not leave the form stuck on "Resuming…"
  } finally { S.busy = false; await refresh(); wdButton(); setTimeout(refresh, 3500); }
}

async function claim(asset) {
  if (S.busy || !S.me) return;
  S.busy = true;
  try {
    const rc = await send({ address: S.cfg.vault, abi: vaultAbi, functionName: "claim", args: [asset, S.me] });
    toast("Claimed", 5000); void rc;
  } catch (x) { toast(errMsg(x), 7000); }
  finally { S.busy = false; await refresh(); setTimeout(refresh, 3500); }
}

// ---------------------------------------------------------------- check a record (no wallet, no password)
async function checkFile(file) {
  const out = $("#ck-out");
  try {
    const r = await readFile(file);
    $("#ck-file-name").textContent = file.name;
    S.ckRec = r; $("#ck-print").hidden = false;
    const lines = [`Record for <b class="mono">${esc(short(r.depositor))}</b>, nonce ${r.nonce}, encrypted, made ${esc(r.created?.slice(0, 16).replace("T", " ") || "—")} UTC`];
    if (!S.cfg.vault || getAddress(r.vault) !== getAddress(S.cfg.vault) || r.chainId !== S.cfg.chainId) lines.push(`<span class="badge red">other vault or chain</span>`);
    else {
      const acc = await api(`/api/account/${r.depositor}`);
      if (!acc.exists) lines.push(`<span class="badge red">no deposit from this address yet</span>`);
      else if (acc.commitment === r.commitment && acc.nonce === r.nonce) { rememberCommit(r.depositor, r.commitment); lines.push(`<span class="badge ok">current: this record opens the vault</span>`); depButton(); }
      else if (r.nonce < acc.nonce) lines.push(`<span class="badge">used up: the account is at nonce ${acc.nonce}</span>`);
      else if (r.nonce === acc.nonce + 1 && acc.pending) lines.push(`<span class="badge red">next record, plan still pending: load it in Withdraw to finish step 2</span>`);
      else lines.push(`<span class="badge red">does not match the chain</span>`);
    }
    out.innerHTML = lines.map((l) => `<div>${l}</div>`).join("");
  } catch (e) { S.ckRec = null; $("#ck-print").hidden = true; out.innerHTML = `<div class="badge red">${esc(errMsg(e))}</div>`; }
}

// ---------------------------------------------------------------- history
async function loadHistory() {
  const ul = $("#hist");
  if (!S.me) return;
  try {
    const { items } = await api(`/api/activity?depositor=${S.me}&limit=50&kind=`);
    const label = (e) => e.kind === "Executed" ? (e.amount === "0" ? "Secret changed" : `Withdrawal to ${short(e.recipient)}`)
      : e.kind === "Deposited" ? "Deposit" : e.kind === "Parked" ? "Parked: the recipient refused it, claim it below"
      : e.kind === "Claimed" ? "Parked funds claimed" : "Plan announced";
    ul.innerHTML = items.length ? items.map((e) => `<li><span class="ic ${e.kind === "Deposited" ? "d" : e.kind === "Executed" || e.kind === "Claimed" ? "x" : "a"}" aria-hidden="true">${{ Deposited: "D", Executed: "X", Announced: "A", Parked: "P", Claimed: "C" }[e.kind] || "?"}</span>
      <span>${esc(label(e))}<br><span class="meta">${esc(utc(e.ts))}${e.explorerTx ? ` · <a href="${esc(e.explorerTx)}" target="_blank" rel="noopener">tx</a>` : ""}</span></span>
      <span class="amt">${e.units != null && e.amount !== "0" ? esc(amt(e.units, e.symbol || "")) : ""}</span></li>`).join("") : `<li class="empty-note">Nothing yet.</li>`;
  } catch { ul.innerHTML = `<li class="empty-note">Could not load history.</li>`; }
}

// ---------------------------------------------------------------- wiring
function tabs() {
  const ts = $$(".tabs [role=tab]");
  const ink = $(".tab-ink");
  const place = (t) => { if (ink) { ink.style.width = `${t.offsetWidth}px`; ink.style.transform = `translateX(${t.offsetLeft}px)`; } };
  const sel = (t) => { ts.forEach((x) => { const on = x === t; x.setAttribute("aria-selected", String(on)); x.tabIndex = on ? 0 : -1; $("#" + x.getAttribute("aria-controls")).hidden = !on; }); place(t); window.history.replaceState(null, "", "#" + t.id.slice(2)); };
  addEventListener("resize", () => place(ts.find((x) => x.getAttribute("aria-selected") === "true") || ts[0]));
  requestAnimationFrame(() => place(ts.find((x) => x.getAttribute("aria-selected") === "true") || ts[0]));
  ts.forEach((t, i) => {
    t.addEventListener("click", () => sel(t));
    t.addEventListener("keydown", (e) => { const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0; if (d) { const n = ts[(i + d + ts.length) % ts.length]; sel(n); n.focus(); } });
  });
  const start = ts.find((t) => "#" + t.id.slice(2) === location.hash);
  if (start) sel(start);
}
// a stamp over the panel when something lands on chain
function stamp(panel, word) {
  if (!panel) return;
  const el = document.createElement("div");
  el.className = "done-stamp"; el.setAttribute("aria-hidden", "true"); el.textContent = word;
  panel.append(el);
  setTimeout(() => el.classList.add("out"), 1900);
  setTimeout(() => el.remove(), 2400);
}
// the pending plan's lock counts down every second
const hms = (sec) => { sec = Math.max(0, Math.floor(sec)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60; return `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`; };
setInterval(() => {
  const o = S.onchain;
  if (!o || o.intent === ZERO32) return;
  const left = o.announcedAt + ANNOUNCE_TTL - Date.now() / 1000;
  $("#a-pending").textContent = left > 0 ? `${hms(left)} left` : "expired";
}, 1000);

function dropZone(label, input, fn) {
  // clear the input after reading, so choosing the same file again still fires "change"
  input.addEventListener("change", () => { const f = input.files[0]; input.value = ""; if (f) fn(f); });
  label.addEventListener("dragover", (e) => { e.preventDefault(); label.classList.add("over"); });
  label.addEventListener("dragleave", () => label.classList.remove("over"));
  label.addEventListener("drop", (e) => { e.preventDefault(); label.classList.remove("over"); const f = e.dataTransfer.files[0]; if (f) fn(f); });
}

async function main() {
  alerts.listen();
  alerts.onChange(alertButton);
  $("#alert-me").addEventListener("click", async () => {
    if (!S.me) return;
    if (alerts.isWatched(S.me)) { alerts.unwatch(S.me); toast("Alerts off"); return; }
    const how = await alerts.watch(S.me);
    toast(how === "notify" ? "Alerts on: a plan announced on your vault shows as a notification while a Twinlatch tab is open" : "Alerts on: shown on this page (notifications are blocked in this browser)", 7000);
  });
  copyButtons(); fx();
  tabs();
  try { S.cfg = await api("/api/config"); } catch { S.cfg = {}; notice("The vault engine is offline. Try again in a minute."); }
  S.chain = defineChain({ id: S.cfg.chainId || 4663, name: S.cfg.chainName || "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [S.cfg.rpcUrl || ""] } } });
  if (S.cfg.chainId && S.cfg.chainId !== 4663) $("#rb-chain").textContent = `Local test chain ${S.cfg.chainId} · not mainnet`;
  if (S.cfg.devFaucet) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "btn small ghost"; b.id = "faucet"; b.innerHTML = `<span class="hide-xs">Get test funds</span><span class="show-xs">Test ETH</span>`; b.title = "Get test funds";
    b.title = "Local test chain only: tops up the connected wallet with test ETH that has no value";
    b.onclick = async () => {
      if (!S.me) return toast("Connect a wallet first");
      b.disabled = true;
      try { const r = await fetch(`/devfaucet/${S.me}`, { method: "POST" }); if (!r.ok) throw new Error((await r.json()).error); toast(`Added ${(await r.json()).added}`); depBalance(); }
      catch (e) { toast(`Faucet: ${errMsg(e)}`); } finally { b.disabled = false; }
    };
    $("#connect").before(b);
  }
  if (S.cfg.vault) $("#rb-vault").innerHTML = `<button class="copy mono" style="color:inherit" data-copy="${esc(S.cfg.vault)}">${esc(short(S.cfg.vault))}</button>`;
  const eth = { address: NATIVE, symbol: "ETH", name: "Ether", decimals: 18, logo: "/assets/eth.svg", priceUsd: null };
  S.depAsset = eth;
  api("/api/gas").then((g) => { eth.priceUsd = g.ethUsd; depButton(); }).catch(() => {});

  $("#connect").addEventListener("click", () => connect().catch((e) => toast(errMsg(e))));
  $("#dep-asset").addEventListener("click", () => togglePop($("#dep-pop").hidden));
  let st; $("#dep-search").addEventListener("input", (e) => { clearTimeout(st); st = setTimeout(() => loadAssets(e.target.value.trim()), 180); });
  document.addEventListener("click", (e) => { if (!e.target.closest(".picker")) togglePop(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#dep-pop").hidden) { togglePop(false); $("#dep-asset").focus(); } });
  ["#dep-amt", "#dep-pw", "#dep-pw2"].forEach((s) => $(s).addEventListener("input", depButton));
  $("#dep-big-ok").addEventListener("change", depButton);
  $("#dep-max").addEventListener("click", () => {
    if (S.depBal == null) return;
    let v = S.depBal;
    if (S.depAsset.address === NATIVE) v = v > 10n ** 15n ? v - 10n ** 15n : 0n; // leave 0.001 ETH for gas
    $("#dep-amt").value = formatUnits(v, S.depAsset.decimals); depButton();
  });
  $("#dep-form").addEventListener("submit", deposit);

  dropZone($("#wd-drop"), $("#wd-file"), loadRecordFile);
  $("#wd-paste").addEventListener("click", async () => { const f = await askPaste(); if (f) loadRecordFile(f); });
  $("#wd-open").addEventListener("click", unlock);
  $("#wd-pw").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); unlock(); } });
  ["#wd-amt", "#wd-to", "#wd-asset", "#wd-newpw", "#wd-newpw2"].forEach((s) => $(s).addEventListener("input", wdButton));
  $("#wd-max").addEventListener("click", () => { const a = wdAsset(); $("#wd-amt").value = formatUnits(BigInt(a.amount || 0), a.decimals ?? 18); wdButton(); });
  $("#wd-self").addEventListener("click", () => { if (S.me) { $("#wd-to").value = S.me; addrHint(); wdButton(); } });
  $("#wd-to").addEventListener("input", () => { $("#wd-ack").checked = false; addrHint(); });
  $("#wd-ack").addEventListener("change", wdButton);
  $("#wd-recent").addEventListener("click", (e) => { const c = e.target.closest("[data-a]"); if (!c) return; $("#wd-to").value = c.dataset.a; $("#wd-ack").checked = false; addrHint(); wdButton(); });
  $$(".seg [role=radio]").forEach((b) => b.addEventListener("click", () => {
    $$(".seg [role=radio]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    S.mode = b.dataset.mode;
    $("#wd-mode-hint").textContent = { keep: "You get a new record for the next secret.", rotate: "Moves nothing. Use it if a copy of your record may have leaked." }[S.mode];
    renderRecent(); addrHint(); wdButton();
  }));
  $("#wd-form").addEventListener("submit", withdraw);
  dropZone($(".drop", $("#ck-form")), $("#ck-file"), checkFile);
  $("#ck-paste").addEventListener("click", async () => { const f = await askPaste(); if (f) checkFile(f); });
  $("#ck-print").addEventListener("click", () => { if (S.ckRec) printPaper(S.ckRec); });

  const health = async () => { try { const h = await api("/api/health"); setText($("#rb-block"), h.head ? h.head.toLocaleString("en-US") : "—"); $("#rb-dot").classList.toggle("off", !h.ok); } catch { $("#rb-dot").classList.add("off"); } };
  health(); setInterval(health, 15000);
  setInterval(() => { if (S.me && !S.busy) refresh(); }, 20000);
  render();
  // reconnect silently if the wallet already trusts this site
  await new Promise((r) => setTimeout(r, 150)); // let wallets answer the EIP-6963 request
  let last = null; try { last = localStorage.getItem(LAST); } catch {}
  const p = providers.length > 1 ? providers.find((w) => (w.info.rdns || w.info.name) === last)?.provider : (providers[0]?.provider || window.ethereum);
  if (p) { try { const a = await p.request({ method: "eth_accounts" }); if (a?.length) await connect(p); } catch {} }
}
main();
