// Small helpers shared by the landing page and the app.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
export const short = (a, n = 6) => (a ? `${a.slice(0, n)}…${a.slice(-4)}` : "—");
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export async function api(path, opts) {
  const r = await fetch(path, { headers: { accept: "application/json" }, ...opts });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status, body: j });
  return j;
}

export function usd(x, { compact = false } = {}) {
  if (x == null || !Number.isFinite(x)) return "—";
  if (compact && Math.abs(x) >= 10000) return "$" + new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(x);
  if (Math.abs(x) > 0 && Math.abs(x) < 0.01) return "<$0.01";
  return "$" + x.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: Math.abs(x) < 1000 ? 2 : 0 });
}
export function amt(x, sym) {
  if (x == null) return "—";
  const d = x === 0 ? 0 : Math.abs(x) >= 1000 ? 2 : Math.abs(x) >= 1 ? 4 : 6;
  return `${x.toLocaleString("en-US", { maximumFractionDigits: d })}${sym ? " " + sym : ""}`;
}
export function ago(ts) {
  if (!ts) return "—";
  const s = Math.max(0, Math.floor(Date.now() / 1000 - ts));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
export function dur(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m ${String(s).padStart(2, "0")}s`;
}
// UTC only: the audience is international
export const utc = (ts) => (ts ? new Date(ts * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "—");

export function toast(msg, ms = 3200) {
  const box = $("#toasts");
  if (!box) return;
  const t = document.createElement("div");
  t.className = "toast";
  t.setAttribute("role", "status");
  t.textContent = msg;
  box.append(t);
  setTimeout(() => t.remove(), ms);
}

export function copyButtons(root = document) {
  root.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-copy]");
    if (!b) return;
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      const old = b.textContent;
      b.classList.add("done"); b.textContent = "Copied ✓";
      setTimeout(() => { b.classList.remove("done"); b.textContent = old; }, 1400);
    } catch { toast("Copy failed: select and copy by hand"); }
  });
}

export function reveals() {
  const els = $$(".reveal");
  if (reduced() || !("IntersectionObserver" in window)) { els.forEach((e) => e.classList.add("in")); return; }
  const io = new IntersectionObserver((es) => es.forEach((x) => { if (x.isIntersecting) { x.target.classList.add("in"); io.unobserve(x.target); } }), { rootMargin: "0px 0px -8% 0px" });
  els.forEach((e) => io.observe(e));
  // A fast jump (End key, big fling) can skip an element without it ever intersecting: show anything already passed.
  let queued = false;
  const sweep = () => { queued = false; for (const e of els) if (!e.classList.contains("in") && e.getBoundingClientRect().top < innerHeight) { e.classList.add("in"); io.unobserve(e); } };
  addEventListener("scroll", () => { if (!queued) { queued = true; requestAnimationFrame(sweep); } }, { passive: true });
}

// numbers roll from their last value to the new one instead of jumping
export function countTo(el, value, fmt) {
  if (!el) return;
  if (value == null || !Number.isFinite(value)) { setText(el, "—"); el.dataset.v = ""; return; }
  const from = Number(el.dataset.v || 0);
  el.dataset.v = String(value);
  if (reduced() || from === value) { el.textContent = fmt(value); return; }
  const t0 = performance.now(), D = 900;
  const step = (now) => { const t = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - t, 3); el.textContent = fmt(from + (value - from) * e); if (t < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

export function setText(el, text) {
  if (!el || el.textContent === text) return;
  el.textContent = text;
  if (!reduced()) { el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); }
}

export function canvasCtx(c) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const g = c.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w, h };
}
export const INK = "#15120f", RED = "#a8102c", PAPER = "#efebe3", INK3 = "#6b655c";
