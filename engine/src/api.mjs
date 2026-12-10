// HTTP API + static site. Numbers come from the chain (vault events) or the named price source; unknown = null.
import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, normalize, extname, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { meta } from "./db.mjs";
import { NATIVE } from "./assets.mjs";

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const KINDS = new Set(["Deposited", "Announced", "Executed", "CommitmentSet", "Parked", "Claimed"]);
// Only these top-level paths are served from WEB_DIR; build tooling and node_modules never are.
const PUBLIC = /^\/(index\.html|404\.html|robots\.txt|\.well-known\/security\.txt|favicon\.ico|app\/(index\.html)?|admin\/(index\.html)?|dist\/[\w.-]+|css\/[\w.-]+|assets\/[\w./-]+)?$/;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".json": "application/json",
  ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json" };
const CSP = "default-src 'self'; img-src 'self' data: https://financialmodelingprep.com; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";
const SEC = { "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin", "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()", "cross-origin-opener-policy": "same-origin" };

/** amount (uint256 string) in whole units as a JS number for display/valuation; exact value stays in `amount`. */
export function units(amount, decimals) {
  if (amount == null || decimals == null) return null;
  const v = BigInt(amount), d = 10n ** BigInt(decimals);
  return Number(v / d) + Number(v % d) / Number(d);
}
const r = (x, p = 6) => (x == null || !Number.isFinite(x) ? null : Number(x.toPrecision(p)));

export function makeApi(ctx) {
  const { db, config, indexer, assets, bus, token, log = () => {} } = ctx;
  const q = (sql) => db.prepare(sql);
  const assetRow = (a) => assets.get(a) || { address: a, symbol: null, decimals: null, logo: null, usd: null };

  function assetView(address, amount) {
    const m = assetRow(address);
    const u = units(amount, m.decimals);
    // stock tokens keep balanceOf in raw tokens; wallets show raw x the dividend multiplier as "shares"
    const mult = assets.stocks?.get(String(address).toLowerCase())?.multiplier;
    return { address, symbol: m.symbol, name: m.name ?? null, logo: m.logo, decimals: m.decimals, kind: m.kind ?? null, amount, units: r(u, 10),
      shares: u != null && mult && Math.abs(mult - 1) > 1e-9 ? r(u * mult, 10) : null,
      priceUsd: r(m.usd), valueUsd: u != null && m.usd != null ? r(u * m.usd, 8) : null };
  }

  function eventView(e) {
    const m = e.asset ? assetRow(e.asset) : null;
    return { block: e.block, logIndex: e.li, tx: e.tx, ts: e.ts, kind: e.kind, depositor: e.depositor, asset: e.asset, symbol: m?.symbol ?? null, logo: m?.logo ?? null,
      recipient: e.recipient, amount: e.amount, units: e.amount != null && m ? r(units(e.amount, m.decimals), 10) : null,
      valueUsd: e.amount != null && m?.usd != null && m.decimals != null ? r(units(e.amount, m.decimals) * m.usd, 8) : null,
      nonce: e.nonce, intent: e.intent,
      pending: e.kind === "Announced" ? q("SELECT 1 FROM accounts WHERE depositor = ? AND intent = ?").get(e.depositor, e.intent) != null : null, next: e.next, replaceableAt: e.replaceable_at,
      explorerTx: config.explorer ? `${config.explorer}/tx/${e.tx}` : null };
  }

  let statsCache = null;
  function stats() {
    if (statsCache && Date.now() - statsCache.t < 3000) return statsCache.v;
    const v = statsRaw();
    statsCache = { t: Date.now(), v };
    return v;
  }
  function statsRaw() {
    const totals = q("SELECT asset, amount FROM balances").all();
    const sum = new Map();
    for (const t of totals) sum.set(t.asset, (sum.get(t.asset) ?? 0n) + BigInt(t.amount));
    const list = [...sum].map(([a, v]) => assetView(a, v.toString())).sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1));
    const priced = list.filter((x) => x.valueUsd != null);
    const parked = q("SELECT asset, amount FROM claimable").all().map((x) => assetView(x.asset, x.amount));
    const acc = q("SELECT status, COUNT(*) n FROM accounts GROUP BY status").all();
    const by = Object.fromEntries(acc.map((x) => [x.status, x.n]));
    const since = Math.floor(Date.now() / 1000) - 86400;
    const k24 = Object.fromEntries(q("SELECT kind, COUNT(*) n FROM events WHERE ts >= ? GROUP BY kind").all(since).map((x) => [x.kind, x.n]));
    const kAll = Object.fromEntries(q("SELECT kind, COUNT(*) n FROM events GROUP BY kind").all().map((x) => [x.kind, x.n]));
    return {
      vault: config.vault, deployed: !!config.vault,
      tvlUsd: priced.length ? r(priced.reduce((s, x) => s + x.valueUsd, 0), 8) : (list.length ? null : 0),
      unpricedAssets: list.length - priced.length,
      assets: list,
      parked, // failed transfers waiting for their recipient to claim (still held by the vault, not in tvlUsd)
      accounts: { active: by.active ?? 0, closed: by.closed ?? 0, total: (by.active ?? 0) + (by.closed ?? 0) },
      pending: q("SELECT COUNT(*) n FROM accounts WHERE intent IS NOT NULL").get().n,
      allTime: { deposits: kAll.Deposited ?? 0, announcements: kAll.Announced ?? 0, executions: kAll.Executed ?? 0 },
      last24h: { deposits: k24.Deposited ?? 0, announcements: k24.Announced ?? 0, executions: k24.Executed ?? 0 },
      firstEventTs: q("SELECT MIN(ts) t FROM events").get().t ?? null,
      sync: { head: indexer.state.head, synced: indexer.state.synced },
    };
  }

  function activity(u) {
    const limit = Math.min(100, Math.max(1, Number(u.searchParams.get("limit")) || 30));
    const where = ["1"], args = [];
    const kind = u.searchParams.get("kind");
    if (kind) { if (!KINDS.has(kind)) return { status: 400, body: { error: "bad kind" } }; where.push("kind = ?"); args.push(kind); }
    else where.push("kind != 'CommitmentSet'");
    const dep = u.searchParams.get("depositor");
    if (dep) { if (!ADDR.test(dep)) return { status: 400, body: { error: "bad depositor" } }; where.push("depositor = ?"); args.push(dep.toLowerCase()); }
    // cursor "block:logIndex" (a bare block number still works): events sharing a block are never skipped
    const m = /^(\d+)(?::(\d+))?$/.exec(u.searchParams.get("before") || "");
    if (m) { const b = Number(m[1]), li = m[2] == null ? 0 : Number(m[2]); where.push("(block < ? OR (block = ? AND li < ?))"); args.push(b, b, li); }
    const rows = q(`SELECT * FROM events WHERE ${where.join(" AND ")} ORDER BY block DESC, li DESC LIMIT ?`).all(...args, limit);
    return { body: { items: rows.map(eventView), next: rows.length === limit ? `${rows.at(-1).block}:${rows.at(-1).li}` : null } };
  }

  // Atom feed of one address's vault events, for any feed reader or RSS-to-email service: alerts without an open tab.
  const xml = (v) => String(v ?? "").replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]);
  const shortA = (a) => a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "";
  function feed(addr) {
    const a = addr.toLowerCase();
    const rows = q("SELECT * FROM events WHERE kind != 'CommitmentSet' AND (depositor = ? OR (kind = 'Parked' AND recipient = ?)) ORDER BY block DESC, li DESC LIMIT 40").all(a, a);
    const site = String(config.siteUrl || "https://twinlatch.cloud").replace(/\/+$/, "");
    const entry = (e) => {
      const v = eventView(e), amt = v.units != null ? `${v.units} ${v.symbol ?? ""}`.trim() : "";
      const [title, text] =
        e.kind === "Deposited" ? [`Deposit: ${amt}`, `${amt} went into the vault account of ${addr}.`]
        : e.kind === "Announced" ? ["Withdrawal plan announced", `A plan was announced on the vault account of ${addr}. If you did not do this, someone holds your wallet AND a copy of your record: open the app now and change the secret (Withdraw, then "Change secret").`]
        : e.kind === "Executed" ? (e.amount === "0" ? ["Secret changed", "The account moved to a new secret. No funds moved."] : [`Withdrawal: ${amt} to ${shortA(v.recipient)}`, `${amt} left the vault for ${v.recipient}.`])
        : e.kind === "Parked" ? [`Parked: ${amt}`, `A transfer to ${v.recipient} was refused and is parked in the vault: claim it in the app.`]
        : e.kind === "Claimed" ? [`Claimed: ${amt}`, `Parked funds were claimed.`]
        : [e.kind, e.kind];
      const when = new Date((e.ts || 0) * 1000).toISOString();
      return `<entry><id>tag:twinlatch,2026:${xml(e.tx)}:${e.li}</id><title>${xml(title)}</title><updated>${when}</updated><link href="${xml(v.explorerTx || site + "/app/")}"/><content type="text">${xml(text)}</content></entry>`;
    };
    const updated = new Date(((rows[0]?.ts) || Math.floor(Date.now() / 1000)) * 1000).toISOString();
    return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><id>tag:twinlatch,2026:feed:${a}</id><title>Twinlatch alerts for ${xml(shortA(addr))}</title><updated>${updated}</updated><link rel="self" href="${xml(site)}/api/feed/${a}"/><link href="${xml(site)}/app/"/><author><name>Twinlatch</name></author>${rows.map(entry).join("")}</feed>
`;
  }

  // Wallet check: is this address an ordinary wallet, a contract, or a wallet that has delegated its code
  // (EIP-7702: code = 0xef0100 ++ target)? Sweeper bots drain stolen keys this way. Read straight from the chain.
  const walletCache = new Map();
  async function walletCheck(addr) {
    const a = addr.toLowerCase();
    const hit = walletCache.get(a);
    if (hit && Date.now() - hit.t < 15_000) return hit.v;
    const call = (m, p) => Promise.race([ctx.rpc.call(m, p), new Promise((_, no) => setTimeout(() => no(new Error("rpc timeout")), 5000))]);
    const [code, bal, nonce] = await Promise.all([call("eth_getCode", [a, "latest"]), call("eth_getBalance", [a, "latest"]), call("eth_getTransactionCount", [a, "latest"])]);
    const c = String(code || "0x").toLowerCase();
    let kind = "wallet", delegate = null, delegateHasCode = null;
    if (/^0xef0100[0-9a-f]{40}$/.test(c)) {
      kind = "delegated"; delegate = "0x" + c.slice(8);
      delegateHasCode = String(await call("eth_getCode", [delegate, "latest"]).catch(() => "0x")) !== "0x";
    } else if (c !== "0x") kind = "contract";
    const vault = (await account(a)).body;
    const v = { address: a, kind, delegate, delegateHasCode, isVaultContract: a === config.vault,
      eth: units(BigInt(bal), 18), ethUsd: assets.get(NATIVE)?.usd != null ? r(units(BigInt(bal), 18) * assets.get(NATIVE).usd) : null,
      txCount: parseInt(nonce, 16), vault, explorer: config.explorer ? `${config.explorer}/address/${a}` : null, checkedAt: Math.floor(Date.now() / 1000) };
    if (walletCache.size > 5000) walletCache.clear();
    walletCache.set(a, { t: Date.now(), v });
    return v;
  }

  async function account(addr) {
    const a = addr.toLowerCase();
    const acct = q("SELECT * FROM accounts WHERE depositor = ?").get(a);
    const claimable = q("SELECT asset, amount FROM claimable WHERE recipient = ?").all(a).map((b) => assetView(b.asset, b.amount));
    if (!acct) return { body: { depositor: a, exists: false, claimable } };
    const bal = q("SELECT asset, amount FROM balances WHERE depositor = ?").all(a).map((b) => assetView(b.asset, b.amount));
    const timeline = q("SELECT * FROM events WHERE depositor = ? ORDER BY block DESC, li DESC LIMIT 200").all(a).map(eventView);
    const now = Math.floor(Date.now() / 1000);
    const pending = acct.intent ? { intent: acct.intent, announcedTs: acct.announced_ts, announcedBlock: acct.announced_block, replaceableAt: acct.replaceable_at,
      secondsLeft: Math.max(0, acct.replaceable_at - now), expired: now >= acct.replaceable_at } : null;
    const valued = bal.filter((b) => b.valueUsd != null);
    return { body: { depositor: a, exists: true, status: acct.status, commitment: acct.commitment, nonce: acct.nonce, moves: acct.moves,
      openedTs: acct.opened_ts, lastTs: acct.last_ts, balances: bal, valueUsd: valued.length ? r(valued.reduce((s, b) => s + b.valueUsd, 0), 8) : null,
      pending, claimable, timeline } };
  }

  function assetList(u) {
    const term = (u.searchParams.get("q") || "").trim().slice(0, 32).toLowerCase();
    const dev = config.chainId !== 4663 ? config.devToken || "" : "";
    const rows = q("SELECT * FROM assets WHERE kind IN ('native', 'stock') OR address = ? ORDER BY kind = 'native' DESC, address = ? DESC, symbol").all(dev, dev)
      .filter((x) => !term || x.symbol?.toLowerCase().includes(term) || x.name?.toLowerCase().includes(term) || x.address === term);
    return { body: { items: rows.slice(0, 300).map((x) => ({ address: x.address, symbol: x.symbol, name: x.name, logo: x.logo, kind: x.kind, decimals: x.decimals, priceUsd: r(x.usd), priceTs: x.usd_ts })) } };
  }

  // Value locked over time, rebuilt from every deposit and withdrawal, valued at today's prices (stated in the response).
  // step = "day" (default, ?days=N) or "hour" (?hours=N) for young vaults.
  const seriesCache = new Map();
  // Only a few ranges exist, so the cache holds at most 11 entries and no query string can flush it.
  const HOUR_STEPS = [24, 48, 72, 168, 336], DAY_STEPS = [7, 14, 30, 90, 180, 365];
  const snap = (n, steps, dflt) => { const x = Number(n); return Number.isFinite(x) && x > 0 ? steps.find((s) => s >= x) ?? steps[steps.length - 1] : dflt; };
  const rangeOf = (u) => { const hourly = u.searchParams.get("step") === "hour"; return { hourly, count: hourly ? snap(u.searchParams.get("hours"), HOUR_STEPS, 48) : snap(u.searchParams.get("days"), DAY_STEPS, 30) }; };
  function series(u) {
    // key on the normalised range, so junk query strings cannot bypass or flush the cache
    const { hourly, count } = rangeOf(u);
    const key = `${hourly ? "h" : "d"}${count}`, hit = seriesCache.get(key);
    if (hit && Date.now() - hit.t < 60_000) return hit.v;
    const v = seriesRaw(u);
    seriesCache.set(key, { t: Date.now(), v });
    return v;
  }
  function seriesRaw(u) {
    const { hourly, count } = rangeOf(u);
    const size = hourly ? 3600 : 86400;
    const rows = q("SELECT ts, kind, asset, amount FROM events WHERE kind IN ('Deposited', 'Executed') AND amount IS NOT NULL ORDER BY block, li").all();
    const end = Math.floor(Date.now() / 1000 / size);
    const start = end - count + 1;
    const run = new Map();
    const points = [];
    let i = 0;
    for (let d = Math.min(start, rows.length ? Math.floor(rows[0].ts / size) : start); d <= end; d++) {
      while (i < rows.length && Math.floor(rows[i].ts / size) <= d) {
        const e = rows[i++];
        const v = BigInt(e.amount) * (e.kind === "Executed" ? -1n : 1n);
        run.set(e.asset, (run.get(e.asset) ?? 0n) + v);
      }
      if (d < start) continue;
      let usd = 0, unpriced = 0;
      for (const [a, v] of run) { if (v === 0n) continue; const m = assetRow(a); if (m.usd == null || m.decimals == null) unpriced++; else usd += units(v.toString(), m.decimals) * m.usd; }
      points.push({ t: d * size, valueUsd: r(usd, 8), unpriced });
    }
    return { body: { basis: "today's prices", step: hourly ? "hour" : "day", points } };
  }

  let gasCache = null;
  // fixed one-minute windows per IP and bucket; stale windows are evicted, never wiped wholesale
  const hits = new Map();
  function limited(ip, bucket = "api", max = 240) {
    const now = Date.now(), k = bucket + " " + ip, w = hits.get(k) || { n: 0, t: now };
    if (now - w.t > 60_000) { w.n = 0; w.t = now; }
    w.n++; hits.set(k, w);
    if (hits.size > 50_000) for (const [key, x] of hits) if (now - x.t > 60_000) hits.delete(key);
    return w.n > max;
  }

  function send(req, res, status, body, extra = {}) {
    const json = JSON.stringify(body);
    const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*", ...SEC, ...extra };
    if (json.length > 1024 && /\bgzip\b/.test(req.headers["accept-encoding"] || "")) { res.writeHead(status, { ...headers, "content-encoding": "gzip", vary: "accept-encoding" }); return res.end(gzipSync(json)); }
    res.writeHead(status, headers); res.end(json);
  }

  const fileCache = new Map(); // compressed bytes per (file, version): files only change on redeploy
  async function serveStatic(req, res, pathname) {
    let p;
    try { p = decodeURIComponent(pathname); } catch { return false; }
    if (!PUBLIC.test(p) || p.includes("..")) return false;
    if (p.endsWith("/")) p += "index.html";
    const root = normalize(config.webDir);
    const file = normalize(join(root, p));
    if (!file.startsWith(root + sep) && file !== root) return false;
    let st;
    try { st = await stat(file); } catch { return false; }
    if (!st.isFile()) return false;
    const type = TYPES[extname(file)] || "application/octet-stream";
    const etag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    // fonts never change; everything else revalidates (cheap 304) so a redeploy shows up at once
    const cache = type.startsWith("text/html") ? "no-store" : /font|image\/png/.test(type) ? "public, max-age=604800" : "public, no-cache";
    if (req.headers["if-none-match"] === etag) { res.writeHead(304, { etag, "cache-control": cache, ...SEC }); res.end(); return true; }
    const headers = { "content-type": type, ...SEC, "cache-control": cache, etag };
    if (type.startsWith("text/html")) headers["content-security-policy"] = CSP;
    const gz = /^(text|application\/json|image\/svg)/.test(type) && /\bgzip\b/.test(req.headers["accept-encoding"] || "");
    let body = fileCache.get(file + etag + gz);
    if (!body) {
      body = await readFile(file);
      // absolute links for link previews (og:image needs a full URL); empty SITE_URL leaves them relative
      if (type.startsWith("text/html")) body = Buffer.from(body.toString("utf8").replaceAll("%SITE_URL%", String(config.siteUrl || "").replace(/\/+$/, "")));
      if (gz) body = gzipSync(body);
      if (fileCache.size > 300) fileCache.clear();
      if (body.length < 2_000_000) fileCache.set(file + etag + gz, body);
    }
    if (gz) { headers["content-encoding"] = "gzip"; headers.vary = "accept-encoding"; }
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : body);
    return true;
  }

  const sse = new Set(), sseByIp = new Map();
  // a reader that stops reading is dropped instead of piling its backlog up in memory
  const push = (res, data) => { if (res.writableLength > 256 * 1024) { sse.delete(res); res.destroy(); return; } res.write(data); };
  bus?.on("event", (ev) => {
    if (!sse.size) return;
    const row = q("SELECT * FROM events WHERE block = ? AND li = ?").get(ev.block, ev.li);
    if (!row) return;
    const data = `data: ${JSON.stringify(eventView(row))}

`;
    for (const res of sse) push(res, data);
  });
  setInterval(() => { for (const res of sse) push(res, ": ping\n\n"); }, 25_000).unref();

  async function handle(req, res) {
    // behind nginx: X-Real-IP is set by nginx itself ($remote_addr); X-Forwarded-For can be forged by the client
    const ip = (config.trustProxy && String(req.headers["x-real-ip"] || "").trim()) || req.socket.remoteAddress;
    let u;
    try { u = new URL(req.url, "http://x"); } catch { return send(req, res, 400, { error: "bad url" }); }
    const path = u.pathname;
    // local test chains only: lets a scripted test wallet in the page reach the node under the page's CSP
    // local test chains only: top up any address with 10 test ETH so a real wallet can try the app
    // dev routes: same-origin JSON only, so another website open in the same browser cannot drive the test node
    const sameOrigin = () => { const o = req.headers.origin; return !o || o === `http://${req.headers.host}`; };
    const isJson = () => /^application\/json\b/.test(String(req.headers["content-type"] || ""));
    let fm;
    if ((fm = /^\/devfaucet\/(0x[0-9a-fA-F]{40})$/.exec(path)) && config.devRpcProxy && config.chainId !== 4663 && req.method === "POST") {
      if (!sameOrigin()) return send(req, res, 403, { error: "same origin only" });
      if (limited(ip, "faucet", 10)) return send(req, res, 429, { error: "slow down" });
      const rpcCall = async (method, params) => (await (await fetch(config.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()).result;
      const bal = BigInt(await rpcCall("eth_getBalance", [fm[1], "latest"]));
      await rpcCall("hardhat_setBalance", [fm[1], "0x" + (bal + 10n ** 19n).toString(16)]);
      if (config.devToken) { // mint(to, 1000 tUSD) from an unlocked node account
        const [from] = await rpcCall("eth_accounts", []);
        const data = "0x40c10f19" + fm[1].slice(2).toLowerCase().padStart(64, "0") + (1000n * 10n ** 6n).toString(16).padStart(64, "0");
        await rpcCall("eth_sendTransaction", [{ from, to: config.devToken, data }]);
      }
      return send(req, res, 200, { ok: true, added: config.devToken ? "10 ETH + 1,000 tUSD" : "10 ETH" });
    }
    if (path === "/devrpc" && config.devRpcProxy && config.chainId !== 4663 && req.method === "POST") {
      if (!sameOrigin() || !isJson()) return send(req, res, 403, { error: "same-origin JSON only" });
      if (limited(ip, "devrpc", 600)) return send(req, res, 429, { error: "slow down" });
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 65_536) return send(req, res, 413, { error: "too large" }); chunks.push(c); }
      let calls;
      try { calls = [JSON.parse(Buffer.concat(chunks).toString())].flat(); } catch { return send(req, res, 400, { error: "bad json" }); }
      // what a wallet needs; never the node's admin methods (hardhat_*, evm_*, debug_*)
      if (!calls.every((c) => /^(eth_|net_version$|web3_clientVersion$|personal_sign$)/.test(String(c?.method)))) return send(req, res, 403, { error: "method not allowed" });
      const r2 = await fetch(config.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: Buffer.concat(chunks) });
      res.writeHead(r2.status, { "content-type": "application/json" }); return res.end(await r2.text());
    }
    if (path === "/app") { res.writeHead(301, { location: "/app/", ...SEC }); return res.end(); }
    if (path === "/admin") { res.writeHead(301, { location: "/admin/", ...SEC }); return res.end(); }
    // admin: POST, same-origin JSON only; every action carries a fresh one-time nonce signed by the admin wallet
    if (path.startsWith("/api/admin/") && req.method === "POST" && token) {
      const origin = req.headers.origin, site = (() => { try { return new URL(config.siteUrl).origin; } catch { return null; } })();
      if (!origin || !(origin === site || origin === `http://${req.headers.host}` || origin === `https://${req.headers.host}`)) return send(req, res, 403, { error: "same origin only" });
      if (!isJson()) return send(req, res, 415, { error: "JSON only" });
      if (limited(ip, "admin", 30)) return send(req, res, 429, { error: "slow down" }, { "retry-after": "60" });
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 16_384) return send(req, res, 413, { error: "too large" }); chunks.push(c); }
      let b;
      try { b = JSON.parse(Buffer.concat(chunks).toString()); } catch { return send(req, res, 400, { error: "bad json" }); }
      const ACTIONS = { setCa: (p) => token.setCa(p.ca), clearCa: () => token.clearCa(), record: (p) => token.record(p), remove: (p) => token.remove(p.id) };
      try {
        if (path === "/api/admin/prepare") {
          if (!ACTIONS[b?.action]) return send(req, res, 400, { error: "unknown action" });
          const n = token.nonce();
          return send(req, res, 200, { nonce: n, message: token.message(b.action, b.payload ?? {}, n) });
        }
        if (path === "/api/admin/action") {
          if (!ACTIONS[b?.action]) return send(req, res, 400, { error: "unknown action" });
          const bad = await token.verify(b.action, b.payload ?? {}, b.nonce, String(b.signature || ""));
          if (bad) return send(req, res, 401, { error: bad });
          const o = await ACTIONS[b.action](b.payload ?? {});
          return send(req, res, o.error ? 400 : 200, o);
        }
      } catch (e) {
        if (e?.busy) return send(req, res, 503, { error: "busy, try again in a moment" });
        log(`admin ${path}: ${e.stack || e.message}`);
        return send(req, res, 502, { error: "chain not reachable right now" });
      }
      return send(req, res, 404, { error: "not found" });
    }
    if (req.method !== "GET" && req.method !== "HEAD") return send(req, res, 405, { error: "method not allowed" }, { allow: "GET, HEAD" });
    if (path.startsWith("/api/")) {
      if (limited(ip)) return send(req, res, 429, { error: "slow down" }, { "retry-after": "30" });
      try {
        if (path === "/api/health") {
          const s = indexer.state;
          const lag = s.head != null && s.synced != null ? s.head - s.synced : null;
          const ok = !config.vault || (s.lastTickAt != null && Date.now() - s.lastTickAt < 120_000);
          return send(req, res, ok ? 200 : 503, { ok, vault: config.vault, head: s.head, synced: s.synced, lag, error: !!s.lastError, lastTickAt: s.lastTickAt });
        }
        if (path === "/api/config") return send(req, res, 200, { chainId: config.chainId, chainName: config.chainId === 4663 ? "Robinhood Chain" : `Test chain ${config.chainId}`, vault: config.vault, rpcUrl: config.publicRpcUrl,
          explorer: config.explorer, admin: token?.admin ?? null, devFaucet: !!(config.devRpcProxy && config.chainId !== 4663), announceTtl: 86400, startBlock: config.startBlock || null, deployTx: meta.get(db, "deployTx") });
        if (path === "/api/stats") return send(req, res, 200, stats());
        if (path === "/api/token-info") {
          if (!token) return send(req, res, 200, { ca: null });
          try { return send(req, res, 200, await token.info()); } catch (e) { if (e?.busy) throw e; return send(req, res, 503, { error: "chain not reachable right now" }); }
        }
        if (path === "/api/admin/check-buy" || path === "/api/admin/check-burn") {
          if (!token) return send(req, res, 404, { error: "not found" });
          if (limited(ip, "admincheck", 30)) return send(req, res, 429, { error: "slow down" }, { "retry-after": "60" });
          const h = String(u.searchParams.get("tx") || "");
          const o = path.endsWith("buy") ? await token.checkBuy(h) : await token.checkBurn(h);
          return send(req, res, o.error ? 400 : 200, o);
        }
        if (path === "/api/gas") {
          if (!gasCache || Date.now() - gasCache.t > 30_000) {
            const wei = await Promise.race([ctx.rpc.call("eth_gasPrice"), new Promise((r) => setTimeout(() => r(null), 4000))]).catch(() => null);
            if (wei != null) gasCache = { t: Date.now(), wei: BigInt(wei).toString() };
          }
          if (!gasCache) return send(req, res, 503, { error: "gas price unavailable right now" });
          const eth = assets.get(NATIVE)?.usd ?? null;
          // gas used by each call, measured on a local node (see contracts tests); L1 data fee not included
          return send(req, res, 200, { gasPriceWei: gasCache.wei, ethUsd: eth, gasUsed: { depositAndCommit: 98000, deposit: 39000, seal: 46000, announce: 100000, execute: 104000 }, at: gasCache.t });
        }
        if (path === "/api/activity") { const o = activity(u); return send(req, res, o.status || 200, o.body); }
        if (path === "/api/assets") { const o = assetList(u); return send(req, res, 200, o.body); }
        if (path === "/api/series") { const o = series(u); return send(req, res, 200, o.body); }
        let m;
        if ((m = /^\/api\/account\/(0x[0-9a-fA-F]{40})$/.exec(path))) { const o = await account(m[1]); return send(req, res, 200, o.body); }
        if ((m = /^\/api\/wallet\/(0x[0-9a-fA-F]{40})$/.exec(path))) {
          if (limited(ip, "wallet", 30)) return send(req, res, 429, { error: "slow down" }, { "retry-after": "60" });
          try { return send(req, res, 200, await walletCheck(m[1])); } catch { return send(req, res, 503, { error: "chain not reachable right now" }); }
        }
        if ((m = /^\/api\/feed\/(0x[0-9a-fA-F]{40})(?:\.xml)?$/.exec(path))) {
          const body = feed(m[1]);
          res.writeHead(200, { "content-type": "application/atom+xml; charset=utf-8", "cache-control": "public, max-age=60", "access-control-allow-origin": "*", ...SEC });
          return res.end(body);
        }
        if ((m = /^\/api\/token\/(0x[0-9a-fA-F]{40})$/.exec(path))) {
          if (limited(ip, "token", 10)) return send(req, res, 429, { error: "slow down" }, { "retry-after": "60" });
          const t = await assets.ensure(m[1]);
          return t ? send(req, res, 200, { address: t.address, symbol: t.symbol, name: t.name, decimals: t.decimals, logo: t.logo, kind: t.kind, priceUsd: r(t.usd) })
            : send(req, res, 404, { error: "not an ERC-20 on this chain" });
        }
        if (path === "/api/stream") {
          if (sse.size > 2000 || (sseByIp.get(ip) ?? 0) >= 4) return send(req, res, 503, { error: "busy" });
          sseByIp.set(ip, (sseByIp.get(ip) ?? 0) + 1);
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", ...SEC, "x-accel-buffering": "no" });
          res.write(": hi\n\n");
          sse.add(res);
          req.on("close", () => { sse.delete(res); const n = (sseByIp.get(ip) ?? 1) - 1; if (n > 0) sseByIp.set(ip, n); else sseByIp.delete(ip); });
          return;
        }
        return send(req, res, 404, { error: "not found" });
      } catch (e) {
        if (e?.busy) return send(req, res, 503, { error: "busy, try again in a moment" }, { "retry-after": "5" });
        log(`api ${path}: ${e.stack || e.message}`);
        return send(req, res, 500, { error: "internal error" });
      }
    }
    try {
      if (await serveStatic(req, res, path)) return;
    } catch (e) { log(`static ${path}: ${e.message}`); }
    const html = await readFile(join(config.webDir, "404.html")).catch(() => null);
    if (html && /text\/html/.test(String(req.headers.accept || ""))) { res.writeHead(404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": CSP, ...SEC }); return res.end(html); }
    send(req, res, 404, { error: "not found" });
  }

  const server = http.createServer((req, res) => { handle(req, res).catch((e) => { log(e.stack); try { res.writeHead(500); res.end(); } catch {} }); });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  return { server, stats, account, handle };
}
