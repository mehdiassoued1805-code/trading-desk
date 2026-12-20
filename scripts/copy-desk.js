// The Copy Bot: a paper book that copies chosen Solana wallets, with a phone page.
//   node scripts/copy-desk.js        then open http://<this PC>:8125/ (phone on the same Wi-Fi)
// PAPER ONLY. It reads public data (the Solana network's public node, DexScreener prices,
// kolscan.io's public leaderboard for names) and keeps pretend money in data/copy/. It has
// no wallet key and no way to sign or send a transaction.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const B = require("./lib/copybook");
const { writeJson, readJson, appendLine } = require("./lib/store");
const control = require("./lib/control");
const registry = require("./registry");
const { rowStats } = require("./lib/stats");

const ROOT = path.join(__dirname, ".."), DIR = path.join(ROOT, "data", "copy"), FILE = path.join(DIR, "state.json"), TRADES = path.join(DIR, "trades-proven.jsonl");
const TRIAL = "copy|proven-shadow"; // rebuilt Dec 12; the old account's copies stay in trades-onchain.jsonl (copy|ranked-onchain)
const PORT = 8125, RPC = "https://api.mainnet-beta.solana.com", WS = "wss://api.mainnet-beta.solana.com";
const log = text => console.log(`${new Date().toLocaleString()} ${text}`);
const wait = ms => new Promise(r => setTimeout(r, ms));
const get = async (url, opt = {}) => { const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(12000) }); if (!r.ok) throw new Error(`${r.status} from ${new URL(url).host}`); return r; };

fs.mkdirSync(DIR, { recursive: true });
let S; try { S = { ...B.fresh(), ...readJson(FILE).value }; } catch { S = B.fresh(); }
S.rules = { ...B.fresh().rules, ...S.rules }; // rules added since the file was written
if (S.trial !== TRIAL) { // the rebuild: a new $23 account; the watched wallets, their shadow copies and the user's rules carry over
  writeJson(path.join(DIR, "state-ranked-onchain.json"), S);
  S = { ...B.fresh(23), rules: S.rules, traders: S.traders, ghost: S.ghost, dropped: S.dropped, trial: TRIAL };
}
S.ghost ??= { ...B.fresh(1e9), closed: S.closed.slice() }; // the shadow book, started from the copies made so far
const G = S.ghost, ghostRules = () => { G.rules = { ...S.rules, fixedUsd: Math.max(1, B.equityOf(S) * S.rules.sizePct / 100), maxOpen: 500, stopAtPct: null }; G.paused = false; };
ghostRules();
const net = { live: false, since: null, seen: 0, lastTrade: null, pricesAt: null, error: null };
const lastQ = {}; // coin -> its latest quote, for the page
S.curves = {}; const curves = S.curves; let solUsd = 0; // coin -> its pump.fun launch-curve account; the SOL price in dollars
let dirty = true, lastMsg = Date.now(), ticking = false;
const save = () => { dirty = false; try { writeJson(FILE, S); } catch (e) { dirty = true; log(`save failed (${e.code || e.message}), will retry`); } }; // a sync program can hold the file for a moment
const closed = list => { for (const t of list) try { appendLine(TRADES, t); } catch (e) { log(`trade log failed: ${e.message}`); } };

// ---------- prices: DexScreener, the Solana pool with the most money in it ----------
async function quotes(mints) {
  const out = {};
  for (let i = 0; i < mints.length; i += 30) {
    try {
      const j = await (await get(`https://api.dexscreener.com/latest/dex/tokens/${mints.slice(i, i + 30).join(",")}`)).json();
      for (const p of j.pairs || []) {
        // DexScreener keeps a coin's pump.fun entry frozen at its price when it left the curve, while the real pool moves on;
        // using it booked impossible wins (GRIM sold at 13x its real price). Curve coins are priced from the chain below.
        // Only pairs quoted in SOL, USDC or USDT: a pool against some other token can report any dollar price and depth,
        // and on Nov 21-22 such quotes booked shadow copies at thousands of times their real price (FIONA, CLAUDIA, neet).
        if (p.chainId !== "solana" || !p.priceUsd || p.dexId === "pumpfun" || !B.MONEY.has(p.quoteToken?.address)) continue;
        const m = p.baseToken.address, mc = p.marketCap ?? p.fdv ?? null, was = out[m], t5 = (p.txns?.m5?.buys || 0) + (p.txns?.m5?.sells || 0);
        const liq = p.liquidity?.usd || 0;
        out[m] = { ...(!was || liq > was.liq ? { price: +p.priceUsd, liq, symbol: p.baseToken.symbol, mc } : was), trades5: (was?.trades5 || 0) + t5 }; // trades in the last 5 minutes, all its markets
      }
      if (out[B.WSOL]) solUsd = out[B.WSOL].price;
      net.pricesAt = Date.now();
    } catch (e) { net.error = `prices: ${e.message}`; }
  }
  // Coins still on the launch curve: the price straight from the chain, fresher than any price site and there
  // from the first second, when DexScreener has not listed the coin yet.
  const cm = mints.filter(m => curves[m]);
  if (cm.length && solUsd) {
    try {
      const v = (await rpc("getMultipleAccounts", [cm.map(m => curves[m]), { encoding: "base64", commitment: "processed" }])).value;
      cm.forEach((m, i) => { const buf = v[i]?.owner === B.PUMP ? Buffer.from(v[i].data[0], "base64") : null, c = B.curveQuote(buf, solUsd);
        if (c) out[m] = { ...c, symbol: out[m]?.symbol || lastQ[m]?.symbol || null, trades5: out[m]?.trades5 ?? lastQ[m]?.trades5 };
        else if (buf?.[48]) delete curves[m]; }); // moved to a pool: DexScreener prices it from here
      net.pricesAt = Date.now();
    } catch (e) { net.error = `curve: ${e.message}`; }
  }
  Object.assign(lastQ, out);
  return out;
}

// ---------- the watcher: each trader's wallet on the public node's live feed ----------
// A well-known wallet is named in thousands of other people's transactions (dust, look-alike
// swaps), far more than the free node lets anyone fetch. So the bot watches the wallet's own SOL
// balance: it only moves by a real amount when the trader pays for a coin or is paid for one.
// shortcut: a swap paid in a stablecoin with a tiny fee moves SOL too little to be seen; a paid
// node (a transaction stream filtered by signer) would catch those.
const MOVE = 100000; // lamports (0.0001 SOL): above dust, below any real trade
async function rpc(method, params) {
  for (let k = 0; ; k++) {
    try { const j = await (await get(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json(); if (j.error) throw new Error(j.error.message); return j.result; }
    catch (e) { if (k >= 3 || !/^429/.test(e.message)) throw e; await wait(1500 * (k + 1)); } // the node asks to slow down
  }
}
const queue = [], bal = {}; let busy = false;
async function drain() { // one balance move at a time: find the trader's transaction in that slot and read it
  if (busy) return; busy = true;
  while (queue.length) {
    const { trader, slot, at } = queue.shift();
    try {
      let sigs = [];
      for (let k = 0; k < 3 && !sigs.length; k++) { if (k) await wait(500); sigs = (await rpc("getSignaturesForAddress", [trader.wallet, { limit: 200, commitment: "confirmed" }])).filter(x => x.slot === slot && !x.err); }
      for (const x of sigs.slice(0, 12)) { // newest first
        let tx = null;
        for (let k = 0; k < 3 && !tx; k++) { if (k) await wait(700); tx = await rpc("getTransaction", [x.signature, { maxSupportedTransactionVersion: 1, encoding: "jsonParsed", commitment: "confirmed" }]); }
        const when = tx?.blockTime ? Math.min(tx.blockTime * 1000, at) : at;
        for (const ev of B.tradesOf(tx, trader.wallet)) if (ev.mint.endsWith("pump")) curves[ev.mint] ??= B.curveFor(ev.mint); // pump.fun coins end in "pump"
        for (const ev of B.tradesOf(tx, trader.wallet)) {
          net.lastTrade = at;
          if (ev.side === "buy") {
            const g = B.queueBuy(G, { trader: trader.name, mint: ev.mint, at: when }), r = B.rank(S).find(x => x.name === trader.name)?.active ? B.queueBuy(S, { trader: trader.name, mint: ev.mint, at: when }) : null; dirty = true;
            const due = [[G, g], [S, r]].filter(([, p]) => p && p.dueAt <= Date.now()); // no delay set: buy now, not at the next tick
            if (due.length) { const q = (await quotes([ev.mint]))[ev.mint]; if (q) for (const [book, p] of due) B.fill(book, p.id, q, Date.now()); }
          }
          else { const q = (await quotes([ev.mint]))[ev.mint]; B.leaderSold(G, { trader: trader.name, mint: ev.mint, frac: ev.frac }, q, Date.now()); closed([B.leaderSold(S, { trader: trader.name, mint: ev.mint, frac: ev.frac }, q, Date.now())].filter(Boolean)); dirty = true; }
        }
        await wait(100);
      }
    } catch (e) { net.error = `node: ${e.message}`; }
  }
  busy = false;
}
let ws = null, watched = "", alive = null;
function connect() {
  const traders = S.traders.slice(), subs = {};
  watched = traders.map(t => t.wallet).join();
  try { ws?.close(); } catch { /* already closed */ }
  if (!traders.length) { net.live = false; return; }
  const sock = ws = new WebSocket(WS);
  sock.onopen = async () => {
    net.live = true; net.since = Date.now(); net.error = null;
    traders.forEach((t, i) => sock.send(JSON.stringify({ jsonrpc: "2.0", id: i + 1, method: "accountSubscribe", params: [t.wallet, { commitment: "confirmed", encoding: "base64" }] })));
    log(`watching ${traders.length} wallets`);
    clearInterval(alive); alive = setInterval(() => { try { sock.send('{"jsonrpc":"2.0","id":0,"method":"ping"}'); } catch { /* closing */ } }, 20000); // the node hangs up after 60 quiet seconds
    for (const t of traders) { try { bal[t.wallet] ??= (await rpc("getBalance", [t.wallet, { commitment: "confirmed" }])).value; } catch { /* the first move sets it */ } }
  };
  sock.onmessage = e => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    lastMsg = Date.now();
    if (m.id) { subs[m.result] = traders[m.id - 1]; return; }
    const r = m.params?.result, trader = subs[m.params?.subscription]; if (!r?.value || !trader) return;
    net.seen++;
    const was = bal[trader.wallet]; bal[trader.wallet] = r.value.lamports;
    if (was != null && Math.abs(r.value.lamports - was) >= MOVE && queue.length < 100 && !queue.some(j => j.trader === trader && j.slot === r.context.slot)) { queue.push({ trader, slot: r.context.slot, at: Date.now() }); drain(); }
  };
  sock.onclose = () => { if (ws === sock) { net.live = false; setTimeout(() => ws === sock && connect(), 1000); } };
  sock.onerror = () => { net.error = "live feed dropped, reconnecting"; };
}

// A sale made while this was off, or one the balance watch could not see, is caught here: every
// five minutes, a copy whose trader no longer holds the coin is sold.
async function audit() {
  for (const [book, pos] of [...S.positions.map(p => [S, p]), ...G.positions.map(p => [G, p])]) {
    const t = S.traders.find(x => x.name === pos.trader); if (!t) continue;
    try {
      const v = (await rpc("getTokenAccountsByOwner", [t.wallet, { mint: pos.mint }, { encoding: "jsonParsed", commitment: "confirmed" }])).value;
      if (v.some(a => a.account.data.parsed.info.tokenAmount.uiAmount > 0) || !book.positions.includes(pos)) continue;
      const out = B.sell(book, pos, 1, (await quotes([pos.mint]))[pos.mint] || { price: pos.last }, Date.now(), `${pos.trader} no longer holds it`); if (book === S) closed([out].filter(Boolean)); dirty = true;
    } catch (e) { net.error = `node: ${e.message}`; }
    await wait(400);
  }
}

// ---------- the loop: due copies, prices, rules ----------
async function tick() {
  if (control.state().stopped) { save(); process.exit(0); } // "Stop engine" stops this too
  if (S.traders.map(t => t.wallet).join() !== watched || (net.live && Date.now() - lastMsg > 600000)) { lastMsg = Date.now(); connect(); } // new traders, or a feed gone silent
  ghostRules(); swap();
  const now = Date.now(), due = [...S.pending, ...G.pending].filter(p => p.dueAt <= now), mints = [...new Set([...S.positions, ...G.positions, ...due].map(p => p.mint).concat(B.WSOL))];
  const held = new Set(mints); if (Object.keys(curves).length > 300) for (const m in curves) if (!held.has(m)) delete curves[m];
  const q = mints.length ? await quotes(mints) : {};
  for (const book of [S, G]) for (const p of book.pending.filter(x => x.dueAt <= now)) { if (!q[p.mint] && now - p.seenAt < 60000) continue; B.fill(book, p.id, q[p.mint], Date.now()); dirty = true; } // a coin seconds old may not be priced yet: try for a minute
  const d = new Date(), at = { hour: d.getHours(), day: d.toDateString() }, before = S.equity.length, done = B.mark(S, q, Date.now(), at);
  if (B.mark(G, q, Date.now(), at).length) dirty = true;
  if (G.closed.length > 3000) G.closed.splice(0, G.closed.length - 3000); G.equity = [];
  closed(done);
  if (done.length || S.equity.length !== before || dirty) save();
}

// Once an hour: a trader benched after 10+ shadow copies is dropped for the next name on the leaderboard.
let swappedAt = Date.now();
function swap() {
  if (Date.now() - swappedAt < 3600000) return; swappedAt = Date.now();
  lookup(null).then(list => {
    for (const r of B.rank(S).filter(x => x.benched && x.n >= 10)) {
      const next = list.find(k => !S.traders.some(t => t.wallet === k.wallet) && !(S.dropped || []).includes(k.wallet)); if (!next) break;
      const k = S.traders.findIndex(t => t.name === r.name), [gone] = S.traders.splice(k, 1); (S.dropped ??= []).push(gone.wallet);
      B.addTrader(S, next.name, next.wallet, Date.now()); S.activity[0].text = `Dropped ${gone.name} (${r.n} shadow copies, ${Math.round(r.avg * 100)}% on average) · now watching ${next.name}`; dirty = true;
    }
  }).catch(() => { /* the leaderboard did not load: try next hour */ });
}

// ---------- names: kolscan.io's public leaderboard (name -> wallet) ----------
const kol = { at: 0, list: [] }; // read at most every ten minutes; an old list is better than none
async function lookup(name) {
  if (Date.now() - kol.at > 600000) {
    try {
      const html = await (await get("https://kolscan.io/leaderboard", { headers: { "user-agent": "Mozilla/5.0" } })).text();
      const re = /wallet_address\\":\\"([1-9A-HJ-NP-Za-km-z]{32,44})\\",\\"name\\":\\"([^"\\]{1,40})\\"/g, all = [];
      for (let m; (m = re.exec(html));) if (!all.some(x => x.wallet === m[1])) all.push({ wallet: m[1], name: m[2] });
      if (all.length) { kol.list = all; kol.at = Date.now(); }
    } catch (e) { if (!kol.list.length) throw e; }
  }
  return name == null ? kol.list : kol.list.find(x => x.name.toLowerCase() === name.toLowerCase());
}
async function task(text) {
  const now = Date.now(), { reply, names, top } = B.command(S, text, now), out = reply ? [reply] : [];
  if (top) { try { const add = (await lookup(null)).slice(0, top).filter(k => B.addTrader(S, k.name, k.wallet, now)); out.push(`Copying ${add.length} more from today's top ${top}: ${add.map(k => k.name).join(", ") || "all were already copied"}.`); } catch (e) { out.push(`The name list did not load (${e.message}).`); } }
  for (const n of names) {
    try { const k = await lookup(n); out.push(k ? (B.addTrader(S, k.name, k.wallet, now) ? `Copying ${k.name}.` : `Already copying ${k.name}.`) : `I can't find "${n}" on kolscan.io's leaderboard today. Send the wallet address instead.`); }
    catch (e) { out.push(`The name list did not load (${e.message}). Send the wallet address instead.`); }
  }
  save();
  return out.join(" ");
}

// ---------- what the phone page reads ----------
function view() {
  const st = rowStats(S.closed.map(t => ({ r: t.r, date: t.date }))), eq = B.equityOf(S);
  return { paper: true, now: Date.now(), equity: eq, deposit: S.deposit, cash: S.cash, rules: S.rules, net: { ...net, queue: queue.length },
    paused: S.paused, peak: S.peak, ranking: B.rank(S).map(({ name, n, avg, score, benched, active, proven }) => ({ name, n, avg, score, benched, active, proven })), shadow: { open: G.positions.length, closed: G.closed.length },
    traders: S.traders.map(t => { const mine = S.closed.filter(c => c.trader === t.name), open = S.positions.filter(p => p.trader === t.name);
      return { name: t.name, wallet: t.wallet, copies: mine.length + open.length, open: open.length, pnl: Math.round((mine.reduce((s, c) => s + c.back - c.cost, 0) + open.reduce((s, p) => s + p.qty * p.last - (p.cost - p.back), 0)) * 100) / 100, last: S.activity.find(a => a.trader === t.name) || null }; }),
    positions: S.positions.map(p => ({ symbol: p.symbol, mint: p.mint, mc: lastQ[p.mint]?.mc ?? null, trades5: lastQ[p.mint]?.trades5 ?? null, trader: p.trader, cost: p.cost, value: Math.round(p.qty * p.last * 100) / 100, back: p.back, x: p.last / p.entry, entryAt: p.entryAt, delaySec: p.delaySec })),
    pending: S.pending.map(p => ({ trader: p.trader, dueAt: p.dueAt })), activity: S.activity.slice(0, 40), curve: S.equity.slice(-300),
    stats: { n: st.n, winRate: st.winRate ?? null, mean: st.mean ?? null, t: st.t ?? null, status: st.status, needed: st.needed ?? null } };
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x"), send = (code, type, body) => { res.writeHead(code, { "content-type": type, "cache-control": "no-store" }); res.end(body); };
  try {
    if (req.method === "GET" && u.pathname === "/") return send(200, "text/html; charset=utf-8", fs.readFileSync(path.join(ROOT, "live", "copy.html")));
    if (req.method === "GET" && u.pathname === "/state.json") return send(200, "application/json", JSON.stringify(view()));
    if (req.method === "GET" && u.pathname === "/names.json") return send(200, "application/json", JSON.stringify((await lookup(null)).slice(0, 20)));
    if (req.method === "POST" && u.pathname === "/task") {
      let body = ""; for await (const c of req) { body += c; if (body.length > 2000) return send(413, "text/plain", "too long"); }
      let text = ""; try { text = String(JSON.parse(body).text || ""); } catch { return send(400, "text/plain", "send { text }"); }
      return send(200, "application/json", JSON.stringify({ reply: await task(text) }));
    }
    send(404, "text/plain", "not found");
  } catch (e) { send(500, "text/plain", e.message); }
});
server.on("error", e => { log(e.code === "EADDRINUSE" ? `Copy Bot is already running on port ${PORT}.` : `Copy Bot stopped: ${e.message}`); process.exit(e.code === "EADDRINUSE" ? 0 : 1); });

if (require.main === module) {
  // Listens on the home network so a phone on the same Wi-Fi can open it. Paper only: the page can change the pretend rules, nothing else.
  server.listen(PORT, "0.0.0.0", () => {
    log(`Copy Bot: http://localhost:${PORT}  (paper only, no orders)`);
    try { registry.register({ id: TRIAL, family: "copy-lab", note: "Rebuilt 2026-12-12 after copy|ranked-onchain lost 16.6% a copy: paper money follows a wallet only once it has 20+ shadow copies that are net positive even without its best coin (copybook PROVEN); until then the account copies nobody. Same pricing, costs and user rules as before; a new 23 dollar account. Before: Paper copy of the best-scoring Solana wallets from a shadow book of 20 (score: sum of net returns / (n + 5)); one more trader per half deposit held; stop loss per copy, account guard from its best value; started at 23 dollars (about 20 euros). Restarted 2026-11-17 after a pricing fault (frozen pump.fun quotes after migration) inflated copy|ranked; launch-curve coins now priced from the curve account on chain. Result per closed copy is the net return after assumed costs (1% fee each way, price impact, network fee)." }); } catch (e) { log(`registry: ${e.message}`); }
    connect(); setTimeout(audit, 20000); setInterval(audit, 300000); setInterval(() => { if (ticking) return; ticking = true; tick().catch(e => { net.error = e.message; }).finally(() => { ticking = false; }); }, 1000);
  });
}
module.exports = { view, quotes };
