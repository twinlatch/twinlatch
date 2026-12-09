// Moving type: headings arrive letter by letter, letters lean away from the pointer,
// the hero word "latches" now and then, and the kicker types itself in.
import { $, $$, reduced } from "./shared.mjs";

// Wrap every letter of el's text nodes in <span class="ch">, words in <span class="w"> (no breaks inside a word).
function split(el) {
  if (!el.hasAttribute("aria-label")) el.setAttribute("aria-label", el.textContent.replace(/\s+/g, " ").trim());
  let i = 0;
  const walk = (node) => {
    for (const n of [...node.childNodes]) {
      if (n.nodeType === 3) {
        const frag = document.createDocumentFragment();
        for (const part of n.textContent.split(/(\s+)/)) {
          if (!part) continue;
          if (/^\s+$/.test(part)) { frag.append(" "); continue; }
          const w = document.createElement("span"); w.className = "w"; w.setAttribute("aria-hidden", "true");
          for (const c of part) { const s = document.createElement("span"); s.className = "ch"; s.textContent = c; s.style.setProperty("--i", i++); w.append(s); }
          frag.append(w);
        }
        n.replaceWith(frag);
      } else if (n.nodeType === 1 && n.tagName !== "BR") walk(n);
    }
  };
  walk(el);
  el.classList.add("tx");
  return $$(".ch", el);
}

// Letters near the pointer rise and tilt away from it; they ease back when it leaves.
function magnet(el, chars, radius, lift) {
  const st = chars.map(() => ({ y: 0, r: 0, hot: false }));
  let px = -1e4, py = -1e4, raf = 0, live = false;
  const frame = () => {
    raf = 0; let moving = false;
    chars.forEach((c, k) => {
      const s = st[k];
      const b = c.getBoundingClientRect();
      const dx = px - (b.left + b.width / 2), dy = py - (b.top + b.height / 2);
      const d = Math.hypot(dx, dy);
      const e = d < radius ? (1 - d / radius) ** 2 : 0;
      const ty = -lift * e, tr = Math.max(-1, Math.min(1, -dx / radius)) * 14 * e;
      s.y += (ty - s.y) * 0.18; s.r += (tr - s.r) * 0.18;
      if (Math.abs(ty - s.y) > 0.05 || Math.abs(tr - s.r) > 0.05) moving = true;
      c.style.transform = Math.abs(s.y) < 0.05 && Math.abs(s.r) < 0.05 ? "" : `translateY(${s.y.toFixed(2)}px) rotate(${s.r.toFixed(2)}deg)`;
      const hot = e > 0.45;
      if (hot !== s.hot) { s.hot = hot; c.classList.toggle("hot", hot); }
    });
    if (moving) raf = requestAnimationFrame(frame);
  };
  const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };
  new IntersectionObserver(([e]) => { live = e.isIntersecting; }).observe(el);
  addEventListener("pointermove", (e) => { if (!live || e.pointerType === "touch") return; px = e.clientX; py = e.clientY; kick(); }, { passive: true });
  document.documentElement.addEventListener("pointerleave", () => { px = py = -1e4; kick(); });
  addEventListener("scroll", () => { if (live && px > -1e4) kick(); }, { passive: true });
}

// The kicker types itself in, with a blinking caret that stays.
function typeIn(el, delay) {
  const text = el.textContent; el.setAttribute("aria-label", text);
  const out = document.createElement("span"); out.setAttribute("aria-hidden", "true");
  const caret = document.createElement("span"); caret.className = "caret"; caret.setAttribute("aria-hidden", "true");
  el.textContent = ""; el.append(out, caret);
  let i = 0;
  const step = () => { out.textContent = text.slice(0, ++i); if (i < text.length) setTimeout(step, 22 + Math.random() * 38); };
  setTimeout(step, delay);
}

export function typeFx() {
  if (reduced()) return;
  const h1 = $("#h1"), kicker = $(".hero .side"), lede = $(".hero .lede");
  if (h1) {
    const chars = split(h1);
    setTimeout(() => {
      h1.classList.add("done");
      if (lede) lede.classList.add("mark");
      // every few seconds the letters snap like a latch closing
      setInterval(() => {
        if (document.hidden || h1.getBoundingClientRect().bottom < 0) return;
        h1.classList.toggle("snap", false); void h1.offsetWidth; h1.classList.toggle("snap", true);
      }, 7000);
    }, 250 + chars.length * 55 + 700);
    magnet(h1, chars, 260, 22);
  }
  if (kicker) typeIn(kicker, 150);
  for (const h of $$(".s-head h2")) magnet(h, split(h), 150, 12);
}
