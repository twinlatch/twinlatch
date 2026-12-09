// Cursor-reactive print texture.
// 1. Hero: a halftone ink field. Dots near the pointer swell, turn red and are pushed aside,
//    and a fading trail follows the pointer. With no pointer (phones, idle) a slow "latch light" drifts by itself.
// 2. Sections: a halftone layer revealed under the pointer, like ink showing through paper.
// 3. Cards: tilt toward the pointer with a paper sheen.
// 4. A lagging ring cursor that closes on anything clickable.
// Everything is off under reduced motion; the sections, cards and ring need a fine pointer.
import { $, $$, reduced } from "./shared.mjs";

const fine = () => matchMedia("(pointer: fine)").matches;

function halftone(hero) {
  const c = document.createElement("canvas");
  c.className = "ink-field";
  c.setAttribute("aria-hidden", "true");
  hero.prepend(c);
  const g = c.getContext("2d");
  const base = document.createElement("canvas");
  const bg = base.getContext("2d");
  const STEP = 13, R = 210;
  let w = 0, h = 0, dpr = 1, dots = [], visible = true, raf = 0;
  const p = { x: -9999, y: -9999, tx: -9999, ty: -9999, live: false, last: 0 };
  const trail = [];

  function layout() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    w = hero.clientWidth; h = hero.clientHeight;
    for (const cv of [c, base]) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    c.style.width = w + "px"; c.style.height = h + "px";
    dots = [];
    for (let y = STEP / 2; y < h; y += STEP) for (let x = (Math.round(y / STEP) % 2 ? STEP / 2 : 0) + STEP / 2; x < w; x += STEP) dots.push(x, y);
    bg.setTransform(dpr, 0, 0, dpr, 0, 0);
    bg.clearRect(0, 0, w, h);
    bg.fillStyle = "rgba(21,18,15,.17)";
    for (let i = 0; i < dots.length; i += 2) bg.fillRect(dots[i] - 0.7, dots[i + 1] - 0.7, 1.4, 1.4);
  }

  function frame(now) {
    raf = 0;
    if (!visible) return;
    // no recent pointer: drift on a slow figure-eight so the field is never still
    if (!p.live || now - p.last > 2600) {
      const t = now / 1000;
      p.tx = w * (0.62 + 0.28 * Math.sin(t * 0.31));
      p.ty = h * (0.5 + 0.32 * Math.sin(t * 0.62));
    }
    p.x += (p.tx - p.x) * 0.14; p.y += (p.ty - p.y) * 0.14;
    trail.push({ x: p.x, y: p.y, a: 1 });
    if (trail.length > 14) trail.shift();
    for (const t of trail) t.a *= 0.86;

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, c.width, c.height);
    g.drawImage(base, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    // erase the flat dots where the lens sits, then redraw them displaced and swollen
    g.globalCompositeOperation = "destination-out";
    const er = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, R);
    er.addColorStop(0, "rgba(0,0,0,1)"); er.addColorStop(.8, "rgba(0,0,0,.9)"); er.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = er; g.beginPath(); g.arc(p.x, p.y, R, 0, Math.PI * 2); g.fill();
    g.globalCompositeOperation = "source-over";

    const x0 = p.x - R - STEP, x1 = p.x + R + STEP, y0 = p.y - R - STEP, y1 = p.y + R + STEP;
    for (let i = 0; i < dots.length; i += 2) {
      const x = dots[i], y = dots[i + 1];
      if (x < x0 || x > x1 || y < y0 || y > y1) continue;
      const dx = x - p.x, dy = y - p.y, d = Math.hypot(dx, dy);
      if (d > R) continue;
      const k = 1 - d / R, e = k * k * (3 - 2 * k);
      const push = e * 22, nx = d ? dx / d : 0, ny = d ? dy / d : 0;
      const r = 0.8 + e * 4.6;
      g.fillStyle = e > .45 ? `rgba(168,16,44,${0.45 + e * 0.5})` : `rgba(21,18,15,${0.2 + e * 0.6})`;
      g.beginPath(); g.arc(x + nx * push, y + ny * push, r, 0, Math.PI * 2); g.fill();
    }
    // fading trail of red ink
    for (const t of trail) {
      if (t.a < .05) continue;
      g.fillStyle = `rgba(168,16,44,${t.a * 0.22})`;
      g.beginPath(); g.arc(t.x, t.y, 3 + (1 - t.a) * 26, 0, Math.PI * 2); g.fill();
    }
    raf = requestAnimationFrame(frame);
  }
  const go = () => { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame); };

  hero.addEventListener("pointermove", (e) => {
    const r = hero.getBoundingClientRect();
    p.tx = e.clientX - r.left; p.ty = e.clientY - r.top; p.live = true; p.last = performance.now();
    go();
  });
  hero.addEventListener("pointerleave", () => { p.live = false; });
  new IntersectionObserver(([en]) => { visible = en.isIntersecting; go(); }).observe(hero);
  document.addEventListener("visibilitychange", go);
  let rt = 0;
  new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(layout, 120); }).observe(hero);
  layout(); go();
}

// halftone revealed under the pointer in every section
function sectionInk() {
  let pending = null;
  document.addEventListener("pointermove", (e) => {
    pending = e;
    requestAnimationFrame(() => {
      if (!pending) return;
      const ev = pending; pending = null;
      const s = ev.target.closest?.("section.s, footer.end");
      $$("section.s.inked, footer.end.inked").forEach((o) => { if (o !== s) o.classList.remove("inked"); });
      if (!s) return;
      const r = s.getBoundingClientRect();
      s.style.setProperty("--cx", `${ev.clientX - r.left}px`);
      s.style.setProperty("--cy", `${ev.clientY - r.top}px`);
      s.classList.add("inked");
    });
  }, { passive: true });
  document.addEventListener("pointerleave", () => $$(".inked").forEach((o) => o.classList.remove("inked")));
}

// cards lean toward the pointer, with a sheen where it sits
function tilt() {
  const cards = $$(".sim-card, .step, .meter, .watch, .opt, .faq details, .cost-card, .cmp-card, .cmp table");
  cards.forEach((el) => {
    el.classList.add("tilt");
    el.addEventListener("pointermove", (e) => {
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      const amp = r.width > 520 ? 2 : 5;
      el.style.setProperty("--rx", `${(0.5 - y) * amp}deg`);
      el.style.setProperty("--ry", `${(x - 0.5) * amp}deg`);
      el.style.setProperty("--sx", `${x * 100}%`);
      el.style.setProperty("--sy", `${y * 100}%`);
      el.classList.add("tilting");
    });
    el.addEventListener("pointerleave", () => { el.classList.remove("tilting"); el.style.setProperty("--rx", "0deg"); el.style.setProperty("--ry", "0deg"); });
  });
}

// a ring that trails the pointer and closes into a red dot over anything clickable
function ring() {
  const o = document.createElement("div");
  o.className = "cursor-ring"; o.setAttribute("aria-hidden", "true");
  document.body.append(o);
  let x = -100, y = -100, tx = -100, ty = -100, raf = 0;
  const step = () => {
    x += (tx - x) * 0.22; y += (ty - y) * 0.22;
    o.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    raf = Math.abs(tx - x) + Math.abs(ty - y) > 0.3 ? requestAnimationFrame(step) : 0;
  };
  document.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    tx = e.clientX; ty = e.clientY; o.classList.add("on");
    o.classList.toggle("hot", !!e.target.closest?.("a, button, summary, input, select, textarea, label, [role=tab], [role=radio]"));
    if (!raf) raf = requestAnimationFrame(step);
  }, { passive: true });
  document.addEventListener("pointerdown", () => o.classList.add("press"));
  document.addEventListener("pointerup", () => o.classList.remove("press"));
  document.documentElement.addEventListener("mouseleave", () => o.classList.remove("on"));
}

export function texture() {
  if (reduced()) return;
  const hero = $(".hero");
  if (hero) halftone(hero);
  if (!fine()) return;
  document.documentElement.classList.add("tex");
  sectionInk(); tilt(); ring();
}
