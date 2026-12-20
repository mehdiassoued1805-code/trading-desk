// Experiment w: four ideas from the night's search (Nov 30), each with a published record, on the
// TenTrade demo's own prices and costs. Registered before running; returns in % of price after costs.
//   intraday momentum - Gao, Han, Li & Zhou, "Market intraday momentum", J. Financial Economics 129 (2018):
//                       the return from the prior 16:00 close to 10:00 New York predicts 15:30-16:00.
//   overnight         - NY Fed staff report 917 and CEPR DP14462: index futures earn their return outside
//                       regular hours. Long the 16:00 close, out at the 09:30 open.
//   rsi2              - Connors & Alvarez, Short Term Trading Strategies That Work (2008): above the 200-day
//                       average, buy when RSI(2) < 10, out on a close above the 5-day average.
//   supertrend        - TradingView's most shared indicator (ATR 10, x3), always in, flips with the line.
//   node scripts/experiment-ideas.js   (after experiment-tjr.js and experiment-timeframes.js: they cache the bars)
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { bars, MARKETS } = require("./experiment-tjr");
for (const f of ["core", "tjr"]) require(path.join(__dirname, "..", "src", f + ".js"));
const TD = globalThis.TD;

const ROOT = path.join(__dirname, "..");
const US = ["US500.c", "USTEC.c", "DJ30.c"], INDICES = ["US500.c", "USTEC.c", "DJ30.c", "DE40.c", "JP225.c", "HK50.c", "ES35.c"];
// Overnight cost of a long, in price, read from the demo's symbols on Nov 30 (swap in points x point size).
const SWAP_LONG = { "US500.c": 0.2, "USTEC.c": 0.7, "DJ30.c": 1.0, "DE40.c": 6.0, "JP225.c": 16.0, "HK50.c": 0, "ES35.c": 0 };
const IDEAS = { "intraday momentum|M5": 1, "intraday momentum|M15": 1, "overnight|M15": 1, "rsi2|D1": 1, "supertrend|H1": 1, "supertrend|H4": 1 };
const TRIAL = {
  family: "experiment",
  hypothesis: "One of four published ideas earns more than the TenTrade demo's spread and overnight swap: intraday momentum (Gao et al. 2018), the overnight drift, Connors' RSI(2), or TradingView's Supertrend.",
  rule: "Intraday momentum: US500.c, USTEC.c, DJ30.c; side = sign of the return from the prior 16:00 New York close to 10:00; in at the 15:30 open, out at the 16:00 close. Overnight: same markets, long at the 16:00 close, out at the next 09:30 open, swap per calendar night. RSI(2): 7 index CFDs, daily, close above SMA200 and Wilder RSI(2) < 10, in at the next open, out at the open after a close above SMA5, swap per night. Supertrend: 22 markets, ATR(10) x 3, side flips when the close crosses the line, in and out at the next open. All pay the entry candle's spread once.",
  metric: "Mean return a trade in % of price after costs, pooled, older and newer half by entry time, with t.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more. Six cells are tried; promising earns a forward test only.",
};
const stats = a => { const n = a.length, avg = n ? a.reduce((s, x) => s + x.r, 0) / n : 0, sd = n > 1 ? Math.sqrt(a.reduce((s, x) => s + (x.r - avg) ** 2, 0) / (n - 1)) : 0;
  return { n, avgPct: +avg.toFixed(4), t: sd ? +(avg / (sd / Math.sqrt(n))).toFixed(2) : 0, win: n ? Math.round(a.filter(x => x.r > 0).length / n * 100) : 0, costPct: n ? +(a.reduce((s, x) => s + x.cost, 0) / n).toFixed(4) : 0 }; };
function verdict(trades) {
  const all = [...trades].sort((a, b) => a.t - b.t), h = Math.floor(all.length / 2), older = stats(all.slice(0, h)), newer = stats(all.slice(h));
  return { all: stats(all), older, newer, promising: older.n >= 100 && newer.n >= 100 && older.avgPct > 0 && newer.avgPct > 0 && newer.t >= 2 };
}
const pct = (side, a, b) => side * (b - a) / a * 100;

// Bars by New York day: { day: { min: bar } } with bar start minutes.
function byDay(raw) { const d = {}; for (const b of raw) { const n = TD.nyTime(b[0]); (d[n.day] ||= {})[n.min] = b; } return d; }
function intradayMomentum(raw, step) {
  const D = byDay(raw), days = Object.keys(D).map(Number).sort((a, b) => a - b), out = [], m = step / 60;
  for (let k = 1; k < days.length; k++) {
    const prev = D[days[k - 1]], today = D[days[k]], pc = prev[960 - m], ten = today[600 - m], a = today[930], z = today[960 - m];
    if (!pc || !ten || !a || !z) continue;
    const side = Math.sign(ten[4] - pc[4]); if (!side) continue;
    const cost = (a[6] || 0) / a[1] * 100;
    out.push({ t: a[0], r: pct(side, a[1], z[4]) - cost, cost });
  }
  return out;
}
function overnight(raw, step, sym) {
  const D = byDay(raw), days = Object.keys(D).map(Number).sort((a, b) => a - b), out = [], m = step / 60;
  for (let k = 0; k < days.length - 1; k++) {
    const c = D[days[k]][960 - m], o = D[days[k + 1]][570];
    if (!c || !o) continue;
    const nights = days[k + 1] - days[k], cost = (c[6] || 0) / c[4] * 100 + nights * (SWAP_LONG[sym] || 0) / c[4] * 100;
    out.push({ t: c[0], r: pct(1, c[4], o[1]) - cost, cost });
  }
  return out;
}
const sma = (xs, n, i) => (i + 1 >= n ? xs.slice(i + 1 - n, i + 1).reduce((s, x) => s + x, 0) / n : null);
function rsiSeries(c, n = 2) {
  const out = Array(c.length).fill(null); let up = 0, dn = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1], u = Math.max(d, 0), w = Math.max(-d, 0);
    if (i <= n) { up += u / n; dn += w / n; if (i === n) out[i] = dn ? 100 - 100 / (1 + up / dn) : 100; continue; }
    up = (up * (n - 1) + u) / n; dn = (dn * (n - 1) + w) / n; out[i] = dn ? 100 - 100 / (1 + up / dn) : 100;
  }
  return out;
}
// night(price): one night's swap in price; default the index table above (experiment ad passes the stocks' 10% a year).
function rsi2(raw, sym, night = () => SWAP_LONG[sym] || 0) {
  const c = raw.map(b => b[4]), R = rsiSeries(c), out = [];
  for (let i = 200; i < raw.length - 1; i++) {
    if (!(c[i] > sma(c, 200, i) && R[i] < 10)) continue;
    const a = raw[i + 1]; let j = i + 1;
    while (j < raw.length - 1 && !(c[j] > sma(c, 5, j))) j++;
    if (j >= raw.length - 1) break;
    const z = raw[j + 1], nights = Math.round((z[0] - a[0]) / 86400), cost = (a[6] || 0) / a[1] * 100 + nights * night(a[1]) / a[1] * 100;
    out.push({ t: a[0], r: pct(1, a[1], z[1]) - cost, cost, out: z[0] });
    i = j; // one trade at a time
  }
  return out;
}
function supertrend(raw, n = 10, mult = 3) {
  const out = []; let atr = null, upper = null, lower = null, dir = 0, entry = null;
  for (let i = 1; i < raw.length - 1; i++) {
    const b = raw[i], p = raw[i - 1], tr = Math.max(b[2], p[4]) - Math.min(b[3], p[4]);
    atr = atr == null ? tr : (atr * (n - 1) + tr) / n;
    if (i < n) continue;
    const mid = (b[2] + b[3]) / 2, up = mid + mult * atr, lo = mid - mult * atr;
    upper = upper == null || up < upper || p[4] > upper ? up : upper;
    lower = lower == null || lo > lower || p[4] < lower ? lo : lower;
    const nd = b[4] > upper ? 1 : b[4] < lower ? -1 : dir;
    if (nd !== dir) {
      const a = raw[i + 1];
      if (entry) out.push({ t: entry.t, r: pct(entry.side, entry.px, a[1]) - entry.cost, cost: entry.cost });
      dir = nd; entry = { t: a[0], side: nd, px: a[1], cost: (a[6] || 0) / a[1] * 100 };
    }
  }
  return out;
}

function main() {
  for (const id of Object.keys(IDEAS)) registry.register({ id: `exp-w|${id}`, ...TRIAL });
  const out = { ran: new Date().toISOString(), cells: {} }, cells = {};
  const run = (id, syms, tf, fn) => { const all = [], per = {}; for (const s of syms) { let raw; try { raw = bars(s, tf, tf === "D1" ? 5000 : tf === "H4" ? 30000 : 99000); } catch (e) { console.log(s, tf, e.message); continue; } const t = fn(raw, s); per[s] = stats(t); all.push(...t); } cells[id] = { all, per }; };
  run("intraday momentum|M5", US, "M5", raw => intradayMomentum(raw, 300));
  run("intraday momentum|M15", US, "M15", raw => intradayMomentum(raw, 900));
  run("overnight|M15", US, "M15", (raw, s) => overnight(raw, 900, s));
  run("rsi2|D1", INDICES, "D1", (raw, s) => rsi2(raw, s));
  run("supertrend|H1", MARKETS, "H1", raw => supertrend(raw));
  run("supertrend|H4", MARKETS, "H4", raw => supertrend(raw));
  for (const [id, c] of Object.entries(cells)) {
    const v = verdict(c.all);
    out.cells[id] = { ...v, markets: c.per };
    registry.record(`exp-w|${id}`, { trades: v.all.n, avgPct: v.all.avgPct, older: v.older, newer: v.newer, promising: v.promising });
    console.log(`${id.padEnd(24)} ${String(v.all.n).padStart(6)} trades  win ${String(v.all.win).padStart(2)}%  avg ${v.all.avgPct >= 0 ? "+" : ""}${v.all.avgPct}% (costs ${v.all.costPct}%)  older ${v.older.avgPct}%  newer ${v.newer.avgPct}% t ${v.newer.t}  ${v.promising ? "PROMISING" : ""}`);
  }
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-w.json"), JSON.stringify(out, null, 1));
}

if (require.main === module) main();
module.exports = { intradayMomentum, overnight, rsi2, rsiSeries, supertrend, verdict, SWAP_LONG };
