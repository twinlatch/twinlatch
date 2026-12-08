// "What it guards" as a simulator: pick an incident (a table row) and watch an example $10,000 in a hot wallet
// and in a vault. The outcomes are the same ones the table states in words; the amount is an example, not data.
import { $, $$, reduced } from "./shared.mjs";

const START = 10_000;
// hot / vault: share of the example balance left, and the note under it
const CASES = [
  { hot: [0, "gone in one transaction"], us: [1, "safe: no secret, no withdrawal"] },
  { hot: [0, "drained through the allowance"], us: [1, "safe: the vault gives no allowances"] },
  { hot: [1, "not affected"], us: [1, "safe while your wallet is; rotate the secret"] },
  { hot: [0, "gone"], us: [0, "gone: two keys, not magic"] },
  { hot: [1, "not affected"], us: [1, "stuck: still there, but nobody can move it", "stuck"] },
  { hot: [1, "wallet still works"], us: [1, "still works: open contract, CLI, any RPC"] },
];
const fmt = (v) => "$" + Math.round(v).toLocaleString("en-US");

export function compare() {
  const rows = $$(".compare tbody tr");
  if (!rows.length || !$("#sim")) return;
  const cur = { hot: START, us: START };
  let at = 0, timer = 0, touched = false;

  function tween(key, to) {
    const el = $(`#sim-${key}`), from = cur[key];
    cur[key] = to;
    if (reduced()) { el.textContent = fmt(to); return; }
    const t0 = performance.now(), D = 700;
    const step = (now) => {
      const t = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - t, 3);
      el.textContent = fmt(from + (to - from) * e);
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function show(i) {
    at = i;
    const c = CASES[i];
    rows.forEach((r, j) => { r.classList.toggle("on", j === i); r.setAttribute("aria-pressed", String(j === i)); });
    $("#sim-what").textContent = rows[i].querySelector("th").textContent;
    for (const key of ["hot", "us"]) {
      const [share, note, state] = c[key];
      tween(key, START * share);
      const card = $(`#sim .sim-card.${key}`);
      card.dataset.state = state || (share ? "safe" : "lost");
      $(`#sim-${key}-bar`).style.transform = `scaleX(${share})`;
      $(`#sim-${key}-n`).textContent = note;
    }
  }

  rows.forEach((r, i) => {
    r.tabIndex = 0;
    r.setAttribute("role", "button");
    const pick = () => { touched = true; clearInterval(timer); show(i); };
    r.addEventListener("click", pick);
    r.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); }
      const d = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (d) { e.preventDefault(); const n = rows[(i + d + rows.length) % rows.length]; n.focus(); n.click(); }
    });
  });
  show(0);

  // cycles through the incidents while on screen, until the visitor picks one
  if (reduced()) return;
  new IntersectionObserver(([e]) => {
    clearInterval(timer);
    if (e.isIntersecting && !touched) timer = setInterval(() => show((at + 1) % rows.length), 3200);
  }, { threshold: 0.3 }).observe($("#compare"));
}
