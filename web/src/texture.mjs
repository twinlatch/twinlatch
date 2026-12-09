// Cursor-reactive print texture.
// 1. (hero terrain removed 2026-12-09: the hero now carries the vault door art)
// 2. Sections: a grid layer revealed under the pointer, like ink showing through paper.
// 3. Cards: tilt toward the pointer with a paper sheen.
// 4. A lagging ring cursor that closes on anything clickable.
// Everything is off under reduced motion; the sections, cards and ring need a fine pointer.
import { $, $$, reduced } from "./shared.mjs";

const fine = () => matchMedia("(pointer: fine)").matches;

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
  if (!fine()) return;
  document.documentElement.classList.add("tex");
  sectionInk(); tilt(); ring();
}
