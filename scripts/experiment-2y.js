// Experiment y: every strategy the desk has that can run on the TenTrade demo's bars, on the same two years
// (entries from 2024-12-01 to the newest bar), the user's request on Nov 30. Each strategy's own tested code,
// unchanged (experiments j, q, u, v, w, x and the opening-range test); only the window is new.
// The terminal keeps 100,000 bars a chart, so M5 starts about 2025-07 and M1 has only months: those cells say
// where they really start. Not here: the gold candle robots (ticks), the Copy Bot (no history), stock-pool setups.
//   node scripts/experiment-2y.js
//   node scripts/experiment-2y.js vwap   only the cells whose id has "vwap", as new trials (exp-y2|...), merged into
//   exp-y.json: how a cell is rerun after a bug fix (the VWAP scalp's second target, Dec 2) without touching the rest.
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { bars, MARKETS, VARIANTS: TJR } = require("./experiment-tjr");
const { trades: deskTrades } = require("./experiment-timeframes");
const { trendTrades } = require("./experiment-trend");
const I = require("./experiment-ideas");
const { vwapScalp } = require("./experiment-vwap");
const C = require("./experiment-cost");
for (const f of ["core", "strategies", "tjr"]) require(path.join(__dirname, "..", "src", f + ".js"));
const TD = globalThis.TD;
const ROOT = path.join(__dirname, "..");
const FROM = Date.UTC(2024, 11, 1) / 1000;
const US = ["US500.c", "USTEC.c", "DJ30.c"], INDICES = ["US500.c", "USTEC.c", "DJ30.c", "DE40.c", "JP225.c", "HK50.c", "ES35.c"];
const TREND = ["USTEC.c", "JP225.c", "ES35.c", "DJ30.c", "DE40.c", "HK50.c", "XAUUSD", "UKOIL.c", "USOIL.c", "Chainlink", "LTCUSD", "BTCUSD", "Ethereum", "USDZAR", "USDNOK", "USDSEK", "EURNOK", "USDJPY"];
const COUNT = { M5: 99000, M15: 99000, H1: 30000, H4: 10000, D1: 2000 };
const HTF = { H1: 3600, H4: 14400 };

// The opening-range test of Nov 26 (QuantPad ad): long on a 15-minute close above the first 15-minute candle of
// the New York session, stop at its low, target 1R, out at the 16:00 close; the entry candle's spread paid.
function orb(raw) {
  const out = [], days = {};
  for (const b of raw) { const n = TD.nyTime(b[0]); (days[n.day] ||= []).push([n.min, b]); }
  for (const list of Object.values(days)) {
    const first = list.find(([m]) => m === 570)?.[1]; if (!first) continue;
    const hi = first[2], lo = first[3], day = list.filter(([m]) => m > 570 && m < 960).map(x => x[1]);
    const k = day.findIndex(b => b[4] > hi); if (k < 0 || k + 1 >= day.length) continue;
    const e = day[k + 1], entry = e[1], risk = entry - lo; if (!(risk > 0)) continue;
    const target = entry + risk, cost = (e[6] || 0) / risk; let r = null;
    for (const b of day.slice(k + 1)) { if (b[3] <= lo) { r = -1; break; } if (b[2] >= target) { r = 1; break; } }
    if (r == null) r = (day.at(-1)[4] - entry) / risk;
    out.push({ t: e[0], r: r - cost, cost });
  }
  return out;
}
// GoldTrend (experiment q's rule): an hour closing beyond its last 100 hours, out on a close 2 ATR back from the best.
function goldTrend(raw) {
  const spread = raw.map(b => b[6] || 0).sort((a, b) => a - b)[raw.length >> 1];
  return C.slow(C.resample(raw, 60), { kind: "breakout", len: 100, k: 2, way: 1 }, { long: -0.63, short: 0, per: 3567 }, spread).map(x => ({ t: x.t, r: x.r, cost: x.r ? spread * x.r / x.usd : 0 })); // usd / r is the distance risked
}

const CELLS = [];
const add = (id, family, tf, markets, unit, fn) => CELLS.push({ id, family, tf, markets, unit, fn });
for (const m of TD.STRATEGIES.filter(s => !s.needsSession)) for (const tf of ["M5", "M15", "H1", "H4", "D1"]) add(`desk ${m.id}|${tf}`, "desk 5-minute alerts", tf, MARKETS, "R", raw => deskTrades(m, raw));
for (const v of TJR.filter(v => v.exec !== "M1")) add(`tjr ${v.id}`, "TJR", v.exec, MARKETS, "R", (raw, sym, get) => TD.tjr(raw, get(sym, v.htf), HTF[v.htf], { killzone: v.killzone, entry: v.entry }).trades);
add("trend follower|H1", "trend forward test", "H1", TREND, "R", raw => trendTrades(raw).map(x => ({ ...x, cost: x.costR })));
add("trend follower|D1", "trend forward test", "D1", TREND, "R", raw => trendTrades(raw).map(x => ({ ...x, cost: x.costR })));
add("rsi2|D1", "RSI(2) forward test", "D1", INDICES, "%", (raw, sym) => I.rsi2(raw, sym));
add("intraday momentum|M5", "ideas", "M5", US, "%", raw => I.intradayMomentum(raw, 300));
add("intraday momentum|M15", "ideas", "M15", US, "%", raw => I.intradayMomentum(raw, 900));
add("overnight|M15", "ideas", "M15", US, "%", (raw, sym) => I.overnight(raw, 900, sym));
add("supertrend|H1", "ideas", "H1", MARKETS, "%", raw => I.supertrend(raw));
add("supertrend|H4", "ideas", "H4", MARKETS, "%", raw => I.supertrend(raw));
for (const s of ["cash", "globex"]) for (const vp of [false, true]) add(`vwap scalp|M5|${s}|${vp ? "with profile" : "vwap only"}`, "VWAP scalper", "M5", ["US500.c", "USTEC.c", "DJ30.c", "XAUUSD"], "R", raw => vwapScalp(raw, { session: s, vp, step: 300 }));
add("opening range US500|M15", "opening range (QuantPad)", "M15", ["US500.c"], "R", raw => orb(raw));
add("gold trend breakout|H1", "GoldTrend robot", "H1", ["XAUUSD"], "R", raw => goldTrend(raw));

const TRIAL = {
  family: "experiment",
  hypothesis: "On the same two years (Dec 2024 to Nov 2026), some strategy the desk has earns more than its costs on the TenTrade demo's prices.",
  rule: "Each strategy's own code unchanged: src/strategies.js all-day methods via experiment-timeframes trades() (M5-D1), TJR via src/tjr.js (experiment u's M5/M15 versions), the trend follower (experiment j), RSI(2), intraday momentum, overnight and Supertrend (experiment w), the VWAP scalp (experiment x, M5), the 15-minute opening range on US500 (Nov 26 test) and GoldTrend's hourly breakout (experiment q's rule). Only trades entered from 2024-12-01 count; M5 cells start where the broker's 100,000 bars start.",
  metric: "Mean a trade after spread (R, or % of price for experiment w's ideas), pooled over each cell's markets, older and newer half by entry time, with t.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more. About 50 cells are tried: one may pass by luck, so promising earns a forward demo test only.",
};
const stats = a => { const n = a.length, avg = n ? a.reduce((s, x) => s + x.r, 0) / n : 0, sd = n > 1 ? Math.sqrt(a.reduce((s, x) => s + (x.r - avg) ** 2, 0) / (n - 1)) : 0;
  return { n, avg: +avg.toFixed(3), t: sd ? +(avg / (sd / Math.sqrt(n))).toFixed(2) : 0, win: n ? Math.round(a.filter(x => x.r > 0).length / n * 100) : 0, cost: n ? +(a.reduce((s, x) => s + (x.cost || 0), 0) / n).toFixed(3) : 0 }; };
function verdict(trades) {
  const all = [...trades].sort((a, b) => a.t - b.t), h = Math.floor(all.length / 2), older = stats(all.slice(0, h)), newer = stats(all.slice(h));
  return { all: stats(all), older, newer, promising: older.n >= 100 && newer.n >= 100 && older.avg > 0 && newer.avg > 0 && newer.t >= 2 };
}

function getter(count = COUNT) {
  const cache = {};
  return (sym, tf) => { const k = `${sym}|${tf}`; if (!(k in cache)) { try { cache[k] = bars(sym, tf, count[tf]); } catch (e) { console.log(sym, tf, e.message); cache[k] = []; } } return cache[k]; };
}
// Every trade a cell entered from FROM on, with its spread cost (same unit as r).
function collect(c, get, from = FROM, warm = 0) {
  const all = []; let start = Infinity;
  for (const sym of c.markets) {
    const raw = get(sym, c.tf); if (!raw.length) continue;
    start = Math.min(start, raw[0][0]);
    all.push(...c.fn(raw, sym, get).filter(x => x.t >= Math.max(from, raw[0][0] + warm)).map(x => ({ t: x.t, r: x.r, cost: x.cost ?? x.costR ?? 0, sym })));
  }
  return { all, start };
}

function main(only = process.argv[2]) {
  const cells = only ? CELLS.filter(c => c.id.includes(only)) : CELLS, pre = only ? "exp-y2" : "exp-y", file = path.join(ROOT, "data", "shadow", "exp-y.json");
  if (!cells.length) throw new Error(`no cell matches "${only}"`);
  for (const c of cells) registry.register({ id: `${pre}|${c.id}`, ...TRIAL });
  const get = getter();
  const out = only ? JSON.parse(fs.readFileSync(file, "utf8")) : { ran: new Date().toISOString(), from: "2024-12-01", cells: {} };
  for (const c of cells) {
    const { all, start } = collect(c, get);
    const v = verdict(all), from = new Date(Math.max(FROM, start) * 1000).toISOString().slice(0, 10);
    out.cells[c.id] = { family: c.family, tf: c.tf, unit: c.unit, from, markets: c.markets.length, ...v, ...(only && { rerun: new Date().toISOString() }) };
    registry.record(`${pre}|${c.id}`, { trades: v.all.n, avg: v.all.avg, unit: c.unit, from, older: v.older, newer: v.newer, promising: v.promising });
    console.log(`${c.id.padEnd(40)} from ${from} ${String(v.all.n).padStart(6)} trades  win ${String(v.all.win).padStart(2)}%  avg ${v.all.avg >= 0 ? "+" : ""}${v.all.avg}${c.unit} (cost ${v.all.cost})  older ${v.older.avg}  newer ${v.newer.avg} t ${v.newer.t}  ${v.promising ? "PROMISING" : ""}`);
  }
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
}

if (require.main === module) main();
module.exports = { orb, goldTrend, CELLS, verdict, stats, getter, collect };
