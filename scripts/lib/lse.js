// London Strategic Edge market data (londonstrategicedge.com, free plan: 60 calls a minute, 50 GB a month).
// Read-only: candles in, nothing out. The key is LSE_KEY in the local .env and is sent only to download.londonstrategicedge.com.
const fs = require("node:fs");
const path = require("node:path");
const { parseEnv } = require("./alpaca");

const ENV = path.join(__dirname, "..", "..", ".env");
const HOST = "https://download.londonstrategicedge.com";

function key() {
  if (process.env.LSE_KEY) return process.env.LSE_KEY;
  try { return parseEnv(fs.readFileSync(ENV, "utf8")).LSE_KEY || null; } catch { return null; }
}

// Errors name the status and the API's own message only, so the key never reaches a log.
async function get(route, params = {}, { fetchImpl = fetch, raw = false } = {}) {
  const k = key(); if (!k) throw new Error("No LSE_KEY in trading-desk/.env");
  const res = await fetchImpl(`${HOST}${route}?${new URLSearchParams(params)}`, { headers: { "X-API-Key": k }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) { let m = ""; try { const j = await res.json(); m = j.message || j.error || j.detail || ""; } catch { /* not JSON */ } throw new Error(`LSE answered HTTP ${res.status}${m ? `: ${String(m).slice(0, 200)}` : ""}`); }
  return raw ? res.text() : res.json();
}

const usage = o => get("/v3/usage", {}, o);

// The desk's Yahoo-style symbols as LSE [market, symbol]. Futures are LSE's continuous contracts.
const FUT = { "ES=F": "SP500", "MES=F": "MICROSP500", "NQ=F": "NASDAQ100", "MNQ=F": "MICRONASDAQ100", "YM=F": "DOW", "RTY=F": "RUSSELL2000", "GC=F": "GOLD", "SI=F": "SILVER", "PL=F": "PLATINUM", "PA=F": "PALLADIUM", "HG=F": "COPPER",
  "CL=F": "CRUDEOIL", "BZ=F": "BRENT", "NG=F": "NATGAS", "RB=F": "GASOLINE", "HO=F": "HEATINGOIL", "ZN=F": "US10Y", "ZF=F": "US5Y", "ZT=F": "US2Y", "ZB=F": "US30Y", "6E=F": "EURUSD", "6B=F": "GBPUSD", "6J=F": "JPYUSD",
  "6A=F": "AUDUSD", "6C=F": "CADUSD", "6S=F": "CHFUSD", "6N=F": "NZDUSD", "6M=F": "MXNUSD", "ZC=F": "CORN", "ZS=F": "SOYBEANS", "ZW=F": "WHEAT", "HE=F": "LEANHOGS", "LE=F": "LIVECATTLE" };
const IDX = { "^GSPC": "SPX", "^NDX": "NDX", "^DJI": "DJI", "^RUT": "RUT", "^VIX": "VIX", "^IXIC": "COMP", "^SOX": "SOX", "^TNX": "TNX" };
function map(sym) {
  if (FUT[sym]) return ["futures", FUT[sym]];
  if (IDX[sym]) return ["indices", IDX[sym]];
  let m = /^([A-Z0-9]{2,10})-USD$/.exec(sym); if (m) return ["crypto", `${m[1]}USDT`];
  m = /^([A-Z]{3})([A-Z]{3})=X$/.exec(sym); if (m) return ["forex", `${m[1]}_${m[2]}`];
  if (/^[A-Z]{1,5}$/.test(sym)) return ["us_stocks", sym];
  return null;
}

// Candles as [unix seconds, open, high, low, close, volume] (LSE times are UTC). Ranges that end before today never change,
// so they are kept on disk in data/lse and read from there next time. One download runs at a time per key, so calls queue.
// shortcut: one cache file per symbol, timeframe and date range, never pruned; prune data/lse if it grows large.
const DIR = path.join(__dirname, "..", "..", "data", "lse");
let queue = Promise.resolve();
async function candles(market, symbol, tf, from, to, o = {}) {
  const file = path.join(DIR, `${market}_${symbol.replace(/[^A-Za-z0-9_]/g, "-")}_${tf}_${from}_${to}.json`), done = o.cache !== false && to < new Date().toISOString().slice(0, 10); // { cache: false } for callers that keep their own files
  if (done) try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* not cached yet */ }
  const job = queue.then(() => get("/v3/export", { market, symbol, timeframe: tf, from, to, format: "csv" }, { ...o, raw: true }));
  queue = job.catch(() => {});
  const rows = parseCsv(await job);
  if (done) { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(file, JSON.stringify(rows)); }
  return rows;
}
function parseCsv(csv) {
  const lines = csv.trim().split(/\r?\n/), head = lines.shift()?.replace(/"/g, "").split(",") || [], at = n => head.indexOf(n);
  const [t, o, h, l, c, v] = ["time", "open", "high", "low", "close", "volume"].map(at);
  if ([t, o, h, l, c].includes(-1)) throw new Error("LSE export has no candle columns");
  return lines.map(x => x.replace(/"/g, "").split(",")).map(x => [Date.parse(`${x[t].replace(" ", "T")}Z`) / 1000, +x[o], +x[h], +x[l], +x[c], v < 0 ? 0 : +x[v] || 0]).filter(r => r.slice(0, 5).every(Number.isFinite));
}

// US stocks come with pre- and after-market bars; the charts use the regular session only, as Yahoo's do.
const nyMins = t => { const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(t * 1000)); return +p.find(x => x.type === "hour").value * 60 + +p.find(x => x.type === "minute").value; };
const regular = (rows, mins = 0) => rows.filter(r => { const m = nyMins(r[0]); return m + mins > 570 && m < 960; }); // a bar counts if any of it is in 9:30-16:00

// The Chart Analysis shape (chartproxy.js) from LSE, for when Yahoo fails. The free key has history up to yesterday, not today.
const TF = { "1m": ["1m", 1], "5m": ["5m", 5], "15m": ["15m", 15], "1h": ["1h", 60], "4h": ["1h", 60], "1d": ["1d", 0], "1wk": ["1w", 0], "1mo": ["1mo", 0] };
const DAYS = { "5d": 7, "1mo": 31, "3mo": 92, "6mo": 183, "1y": 366, "2y": 731, "5y": 1827, "10y": 3640, max: 3640 }; // the free plan reads ten years back
async function chartBars(sym, interval, span, o) {
  const m = map(sym), tf = TF[interval]; if (!m || !tf || !DAYS[span]) return null;
  const day = d => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
  let rows = await candles(m[0], m[1], tf[0], day(DAYS[span]), day(1), o);
  if (m[0] === "us_stocks" && tf[1]) rows = regular(rows, tf[1]);
  if (!rows.length) return null;
  return { symbol: sym, interval, bars: rows, price: rows.at(-1)[4], volume: null, priceTime: null, prevClose: null, period: null, fetchedAt: Date.now(), source: "lse",
    note: `Yahoo failed: London Strategic Edge bars up to yesterday (${m[0]} ${m[1]})${m[0] === "us_stocks" ? "; volume is not the full consolidated tape" : ""}` };
}

module.exports = { key, get, usage, map, candles, parseCsv, regular, nyMins, chartBars, HOST };
