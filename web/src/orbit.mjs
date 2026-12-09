// Hero: compass geometry. Two keys orbit; when both reach the centre the vault mark pulses.
import { canvasCtx, reduced, INK, RED } from "./shared.mjs";

export function orbit(canvas) {
  let t0 = performance.now(), raf = 0, visible = true;
  const ease = (x) => 0.5 - Math.cos(Math.PI * x) / 2;
  function draw(now) {
    const { g, w, h } = canvasCtx(canvas);
    g.clearRect(0, 0, w, h);
    const small = w < 760;
    const cx = small ? w * 0.72 : w * 0.62, cy = small ? h * 0.30 : h * 0.5;
    const R = Math.max(w, h) * (small ? 0.42 : 0.36);
    const t = reduced() ? 2.2 : (now - t0) / 1000;
    g.lineWidth = 1;
    // concentric rings
    for (let i = 1; i <= 7; i++) {
      g.strokeStyle = i === 5 ? "rgba(168,16,44,.55)" : "rgba(21,18,15,.18)";
      g.beginPath(); g.arc(cx, cy, (R * i) / 6, 0, Math.PI * 2); g.stroke();
    }
    // offset rings like a compass construction
    g.strokeStyle = "rgba(21,18,15,.12)";
    for (const [dx, dy, r] of [[-0.5, -0.35, 0.7], [0.35, -0.55, 0.55], [-0.2, 0.5, 0.9]]) { g.beginPath(); g.arc(cx + R * dx, cy + R * dy, R * r, 0, Math.PI * 2); g.stroke(); }
    // axes
    g.strokeStyle = "rgba(21,18,15,.25)";
    g.beginPath(); g.moveTo(0, cy); g.lineTo(w, cy); g.moveTo(cx, 0); g.lineTo(cx, h); g.stroke();
    // slow rotating diagonal with tick marks
    const a = t * 0.05;
    g.strokeStyle = "rgba(168,16,44,.5)";
    g.beginPath(); g.moveTo(cx - Math.cos(a) * R * 1.4, cy - Math.sin(a) * R * 1.4); g.lineTo(cx + Math.cos(a) * R * 1.4, cy + Math.sin(a) * R * 1.4); g.stroke();
    for (let k = -6; k <= 6; k++) {
      const px = cx + Math.cos(a) * (R * k) / 5, py = cy + Math.sin(a) * (R * k) / 5;
      g.fillStyle = "rgba(168,16,44,.6)"; g.fillRect(px - 1.5, py - 1.5, 3, 3);
    }
    // the two keys: wallet (ink) and secret (red) travel to the centre, then part again
    const cyc = 8, ph = (t % cyc) / cyc;
    const k = ph < 0.45 ? ease(ph / 0.45) : ph < 0.6 ? 1 : 1 - ease((ph - 0.6) / 0.4);
    const ang1 = Math.PI + t * 0.08, ang2 = t * 0.08 - 0.6;
    const r1 = R * (4 / 6) * (1 - k * 0.94), r2 = R * (5 / 6) * (1 - k * 0.95);
    const k1 = [cx + Math.cos(ang1) * r1, cy + Math.sin(ang1) * r1];
    const k2 = [cx + Math.cos(ang2) * r2, cy + Math.sin(ang2) * r2];
    g.setLineDash([3, 5]); g.strokeStyle = "rgba(21,18,15,.45)";
    g.beginPath(); g.moveTo(k1[0], k1[1]); g.lineTo(cx, cy); g.lineTo(k2[0], k2[1]); g.stroke(); g.setLineDash([]);
    // a paper outline keeps the labels readable over the handshake art
    const halo = (txt, x, y) => { g.save(); g.lineJoin = "round"; g.lineWidth = 5; g.strokeStyle = "#efebe3"; g.strokeText(txt, x, y); g.restore(); };
    const node = (x, y, fill, label) => {
      g.fillStyle = "#efebe3"; g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2); g.fill();
      g.strokeStyle = INK; g.lineWidth = 1.5; g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2); g.stroke();
      g.fillStyle = fill; g.beginPath(); g.arc(x, y, 4.5, 0, Math.PI * 2); g.fill(); g.lineWidth = 1;
      if ((!small || k < 0.5) && k < 0.8) { g.font = "600 13px Mono, monospace"; halo(label, x + 14, y - 10); g.fillStyle = INK; g.fillText(label, x + 14, y - 10); }
    };
    node(k1[0], k1[1], INK, "wallet");
    node(k2[0], k2[1], RED, "secret");
    // centre: the vault. pulses when both keys arrive
    const open = ph >= 0.45 && ph < 0.6;
    const pr = 7 + (open ? 6 * Math.sin(((ph - 0.45) / 0.15) * Math.PI) : 0);
    g.fillStyle = RED; g.beginPath(); g.arc(cx, cy, pr, 0, Math.PI * 2); g.fill();
    if (open) { g.strokeStyle = "rgba(168,16,44,.6)"; g.beginPath(); g.arc(cx, cy, pr + 10 + 30 * ((ph - 0.45) / 0.15), 0, Math.PI * 2); g.stroke(); }
    // the hand reaches in as the keys close in, and touches the vault when both arrive
    canvas.parentElement?.style.setProperty("--reach", k.toFixed(3));
    g.fillStyle = INK; g.font = "italic 15px News, serif";
    const label = open ? "both keys: unlocked" : k > 0.02 ? "one key is not enough" : "vault";
    if (!small) { const lx = cx - 16 - g.measureText(label).width; halo(label, lx, cy + 30); g.fillStyle = INK; g.fillText(label, lx, cy + 30); }
    if (!reduced() && visible) raf = requestAnimationFrame(draw);
  }
  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible && !reduced()) { cancelAnimationFrame(raf); raf = requestAnimationFrame(draw); } });
  io.observe(canvas);
  addEventListener("resize", () => { if (reduced()) draw(performance.now()); });
  raf = requestAnimationFrame(draw);
}
