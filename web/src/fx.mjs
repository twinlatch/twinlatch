// Small motion layer: word-by-word headings, section numbers that tick, ink ripples on press,
// magnetic primary buttons, and the footer word set letter by letter. All of it is off under reduced motion.
import { $$, reduced } from "./shared.mjs";

function splitWords(el) {
  if (el.dataset.split) return;
  el.dataset.split = "1";
  const walk = (node) => {
    for (const n of [...node.childNodes]) {
      if (n.nodeType === 3) {
        const frag = document.createDocumentFragment();
        n.textContent.split(/(\s+)/).forEach((w) => {
          if (!w) return;
          if (/^\s+$/.test(w)) { frag.append(w); return; }
          const s = document.createElement("span"); s.className = "w"; s.textContent = w; frag.append(s);
        });
        n.replaceWith(frag);
      } else if (n.nodeType === 1) walk(n);
    }
  };
  walk(el);
  el.querySelectorAll(".w").forEach((w, i) => w.style.setProperty("--i", i));
}

function tick(el) {
  const to = el.textContent.trim();
  if (!/^\d+$/.test(to)) return;
  let n = 0; const end = +to;
  const id = setInterval(() => { n++; el.textContent = String(Math.min(n, end)).padStart(to.length, "0"); if (n >= end) clearInterval(id); }, 70);
  el.textContent = "0".repeat(to.length);
}

export function fx() {
  if (reduced()) return;
  document.documentElement.classList.add("fx");
  // headings word by word, numbers tick, as each section head enters
  const heads = $$(".s-head, .faq-side");
  heads.forEach((h) => h.querySelectorAll("h2").forEach(splitWords));
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    io.unobserve(e.target);
    e.target.classList.add("words-in");
    const num = e.target.querySelector(".s-num"); if (num) tick(num);
  }), { rootMargin: "0px 0px -12% 0px" });
  heads.forEach((h) => io.observe(h));

  // footer word, letter by letter
  const word = document.querySelector(".end-word");
  if (word) {
    const txt = word.firstChild?.nodeType === 3 ? word.firstChild : null;
    if (txt) {
      const frag = document.createDocumentFragment();
      [...txt.textContent].forEach((c, i) => { const s = document.createElement("span"); s.className = "l"; s.textContent = c; s.style.setProperty("--i", i); frag.append(s); });
      txt.replaceWith(frag);
    }
    const wo = new IntersectionObserver(([e]) => { if (e.isIntersecting) { word.classList.add("letters-in"); wo.disconnect(); } }, { threshold: .3 });
    wo.observe(word);
  }

  // ink ripple where a button is pressed
  document.addEventListener("pointerdown", (e) => {
    const b = e.target.closest(".btn, .opt");
    if (!b || b.disabled) return;
    const r = b.getBoundingClientRect(), d = Math.max(r.width, r.height) * 2.2;
    const s = document.createElement("span");
    s.className = "ink";
    s.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
    b.append(s);
    s.addEventListener("animationend", () => s.remove(), { once: true });
  });

  // magnetic primary buttons (fine pointers only)
  if (matchMedia("(pointer: fine)").matches) {
    $$(".btn.red, .btn.big").forEach((b) => {
      b.addEventListener("pointermove", (e) => {
        const r = b.getBoundingClientRect();
        b.style.setProperty("--mx", `${((e.clientX - r.left) / r.width - .5) * 8}px`);
        b.style.setProperty("--my", `${((e.clientY - r.top) / r.height - .5) * 6}px`);
      });
      b.addEventListener("pointerleave", () => { b.style.setProperty("--mx", "0px"); b.style.setProperty("--my", "0px"); });
    });
  }
}
