// Rim-lit glass blobs on black (WebGL). Each blob is a soft circle whose edge glows
// orange → pink → blue by surface direction; nearby blobs melt into each other.
// One blob trails the pointer. Pauses off screen, in hidden tabs and under reduced motion.
const reduced = () => !!window.__T_MODE;

const VERT = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`;
const FRAG = `
precision highp float;
uniform vec2 R; uniform float T; uniform vec2 M; uniform vec4 B[5]; uniform int N; uniform float S;
float smin(float a, float b, float k){ float h = clamp(.5 + .5*(b-a)/k, 0., 1.); return mix(b, a, h) - k*h*(1.-h); }
float field(vec2 p){
  float d = 1e3;
  for (int i = 0; i < 5; i++) {
    if (i >= N) break;
    vec4 b = B[i];
    vec2 q = p - b.xy;
    float a = atan(q.y, q.x);
    float r = b.z * (1. + .07*sin(3.*a + T*.6 + b.w) + .045*sin(5.*a - T*.45 + b.w*2.) + .03*sin(2.*a + T*.8));
    d = smin(d, length(q) - r, .17*S);
  }
  return d;
}
void main(){
  vec2 uv = (gl_FragCoord.xy - .5*R) / R.y;
  float d = field(uv);
  vec2 e = vec2(.002, 0.);
  vec2 n = normalize(vec2(field(uv + e.xy) - field(uv - e.xy), field(uv + e.yx) - field(uv - e.yx)) + 1e-6);
  float ang = atan(n.y, n.x);
  vec3 orange = vec3(1., .42, .17), pink = vec3(1., .3, .52), blue = vec3(.26, .42, 1.), ice = vec3(.62, .86, 1.);
  float t1 = .5 + .5*sin(ang + T*.25);
  float t2 = .5 + .5*sin(ang*2. - 1.2 + T*.18);
  vec3 rimc = mix(mix(orange, pink, t2), mix(blue, ice, t2*.6), smoothstep(.25, .85, t1));
  float inside = step(d, 0.);
  float rim = exp(-abs(d) * 46. / S) ;
  float inner = inside * exp(d * 9. / S) * .55;
  float halo = (1. - inside) * exp(-d * 14. / S) * .28;
  vec2 L = normalize(vec2(-.55, .8));
  float spec = pow(max(dot(n, L), 0.), 18.) * rim * 1.6;
  vec3 col = rimc * (rim * 1.25 + inner + halo) + vec3(1.) * spec;
  col += inside * vec3(.02, .02, .05);
  col += vec3(.0196, .0196, .0275);
  gl_FragColor = vec4(col, 1.);
}`;

export function blobs(canvas, { layout = "hero", anchors = null } = {}) {
  if (!canvas) return;
  const gl = canvas.getContext("webgl", { antialias: false, premultipliedAlpha: false, alpha: false, powerPreference: "low-power" });
  if (!gl) { canvas.classList.add("no-gl"); return; }
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const pr = gl.createProgram();
  gl.attachShader(pr, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) { canvas.classList.add("no-gl"); return; }
  gl.useProgram(pr);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = (n) => gl.getUniformLocation(pr, n);
  const uR = U("R"), uT = U("T"), uM = U("M"), uB = U("B"), uN = U("N"), uS = U("S");

  // blob anchors in "height units": x is relative to the centre, scaled by aspect at draw time
  const sets = {
    hero: [[.22, .2, .23, 0], [-.08, -.3, .27, 1.7], [.66, -.02, .14, 3.1], [-.7, .32, .09, 4.4], [.0, .0, .085, 2.2]],
    card: [[0, 0, .34, .5], [.18, .12, .16, 2.4]],
  };
  const base = anchors || sets[layout] || sets.hero;
  const n = base.length;
  const data = new Float32Array(20);
  let mx = 0, my = 0, tx = 0, ty = 0, raf = 0, live = true, w = 0, h = 0;
  const t0 = performance.now();

  const size = () => {
    const r = canvas.getBoundingClientRect();
    const q = Math.min(devicePixelRatio || 1, 1.5) * (r.width > 900 ? .7 : .85);
    w = Math.max(1, Math.round(r.width * q)); h = Math.max(1, Math.round(r.height * q));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
  };
  const draw = (now) => {
    raf = 0;
    const t = window.__T_MODE ? window.__T : (now - t0) / 1000;
    if (window.__T_MODE && window.__M) { tx = window.__M[0]; ty = window.__M[1]; mx = tx; my = ty; } else { mx += (tx - mx) * .06; my += (ty - my) * .06; }
    const asp = w / h;
    const scale = layout === "hero" && asp < 1 ? .78 : 1;
    for (let i = 0; i < n; i++) {
      const [bx, by, br, ph] = base[i];
      let x = bx * Math.min(asp, 1.9) * (asp < 1 ? .9 : .5) + Math.sin(t * .23 + ph) * .05;
      let y = by + Math.cos(t * .19 + ph * 1.3) * .05;
      if (i === n - 1 && layout === "hero") { x = mx * asp * .5; y = my * .5; }
      data.set([x, y, br * scale, ph], i * 4);
    }
    gl.uniform2f(uR, w, h); gl.uniform1f(uT, t); gl.uniform2f(uM, mx, my);
    gl.uniform4fv(uB, data); gl.uniform1i(uN, n); gl.uniform1f(uS, scale);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (live && !reduced()) raf = requestAnimationFrame(draw);
  };
  const go = () => { if (!raf) raf = requestAnimationFrame(draw); };
  size(); draw(performance.now());
  canvas.__draw = () => { size(); draw(0); };
  new ResizeObserver(() => { size(); go(); }).observe(canvas);
  new IntersectionObserver(([e]) => { live = e.isIntersecting && !document.hidden; if (live) go(); }).observe(canvas);
  document.addEventListener("visibilitychange", () => { live = !document.hidden; if (live) go(); });
  if (layout === "hero") {
    const host = canvas.parentElement;
    host.addEventListener("pointermove", (e) => {
      const r = canvas.getBoundingClientRect();
      tx = ((e.clientX - r.left) / r.width - .5) * 2; ty = -((e.clientY - r.top) / r.height - .5) * 2;
      go();
    }, { passive: true });
    host.addEventListener("pointerleave", () => { tx = 0; ty = 0; go(); });
  }
}
