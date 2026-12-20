// Live crypto feeds for the Crypto page (scripts/lib/cryptoviews.js): free public data only, read-only, no keys, no orders.
//   get()      cached JSON/text fetch with a timeout; every source's last success, lag and error kept in `health`
//   stream     one Binance USD-M WebSocket: aggTrade for each symbol (real aggressor side) and !forceOrder@arr (liquidations)
//   samplers   order book every 10 s (heatmap), cross-venue quotes every 30 s
// Everything lives in memory and starts empty when the desk starts: the page says "since HH:MM" instead of inventing history.
// shortcut: Binance pushes at most one liquidation per symbol per second, so liquidation totals are a floor, not a census.
const M = require("./cryptomath");

const SYMS = {
  BTCUSDT: { coin: "BTC", step: 5, big: 250000, cg: "bitcoin", cb: "BTC-USD", kr: "XXBTZUSD", krq: "XBTUSD", okx: "BTC-USDT", hl: "BTC", deribit: "BTC" },
  ETHUSDT: { coin: "ETH", step: 0.5, big: 100000, cg: "ethereum", cb: "ETH-USD", kr: "XETHZUSD", krq: "ETHUSD", okx: "ETH-USDT", hl: "ETH", deribit: "ETH" },
  SOLUSDT: { coin: "SOL", step: 0.02, big: 50000, cg: "solana", cb: "SOL-USD", kr: "SOLUSD", krq: "SOLUSD", okx: "SOL-USDT", hl: "SOL", deribit: null },
};
const health = {}; // source -> { ok, at, ms, error }
const cache = new Map();

function get(src, url, ttl, { text = false, body = null } = {}) {
  const key = body ? url + body : url, hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.p;
  const t0 = Date.now();
  const p = fetch(url, { method: body ? "POST" : "GET", body, headers: { "user-agent": "Mozilla/5.0 trading-desk", ...(body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(15000) })
    .then(async r => { if (!r.ok) throw new Error(`${src} answered ${r.status}`); const t = await r.text(); return text ? t : JSON.parse(t); })
    .then(v => { health[src] = { ok: true, at: Date.now(), ms: Date.now() - t0 }; return v; },
      e => { health[src] = { ok: false, at: Date.now(), ms: Date.now() - t0, error: String(e.message).slice(0, 140) }; cache.delete(key); throw e; });
  cache.set(key, { at: Date.now(), p });
  return p;
}
const soft = p => p.catch(e => ({ error: e.message }));

// ---- the WebSocket ----------------------------------------------------------------------------------
const KEEP_MIN = 6 * 60; // minutes of footprint cells kept per symbol
const S = { started: null, ws: { state: "off", since: null, lastAt: null, reconnects: 0, msgs: 0 }, liq: [], sym: {} };
for (const s of Object.keys(SYMS)) S.sym[s] = { cells: {}, ohlc: {}, tape: [], big: [], gaps: [], lastId: null, missing: 0, acc: { buy: 0, sell: 0, pq: 0, q: 0 }, snaps: [], raw: null, quarantined: 0, xven: [], secs: new Map() };
let ws = null, downAt = null, tries = 0, timers = [];

function onTrade(sym, d) {
  const X = S.sym[sym], tr = { t: d.T, p: +d.p, q: +d.q, m: d.m, id: d.a };
  if (!(tr.p > 0 && tr.q > 0)) return; // malformed: dropped
  if (X.lastId != null && tr.id <= X.lastId) return; // duplicate or replay
  if (X.lastId != null && tr.id > X.lastId + 1) X.missing += tr.id - X.lastId - 1;
  X.lastId = tr.id;
  M.addTrade(X.cells, tr, SYMS[sym].step);
  M.addSecond(X.secs, tr); // 1-second candles for the chart and price alerts
  const min = Math.floor(tr.t / 60000) * 60000, o = X.ohlc[min];
  if (!o) X.ohlc[min] = [tr.p, tr.p, tr.p, tr.p]; else { o[1] = Math.max(o[1], tr.p); o[2] = Math.min(o[2], tr.p); o[3] = tr.p; }
  const n = tr.p * tr.q, a = X.acc; a[tr.m ? "sell" : "buy"] += n; a.pq += n; a.q += tr.q;
  X.tape.push(tr); if (X.tape.length > 300) X.tape.shift();
  if (n >= SYMS[sym].big) { X.big.push({ ...tr, usd: n }); if (X.big.length > 300) X.big.shift(); }
}
function onLiq(o) {
  const usd = +o.ap * +o.z;
  if (!(usd > 0)) return;
  S.liq.push({ t: o.T, sym: o.s, side: o.S === "SELL" ? "long" : "short", price: +o.ap, qty: +o.z, usd }); // a forced SELL closes a long
  if (S.liq.length > 3000) S.liq.shift();
}
function connect() {
  const streams = [...Object.keys(SYMS).map(s => `${s.toLowerCase()}@aggTrade`), "!forceOrder@arr"].join("/");
  // The old wss://fstream.binance.com/stream path still accepts the connection but sends nothing (seen 2026-12-05).
  try { ws = new WebSocket(`wss://fstream.binance.com/market/stream?streams=${streams}`); } catch (e) { S.ws.state = "down"; S.ws.error = e.message; return retry(); }
  S.ws.state = "connecting";
  const sock = ws;
  ws.onopen = () => {
    S.ws = { ...S.ws, state: "live", since: Date.now(), error: null }; tries = 0;
    for (const X of Object.values(S.sym)) for (let m = Math.floor((downAt || Date.now()) / 60000) * 60000; m <= Date.now(); m += 60000) X.gaps.push(m); // feed was down (or just started): those minutes are partial, not quiet
    downAt = null;
  };
  ws.onmessage = e => {
    S.ws.lastAt = Date.now(); S.ws.msgs++;
    let m; try { m = JSON.parse(e.data); } catch { return; }
    const d = m?.data; if (!d) return;
    if (d.e === "aggTrade" && S.sym[d.s]) onTrade(d.s, d);
    else if (d.e === "forceOrder" && d.o) onLiq(d.o);
  };
  ws.onclose = ws.onerror = () => { if (sock !== ws || S.ws.state === "down") return; S.ws.state = "down"; downAt ||= Date.now(); try { sock.close(); } catch {} retry(); }; // a replaced socket closing late is ignored
}
function retry() { const wait = Math.min(60000, 1000 * 2 ** tries++) * (0.5 + Math.random()); S.ws.reconnects++; setTimeout(connect, wait); }

// ---- samplers -----------------------------------------------------------------------------------------
async function sampleBook(sym) {
  const X = S.sym[sym], step = SYMS[sym].step;
  try {
    const d = await get("binance futures", `https://fapi.binance.com/fapi/v1/depth?symbol=${sym}&limit=1000`, 0);
    const bids = d.bids.map(([p, q]) => [+p, +q]), asks = d.asks.map(([p, q]) => [+p, +q]);
    const book = M.bucketBook(bids, asks, step);
    if (!book || !bids.length || !asks.length) { X.quarantined++; return; }
    const bid = bids[0][0], ask = asks[0][0], mid = (bid + ask) / 2, a = X.acc;
    const keep = Object.entries(book).filter(([k]) => Math.abs(k - mid) / mid <= 0.012).map(([k, v]) => [+k, Math.round(v)]);
    X.raw = { t: d.T || Date.now(), bids, asks, mid };
    X.snaps.push({ t: d.T || Date.now(), mid, bid, ask, book: keep, buy: Math.round(a.buy), sell: Math.round(a.sell), vwap: a.q ? a.pq / a.q : null });
    X.acc = { buy: 0, sell: 0, pq: 0, q: 0 };
    if (X.snaps.length > 360) X.snaps.shift();
  } catch { /* health already says why */ }
}
const FEES = { "Binance spot": 0.001, "Coinbase": 0.006, "Kraken": 0.004, "Bybit spot": 0.001, "OKX spot": 0.001, "Binance perp": 0.0005, "Hyperliquid perp": 0.00045 };
async function sampleVenues() {
  const syms = Object.keys(SYMS), now = Date.now();
  const [bs, bf, kr, ...rest] = await Promise.all([
    soft(get("binance spot", `https://api.binance.com/api/v3/ticker/bookTicker?symbols=${encodeURIComponent(JSON.stringify(syms))}`, 0)),
    soft(get("binance futures", "https://fapi.binance.com/fapi/v1/ticker/bookTicker", 0)),
    soft(get("kraken", `https://api.kraken.com/0/public/Ticker?pair=${syms.map(s => SYMS[s].krq).join(",")},USDTZUSD,USDCUSD`, 0)),
    ...syms.flatMap(s => [soft(get("coinbase", `https://api.exchange.coinbase.com/products/${SYMS[s].cb}/ticker`, 0)), soft(get("bybit", `https://api.bybit.com/v5/market/tickers?category=spot&symbol=${s}`, 0)),
      soft(get("okx", `https://www.okx.com/api/v5/market/ticker?instId=${SYMS[s].okx}`, 0)), soft(get("hyperliquid", "https://api.hyperliquid.xyz/info", 0, { body: JSON.stringify({ type: "l2Book", coin: SYMS[s].hl }) }))])]);
  const K = kr?.result || {}, fx = { USDT: K.USDTZUSD ? (+K.USDTZUSD.b[0] + +K.USDTZUSD.a[0]) / 2 : null, USDC: K.USDCUSD ? (+K.USDCUSD.b[0] + +K.USDCUSD.a[0]) / 2 : null };
  syms.forEach((s, i) => {
    const [cb, by, ok, hl] = rest.slice(i * 4, i * 4 + 4), q = [], add = (venue, type, bid, ask, quote, at) => q.push({ venue, type, bid: +bid, ask: +ask, quote, at: at || now, fee: FEES[venue] });
    const b1 = Array.isArray(bs) && bs.find(x => x.symbol === s); if (b1) add("Binance spot", "spot", b1.bidPrice, b1.askPrice, "USDT");
    const k = K[SYMS[s].kr]; if (k) add("Kraken", "spot", k.b[0], k.a[0], "USD");
    if (cb && !cb.error) add("Coinbase", "spot", cb.bid, cb.ask, "USD", Date.parse(cb.time));
    const y = by?.result?.list?.[0]; if (y) add("Bybit spot", "spot", y.bid1Price, y.ask1Price, "USDT", +by.time);
    const o = ok?.data?.[0]; if (o) add("OKX spot", "spot", o.bidPx, o.askPx, "USDT", +o.ts);
    const f = Array.isArray(bf) && bf.find(x => x.symbol === s); if (f) add("Binance perp", "perp", f.bidPrice, f.askPrice, "USDT", f.time);
    if (hl?.levels) add("Hyperliquid perp", "perp", hl.levels[0][0]?.px, hl.levels[1][0]?.px, "USDC", hl.time);
    const spot = M.venues(q.filter(x => x.type === "spot"), fx, now), perp = M.venues(q.filter(x => x.type === "perp"), fx, now);
    for (const r of perp.rows) if (!r.out && spot.ref) r.devBps = (r.midUsd - spot.ref) / spot.ref * 1e4; // perps against the spot reference: a basis, not an arbitrage
    const X = S.sym[s]; X.xven.push({ t: now, fx, ref: spot.ref, rows: [...spot.rows, ...perp.rows], best: spot.best });
    if (X.xven.length > 240) X.xven.shift();
  });
}
function prune() {
  const cut = Date.now() - KEEP_MIN * 60000;
  for (const X of Object.values(S.sym)) { for (const k of Object.keys(X.cells)) if (+k < cut) { delete X.cells[k]; delete X.ohlc[k]; } X.gaps = X.gaps.filter(g => g >= cut); const sc = Date.now() - 2 * 36e5; for (const t of X.secs.keys()) { if (t >= sc) break; X.secs.delete(t); } }
  const lc = Date.now() - 864e5; while (S.liq.length && S.liq[0].t < lc) S.liq.shift();
  if (S.ws.state === "live" && S.ws.lastAt && Date.now() - S.ws.lastAt > 90000) { S.ws.state = "down"; downAt ||= S.ws.lastAt; try { ws.close(); } catch {} retry(); } // silent socket: reconnect
}

function start() {
  if (S.started) return;
  S.started = Date.now();
  connect();
  const books = () => Object.keys(SYMS).forEach((s, i) => setTimeout(() => sampleBook(s), i * 700));
  books(); sampleVenues().catch(() => {});
  timers = [setInterval(books, 10000), setInterval(() => sampleVenues().catch(() => {}), 30000), setInterval(prune, 60000)];
  for (const t of timers) t.unref?.();
}
function stop() { for (const t of timers) clearInterval(t); timers = []; try { ws?.close(); } catch {} S.started = null; }

module.exports = { SYMS, S, health, get, soft, start, stop, FEES, onTrade, onLiq };
