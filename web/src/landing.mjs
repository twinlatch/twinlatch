import { $, $$, api, usd, amt, ago, dur, utc, short, esc, reveals, setText, countTo, canvasCtx, copyButtons, reduced, toast, INK, RED, INK3 } from "./shared.mjs";
import { blobs } from "./blobs.mjs";
import { heist } from "./heist.mjs";
import { compare } from "./compare.mjs";
import * as alerts from "./alerts.mjs";
import { fx } from "./fx.mjs";
import { texture } from "./texture.mjs";
import { typeFx } from "./type.mjs";

const int = (v) => Math.round(v).toLocaleString("en-US");

// the engraved hand leans a few pixels toward the pointer
// FAQ: type to filter, matches highlighted (text nodes only), a single match opens itself
function faqSearch() {
  const q = $("#faq-q"), items = $$(".faq details"), count = $("#faq-count");
  if (!q) return;
  // one wrapper per question title, so highlighted words do not become separate grid cells
  items.forEach((d) => { const sm = d.querySelector("summary"); if (sm && !sm.querySelector(":scope > .q")) { const w = document.createElement("span"); w.className = "q"; w.append(...sm.childNodes); sm.append(w); } });
  const orig = items.map((d) => d.innerHTML);
  const total = items.length;
  count.textContent = `${total} questions`;
  let none = null;
  const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, (c) => "\\" + c);
  q.addEventListener("input", () => {
    const raw = q.value.trim(), term = raw.toLowerCase();
    let shown = 0;
    items.forEach((d, i) => {
      d.innerHTML = orig[i];
      const hit = !term || d.textContent.toLowerCase().includes(term);
      d.hidden = !hit; d.classList.toggle("hit", !!term && hit);
      if (hit) shown++;
      if (!term || !hit) return;
      const re = new RegExp(escRe(term), "gi");
      const walk = document.createTreeWalker(d, NodeFilter.SHOW_TEXT);
      const nodes = []; while (walk.nextNode()) nodes.push(walk.currentNode);
      for (const n of nodes) {
        if (!n.data.toLowerCase().includes(term)) continue;
        const frag = document.createDocumentFragment();
        let last = 0;
        n.data.replace(re, (m, at) => { frag.append(n.data.slice(last, at)); const mk = document.createElement("mark"); mk.textContent = m; frag.append(mk); last = at + m.length; return m; });
        frag.append(n.data.slice(last));
        n.replaceWith(frag);
      }
    });
    if (term && shown === 1) items.find((d) => !d.hidden).open = true;
    count.textContent = term ? `${shown} of ${total} questions` : `${total} questions`;
    if (!shown && !none) { none = document.createElement("p"); none.className = "none"; $(".faq").append(none); }
    if (none) { none.hidden = !!shown; none.textContent = `Nothing about "${raw}" here yet. The contract and CLI are open source: the answer is in the code.`; }
  });
}

let cfg = {};
const ADDR = /^0x[0-9a-fA-F]{40}$/;

function menu() {
  const b = $("#menu-btn"), nav = $("#nav");
  b.addEventListener("click", () => { const o = nav.classList.toggle("open"); b.setAttribute("aria-expanded", String(o)); });
  const close = () => { if (!nav.classList.contains("open")) return; nav.classList.remove("open"); b.setAttribute("aria-expanded", "false"); };
  nav.addEventListener("click", (e) => { if (e.target.closest("a")) close(); });
  // Esc closes the menu and gives focus back; so does a tap anywhere outside it
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && nav.classList.contains("open")) { close(); b.focus(); } });
  document.addEventListener("click", (e) => { if (!e.target.closest("#nav, #menu-btn")) close(); });
  // current section in nav
  const links = $$("nav.main a");
  const io = new IntersectionObserver((es) => es.forEach((x) => { if (x.isIntersecting) links.forEach((l) => l.setAttribute("aria-current", String(l.getAttribute("href") === "#" + x.target.id))); }), { rootMargin: "-45% 0px -50% 0px" });
  $$("section.s[id]").forEach((s) => io.observe(s));
}

// ---------- how it works diagram
function how() {
  const c = $("#how-canvas");
  let step = 0, t0 = performance.now(), raf = 0;
  const steps = $$(".step");
  const select = (i) => { step = i; t0 = performance.now(); steps.forEach((s, j) => s.setAttribute("aria-selected", String(j === i))); if (reduced()) draw(performance.now()); };
  steps.forEach((s, i) => {
    s.addEventListener("click", () => select(i));
    s.addEventListener("keydown", (e) => { const d = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0; if (d) { e.preventDefault(); const n = (i + d + 3) % 3; select(n); steps[n].focus(); } });
  });
  function draw(now) {
    const { g, w, h } = canvasCtx(c);
    g.clearRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2, R = Math.min(w, h) * 0.38;
    const t = reduced() ? 1 : Math.min(1, (now - t0) / 900);
    g.lineWidth = 1;
    for (let i = 1; i <= 3; i++) { g.strokeStyle = "rgba(255,255,255,.1)"; g.beginPath(); g.arc(cx, cy, (R * i) / 3, 0, Math.PI * 2); g.stroke(); }
    const pts = [0, 1, 2].map((i) => { const a = -Math.PI / 2 + (i * 2 * Math.PI) / 3; return [cx + Math.cos(a) * R, cy + Math.sin(a) * R]; });
    // arcs between steps, the active one drawn progressively in red
    for (let i = 0; i < 3; i++) {
      const a0 = -Math.PI / 2 + (i * 2 * Math.PI) / 3, a1 = a0 + (2 * Math.PI) / 3;
      g.strokeStyle = i === step ? RED : "rgba(255,255,255,.22)"; g.lineWidth = i === step ? 2.5 : 1;
      g.beginPath(); g.arc(cx, cy, R, a0, i === step ? a0 + (a1 - a0) * t : a1); g.stroke();
    }
    g.lineWidth = 1;
    const labels = ["I deposit", "II announce", "III execute"];
    pts.forEach(([x, y], i) => {
      g.fillStyle = i === step ? RED : "#050507"; g.strokeStyle = i === step ? RED : INK;
      g.beginPath(); g.arc(x, y, 22, 0, Math.PI * 2); g.fill(); g.stroke();
      g.fillStyle = i === step ? "#160904" : INK; g.font = "500 18px Jost, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText(["I", "II", "III"][i], x, y + 1);
      g.fillStyle = INK; g.font = "13px Mono, monospace";
      g.fillText(labels[i].split(" ")[1], x, y + (i === 0 ? -38 : 40));
    });
    // centre shows what is on chain at this step
    const centre = [["C", "commitment"], ["I", "plan pinned"], ["s", "revealed once"]][step];
    g.fillStyle = INK; g.font = "300 64px Jost, sans-serif"; g.fillText(centre[0], cx, cy - 6);
    g.fillStyle = INK3; g.font = "15px Jost, sans-serif"; g.fillText(centre[1], cx, cy + 34);
    // moving token along the active arc
    if (!reduced()) {
      const a = -Math.PI / 2 + (step * 2 * Math.PI) / 3 + ((2 * Math.PI) / 3) * (((now - t0) / 2400) % 1);
      g.fillStyle = RED; g.beginPath(); g.arc(cx + Math.cos(a) * R, cy + Math.sin(a) * R, 5, 0, Math.PI * 2); g.fill();
    }
    g.textAlign = "start"; g.textBaseline = "alphabetic";
    if (!reduced()) raf = requestAnimationFrame(draw);
  }
  // pause when off screen
  new IntersectionObserver(([e]) => { cancelAnimationFrame(raf); if (e.isIntersecting) raf = requestAnimationFrame(draw); }).observe(c);
  // auto-advance until the visitor clicks
  let auto = setInterval(() => select((step + 1) % 3), 5200);
  $(".steps").addEventListener("click", () => clearInterval(auto), { once: true });
  if (reduced()) clearInterval(auto);
}

// ---------- live data
async function stats() {
  try {
    const s = await api("/api/stats");
    const moves = s.allTime.executions;
    countTo($("#m-tvl"), s.deployed ? s.tvlUsd : null, (v) => usd(v, { compact: true }));
    countTo($("#m-acc"), s.deployed ? s.accounts.active : null, int);
    countTo($("#m-moves"), s.deployed ? moves : null, int);
    const eth = s.assets.find((a) => a.address === "0x0000000000000000000000000000000000000000")?.priceUsd;
    countTo($("#tvl-big"), s.deployed ? s.tvlUsd : null, (v) => usd(v));
    $("#asset-list").innerHTML = s.assets.length ? s.assets.map((a) => `<span style="margin-right:18px">${a.logo ? `<img src="${esc(a.logo)}" referrerpolicy="no-referrer" alt="" width="14" height="14" style="display:inline;vertical-align:-2px;margin-right:6px">` : ""}${esc(amt(a.units, a.symbol || short(a.address)))} ${a.valueUsd != null ? "· " + usd(a.valueUsd) : "· price —"}</span>`).join("")
      : s.deployed ? (s.allTime.deposits ? `Empty right now: ${int(s.allTime.deposits)} deposit${s.allTime.deposits === 1 ? "" : "s"} and ${int(s.allTime.executions)} withdrawal${s.allTime.executions === 1 ? "" : "s"} so far, all on chain.` : "Nothing deposited yet.") : "The vault contract is not deployed yet. Numbers appear here the moment it is.";
    tape(s);
    return s;
  } catch { return null; }
}
async function ethPrice() {
  try { const g = await api("/api/gas"); setText($("#m-eth"), usd(g.ethUsd)); return g; } catch { return null; }
}

function tape(s) {
  const items = [
    `<span>vault <b>${s.deployed ? short(s.vault) : "not deployed yet"}</b></span>`,
    `<span>accounts open <b>${s.deployed ? s.accounts.active : "—"}</b></span>`,
    `<span>plans pending <b>${s.deployed ? s.pending : "—"}</b></span>`,
    `<span>deposits 24h <b>${s.deployed ? s.last24h.deposits : "—"}</b></span>`,
    `<span>withdrawals 24h <b>${s.deployed ? s.last24h.executions : "—"}</b></span>`,
    `<span>admin keys <b>0</b></span>`, `<span>protocol fee <b>0%</b></span>`, `<span>secret length <b>256 bits</b></span>`,
  ].join("");
  $("#tape").innerHTML = items + items;
}

async function series(first) {
  const c = $("#tvl-chart");
  const young = first && Date.now() / 1000 - first < 3 * 86400;
  let data;
  try { data = await api(young ? "/api/series?step=hour&hours=48" : "/api/series?days=30"); } catch { return; }
  if (young) { // start one hour before the first deposit instead of a long flat line
    const from = Math.floor(first / 3600) * 3600 - 3600;
    const kept = data.points.filter((p) => p.t >= from);
    if (kept.length >= 2) data.points = kept;
  }
  const span = data.points.length > 1 ? data.points.at(-1).t - data.points[0].t : 0;
  $("#tvl-range").textContent = young ? (span < 86400 ? `since ${new Date(data.points[0].t * 1000).toISOString().slice(11, 16)} UTC` : "48 hours") : "30 days";
  $("#tvl-basis").textContent = data.points.some((p) => p.valueUsd > 0) ? "at today's prices" : "";
  let hover = -1;
  const tip = document.createElement("div");
  tip.className = "chart-tip"; tip.hidden = true; c.parentElement.style.position = "relative"; c.after(tip);
  const draw = () => {
    const { g, w, h } = canvasCtx(c);
    g.clearRect(0, 0, w, h);
    const pts = data.points, max = Math.max(1, ...pts.map((p) => p.valueUsd || 0));
    const pad = { l: 0, r: 0, t: 10, b: 24 };
    const X = (i) => pad.l + (i / pts.length) * (w - pad.l - pad.r), Y = (v) => pad.t + (1 - v / max) * (h - pad.t - pad.b);
    g.strokeStyle = "rgba(255,255,255,.07)"; g.lineWidth = 1;
    for (let i = 0; i <= 4; i++) { const y = pad.t + (i / 4) * (h - pad.t - pad.b); g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    if (!pts.some((p) => p.valueUsd > 0)) {
      g.fillStyle = INK3; g.font = "16px Jost, sans-serif"; g.textAlign = "center"; g.fillText("Nothing locked right now", w / 2, h / 2); g.textAlign = "start"; return;
    }
    // stepped area, hairline hatching
    g.beginPath(); g.moveTo(X(0), Y(0));
    pts.forEach((p, i) => { g.lineTo(X(i), Y(p.valueUsd || 0)); g.lineTo(X(i + 1), Y(p.valueUsd || 0)); });
    g.lineTo(X(pts.length), Y(0)); g.closePath();
    g.save(); g.clip();
    g.strokeStyle = "rgba(255,106,43,.45)";
    for (let x = -h; x < w; x += 5) { g.beginPath(); g.moveTo(x, h); g.lineTo(x + h, 0); g.stroke(); }
    g.restore();
    g.strokeStyle = RED; g.lineWidth = 2; g.beginPath();
    pts.forEach((p, i) => { const y = Y(p.valueUsd || 0); if (!i) g.moveTo(X(i), y); else g.lineTo(X(i), y); g.lineTo(X(i + 1), y); });
    g.stroke();
    g.fillStyle = INK3; g.font = "11px Mono, monospace";
    [0, Math.floor(pts.length / 2), pts.length - 1].forEach((i) => { const iso = new Date(pts[i].t * 1000).toISOString(); const d = young ? iso.slice(5, 10).replace("-", "/") + " " + iso.slice(11, 16) : iso.slice(5, 10).replace("-", "/"); g.textAlign = i === 0 ? "start" : i === pts.length - 1 ? "end" : "center"; g.fillText(d, i === pts.length - 1 ? X(pts.length) : X(i), h - 6); });
    g.textAlign = "start";
    if (hover >= 0 && pts[hover]) { // crosshair + readout for the point under the pointer
      const x = (X(hover) + X(hover + 1)) / 2, y = Y(pts[hover].valueUsd || 0);
      g.strokeStyle = INK; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(x, pad.t); g.lineTo(x, h - pad.b); g.stroke(); g.setLineDash([]);
      g.fillStyle = RED; g.beginPath(); g.arc(x, y, 5, 0, Math.PI * 2); g.fill();
      const iso = new Date(pts[hover].t * 1000).toISOString();
      tip.innerHTML = `<b>${esc(usd(pts[hover].valueUsd || 0))}</b><span>${esc(young ? iso.slice(5, 10) + " " + iso.slice(11, 16) + " UTC" : iso.slice(0, 10))}</span>`;
      tip.hidden = false;
      tip.style.left = `${c.offsetLeft + Math.min(Math.max(x, 70), w - 70)}px`;
      tip.style.top = `${c.offsetTop + Math.max(0, y - 58)}px`;
    } else tip.hidden = true;
  };
  draw();
  addEventListener("resize", draw);
  const pick = (e) => {
    const r = c.getBoundingClientRect(), n = data.points.length;
    const i = Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / r.width) * n)));
    if (i !== hover) { hover = i; draw(); }
  };
  c.addEventListener("pointermove", pick);
  c.addEventListener("pointerdown", pick);
  c.addEventListener("pointerleave", () => { hover = -1; draw(); });
}

const KIND = { Deposited: ["d", "D", "Deposit"], Announced: ["a", "A", "Plan announced"], Executed: ["x", "X", "Withdrawal"], Parked: ["a", "P", "Parked for recipient"], Claimed: ["x", "C", "Parked funds claimed"] };
function row(e, fresh) {
  const k = KIND[e.kind] || ["a", "?", e.kind];
  const li = document.createElement("li");
  if (fresh) li.className = "new";
  const what = e.kind === "Executed" && e.amount === "0" ? "Secret rotated" : k[2];
  li.innerHTML = `<span class="ic ${k[0]}" aria-hidden="true">${k[1]}</span>
    <span><span>${esc(what)}</span><br><span class="meta">${esc(short(e.depositor))} · ${esc(ago(e.ts))}${e.explorerTx ? ` · <a href="${esc(e.explorerTx)}" target="_blank" rel="noopener">tx</a>` : ""}</span></span>
    <span class="amt">${what === "Secret rotated" ? `<span class="meta">no funds moved</span>` : e.units != null ? esc(amt(e.units, e.symbol || "")) : e.kind === "Announced" ? `<span class="meta">${e.pending ? esc(dur(e.replaceableAt - Date.now() / 1000)) + " left" : "done"}</span>` : ""}</span>`;
  return li;
}
// last real on-chain move, right under the call to action
function proof(e, deployed) {
  const t = $("#proof-t"), box = $("#proof");
  if (!t) return;
  if (!e) { t.textContent = deployed ? "Live on Robinhood Chain · no moves on this vault yet" : "Vault not deployed yet"; box.classList.add("idle"); return; }
  const k = KIND[e.kind]; if (!k) return;
  const what = e.kind === "Executed" && e.amount === "0" ? "Secret rotated" : k[2];
  const val = what !== "Secret rotated" && e.units != null ? ` · ${amt(e.units, e.symbol || "")}` : "";
  t.innerHTML = `Last on-chain move: <b>${esc(what)}</b>${esc(val)} · ${esc(ago(e.ts))}${e.explorerTx ? ` · <a href="${esc(e.explorerTx)}" target="_blank" rel="noopener">tx ↗</a>` : ""}`;
  box.classList.remove("idle"); box.classList.remove("flash"); void box.offsetWidth; box.classList.add("flash");
}
async function feed(deployed) {
  const ul = $("#feed");
  try {
    const { items } = await api("/api/activity?limit=25");
    ul.innerHTML = "";
    if (!items.length) ul.innerHTML = `<li class="empty-note">${deployed ? "No activity yet." : "Activity shows here once the vault is deployed."}</li>`;
    items.forEach((e) => ul.append(row(e)));
    proof(items[0], deployed);
  } catch { ul.innerHTML = `<li class="empty-note">Could not load activity.</li>`; }
  if (!deployed || !("EventSource" in window)) { $("#feed-dot").classList.add("off"); return; }
  const es = new EventSource("/api/stream");
  es.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (!KIND[e.kind]) return;
    ul.querySelector(".empty-note")?.remove();
    ul.prepend(row(e, true));
    proof(e, true);
    alerts.onEvent(e);
    while (ul.children.length > 40) ul.lastChild.remove();
    stats();
  };
  es.onerror = () => $("#feed-dot").classList.add("off");
  es.onopen = () => $("#feed-dot").classList.remove("off");
}

// ---------- wallet check: four checks read from the chain, shown one by one, then a verdict
function watch() {
  const form = $("#watch-form"), input = $("#watch-in"), scan = $("#scan"), seal = $("#seal"), say = $("#check-say");
  const alertBtn = $("#alert-btn"), explorer = $("#check-explorer"), feedLink = $("#check-feed");
  const pause = (ms) => new Promise((r) => setTimeout(r, reduced() ? 0 : ms));
  input.value = localStorage.getItem("twinlatch.watch") || "";
  let current = null, busy = false;

  async function step(text, work) {
    const li = document.createElement("li");
    li.className = "run";
    li.innerHTML = `<span class="st"></span><span><span class="t"></span><br><code></code></span>`;
    li.querySelector(".t").textContent = text;
    scan.append(li);
    const [state, detail] = await work();
    await pause(420);
    li.className = state; li.querySelector("code").textContent = detail;
    return state;
  }
  function verdict(kind, word, text) {
    seal.className = `seal ${kind}`; seal.textContent = word;
    void seal.offsetWidth; seal.classList.add("show");
    say.innerHTML = text;
  }
  function syncAlert() {
    if (!current) { alertBtn.hidden = true; return; }
    alertBtn.hidden = false;
    const on = alerts.isWatched(current);
    alertBtn.textContent = on ? "Alerts on for this address · turn off" : "Alert me about this address";
    alertBtn.classList.toggle("red", !on);
  }
  function renderList(list) {
    $("#alerts").hidden = !list.length;
    $("#alert-list").innerHTML = list.map((a) => `<li><span class="mono">${esc(short(a))}</span><button type="button" class="x" data-off="${esc(a)}" aria-label="Stop alerts for ${esc(a)}">×</button></li>`).join("");
    syncAlert();
  }
  $("#alert-list").addEventListener("click", (e) => { const b = e.target.closest("[data-off]"); if (b) alerts.unwatch(b.dataset.off); });
  alerts.onChange(renderList); renderList(alerts.watched());
  alertBtn.addEventListener("click", async () => {
    if (!current) return;
    if (alerts.isWatched(current)) { alerts.unwatch(current); toast("Alerts off for this address"); return; }
    const how = await alerts.watch(current);
    toast(how === "notify" ? "Alerts on: you get a notification while a Twinlatch tab is open" : "Alerts on: shown on this page (notifications are blocked in this browser)", 6000);
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    const a = input.value.trim();
    scan.innerHTML = ""; seal.className = "seal"; seal.textContent = ""; explorer.hidden = true; feedLink.hidden = true; $("#check-legend").hidden = true; current = null; syncAlert();
    if (!ADDR.test(a)) { say.textContent = "That is not an address (0x + 40 hex characters)."; scan.innerHTML = `<li class="idle">Paste a full address, for example from your wallet's account menu.</li>`; return; }
    busy = true; form.querySelector("button").disabled = true;
    localStorage.setItem("twinlatch.watch", a);
    say.textContent = "Reading the chain…";
    let w;
    const got = api(`/api/wallet/${a}`).then((x) => (w = x));
    try {
      await step(`Reading the code at ${short(a)}`, async () => { await got; return w.kind === "wallet" ? ["ok", "no code: an ordinary wallet"] : w.kind === "delegated" ? ["no", `0xef0100… delegated code`] : ["mid", "contract code: this is not a personal wallet"]; });
      await step("Looking for an EIP-7702 delegation", async () => w.kind === "delegated" ? ["no", `points to ${short(w.delegate)}${w.delegateHasCode ? "" : " (no code there)"}`] : ["ok", "none"]);
      await step("Balance and activity", async () => ["ok", `${amt(w.eth, "ETH")}${w.ethUsd != null ? " · " + usd(w.ethUsd) : ""} · ${w.txCount.toLocaleString("en-US")} transactions sent`]);
      const v = w.vault, p = v.pending;
      await step("Twinlatch vault account", async () => !v.exists ? ["mid", "none yet"] : p && !p.expired ? ["no", `plan pending · ${dur(p.secondsLeft)} lock left`] : ["ok", `${v.status} · ${v.valueUsd != null ? usd(v.valueUsd) : "value —"} · nonce ${v.nonce}`]);
      current = a; syncAlert();
      if (w.explorer) { explorer.href = w.explorer; explorer.hidden = false; }
      feedLink.href = `/api/feed/${a}`; feedLink.hidden = false;
      if (w.kind === "delegated") verdict("bad", "DELEGATED", `<b>This wallet has handed its code to ${esc(short(w.delegate))}.</b> If you did not switch on a smart-account feature yourself, treat this key as stolen: sweeper bots use exactly this to empty every deposit within seconds. Do not send more funds to it.`);
      else if (w.kind === "contract") verdict("mid", "CONTRACT", w.isVaultContract ? "That is the Twinlatch vault contract itself." : "This address holds contract code, so it is not a personal wallet. Paste the address your wallet app shows.");
      else if (p && !p.expired) verdict("bad", "PLAN PENDING", `A withdrawal plan is pinned on this vault account (announced ${esc(utc(p.announcedTs))}). If it was not you, someone has the wallet <em>and</em> the secret: switch alerts on and watch the explorer.`);
      else verdict("ok", "CLEAN", v.exists ? "No delegation, no pending plan. Switch alerts on to hear about any plan the moment it is announced." : "No delegation found on this wallet. Funds you are not trading can sit behind a second key: open a vault.");
    } catch (err) {
      scan.innerHTML = `<li class="no"><span class="st"></span><span>Could not check: ${esc(err.message)}</span></li>`;
      say.textContent = "The chain could not be read right now. Try again in a minute.";
    } finally { busy = false; form.querySelector("button").disabled = false; }
  });
  if (input.value) form.requestSubmit();
}

// ---------- cost tool
function cost(gas) {
  const ids = ["c-moves", "c-tops", "c-x"];
  const calc = () => {
    const m = +$("#c-moves").value, t = +$("#c-tops").value, x = +$("#c-x").value;
    $("#c-moves-o").textContent = m; $("#c-tops-o").textContent = t; $("#c-x-o").textContent = x + "×";
    if (!gas?.gasPriceWei) { $("#c-total").textContent = "—"; return; }
    const gp = Number(gas.gasPriceWei) * x / 1e18; // ETH per gas
    const u = gas.gasUsed;
    const rows = [["Open (once)", u.depositAndCommit, 1], ["Top-ups", u.deposit, t], ["Seal", u.seal || 0, m], ["Announce", u.announce, m], ["Execute", u.execute, m]];
    let sumEth = 0;
    $("#c-rows").innerHTML = rows.map(([n, gu, k]) => { const e = gu * gp * k; sumEth += e; return `<tr><td>${n} × ${k}</td><td>${(gu * k).toLocaleString("en-US")} gas</td><td>${gas.ethUsd ? usd(e * gas.ethUsd) : e.toExponential(2) + " ETH"}</td></tr>`; }).join("");
    if (gas.ethUsd) countTo($("#c-total"), sumEth * gas.ethUsd, usd); else $("#c-total").textContent = `${sumEth.toPrecision(3)} ETH`;
    $("#c-fine").textContent = `Live gas price ${(Number(gas.gasPriceWei) / 1e9).toPrecision(3)} gwei${x > 1 ? ` × ${x}` : ""}, ETH ${usd(gas.ethUsd)}. Gas per call measured on a test node; the small L1 data fee is not included.`;
  };
  ids.forEach((id) => $("#" + id).addEventListener("input", calc));
  calc();
}

// Tiny prices need significant digits, not 2 decimals: 0.000006247 -> "$0.000006247".
const usdPrice = (x) => (x == null ? "—" : "$" + (x >= 1 ? x.toLocaleString("en-US", { maximumFractionDigits: 4 }) : Number(x.toPrecision(4)).toFixed(Math.min(12, Math.max(2, 3 - Math.floor(Math.log10(x)))))));
const usdShort = (x) => (x == null ? "—" : "$" + (x >= 1e6 ? (x / 1e6).toFixed(2) + "M" : x >= 1e4 ? (x / 1e3).toFixed(1) + "K" : Math.round(x).toLocaleString("en-US")));

// Market half of the token strip: price, 24h change, stats and an area chart you can scrub. All from
// /api/token-info's `market` (GeckoTerminal, fetched by the server once a minute); missing numbers stay "—".
function tokenMarket(t, n) {
  const m = t.market;
  const price = m?.priceUsd ?? t.priceUsd ?? null;
  $("#tb-price").textContent = usdPrice(price);
  const chg = m?.change24hPct;
  const c = $("#tb-chg");
  c.textContent = chg == null ? "24h —" : `${chg >= 0 ? "+" : ""}${n(chg, 1)}% 24h`;
  c.className = "tb-chg" + (chg == null ? "" : chg >= 0 ? " up" : " down");
  const link = $("#tb-chart-link");
  if (m?.url) { link.href = m.url; link.hidden = false; } else link.hidden = true;
  // market cap from the chain's own supply, so burns lower it; fall back to the API's FDV
  const mc = price != null && t.totalSupplyUnits != null ? price * t.totalSupplyUnits : m?.fdvUsd ?? null;
  setText($("#tb-mc"), usdShort(mc));
  setText($("#tb-liq"), usdShort(m?.liquidityUsd ?? null));
  setText($("#tb-vol"), usdShort(m?.volume24hUsd ?? null));
  setText($("#tb-bs"), m?.buys24h == null ? "—" : `${n(m.buys24h)} / ${n(m.sells24h)}`);
  tokenChart(m);
}

function tokenChart(m) {
  const fig = $("#tb-chart"), svg = $("#tb-svg"), tip = $("#tb-tip");
  const pts = (m?.candles || []).map((x) => [x[0], x[4]]);
  if (pts.length < 2) { fig.hidden = true; return; }
  const W = 1000, H = 160, top = 10, bot = 14;
  const lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1]));
  const span = hi - lo || hi * 0.1 || 1;
  const t0 = pts[0][0], t1 = pts.at(-1)[0];
  const X = (t) => ((t - t0) / (t1 - t0 || 1)) * W;
  const Y = (v) => top + ((hi - v) / span) * (H - top - bot);
  const up = pts.at(-1)[1] >= pts[0][1];
  const line = pts.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join("");
  svg.innerHTML = `<defs><linearGradient id="tb-g" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${up ? "#5fd39a" : "#ff5f6d"}" stop-opacity=".35"/><stop offset="1" stop-color="${up ? "#5fd39a" : "#ff5f6d"}" stop-opacity="0"/></linearGradient></defs>
    <path d="${line}L${W},${H}L0,${H}Z" fill="url(#tb-g)"/>
    <path class="tb-line" d="${line}" fill="none" stroke="${up ? "#5fd39a" : "#ff5f6d"}" stroke-width="2.5" vector-effect="non-scaling-stroke"/>
    <line id="tb-cross" x1="0" x2="0" y1="0" y2="${H}" stroke="rgba(255,255,255,.35)" stroke-dasharray="3 4" vector-effect="non-scaling-stroke" visibility="hidden"/>
    <circle id="tb-dot" r="5" fill="${up ? "#5fd39a" : "#ff5f6d"}" cx="${X(t1)}" cy="${Y(pts.at(-1)[1])}"/>`;
  const hrs = Math.max(1, Math.round((t1 - t0) / 3600));
  const age = m.fetchedAt ? Math.max(0, Math.round((Date.now() - m.fetchedAt) / 1000)) : null;
  $("#tb-cap").textContent = `5-minute closes · last ${t1 - t0 < 3600 ? Math.round((t1 - t0) / 60) + " min" : hrs + " h"} · ${m.source || ""}${age != null ? ` · updated ${age < 90 ? age + "s" : Math.round(age / 60) + " min"} ago` : ""}${m.stale ? " (stale)" : ""}`;
  if (fig.hidden) { fig.classList.add("anim"); setTimeout(() => fig.classList.remove("anim"), 1600); }
  fig.hidden = false;
  const cross = $("#tb-cross"), dot = $("#tb-dot");
  const show = (clientX) => {
    const r = svg.getBoundingClientRect();
    const t = t0 + ((clientX - r.left) / r.width) * (t1 - t0);
    let best = pts[0];
    for (const p of pts) if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
    const x = X(best[0]);
    cross.setAttribute("x1", x); cross.setAttribute("x2", x); cross.setAttribute("visibility", "visible");
    dot.setAttribute("cx", x); dot.setAttribute("cy", Y(best[1]));
    tip.textContent = `${usdPrice(best[1])} · ${new Date(best[0] * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    tip.hidden = false;
    const half = tip.offsetWidth / 2, px = (x / W) * r.width;
    tip.style.left = `${Math.min(r.width - half, Math.max(half, px))}px`;
  };
  const hide = () => { cross.setAttribute("visibility", "hidden"); tip.hidden = true; dot.setAttribute("cx", X(t1)); dot.setAttribute("cy", Y(pts.at(-1)[1])); };
  svg.onpointermove = (e) => show(e.clientX);
  svg.onpointerdown = (e) => show(e.clientX);
  svg.onpointerleave = hide;
}

// Token strip: shown once a CA is set (TOKEN_CA on the server, or published from the admin panel).
async function tokenBar() {
  let t;
  try { t = await api("/api/token-info"); } catch { return; }
  const bar = $("#tokenbar");
  if (!t?.ca) { bar.hidden = true; return; }
  const n = (x, d = 0) => (x == null ? "—" : Number(x).toLocaleString("en-US", { maximumFractionDigits: d }));
  const money = (x) => (x == null ? "$—" : "$" + Number(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  $("#tb-sym").textContent = t.symbol ? `$${t.symbol}` : "token";
  $("#tb-ca-t").textContent = t.ca;
  $("#tb-ca").onclick = async () => {
    const c = $("#tb-ca .tb-copy");
    try { await navigator.clipboard.writeText(t.ca); c.textContent = "copied ✓"; $("#tb-ca").classList.add("done"); }
    catch { toast("Copy failed: select and copy by hand"); return; }
    setTimeout(() => { c.textContent = "copy"; $("#tb-ca").classList.remove("done"); }, 1400);
  };
  tokenMarket(t, n);
  const big = (x) => (x == null ? "—" : x >= 1e9 ? (x / 1e9).toFixed(2) + "B" : x >= 1e6 ? (x / 1e6).toFixed(2) + "M" : x >= 1e4 ? (x / 1e3).toFixed(1) + "K" : n(x));
  setText($("#tb-burned"), t.burnedUnits != null ? `${big(t.burnedUnits)}${t.burnedPct != null ? ` · ${n(t.burnedPct, 2)}%` : ""}` : "—");
  setText($("#tb-bb"), t.buyback?.count ? `${n(t.buyback.eth, 4)} ETH = ${money(t.buyback.usd)}` : "none yet");
  setText($("#tb-supply"), big(t.totalSupplyUnits));
  $("#tb-moves").innerHTML = (t.moves || []).slice(0, 3).map((m) => `<li><span class="k ${m.kind === "buyback" ? "buyback" : "burn"}">${m.kind === "buyback" ? "buyback &amp; burn" : "burn"}</span>
    <span>${esc(n(m.burnedUnits))} ${esc(t.symbol ? "$" + t.symbol : "")}${m.kind === "buyback" ? ` · ${esc(n(m.eth, 4))} ETH = ${esc(money(m.usd))}` : ""}</span>
    <span class="tb-when">${esc(ago(m.ts))}</span>${m.explorerBurn ? `<a href="${esc(m.explorerBurn)}" target="_blank" rel="noopener">tx ↗</a>` : ""}</li>`).join("");
  bar.hidden = false;
}

async function main() {
  menu(); typeFx(); reveals(); copyButtons(); fx(); texture();
  blobs($("#blobs"), { layout: "hero" });
  blobs($("#cost-blob"), { layout: "card" });
  blobs($("#end-blob"), { layout: "card" });
  how(); compare(); faqSearch();
  try { cfg = await api("/api/config"); } catch {}
  heist(cfg.vault);
  if (cfg.chainId && cfg.chainId !== 4663) $("#rb-chain").textContent = `Local test chain ${cfg.chainId} · not mainnet`;
  if (cfg.vault) {
    $("#rb-vault").innerHTML = `<a class="mono" href="${esc((cfg.explorer || "") + "/address/" + cfg.vault)}" target="_blank" rel="noopener">${esc(short(cfg.vault))}</a>`;
    $("#f-vault").innerHTML = `<button class="copy" data-copy="${esc(cfg.vault)}" title="${esc(cfg.vault)}">${esc(short(cfg.vault))} · copy</button>`;
    if (cfg.chainId === 4663) $("#f-repo").innerHTML = `<a href="https://repo.sourcify.dev/4663/${esc(cfg.vault)}" rel="noopener" target="_blank">Verified source (Sourcify)</a>`;
  }
  const s = await stats();
  const gas = await ethPrice();
  cost(gas);
  series(s?.firstEventTs); feed(!!s?.deployed); watch();
  const health = async () => { try { const hh = await api("/api/health"); setText($("#rb-block"), hh.head ? hh.head.toLocaleString("en-US") : "—"); $("#rb-dot").classList.toggle("off", !hh.ok); } catch { $("#rb-dot").classList.add("off"); } };
  health(); setInterval(health, 15000);
  setInterval(stats, 30000);
  tokenBar(); setInterval(tokenBar, 30000);
}
main();
