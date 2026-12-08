// Alerts in this browser: a list of addresses kept in localStorage; when the live stream reports an event for one
// of them, a system notification (or, without permission, an on-page toast) says what happened. Nothing leaves
// the browser. Works while a Twinlatch tab is open: stated wherever the button appears.
import { toast, short } from "./shared.mjs";

const KEY = "twinlatch.alerts";
const norm = (a) => String(a || "").toLowerCase();
export const watched = () => { try { return JSON.parse(localStorage.getItem(KEY) || "[]").filter((a) => /^0x[0-9a-f]{40}$/.test(a)); } catch { return []; } };
const save = (list) => { localStorage.setItem(KEY, JSON.stringify([...new Set(list)].slice(-20))); changed(); };
export const isWatched = (a) => watched().includes(norm(a));
let listeners = [];
export const onChange = (fn) => listeners.push(fn);
const changed = () => listeners.forEach((fn) => fn(watched()));

/** Adds an address; asks for notification permission on this click. Returns "notify" or "toast". */
export async function watch(a) {
  save([...watched(), norm(a)]);
  if ("Notification" in window && Notification.permission === "default") { try { await Notification.requestPermission(); } catch {} }
  return "Notification" in window && Notification.permission === "granted" ? "notify" : "toast";
}
export const unwatch = (a) => save(watched().filter((x) => x !== norm(a)));

const WHAT = {
  Announced: (e) => [`Plan announced on ${short(e.depositor)}`, "A withdrawal plan was just pinned. If you did not do this, someone holds the wallet and the secret."],
  Executed: (e) => [e.amount === "0" ? `Secret changed on ${short(e.depositor)}` : `Withdrawal from ${short(e.depositor)}`, e.recipient ? `Sent to ${short(e.recipient)}.` : ""],
  Deposited: (e) => [`Deposit into ${short(e.depositor)}`, "New funds in the vault account."],
  Parked: (e) => [`Funds parked for ${short(e.recipient || e.depositor)}`, "A transfer was refused; the funds wait to be claimed."],
};

/** Call with every event from /api/stream. */
export function onEvent(e) {
  const list = watched();
  if (!list.length || !WHAT[e.kind]) return;
  const who = [norm(e.depositor), norm(e.recipient)];
  if (!who.some((a) => list.includes(a))) return;
  const [title, body] = WHAT[e.kind](e);
  if ("Notification" in window && Notification.permission === "granted") {
    try { new Notification(title, { body, tag: `${e.tx || ""}-${e.kind}`, icon: "/assets/brand/twinlatch-favicon.svg" }); } catch { toast(`${title}. ${body}`, 9000); }
  } else toast(`${title}. ${body}`, 9000);
  if (document.hidden) { const t = document.title; document.title = `● ${title}`; addEventListener("focus", () => (document.title = t), { once: true }); }
}

/** For pages without their own stream (the app): listen only while something is watched. */
export function listen() {
  let es = null;
  const sync = (list) => {
    if (list.length && !es && "EventSource" in window) { es = new EventSource("/api/stream"); es.onmessage = (m) => { try { onEvent(JSON.parse(m.data)); } catch {} }; }
    if (!list.length && es) { es.close(); es = null; }
  };
  onChange(sync); sync(watched());
}
