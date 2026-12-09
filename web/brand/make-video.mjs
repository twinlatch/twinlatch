// Renders brand/x-video.html to x/promo.mp4 (1280x720, 30 fps) using headless Edge over CDP + ffmpeg.
// Usage: serve web/ on 127.0.0.1:8977, then  node brand/make-video.mjs   (Twinlatch promo, not deployed)
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const FFMPEG = execFileSync("python", ["-c", "import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())"]).toString().trim();
const OUT_DIR = new URL(".", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const FRAMES = join(OUT_DIR, ".frames");
const FPS = 30, DUR = 24, PORT = 9335;

rmSync(FRAMES, { recursive: true, force: true }); mkdirSync(FRAMES);
const prof = join(OUT_DIR, ".edge-prof");
const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${prof}`, "--window-size=1280,720", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 50 && !ws; i++) {
  try { const l = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); const p = l.find((x) => x.type === "page"); if (p) ws = p.webSocketDebuggerUrl; } catch {}
  if (!ws) await sleep(200);
}
const sock = new WebSocket(ws); await new Promise((r) => sock.onopen = r);
let id = 0; const pend = new Map();
sock.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
const call = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); sock.send(JSON.stringify({ id: i, method, params })); });

await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
await call("Page.enable");
await call("Page.navigate", { url: "http://127.0.0.1:8977/brand/x-video.html" });
for (let i = 0; i < 60; i++) { const r = await call("Runtime.evaluate", { expression: "window.ready===true", returnByValue: true }); if (r.result?.result?.value) break; await sleep(200); }
await sleep(800);
const N = Math.round(FPS * DUR);
for (let f = 0; f < N; f++) {
  await call("Runtime.evaluate", { expression: `setT(${(f / FPS).toFixed(4)})` });
  await sleep(25);
  const r = await call("Page.captureScreenshot", { format: "jpeg", quality: 92 });
  writeFileSync(join(FRAMES, `f${String(f).padStart(4, "0")}.jpg`), Buffer.from(r.result.data, "base64"));
}
sock.close(); edge.kill();
const out = join(OUT_DIR, "promo.mp4");
execFileSync(FFMPEG, ["-y", "-loglevel", "error", "-framerate", String(FPS), "-i", join(FRAMES, "f%04d.jpg"),
  "-c:v", "libx264", "-pix_fmt", "yuv420p", "-profile:v", "high", "-crf", "18", "-movflags", "+faststart", out]);
rmSync(FRAMES, { recursive: true, force: true }); try { rmSync(prof, { recursive: true, force: true }); } catch {}
console.log("written", out, N, "frames");
