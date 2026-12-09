// Cursor-reactive print texture.
// 1. Hero: a wireframe terrain mesh in ink. The pointer lifts a ridge that turns red at its crest. With no pointer (phones, idle) a slow "latch light" drifts by itself.
// 2. Sections: a grid layer revealed under the pointer, like ink showing through paper.
// 3. Cards: tilt toward the pointer with a paper sheen.
// 4. A lagging ring cursor that closes on anything clickable.
// Everything is off under reduced motion; the sections, cards and ring need a fine pointer.
import { $, $$, reduced } from "./shared.mjs";

const fine = () => matchMedia("(pointer: fine)").matches;

function halftone(hero) {
  // wireframe terrain: a warped ink mesh that breathes slowly; the pointer lifts a red ridge through it
  const c = document.createElement("canvas");
  c.className = "ink-field";
  c.setAttribute("aria-hidden", "true");
  hero.prepend(c);
  const g = c.getContext("2d");
  const STEP = 20, R = 240, LIFT = 120;
  let w = 0, h = 0, dpr = 1, cols = 0, rows = 0, X = null, Y = null, Z = null, visible = true, raf = 0;
  const p = { x: -9999, y: -9999, tx: -9999, ty: -9999, live: false, last: 0 };

  function layout() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    w = hero.clientWidth; h = hero.clientHeight;
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    c.style.width = w + "px"; c.style.height = h + "px";
    cols = Math.ceil(w / STEP) + 4; rows = Math.ceil(h / STEP) + 6;
    X = new Float32Array(cols * rows); Y = new Float32Array(cols * rows); Z = new Float32Array(cols * rows);
  }
  // smooth folded terrain from a few crossed waves
  const terrain = (x, y, t) =>
    Math.sin(x * 0.009 + t * 0.21) * Math.cos(y * 0.011 - t * 0.17) * 0.9 +
    Math.sin((x - y) * 0.005 + t * 0.12) * 0.8 +
    Math.abs(Math.sin(x * 0.017 + y * 0.008 - t * 0.15)) * 0.7 +
    Math.cos(x * 0.031 - y * 0.027 + t * 0.29) * 0.22;

  function frame(now) {
    raf = 0;
    if (!visible) return;
    const t = now / 1000;
    if (!p.live || now - p.last > 2600) {
      p.tx = w * (0.62 + 0.28 * Math.sin(t * 0.31));
      p.ty = h * (0.5 + 0.32 * Math.sin(t * 0.62));
    }
    p.x += (p.tx - p.x) * 0.12; p.y += (p.ty - p.y) * 0.12;

    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const k = j * cols + i, x0 = (i - 2) * STEP, y0 = (j - 3) * STEP;
      const z = terrain(x0, y0, t);
      // pseudo-3D: height lifts the vertex, so slopes squeeze rows together into folds
      const bx = x0 + Math.sin(y0 * 0.017 + t * 0.35) * 6 + z * 9, by = y0 - z * LIFT * 0.5;
      const dx = bx - p.x, dy = by - p.y, d = Math.hypot(dx, dy);
      let e = 0;
      if (d < R) { const q = 1 - d / R; e = q * q * (3 - 2 * q); }
      Z[k] = e;
      // the pointer pinches the mesh toward itself: a tight red knot right under the cursor
      X[k] = bx - dx * e * 0.42;
      Y[k] = by - dy * e * 0.42;
    }

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, c.width, c.height);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.lineWidth = 0.8;
    g.strokeStyle = "rgba(21,18,15,.2)";
    g.beginPath();
    for (let j = 0; j < rows; j++) { const o = j * cols; g.moveTo(X[o], Y[o]); for (let i = 1; i < cols; i++) g.lineTo(X[o + i], Y[o + i]); }
    for (let i = 0; i < cols; i++) { g.moveTo(X[i], Y[i]); for (let j = 1; j < rows; j++) g.lineTo(X[j * cols + i], Y[j * cols + i]); }
    g.stroke();
    // the ridge under the pointer: segments redrawn in ink, then red at the crest
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const k = j * cols + i, e = Z[k];
      if (e < 0.06) continue;
      g.lineWidth = 0.8 + e * 1.1;
      g.strokeStyle = e > 0.5 ? `rgba(168,16,44,${0.25 + e * 0.6})` : `rgba(21,18,15,${0.12 + e * 0.5})`;
      g.beginPath();
      if (i + 1 < cols) { g.moveTo(X[k], Y[k]); g.lineTo(X[k + 1], Y[k + 1]); }
      if (j + 1 < rows) { g.moveTo(X[k], Y[k]); g.lineTo(X[k + cols], Y[k + cols]); }
      g.stroke();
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
