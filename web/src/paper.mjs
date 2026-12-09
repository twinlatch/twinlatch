// Paper backup: the encrypted record as a QR code plus its text, printed from the browser. The password is never
// on the sheet, so the paper alone opens nothing. Restore: scan the QR (any phone camera), copy the text, and use
// "Paste record text" in Withdraw or Check a record.
import qrcode from "qrcode-generator";
import { esc, short } from "./shared.mjs";

export function paperHtml(rec) {
  const text = JSON.stringify(rec);
  const qr = qrcode(0, "M");
  qr.addData(text, "Byte");
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 3, margin: 2, scalable: true });
  return `<div class="paper-sheet">
    <header><b>TWINLATCH · paper record</b><span>vault ${esc(short(rec.vault))} · chain ${esc(String(rec.chainId))}</span></header>
    <div class="paper-main">
      <div class="paper-qr" role="img" aria-label="QR code of the encrypted record">${svg}</div>
      <dl>
        <dt>Wallet</dt><dd class="mono">${esc(rec.depositor)}</dd>
        <dt>Nonce</dt><dd>${esc(String(rec.nonce))}${rec.pending ? " · carries a pending plan" : ""}</dd>
        <dt>Made</dt><dd>${esc((rec.created || "").slice(0, 16).replace("T", " "))} UTC</dd>
        <dt>Restore</dt><dd>Scan the code with a phone camera, copy the text, open twinlatch.cloud/app and use <b>Paste record text</b>. You still need the record password.</dd>
      </dl>
    </div>
    <p class="paper-warn">Do not write the password on this sheet. The text below is the same record, in case the code is damaged.</p>
    <pre class="paper-text">${esc(text)}</pre>
  </div>`;
}

export function printPaper(rec) {
  let box = document.getElementById("paper");
  if (!box) { box = document.createElement("div"); box.id = "paper"; document.body.append(box); }
  box.innerHTML = paperHtml(rec);
  document.documentElement.classList.add("printing");
  const done = () => { document.documentElement.classList.remove("printing"); box.innerHTML = ""; window.removeEventListener("afterprint", done); };
  window.addEventListener("afterprint", done);
  window.print();
}

// A small dialog with a textarea; resolves with a File made from the pasted text (or null), so every place that
// takes a record file takes pasted text the same way.
export function askPaste() {
  const d = document.getElementById("paste-dlg"), ta = document.getElementById("paste-text");
  ta.value = "";
  d.showModal();
  setTimeout(() => ta.focus(), 50);
  return new Promise((res) => {
    document.getElementById("paste-go").onclick = () => {
      const t = ta.value.trim(); d.close();
      res(t ? new File([t], "pasted-record.json", { type: "application/json" }) : null);
    };
    document.getElementById("paste-cancel").onclick = () => { d.close(); res(null); };
    d.oncancel = () => res(null);
  });
}
