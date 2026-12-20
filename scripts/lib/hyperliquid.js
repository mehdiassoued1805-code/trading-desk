// Near real-time 5-minute bars from Hyperliquid's public info endpoint. No key, read-only:
// this file only ever asks for candles and places nothing. These are perpetual contracts
// that track an asset, not the asset itself. They trade around the clock, so Asia and
// Europe hours can run on current prices. Fills stay simulated in the desk's paper book.
const fs = require("node:fs");
const path = require("node:path");
const { TD, ROOT } = require("./deskrun");
const { writeJson } = require("./store");

const INFO = "https://api.hyperliquid.xyz/info";
const DIR = path.join(ROOT, "data", "hl");
// Index, commodity and currency perps in every window. Added Nov 12: natural gas, copper,
// platinum, EUR/USD, USD/JPY and the Nikkei 225 (all over $2M a day on Hyperliquid then).
// GOLD tracks XAU/USD and SP500 the S&P 500, but they are perpetuals, not CME futures.
const SHARED = ["xyz:XYZ100", "xyz:SP500", "xyz:JP225", "xyz:GOLD", "xyz:SILVER", "xyz:PLATINUM", "xyz:COPPER", "xyz:CL", "xyz:BRENTOIL", "xyz:NATGAS", "xyz:EUR", "xyz:JPY", "BTC", "ETH", "SOL"];
// Windows in UTC minutes, 6.5 hours each, the same length as a stock session.
const WINDOWS = {
  asia: { name: "Asia", startMin: 0, symbols: ["xyz:SKHX", "xyz:SMSN", "xyz:TSM", "xyz:KR200", "xyz:SOFTBANK", "xyz:HYUNDAI", ...SHARED] },
  europe: { name: "Europe", startMin: 480, symbols: ["xyz:ASML", "xyz:SKHX", ...SHARED] },
  // 14:30 UTC is the US open in winter (EST). In summer (EDT) the open is 13:30 UTC, so
  // this window then starts an hour after it.
  us: { name: "US", startMin: 870, symbols: SHARED },
};
const LEN = 390;
const health = { requests: 0, failures: 0, lastError: null, lastOk: null };
const fileOf = sym => path.join(DIR, `${sym.replace(/[^A-Za-z0-9.-]/g, "_")}.json`);

async function candles(coin, startTime, endTime, interval = "5m") {
  health.requests++;
  const r = await fetch(INFO, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval, startTime, endTime } }) });
  if (!r.ok) throw new Error(`Hyperliquid answered HTTP ${r.status}`);
  const j = await r.json();
  if (!Array.isArray(j)) throw new Error("Hyperliquid sent no candles");
  health.lastOk = new Date().toISOString();
  return j;
}

const dayStart = date => Date.parse(`${date}T00:00:00Z`) / 1000;
// Closed candles into per-window days. Bar minute 570 is the window's first bar, as in
// the world data. A missing candle stays missing, so a gap shows as a gap.
function toDays(rows, scale, nowSec) {
  const out = Object.fromEntries(Object.keys(WINDOWS).map(w => [w, {}])), raw = rows.map(c => ({ ts: c.t / 1000, o: +c.o, h: +c.h, l: +c.l, c: +c.c, v: +c.v }));
  for (const r of TD.cleanRows(raw).rows) {
    if (r.ts % 300 !== 0 || r.ts + 300 > nowSec) continue;
    const d = new Date(r.ts * 1000), date = d.toISOString().slice(0, 10), min = (r.ts - dayStart(date)) / 60;
    for (const [w, cfg] of Object.entries(WINDOWS)) {
      const k = min - cfg.startMin;
      if (k < 0 || k >= LEN) continue;
      (out[w][date] ||= []).push([570 + k, TD.r2(r.o * scale), TD.r2(r.h * scale), TD.r2(r.l * scale), TD.r2(r.c * scale), r.v]);
    }
  }
  return out;
}
const barStart = (w, date, m) => dayStart(date) + (WINDOWS[w].startMin + m - 570) * 60;

const store = {}; // symbol -> { symbol, scale, days: { asia: {...}, europe: {...} } }
function load(sym) {
  if (store[sym]) return store[sym];
  try { store[sym] = JSON.parse(fs.readFileSync(fileOf(sym), "utf8")); }
  catch { store[sym] = { symbol: sym, scale: null, days: {} }; }
  for (const w of Object.keys(WINDOWS)) store[sym].days[w] ||= {}; // files from before the US window
  return store[sym];
}
// The window running now, or the last one that ran.
const currentWindow = (nowSec = Date.now() / 1000) => { const min = (nowSec % 86400) / 60; return Object.keys(WINDOWS).filter(w => min >= WINDOWS[w].startMin).at(-1); };

// Pull candles and merge. A first pull takes everything Hyperliquid serves; later pulls
// take the last day. Stored sessions are kept, so history grows past its limit.
async function refresh(sym, nowSec, lookbackDays) {
  const inst = load(sym), end = Math.round(nowSec * 1000);
  const rows = await candles(sym, end - lookbackDays * 864e5, end);
  if (!rows.length) return inst;
  inst.scale ??= 100 / +rows[0].c;
  const fresh = toDays(rows, inst.scale, nowSec);
  for (const w of Object.keys(WINDOWS)) Object.assign(inst.days[w], fresh[w]);
  return inst;
}
// Real (unscaled) candles for the Chart Analysis page, in the shape of /yahoo-bars.json.
// 4h asks for 1h bars: the page builds its 4-hour candles itself, as it does for Yahoo.
const CHART_IV = { "1m": ["1m", 60], "5m": ["5m", 300], "15m": ["15m", 900], "1h": ["1h", 3600], "4h": ["1h", 3600], "1d": ["1d", 86400], "1wk": ["1w", 604800], "1mo": ["1M", 2678400] };
const chartCache = new Map();
async function chartBars(sym, interval) {
  if (!symbolsAll().includes(sym)) return { error: "not a desk Hyperliquid market" };
  const iv = CHART_IV[interval]; if (!iv) return { error: "bad interval" };
  const key = `${sym}|${interval}`, hit = chartCache.get(key);
  if (hit && Date.now() - hit.at < 4000) return hit.data;
  try {
    const end = Date.now(), rows = await candles(sym, end - 1500 * iv[1] * 1000, end, iv[0]);
    const bars = rows.map(c => [c.t / 1000, +c.o, +c.h, +c.l, +c.c, +c.v]);
    const data = { symbol: sym, interval, bars, price: bars.at(-1)?.[4] ?? null, priceTime: bars.at(-1)?.[0] ?? null, volume: null, prevClose: null, period: null, fetchedAt: end };
    chartCache.set(key, { at: Date.now(), data });
    return data;
  } catch (e) { return hit?.data ?? { error: e.message }; }
}
const save = sym => writeJson(fileOf(sym), store[sym]);
const symbolsAll = () => [...new Set(Object.values(WINDOWS).flatMap(w => w.symbols))];

let lastBoundary = null, backfilled = false;
const settled = new Set();

// Called every 30 seconds. Works once per 5-minute bar, just after the bar closes.
async function tick(desk) {
  const now = Date.now() / 1000, boundary = Math.floor(now / 300);
  if (boundary === lastBoundary || now % 300 < 8) return;
  lastBoundary = boundary;
  const date = new Date(now * 1000).toISOString().slice(0, 10), min = (now - dayStart(date)) / 60;
  const active = Object.entries(WINDOWS).filter(([, c]) => min >= c.startMin && min < c.startMin + LEN + 15);
  if (backfilled && !active.length) return;
  for (const sym of backfilled ? [...new Set(active.flatMap(([, c]) => c.symbols))] : symbolsAll()) {
    try { await refresh(sym, now, backfilled ? 1 : 20); if (!backfilled) save(sym); }
    catch (e) { health.failures++; health.lastError = { at: new Date().toISOString(), message: `${sym}: ${e.message}` }; }
    await new Promise(r => setTimeout(r, 150));
  }
  backfilled = true;
  for (const [w, c] of active) {
    const open = min < c.startMin + LEN, finished = !open, list = c.symbols.map(load).filter(x => x.scale).map(x => ({ symbol: x.symbol, days: x.days[w] }));
    const stamps = Object.fromEntries(list.map(x => [x.symbol, { [date]: Object.fromEntries((x.days[date] || []).map(b => [b[0], barStart(w, date, b[0])])) }]));
    desk.stepHL({ win: w, name: c.name, date, list, stamps, open, finished, nowSec: now });
    if (finished && !settled.has(`${w}|${date}`)) { settled.add(`${w}|${date}`); c.symbols.forEach(save); }
  }
}

module.exports = { WINDOWS, LEN, INFO, candles, chartBars, toDays, barStart, refresh, load, save, symbolsAll, currentWindow, tick, health };
