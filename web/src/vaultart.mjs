// Hero art, "security print" edition: an oxblood note panel with a gold guilloche rosette and a
// microtext frame, and a vault door engraved in cream lines on top of it.
// Two keyholes: A = wallet (ink), B = secret (red). The loop tells the product in two beats:
//   1. only the wallet key turns  -> the door rattles, nothing moves
//   2. wallet + secret both turn  -> the wheel turns, the bolts pull back
// Nothing spins on its own. Under reduced motion it is drawn once, locked.
import { reduced } from "./shared.mjs";

const NS = "http://www.w3.org/2000/svg";
const INK = "#15120f", RED = "#a8102c", CREAM = "#efe6d6", GOLD = "#c9a45c", OX = "#4a0814";
const C = 320, R_DOOR = 214; // centre and door radius in a 640x640 drawing

function el(tag, attrs = {}, parent) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.append(n);
  return n;
}
const f1 = (v) => v.toFixed(1);

// guilloche: interleaved hypotrochoid bands, like the rosette on a banknote
function rosette(cx, cy, R, r, d, turns, steps) {
  let p = "";
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2 * turns;
    const x = cx + (R - r) * Math.cos(t) + d * Math.cos(((R - r) / r) * t);
    const y = cy + (R - r) * Math.sin(t) - d * Math.sin(((R - r) / r) * t);
    p += (i ? "L" : "M") + f1(x) + " " + f1(y);
  }
  return p;
}

// the note panel behind the door: guilloche rosette, a wave band and a microtext frame
export function guilloche(host, serial = "") {
  if (!host) return;
  const svg = el("svg", { viewBox: "0 0 800 1000", preserveAspectRatio: "xMidYMid slice", class: "guil", "aria-hidden": "true", focusable: "false" });
  const g = el("g", { fill: "none", stroke: GOLD, "stroke-linejoin": "round" }, svg);
  for (const [R, r, d, turns, w, o] of [[470, 53, 160, 20, 0.55, 0.4], [430, 47, 150, 20, 0.45, 0.3], [380, 41, 140, 20, 0.4, 0.24], [300, 37, 120, 18, 0.35, 0.2]])
    el("path", { d: rosette(400, 470, R, r, d, turns, 2600), "stroke-width": w, opacity: o, pathLength: 1, class: "gl" }, g);
  let wave = "";
  for (let k = 0; k < 14; k++) {
    let p = "";
    for (let x = 0; x <= 800; x += 8) { const y = 930 + Math.sin(x / 38 + k * 0.45) * 22 + Math.sin(x / 91 - k * 0.3) * 10 + k * 2.2; p += (x ? "L" : "M") + x + " " + f1(y); }
    wave += p;
  }
  el("path", { d: wave, "stroke-width": 0.5, opacity: 0.3 }, g);
  host.prepend(svg);
  // microtext frame and serial: real text, set in HTML so it stays crisp at any panel size
  const frame = document.createElement("div");
  frame.className = "note-frame"; frame.setAttribute("aria-hidden", "true");
  const line = "TWINLATCH · TWO KEYS · ONE DOOR · ".repeat(24);
  for (const side of ["t", "r", "b", "l"]) { const s = document.createElement("span"); s.className = "mt mt-" + side; s.textContent = line; frame.append(s); }
  if (serial) { const n = document.createElement("span"); n.className = "serial"; n.textContent = serial; frame.append(n); }
  host.append(frame);
}

function keyhole(g, x, y, color, letter) {
  const k = el("g", { class: `kh kh-${letter.toLowerCase()}` }, g);
  el("circle", { cx: x, cy: y + 4, r: 31, fill: CREAM, stroke: INK, "stroke-width": 2 }, k);
  el("circle", { cx: x, cy: y + 4, r: 25, fill: "none", stroke: INK, "stroke-width": 0.8, "stroke-dasharray": "1.5 2.5" }, k);
  el("circle", { class: "kh-glow", cx: x, cy: y + 4, r: 37, fill: "none", stroke: letter === "A" ? CREAM : GOLD, "stroke-width": 3 }, k);
  el("circle", { cx: x, cy: y - 3, r: 8.5, fill: color }, k);
  el("path", { d: `M${x - 4.5} ${y + 2}h9l3.5 17h-16z`, fill: color }, k);
  return k;
}

export function vaultArt(host) {
  if (!host) return;
  const svg = el("svg", { viewBox: "0 0 640 640", class: "vault-svg", "aria-hidden": "true", focusable: "false" });
  const defs = el("defs", {}, svg);
  const f = el("filter", { id: "tl-ink", x: "-5%", y: "-5%", width: "110%", height: "110%" }, defs);
  el("feTurbulence", { type: "fractalNoise", baseFrequency: "0.9", numOctaves: "2", seed: "7", result: "n" }, f);
  el("feDisplacementMap", { in: "SourceGraphic", in2: "n", scale: "1.4", xChannelSelector: "R", yChannelSelector: "G" }, f);
  const sh = el("radialGradient", { id: "tl-shadow" }, defs);
  el("stop", { offset: "0.8", "stop-color": "#000", "stop-opacity": ".5" }, sh);
  el("stop", { offset: "1", "stop-color": "#000", "stop-opacity": "0" }, sh);
  el("circle", { cx: C + 12, cy: C + 20, r: 284, fill: "url(#tl-shadow)" }, svg);

  const ink = el("g", { filter: "url(#tl-ink)" }, svg);

  // frame ring around the door, engraved hatching
  const ring = el("g", { class: "ring" }, ink);
  el("circle", { cx: C, cy: C, r: 250, fill: OX, stroke: CREAM, "stroke-width": 2.2 }, ring);
  el("circle", { cx: C, cy: C, r: 234, fill: "none", stroke: CREAM, "stroke-width": 1 }, ring);
  let hatch = "";
  for (let a = 0; a < 360; a += 2.4) {
    const t = (a * Math.PI) / 180;
    hatch += `M${f1(C + Math.cos(t) * 235)} ${f1(C + Math.sin(t) * 235)}L${f1(C + Math.cos(t + 0.025) * 249)} ${f1(C + Math.sin(t + 0.025) * 249)}`;
  }
  el("path", { d: hatch, stroke: CREAM, "stroke-width": 0.7, opacity: ".55" }, ring);

  const door = el("g", { class: "door" }, ink);

  const bolts = el("g", { class: "bolts" }, door);
  for (let i = 0; i < 8; i++) {
    const b = el("g", { transform: `rotate(${i * 45 + 22.5} ${C} ${C})` }, bolts);
    const inner = el("g", { class: "bolt" }, b);
    el("rect", { x: C + 190, y: C - 11, width: 64, height: 22, rx: 4, fill: CREAM, stroke: INK, "stroke-width": 1.4 }, inner);
    el("path", { d: `M${C + 200} ${C - 4}h46M${C + 200} ${C + 4}h46`, stroke: INK, "stroke-width": 0.7 }, inner);
  }

  // door face: engraved concentric lines, thicker where the light falls (upper left)
  el("circle", { cx: C, cy: C, r: R_DOOR, fill: OX, stroke: CREAM, "stroke-width": 2.4 }, door);
  const eng = el("g", { stroke: CREAM, fill: "none", "stroke-linecap": "round" }, door);
  for (let r = 132; r <= R_DOOR - 8; r += 4.2) {
    for (let a = 0; a < 360; a += 6) {
      const t0 = (a * Math.PI) / 180, t1 = ((a + 6) * Math.PI) / 180, tm = (t0 + t1) / 2;
      const light = Math.max(0, -Math.cos(tm) * 0.62 - Math.sin(tm) * 0.78);
      el("path", { d: `M${f1(C + Math.cos(t0) * r)} ${f1(C + Math.sin(t0) * r)}A${r} ${r} 0 0 1 ${f1(C + Math.cos(t1) * r)} ${f1(C + Math.sin(t1) * r)}`, "stroke-width": f1(0.25 + light * 1.55), opacity: f1(0.35 + light * 0.6) }, eng);
    }
  }
  el("circle", { cx: C, cy: C, r: R_DOOR - 6, fill: "none", stroke: CREAM, "stroke-width": 1 }, door);
  for (let i = 0; i < 24; i++) {
    const t = (i * 15 * Math.PI) / 180;
    el("circle", { cx: f1(C + Math.cos(t) * (R_DOOR - 20)), cy: f1(C + Math.sin(t) * (R_DOOR - 20)), r: 3.4, fill: GOLD, stroke: INK, "stroke-width": 0.9 }, door);
  }

  const dial = el("g", { class: "dial" }, door);
  el("circle", { cx: C, cy: C, r: 128, fill: GOLD, stroke: INK, "stroke-width": 1.6 }, dial);
  el("circle", { cx: C, cy: C, r: 122, fill: CREAM, stroke: INK, "stroke-width": 1.4 }, dial);
  el("circle", { cx: C, cy: C, r: 96, fill: "none", stroke: INK, "stroke-width": 0.8 }, dial);
  let ticks = "";
  for (let i = 0; i < 100; i++) {
    const t = ((i * 3.6 - 90) * Math.PI) / 180, r1 = i % 10 === 0 ? 104 : i % 5 === 0 ? 110 : 114;
    ticks += `M${f1(C + Math.cos(t) * r1)} ${f1(C + Math.sin(t) * r1)}L${f1(C + Math.cos(t) * 120)} ${f1(C + Math.sin(t) * 120)}`;
  }
  el("path", { d: ticks, stroke: INK, "stroke-width": 0.9 }, dial);
  for (let i = 0; i < 10; i++) {
    const t = ((i * 36 - 90) * Math.PI) / 180;
    const n = el("text", { x: f1(C + Math.cos(t) * 101), y: f1(C + Math.sin(t) * 101 + 3.5), "text-anchor": "middle", class: "dial-n" }, dial);
    n.textContent = String(i * 10);
  }
  el("path", { d: `M${C} ${C - 136}l-8 -13h16z`, fill: GOLD, stroke: INK, "stroke-width": 1 }, door);

  const wheel = el("g", { class: "wheel" }, door);
  for (let i = 0; i < 3; i++) {
    const t = ((i * 120 - 90) * Math.PI) / 180, x2 = C + Math.cos(t) * 82, y2 = C + Math.sin(t) * 82;
    el("path", { d: `M${C} ${C}L${f1(x2)} ${f1(y2)}`, stroke: INK, "stroke-width": 9, "stroke-linecap": "round" }, wheel);
    el("path", { d: `M${C} ${C}L${f1(x2)} ${f1(y2)}`, stroke: GOLD, "stroke-width": 2.4, "stroke-linecap": "round" }, wheel);
    el("circle", { cx: f1(x2), cy: f1(y2), r: 11, fill: INK }, wheel);
    el("circle", { cx: f1(x2 - 3), cy: f1(y2 - 3), r: 3, fill: GOLD }, wheel);
  }
  el("circle", { cx: C, cy: C, r: 34, fill: CREAM, stroke: INK, "stroke-width": 2 }, wheel);
  el("circle", { cx: C, cy: C, r: 22, fill: "none", stroke: INK, "stroke-width": 0.8, "stroke-dasharray": "1.5 2.5" }, wheel);
  el("circle", { cx: C, cy: C, r: 7, fill: RED }, wheel);

  keyhole(door, C - 64, C + 166, INK, "A");
  keyhole(door, C + 64, C + 166, RED, "B");

  const notes = el("g", { class: "notes" }, svg);
  for (const [x, t, cls] of [[C - 64, "A · WALLET", "n-a"], [C + 64, "B · SECRET", "n-b"]]) {
    const n = el("text", { x, y: 612, "text-anchor": "middle", class: `note ${cls}` }, notes); n.textContent = t;
  }

  host.append(svg);
  const cap = document.createElement("p");
  cap.className = "vault-cap"; cap.setAttribute("aria-hidden", "true");
  const dot = document.createElement("span"); dot.className = "dot";
  const capT = document.createElement("span"); capT.className = "t"; capT.textContent = "Locked. Two keys open it.";
  cap.append(dot, capT);
  host.append(cap);

  if (reduced()) return;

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
