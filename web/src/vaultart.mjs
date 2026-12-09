// Hero art: a bank-vault door drawn like an old patent sheet (ink lines + halftone shading).
// Two keyholes: A = wallet (ink), B = secret (red). The loop tells the product in two beats:
//   1. only the wallet key turns  -> the door rattles, nothing moves
//   2. wallet + secret both turn  -> the wheel turns, the bolts pull back
// No spinning orbits. Under reduced motion it is drawn once, locked.
import { reduced } from "./shared.mjs";

const NS = "http://www.w3.org/2000/svg";
const INK = "#15120f", RED = "#a8102c", PAPER = "#efebe3";
const C = 320, R_DOOR = 214; // centre and door radius in a 640x640 sheet

function el(tag, attrs = {}, parent) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.append(n);
  return n;
}

// halftone shading for the door: dots grow toward the lower right, away from the light
function halftone(g) {
  const step = 8, lx = -0.62, ly = -0.78;
  let d = "";
  for (let y = C - R_DOOR; y <= C + R_DOOR; y += step) {
    for (let x = C - R_DOOR; x <= C + R_DOOR; x += step) {
      const ox = (Math.round((y - C) / step) % 2) * step / 2; // offset rows, like a print screen
      const px = x + ox, dx = px - C, dy = y - C, r = Math.hypot(dx, dy);
      if (r > R_DOOR - 6) continue;
      if (r < 128 && r > 96) continue; // keep the dial ring clean
      const n = r / R_DOOR;
      // light falls from the upper left; the rim and the lower right go darker
      const shade = Math.max(0, -(dx / R_DOOR) * lx - (dy / R_DOOR) * ly) * 0.75 + Math.max(0, n - 0.72) * 1.6;
      const s = Math.min(1, shade);
      if (s < 0.16) continue;
      const rad = (step / 2) * Math.sqrt(s) * 0.92;
      d += `M${(px - rad).toFixed(1)} ${y}a${rad.toFixed(1)} ${rad.toFixed(1)} 0 1 0 ${(rad * 2).toFixed(1)} 0a${rad.toFixed(1)} ${rad.toFixed(1)} 0 1 0 ${(-rad * 2).toFixed(1)} 0`;
    }
  }
  el("path", { d, fill: INK, opacity: ".55" }, g);
}

function keyhole(g, x, y, color, letter) {
  const k = el("g", { class: `kh kh-${letter.toLowerCase()}` }, g);
  el("circle", { cx: x, cy: y + 4, r: 30, fill: PAPER, stroke: INK, "stroke-width": 2 }, k);
  el("circle", { cx: x, cy: y + 4, r: 24, fill: "none", stroke: INK, "stroke-width": 1, "stroke-dasharray": "2 3" }, k);
  el("circle", { class: "kh-glow", cx: x, cy: y + 4, r: 30, fill: "none", stroke: color, "stroke-width": 3 }, k);
  el("circle", { cx: x, cy: y - 3, r: 8.5, fill: color }, k);
  el("path", { d: `M${x - 4.5} ${y + 2}h9l3.5 17h-16z`, fill: color }, k);
  return k;
}

// a leader line from a point on the drawing down to a note under the sheet
function label(g, x, y, tx, text, anchor, cls = "") {
  const l = el("g", { class: `note ${cls}` }, g);
  el("path", { d: `M${x} ${y}L${x} 592L${tx} 592`, stroke: INK, "stroke-width": 1, fill: "none" }, l);
  el("circle", { cx: x, cy: y, r: 2.6, fill: INK }, l);
  const t = el("text", { x: tx, y: 614, "text-anchor": anchor }, l);
  t.textContent = text;
  return l;
}

export function vaultArt(host) {
  if (!host) return;
  const svg = el("svg", { viewBox: "0 0 640 640", class: "vault-svg", "aria-hidden": "true", focusable: "false" });
  const defs = el("defs", {}, svg);
  const f = el("filter", { id: "tl-ink", x: "-5%", y: "-5%", width: "110%", height: "110%" }, defs);
  el("feTurbulence", { type: "fractalNoise", baseFrequency: "0.85", numOctaves: "2", seed: "7", result: "n" }, f);
  el("feDisplacementMap", { in: "SourceGraphic", in2: "n", scale: "2.2", xChannelSelector: "R", yChannelSelector: "G" }, f);
  // red plate, out of register: a halftone disc and the frame ring, offset down-left
  const plate = el("g", { class: "plate" }, svg);
  const pat = el("pattern", { id: "tl-dots", width: "9", height: "9", patternUnits: "userSpaceOnUse", patternTransform: "rotate(18)" }, defs);
  el("circle", { cx: "4.5", cy: "4.5", r: "2.6", fill: RED }, pat);
  el("circle", { cx: C - 70, cy: C + 40, r: 250, fill: "url(#tl-dots)", opacity: ".55" }, plate);
  el("circle", { cx: C - 5, cy: C + 4, r: 246, fill: "none", stroke: RED, "stroke-width": 3, opacity: ".6" }, plate);
  const ink = el("g", { filter: "url(#tl-ink)" }, svg);

  // patent sheet: frame, corner rivets, fig. number
  const sheet = el("g", { class: "sheet" }, ink);
  el("rect", { x: 70, y: 70, width: 500, height: 500, fill: "none", stroke: INK, "stroke-width": 2 }, sheet);
  el("rect", { x: 82, y: 82, width: 476, height: 476, fill: "none", stroke: INK, "stroke-width": 1 }, sheet);
  for (const [x, y] of [[96, 96], [544, 96], [96, 544], [544, 544]]) {
    el("circle", { cx: x, cy: y, r: 6, fill: PAPER, stroke: INK, "stroke-width": 1.5 }, sheet);
    el("path", { d: `M${x - 3.5} ${y}h7`, stroke: INK, "stroke-width": 1.2 }, sheet);
  }
  // hinge on the left
  for (const y of [210, 410]) {
    el("rect", { x: 86, y: y - 22, width: 24, height: 44, fill: PAPER, stroke: INK, "stroke-width": 1.5 }, sheet);
    el("path", { d: `M86 ${y - 8}h24M86 ${y + 8}h24`, stroke: INK, "stroke-width": 1 }, sheet);
  }

  // frame ring around the door, hatched
  const ring = el("g", { class: "ring" }, ink);
  el("circle", { cx: C, cy: C, r: 246, fill: "none", stroke: INK, "stroke-width": 2 }, ring);
  el("circle", { cx: C, cy: C, r: 232, fill: "none", stroke: INK, "stroke-width": 1 }, ring);
  let hatch = "";
  for (let a = 0; a < 360; a += 3) {
    const t = (a * Math.PI) / 180;
    hatch += `M${(C + Math.cos(t) * 233).toFixed(1)} ${(C + Math.sin(t) * 233).toFixed(1)}L${(C + Math.cos(t + 0.03) * 245).toFixed(1)} ${(C + Math.sin(t + 0.03) * 245).toFixed(1)}`;
  }
  el("path", { d: hatch, stroke: INK, "stroke-width": .8, opacity: ".7" }, ring);

  // the door (everything below rattles together)
  const door = el("g", { class: "door" }, ink);

  // locking bolts, 8 around the edge; they slide into the frame when locked
  const bolts = el("g", { class: "bolts" }, door);
  for (let i = 0; i < 8; i++) {
    const a = i * 45 + 22.5;
    const b = el("g", { transform: `rotate(${a} ${C} ${C})` }, bolts);
    const inner = el("g", { class: "bolt" }, b);
    el("rect", { x: C + 190, y: C - 11, width: 62, height: 22, rx: 4, fill: PAPER, stroke: INK, "stroke-width": 1.6 }, inner);
    el("path", { d: `M${C + 200} ${C - 4}h44M${C + 200} ${C + 4}h44`, stroke: INK, "stroke-width": .8 }, inner);
  }

  el("circle", { cx: C, cy: C, r: R_DOOR, fill: PAPER, stroke: INK, "stroke-width": 2.4 }, door);
  halftone(door);
  el("circle", { cx: C, cy: C, r: R_DOOR - 14, fill: "none", stroke: INK, "stroke-width": 1 }, door);
  // rivets on the door face
  for (let i = 0; i < 24; i++) {
    const t = (i * 15 * Math.PI) / 180;
    el("circle", { cx: (C + Math.cos(t) * (R_DOOR - 26)).toFixed(1), cy: (C + Math.sin(t) * (R_DOOR - 26)).toFixed(1), r: 3.2, fill: PAPER, stroke: INK, "stroke-width": 1.2 }, door);
  }

  // dial ring with numbers
  const dial = el("g", { class: "dial" }, door);
  el("circle", { cx: C, cy: C, r: 126, fill: PAPER, stroke: INK, "stroke-width": 2 }, dial);
  el("circle", { cx: C, cy: C, r: 98, fill: "none", stroke: INK, "stroke-width": 1 }, dial);
  let ticks = "";
  for (let i = 0; i < 100; i++) {
    const t = ((i * 3.6 - 90) * Math.PI) / 180, long = i % 10 === 0, mid = i % 5 === 0;
    const r1 = long ? 108 : mid ? 114 : 118;
    ticks += `M${(C + Math.cos(t) * r1).toFixed(1)} ${(C + Math.sin(t) * r1).toFixed(1)}L${(C + Math.cos(t) * 124).toFixed(1)} ${(C + Math.sin(t) * 124).toFixed(1)}`;
  }
  el("path", { d: ticks, stroke: INK, "stroke-width": 1 }, dial);
  for (let i = 0; i < 10; i++) {
    const t = ((i * 36 - 90) * Math.PI) / 180;
    const n = el("text", { x: (C + Math.cos(t) * 104).toFixed(1), y: (C + Math.sin(t) * 104 + 3.5).toFixed(1), "text-anchor": "middle", class: "dial-n" }, dial);
    n.textContent = String(i * 10);
  }
  el("path", { d: `M${C} ${C - 140}l-7 -12h14z`, fill: RED }, door); // index mark

  // the wheel: three spokes with knobs, turns when both keys are in
  const wheel = el("g", { class: "wheel" }, door);
  for (let i = 0; i < 3; i++) {
    const t = ((i * 120 - 90) * Math.PI) / 180;
    const x2 = C + Math.cos(t) * 84, y2 = C + Math.sin(t) * 84;
    el("path", { d: `M${C} ${C}L${x2.toFixed(1)} ${y2.toFixed(1)}`, stroke: INK, "stroke-width": 9, "stroke-linecap": "round" }, wheel);
    el("path", { d: `M${C} ${C}L${x2.toFixed(1)} ${y2.toFixed(1)}`, stroke: PAPER, "stroke-width": 3, "stroke-linecap": "round" }, wheel);
    el("circle", { cx: x2.toFixed(1), cy: y2.toFixed(1), r: 11, fill: INK }, wheel);
    el("circle", { cx: (x2 - 3).toFixed(1), cy: (y2 - 3).toFixed(1), r: 3, fill: PAPER }, wheel);
  }
  el("circle", { cx: C, cy: C, r: 34, fill: PAPER, stroke: INK, "stroke-width": 2 }, wheel);
  el("circle", { cx: C, cy: C, r: 22, fill: "none", stroke: INK, "stroke-width": 1, "stroke-dasharray": "2 3" }, wheel);
  el("circle", { cx: C, cy: C, r: 7, fill: RED }, wheel);

  // two keyholes below the dial: A wallet, B secret
  keyhole(door, C - 64, C + 168, INK, "A");
  keyhole(door, C + 64, C + 168, RED, "B");

  // patent notes with leader lines
  const notes = el("g", { class: "notes" }, svg);
  label(notes, C - 64, C + 200, 70, "A. wallet key", "start", "n-a");
  label(notes, C + 64, C + 200, 570, "B. secret, on your device", "end", "n-b");
  const fig = el("text", { x: 70, y: 52, class: "fig" }, notes); fig.textContent = "Fig. 1 — Twinlatch vault, front";

  host.append(svg);
  const cap = document.createElement("p");
  cap.className = "vault-cap"; cap.setAttribute("aria-hidden", "true");
  cap.innerHTML = '<span class="dot"></span><span class="t">Locked. Two keys open it.</span>';
  host.append(cap);
  const capT = cap.querySelector(".t");

  if (reduced()) return;

  // the two-beat loop
  const beats = [
    [0, "", "Locked. Two keys open it."],
    [900, "a", "Wallet key turns…"],
    [1900, "a deny", "One key: nothing moves."],
    [3600, "", "Locked. Two keys open it."],
    [4600, "a", "Wallet key turns…"],
    [5400, "a b", "…and the secret."],
    [6300, "a b open", "Both keys: the door opens."],
    [9000, "", "Locked again. New secret next time."],
  ];
  const LOOP = 10400;
  let timers = [], running = false;
  const set = (cls, text) => {
    svg.classList.remove("a", "b", "deny", "open");
    cls.split(" ").filter(Boolean).forEach((c) => svg.classList.add(c));
    capT.textContent = text;
    cap.classList.toggle("on", /open/.test(cls));
  };
  const play = () => {
    timers.forEach(clearTimeout); timers = [];
    beats.forEach(([t, cls, text]) => timers.push(setTimeout(() => set(cls, text), t)));
    timers.push(setTimeout(play, LOOP));
  };
  new IntersectionObserver(([e]) => {
    if (e.isIntersecting && !running) { running = true; play(); }
    else if (!e.isIntersecting && running) { running = false; timers.forEach(clearTimeout); timers = []; set("", "Locked. Two keys open it."); }
  }).observe(host);
}
