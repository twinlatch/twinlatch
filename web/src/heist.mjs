// The heist test: real hash checks from the SDK, the same ones the contract makes.
import { keccak256 } from "viem";
import { newSecret, linksOf, headOf, commitmentOf, commitmentFromSecret, planMove, LINKS } from "twinlatch";
import { $, $$, reduced } from "./shared.mjs";

const randAddr = () => "0x" + [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, "0")).join("");
const h = (x) => `${x.slice(0, 10)}…${x.slice(-6)}`;
const wait = (ms) => new Promise((r) => setTimeout(r, reduced() ? 0 : ms));

export function heist(vaultAddr) {
  const vault = vaultAddr || "0x000000000000000000000000000000000000dEaD";
  const chainId = 4663;
  let kind = "wallet", busy = false;
  const verdict = $("#heist-verdict");
  const VERDICT = {
    wallet: "In plain words: your wallet alone opened nothing. The 2.5 ETH stays put, nothing is frozen, and you can still move it to a fresh wallet with your record file.",
    secret: "In plain words: a copied secret is useless without your wallet. Change the secret once and the stolen copy is dead.",
    replay: "In plain words: a used secret is spent forever. Seeing it on chain gives a thief nothing.",
    both: "In plain words: with both keys the thief wins. Keep the record file away from your wallet: a USB stick, a password manager, never next to your seed phrase.",
  };
  const log = $("#heist-log"), stamp = $("#heist-stamp"), empty = $("#heist-empty"), runBtn = $("#heist-run");

  // picking a case runs it straight away; a pick made mid-run plays right after
  let queued = null, touched = false;
  $$(".opt").forEach((o) => o.addEventListener("click", () => {
    $$(".opt").forEach((x) => x.setAttribute("aria-checked", String(x === o)));
    kind = o.dataset.case; touched = true;
    if (busy) queued = kind; else run();
  }));
  $(".opts").addEventListener("keydown", (e) => {
    const opts = $$(".opt"), i = opts.findIndex((o) => o.getAttribute("aria-checked") === "true");
    const d = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = opts[(i + d + opts.length) % opts.length];
    n.click(); n.focus();
  });

  async function line(text, code, result) {
    const li = document.createElement("li");
    li.className = "wait";
    li.innerHTML = `<span class="st"></span><span><span class="t"></span>${code ? `<br><code></code>` : ""}</span>`;
    li.querySelector(".t").textContent = text;
    if (code) li.querySelector("code").textContent = code;
    log.append(li);
    await wait(650);
    li.className = result;
  }

  runBtn.addEventListener("click", () => { touched = true; run(); });
  // first time the section is on screen, the default case plays by itself
  new IntersectionObserver((es, io) => { if (es[0].isIntersecting) { io.disconnect(); if (!touched) setTimeout(run, 350); } }, { threshold: 0.45 }).observe($(".heist .run")); // the result panel itself, so phones see it play

  async function run() {
    if (busy) return;
    const k = kind; // fixed for this run, even if another case is picked meanwhile
    busy = true; runBtn.disabled = true; runBtn.firstChild.textContent = "Running the heist… ";
    log.innerHTML = ""; empty.hidden = true; verdict.hidden = true; stamp.className = "stamp"; stamp.textContent = "";
    const you = randAddr(), thief = randAddr();
    const s = newSecret();
    const C = commitmentFromSecret({ secret: s, depositor: you, nonce: 0, vault, chainId });
    await line(`Victim deposits 2.5 ETH under commitment C`, `C = ${h(C)}`, "ok");

    let moved = false;
    if (k === "wallet") {
      const guess = newSecret();
      const got = commitmentOf({ head: keccak256(guess), depositor: you, nonce: 0, vault, chainId });
      await line("Thief signs from the victim's wallet: announce(link?, plan)", `has wallet ✓  has secret ✗  guesses link = ${h(guess)}`, "ok");
      await line(`Vault checks keccak(link) leads to C`, `${h(got)} ≠ ${h(C)}`, "no");
      await line("announce reverts: WrongLink. Nothing is pinned, nothing is frozen", "", "no");
      const old = linksOf(s)[LINKS - 1];
      await line("Thief copies a link the victim already used, from the chain", `link #${LINKS - 1} = ${h(old)}  (used once, dead)`, "no");
      await line("Thief waits for the victim's own announce and copies its link from the pending tx", "his announce needs a seal older than this block: he has none", "no");
      await line("announce reverts: NotSealed. The victim's announce lands; nothing is frozen", "", "no");
      await line("Thief skips step 1 and calls execute() directly", "revert NoAnnouncement", "no");
      await line("Guessing the secret: 2^256 tries", "≈ 1.2 × 10^77 hashes", "no");
    } else if (k === "secret") {
      const got = commitmentOf({ head: headOf(s), depositor: thief, nonce: 0, vault, chainId });
      await line("Thief has the secret, sends from their own wallet", `msg.sender = ${h(thief)}`, "ok");
      await line("Vault looks up the commitment of msg.sender", "commitments[thief] = 0x0 → revert NoCommitment", "no");
      await line("The secret is bound to the victim's address", `keccak(head, thief, …) = ${h(got)} ≠ C`, "no");
      await line("Victim rotates the secret (amount 0 move). The stolen copy is dead", "", "ok");
    } else if (k === "replay") {
      const p = planMove({ secret: s, depositor: you, nonce: 0, vault, chainId, recipient: you, amount: 10n ** 18n });
      const C1 = commitmentFromSecret({ secret: p.nextSecret, depositor: you, nonce: 1, vault, chainId });
      await line("Victim withdrew 1 ETH last week. That secret is now public on chain", `old s = ${h(s)}`, "ok");
      await line("Commitment rolled to C₁ and nonce to 1", `C₁ = ${h(C1)}`, "ok");
      const got = commitmentFromSecret({ secret: s, depositor: you, nonce: 1, vault, chainId });
      await line("Thief (with the wallet too) tries the old secret at nonce 1", `${h(got)} ≠ ${h(C1)}`, "no");
      await line("announce reverts: WrongLink", "every secret works once", "no");
    } else {
      const p = planMove({ secret: s, depositor: you, nonce: 0, vault, chainId, recipient: thief, amount: 25n * 10n ** 17n });
      await line("Thief has the wallet and the current secret", "", "ok");
      await line("announce(link, plan): link leads to C", `I = ${h(p.announce.intent)}`, "ok");
      await line("A moment later: execute(ETH, s, thief, 2.5)", "plan matches ✓  secret matches ✓", "ok");
      await line("2.5 ETH leaves the vault", "this is why the record file is encrypted and kept apart from the wallet", "no");
      moved = true;
    }
    await wait(200);
    stamp.textContent = moved ? "MOVED" : "BLOCKED";
    stamp.className = `stamp ${moved ? "moved" : "blocked"} show`;
    verdict.textContent = VERDICT[k]; verdict.hidden = false;
    busy = false; runBtn.disabled = false;
    runBtn.firstChild.textContent = "Run it again ";
    if (queued) { queued = null; run(); }
  }
}
