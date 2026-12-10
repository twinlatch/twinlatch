// Admin panel: publish the token CA, burn supply (with MAX), list buybacks with their dollar value.
// Every listing is checked by the engine against the chain; the wallet signs a one-time message per action.
import { createWalletClient, createPublicClient, custom, parseUnits, formatUnits, isAddress, getAddress, defineChain, parseAbi } from "viem";
import { $, $$, api, short, esc, toast } from "./shared.mjs";

const DEAD = "0x000000000000000000000000000000000000dEaD";
const HASH = /^0x[0-9a-fA-F]{64}$/;
const abi = parseAbi(["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)", "function burn(uint256)"]);
const S = { cfg: null, chain: null, provider: null, wallet: null, pub: null, me: null, info: null, bal: null, canBurnFn: null, buy: null, busy: false, checked: null };

const fmt = (x, d = 4) => (x == null ? "—" : Number(x).toLocaleString("en-US", { maximumFractionDigits: d }));
const money = (x) => (x == null ? "$—" : "$" + Number(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const isAdmin = () => !!(S.me && S.cfg?.admin && S.me.toLowerCase() === S.cfg.admin);
function notice(msg) { const n = $("#notice"); n.textContent = msg || ""; n.hidden = !msg; }

// ---------------------------------------------------------------- wallet (EIP-6963, same as the app)
const providers = [];
addEventListener("eip6963:announceProvider", (e) => { if (!providers.some((p) => p.info.uuid === e.detail.info.uuid)) providers.push(e.detail); });
dispatchEvent(new Event("eip6963:requestProvider"));
function pickProvider() {
  if (providers.length < 2) return Promise.resolve(providers[0]?.provider || window.ethereum || null);
  const dlg = $("#wallet-dlg"), list = $("#wallet-list");
  list.replaceChildren(...providers.map((p, i) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "wallet-opt"; b.dataset.i = i;
    if (/^data:image\//.test(p.info.icon || "")) { const img = document.createElement("img"); img.src = p.info.icon; img.alt = ""; img.width = 28; img.height = 28; b.append(img); }
    const t = document.createElement("span"); t.textContent = p.info.name || "Wallet"; b.append(t);
    return b;
  }));
  return new Promise((res) => {
    list.onclick = (e) => { const b = e.target.closest(".wallet-opt"); if (!b) return; list.onclick = null; dlg.onclose = null; dlg.close(); res(providers[+b.dataset.i].provider); };
    dlg.onclose = () => res(null);
    dlg.showModal();
  });
}
async function connect() {
  const p = await pickProvider();
  if (!p) { if (!providers.length) notice("No browser wallet found. Open this page in a browser with your wallet extension."); return; }
  S.provider = p;
  const [acc] = await p.request({ method: "eth_requestAccounts" });
  S.me = getAddress(acc);
  S.wallet = createWalletClient({ chain: S.chain, transport: custom(p), account: S.me });
  S.pub = createPublicClient({ chain: S.chain, transport: custom(p) });
  if (!p._tlAdmin) {
    p._tlAdmin = true;
    p.on?.("accountsChanged", (a) => { S.me = a?.length ? getAddress(a[0]) : null; if (S.me) S.wallet = createWalletClient({ chain: S.chain, transport: custom(p), account: S.me }); refresh(); });
    p.on?.("chainChanged", () => refresh());
  }
  await ensureChain();
  await refresh();
}
async function ensureChain() {
  const id = parseInt(await S.provider.request({ method: "eth_chainId" }), 16);
  if (id === S.cfg.chainId) return true;
  try { await S.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x" + S.cfg.chainId.toString(16) }] }); }
  catch (e) {
    if (e.code !== 4902 && !/unrecognized|not added/i.test(e.message)) throw e;
    await S.provider.request({ method: "wallet_addEthereumChain", params: [{ chainId: "0x" + S.cfg.chainId.toString(16), chainName: S.cfg.chainName, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: [S.cfg.rpcUrl], blockExplorerUrls: S.cfg.explorer ? [S.cfg.explorer] : [] }] });
  }
  return parseInt(await S.provider.request({ method: "eth_chainId" }), 16) === S.cfg.chainId;
}

// ---------------------------------------------------------------- server calls
async function post(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
/** Ask for a one-time message, sign it with the admin wallet (no gas), send the action. */
async function signed(action, payload) {
  if (!isAdmin()) throw new Error("connect the admin wallet first");
  const p = await post("/api/admin/prepare", { action, payload });
  const signature = await S.wallet.signMessage({ account: S.me, message: p.message });
  return post("/api/admin/action", { action, payload, nonce: p.nonce, signature });
}
async function check(kind, tx) {
  const r = await fetch(`/api/admin/check-${kind}?tx=${encodeURIComponent(tx)}`);
  return r.json();
}
const errText = (e) => (e?.shortMessage || e?.message || String(e)).replace(/^.*User (rejected|denied).*$/s, "Cancelled in the wallet.");

// ---------------------------------------------------------------- state + render
async function refresh() {
  try { S.info = await api("/api/token-info"); } catch { S.info = null; }
  S.bal = null; S.canBurnFn = null;
  if (S.me && S.info?.ca && S.pub) {
    try {
      S.bal = await S.pub.readContract({ address: S.info.ca, abi, functionName: "balanceOf", args: [S.me] });
      // does the token have burn(uint256)? simulate a 0-amount burn from this wallet
      try { await S.pub.simulateContract({ address: S.info.ca, abi, functionName: "burn", args: [0n], account: S.me }); S.canBurnFn = true; } catch { S.canBurnFn = false; }
    } catch { S.bal = null; }
  }
  render();
}

function render() {
  const i = S.info, sym = i?.symbol ? `$${i.symbol}` : "";
  $("#adm-addr").textContent = S.cfg?.admin ? short(S.cfg.admin) : "not set on the server";
  $("#adm-state").textContent = !S.cfg?.admin ? "No admin wallet set" : !S.me ? "Connect the admin wallet" : isAdmin() ? "Signed in as admin" : "Not the admin wallet";
  const cb = $("#connect span");
  cb.innerHTML = S.me ? esc(short(S.me)) : 'Connect<span class="hide-xs"> wallet</span>';
  if (S.me && !isAdmin() && S.cfg?.admin) notice(`This wallet is not the admin. Switch to ${short(S.cfg.admin)} in your wallet.`); else notice("");

  $("#s-token").textContent = i?.ca ? (sym || short(i.ca)) : "not posted";
  $("#s-supply").textContent = i?.totalSupplyUnits != null ? fmt(i.totalSupplyUnits, 0) : "—";
  $("#s-burned").innerHTML = i?.burnedUnits != null ? `${esc(fmt(i.burnedUnits, 0))}${i.burnedPct != null ? `<small>${esc(fmt(i.burnedPct, 2))}% of supply</small>` : ""}` : "—";
  $("#s-bb").innerHTML = i?.buyback?.count ? `${esc(fmt(i.buyback.eth, 4))} ETH<small class="usd">= ${esc(money(i.buyback.usd))}</small>` : "—";

  // CA
  $("#ca-now").innerHTML = i?.ca
    ? `<span class="sym">${esc(sym || "token")}</span><span>${esc(i.name || "")}</span><span class="mono">${esc(i.ca)}</span>${i.explorer ? `<a href="${esc(i.explorer)}" target="_blank" rel="noopener">View on explorer ↗</a>` : ""}`
    : `<p class="hint">No CA published. The token strip on the site stays hidden.</p>`;
  $("#ca-clear").hidden = !i?.ca;
  $("#ca-go").disabled = !isAdmin() || !S.checked || S.busy;

  // burn
  const dec = i?.decimals ?? 18;
  $("#burn-bal").textContent = !i?.ca ? "Post the CA first." : S.bal == null ? (S.me ? "Wallet balance —" : "Connect the admin wallet to see the balance.") : `Wallet balance ${fmt(formatUnits(S.bal, dec), 6)} ${sym}`;
  $("#burn-how").textContent = S.canBurnFn == null ? "Method: —" : S.canBurnFn ? "Method: burn() · total supply goes down" : "Method: send to 0x…dEaD · the token has no burn()";
  burnUi(); bbUi();

  // list
  const mv = i?.moves || [];
  $("#moves").innerHTML = mv.length ? mv.map((m) => `<div class="mv">
      <span class="k ${m.kind}">${m.kind === "buyback" ? "buyback" : "burn"}</span>
      <span>${fmt(m.burnedUnits, 2)} ${esc(sym)} burned<br><small class="hint">${new Date(m.ts * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC</small></span>
      <span>${m.kind === "buyback" ? `${fmt(m.eth, 6)} ETH <b class="usd">= ${money(m.usd)}</b>` : "—"}</span>
      <span>${m.explorerBurn ? `<a href="${esc(m.explorerBurn)}" target="_blank" rel="noopener">burn tx ↗</a>` : short(m.burnTx)}${m.buyTx ? ` · ${m.explorerBuy ? `<a href="${esc(m.explorerBuy)}" target="_blank" rel="noopener">buy tx ↗</a>` : short(m.buyTx)}` : ""}</span>
      <button type="button" class="btn ghost small x" data-id="${m.id}" ${isAdmin() ? "" : "disabled"}>Remove from site</button></div>`).join("")
    : `<p class="hint">Nothing listed yet.</p>`;
}

function parseAmt(el) {
  const dec = S.info?.decimals ?? 18, v = el.value.trim().replace(",", ".");
  if (!/^\d*\.?\d*$/.test(v) || v === "" || v === ".") return null;
  try { const x = parseUnits(v, dec); return x > 0n ? x : null; } catch { return null; }
}
function burnUi() {
  const x = parseAmt($("#burn-amt")), ok = x != null && S.bal != null && x <= S.bal;
  $("#burn-amt").setAttribute("aria-invalid", String(x != null && S.bal != null && x > S.bal));
  const p = S.info?.priceUsd;
  $("#burn-usd").textContent = x != null && p != null ? `≈ ${money(Number(formatUnits(x, S.info.decimals)) * p)} at today's price` : "≈ —";
  $("#burn-max").disabled = !S.bal;
  $("#burn-go").disabled = !isAdmin() || !ok || S.busy;
}
function bbUi() {
  const e = Number($("#bb-eth").value.replace(",", ".")), p = S.info?.ethUsd;
  const eq = $("#bb-eth-usd");
  eq.textContent = e > 0 && p != null ? `= ${money(e * p)}` : p == null ? "= $— (no ETH price)" : "= $0.00";
  eq.classList.toggle("empty", !(e > 0 && p != null));
  const has = !!S.buy, x = parseAmt($("#bb-amt"));
  $("#bb-amt").disabled = !has; $("#bb-max").disabled = !has || !S.bal;
  const cap = has ? (BigInt(S.buy.bought) < (S.bal ?? 0n) ? BigInt(S.buy.bought) : (S.bal ?? 0n)) : 0n;
  $("#bb-go").disabled = !isAdmin() || !has || x == null || x > cap || S.busy;
}

// ---------------------------------------------------------------- burning
async function burn(amount) {
  if (!(await ensureChain())) throw new Error("switch your wallet to Robinhood Chain");
  const h = S.canBurnFn
    ? await S.wallet.writeContract({ address: S.info.ca, abi, functionName: "burn", args: [amount], account: S.me, chain: S.chain })
    : await S.wallet.writeContract({ address: S.info.ca, abi, functionName: "transfer", args: [DEAD, amount], account: S.me, chain: S.chain });
  toast("Burn sent, waiting for the chain…");
  const rc = await S.pub.waitForTransactionReceipt({ hash: h });
  if (rc.status !== "success") throw new Error("the burn transaction failed on chain");
  return h;
}
async function listWithRetry(payload) {
  // the engine may see the receipt a moment after the wallet does
  for (let i = 0; ; i++) {
    try { return await signed("record", payload); }
    catch (e) { if (i < 3 && /not found/.test(e.message)) { await new Promise((r) => setTimeout(r, 2500)); continue; } throw e; }
  }
}
async function busy(btn, fn) {
  if (S.busy) return; S.busy = true; render();
  const old = btn.innerHTML; btn.innerHTML = '<span class="spin" aria-hidden="true"></span> Working…';
  try { await fn(); } catch (e) { toast(errText(e), 6000); } finally { S.busy = false; btn.innerHTML = old; await refresh(); }
}

// ---------------------------------------------------------------- events
function wire() {
  $("#connect").onclick = () => connect().catch((e) => toast(errText(e)));
  // tabs
  const tabs = $$('[role="tab"]');
  tabs.forEach((t) => (t.onclick = () => { tabs.forEach((x) => { const on = x === t; x.setAttribute("aria-selected", String(on)); $("#" + x.getAttribute("aria-controls")).hidden = !on; }); }));

  // CA
  $("#ca-in").oninput = () => { S.checked = null; $("#ca-hint").textContent = "Paste the CA. It is checked on Robinhood Chain before anything is published."; render(); };
  $("#ca-check").onclick = async () => {
    const v = $("#ca-in").value.trim();
    if (!isAddress(v, { strict: false })) { $("#ca-hint").textContent = "That is not an address."; return; }
    $("#ca-hint").textContent = "Checking on chain…";
    const r = await fetch(`/api/token/${v}`).then((x) => x.json()).catch(() => ({ error: "chain not reachable" }));
    if (r.error) { S.checked = null; $("#ca-hint").textContent = `Not publishable: ${r.error}.`; }
    else { S.checked = v; $("#ca-hint").textContent = `Found: ${r.name || ""} ($${r.symbol}), ${r.decimals} decimals.${r.priceUsd != null ? ` Price ${money(r.priceUsd)}.` : ""} Ready to publish.`; }
    render();
  };
  $("#ca-form").onsubmit = (e) => { e.preventDefault(); busy($("#ca-go"), async () => { await signed("setCa", { ca: S.checked }); toast("CA published on the site."); S.checked = null; $("#ca-in").value = ""; }); };
  $("#ca-clear").onclick = () => busy($("#ca-clear"), async () => { await signed("clearCa", {}); toast("CA removed from the site."); });

  // burn supply
  $("#burn-amt").oninput = burnUi;
  $("#burn-max").onclick = () => { if (S.bal) { $("#burn-amt").value = formatUnits(S.bal, S.info.decimals ?? 18); burnUi(); } };
  $("#burn-form").onsubmit = (e) => {
    e.preventDefault();
    const x = parseAmt($("#burn-amt"));
    if (x == null) return;
    busy($("#burn-go"), async () => {
      const h = await burn(x);
      await listWithRetry({ burnTx: h });
      $("#burn-amt").value = "";
      toast(`Burned ${fmt(formatUnits(x, S.info.decimals), 4)} $${S.info.symbol} and listed it on the site.`, 6000);
    });
  };

  // buyback
  $("#bb-eth").oninput = bbUi;
  $("#bb-tx").oninput = () => { S.buy = null; $("#bb-out").innerHTML = ""; bbUi(); };
  $("#bb-check").onclick = async () => {
    const tx = $("#bb-tx").value.trim();
    const out = $("#bb-out");
    if (!HASH.test(tx)) { out.innerHTML = `<div class="err">That is not a transaction hash.</div>`; return; }
    out.innerHTML = `<div><small>checking</small><b>…</b></div>`;
    const r = await check("buy", tx).catch(() => ({ error: "chain not reachable" }));
    if (r.error) { S.buy = null; out.innerHTML = `<div class="err">${esc(r.error)}</div>`; bbUi(); return; }
    S.buy = r;
    out.innerHTML = `<div><small>ETH paid</small><b>${fmt(r.eth, 6)} ETH</b></div><div><small>= dollars now</small><b class="usd">${money(r.usd)}</b></div><div><small>tokens received</small><b>${fmt(r.boughtUnits, 4)} $${esc(r.symbol || "")}</b></div>`;
    $("#bb-amt").value = formatUnits(BigInt(r.bought) < (S.bal ?? 0n) ? BigInt(r.bought) : (S.bal ?? 0n), S.info.decimals ?? 18);
    $("#bb-amt-hint").textContent = S.bal != null && S.bal < BigInt(r.bought) ? "Your balance is below what this buy received: MAX uses your balance." : "Prefilled with everything this buy received.";
    bbUi();
  };
  $("#bb-amt").oninput = bbUi;
  $("#bb-max").onclick = () => { if (!S.buy) return; const b = BigInt(S.buy.bought), cap = S.bal != null && S.bal < b ? S.bal : b; $("#bb-amt").value = formatUnits(cap, S.info.decimals ?? 18); bbUi(); };
  $("#bb-form").onsubmit = (e) => {
    e.preventDefault();
    const x = parseAmt($("#bb-amt"));
    if (x == null || !S.buy) return;
    busy($("#bb-go"), async () => {
      const h = await burn(x);
      await listWithRetry({ burnTx: h, buyTx: S.buy.buyTx });
      toast(`Buyback listed: ${fmt(S.buy.eth, 6)} ETH = ${money(S.buy.usd)}, ${fmt(formatUnits(x, S.info.decimals), 4)} $${S.info.symbol} burned.`, 7000);
      S.buy = null; $("#bb-tx").value = ""; $("#bb-amt").value = ""; $("#bb-out").innerHTML = "";
    });
  };

  // list
  $("#add-form").onsubmit = (e) => {
    e.preventDefault();
    const tx = $("#add-tx").value.trim();
    if (!HASH.test(tx)) { toast("That is not a transaction hash."); return; }
    busy($("#add-form button"), async () => { await signed("record", { burnTx: tx }); $("#add-tx").value = ""; toast("Burn listed."); });
  };
  $("#moves").onclick = (e) => {
    const b = e.target.closest("button.x"); if (!b) return;
    busy(b, async () => { await signed("remove", { id: Number(b.dataset.id) }); toast("Removed from the site (the burn itself stays on chain)."); });
  };
}

(async function main() {
  S.cfg = await api("/api/config");
  S.chain = defineChain({ id: S.cfg.chainId, name: S.cfg.chainName, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [S.cfg.rpcUrl] } } });
  wire();
  await refresh();
  setInterval(() => { if (!S.busy) refresh(); }, 30_000);
})();
