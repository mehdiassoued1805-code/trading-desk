// Experiment v: the desk's four all-day methods (Holy Grail, Turtle Soup, ABCD, VWAP pullback) on every
// timeframe from 5 minutes to daily, on the TenTrade demo's 22 markets. Turtle Soup and Holy Grail are
// daily-chart methods in their book (Raschke & Connors, Street Smarts, 1995), yet the desk ran them on
// 5-minute candles: this asks whether any method works on another timeframe (the user, Nov 30).
// Registered before running. Rules unchanged (src/strategies.js); the entry candle's spread is paid in R.
//   node scripts/experiment-timeframes.js       (run node scripts/experiment-tjr.js first: it caches the bars)
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { bars, MARKETS } = require("./experiment-tjr");
for (const f of ["core", "indicators", "strategies"]) require(path.join(__dirname, "..", "src", f + ".js"));
const TD = globalThis.TD;

const ROOT = path.join(__dirname, "..");
const TFS = { M5: 99000, M15: 99000, H1: 99000, H4: 30000, D1: 5000 };
const METHODS = TD.STRATEGIES.filter(s => !s.needsSession);
const TRIAL = {
  family: "experiment",
  hypothesis: "Some of the desk's all-day methods, which lose on 5-minute candles (replay of Nov 23: about -0.1R a trade), earn more than their spread on a slower timeframe, the one their sources describe.",
  rule: "src/strategies.js unchanged (Holy Grail, Turtle Soup, ABCD, VWAP pullback with a 78-bar rolling VWAP), on M5, M15, H1, H4 and D1 bars of 22 TenTrade demo markets; every signal, no overlap within a method, followed to its stop or target with TD.simulateSignal (no session, 1 tick slippage); then minus the entry candle's spread over the risk.",
  metric: "Mean R a trade after spread per method and timeframe, pooled over the markets, older and newer half by entry time, with t.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more. 20 cells are tried: one may pass by luck, so promising earns a forward test only.",
};
const stats = a => { const n = a.length, avg = n ? a.reduce((s, x) => s + x.r, 0) / n : 0, sd = n > 1 ? Math.sqrt(a.reduce((s, x) => s + (x.r - avg) ** 2, 0) / (n - 1)) : 0;
  return { n, avg: +avg.toFixed(3), t: sd ? +(avg / (sd / Math.sqrt(n))).toFixed(2) : 0, win: n ? Math.round(a.filter(x => x.r > 0).length / n * 100) : 0, cost: n ? +(a.reduce((s, x) => s + x.cost, 0) / n).toFixed(3) : 0 }; };
function verdict(trades) {
  const all = [...trades].sort((a, b) => a.t - b.t), h = Math.floor(all.length / 2), older = stats(all.slice(0, h)), newer = stats(all.slice(h));
  return { all: stats(all), older, newer, promising: older.n >= 100 && newer.n >= 100 && older.avg > 0 && newer.avg > 0 && newer.t >= 2 };
}
// Every finished signal of one method on one market's bars ([UTC sec, o, h, l, c, v, spread]), after spread.
function trades(method, raw) {
  const rows = raw.map(b => [Math.floor(b[0] / 60) % 1440, ...b.slice(1, 5).map(p => +p.toFixed(TD.pxDigits(p))), b[5]]);
  TD.finePrices = true;
  try {
    const ctx = TD.strategyContext({ bars: rows, session: false, rollingVwap: 78 });
    return TD.strategySignals(method, ctx, { entryStart: -1, entryEnd: 9999, max: Infinity }).filter(g => g.result.status === "closed").map(g => {
      const risk = Math.abs(g.result.entry - g.stop), cost = risk > 0 ? (raw[g.i + 1]?.[6] || 0) / risk : 0;
      return { t: raw[g.i][0], r: g.result.r - cost, cost };
    });
  } finally { TD.finePrices = false; }
}

function main() {
  for (const m of METHODS) for (const tf of Object.keys(TFS)) registry.register({ id: `exp-v|${m.id}|${tf}`, ...TRIAL });
  const out = { ran: new Date().toISOString(), markets: MARKETS, cells: {} };
  for (const tf of Object.keys(TFS)) {
    const data = {};
    for (const sym of MARKETS) { try { data[sym] = bars(sym, tf, TFS[tf]); } catch (e) { console.log(sym, tf, e.message); } }
    for (const m of METHODS) {
      const all = [], per = {};
      for (const sym of MARKETS) { if (!data[sym]?.length) continue; const tr = trades(m, data[sym]); per[sym] = stats(tr); all.push(...tr); }
      const v = verdict(all), id = `${m.id}|${tf}`;
      out.cells[id] = { method: m.id, tf, ...v, markets: per };
      registry.record(`exp-v|${id}`, { trades: v.all.n, avgR: v.all.avg, older: v.older, newer: v.newer, promising: v.promising });
      console.log(`${id.padEnd(26)} ${String(v.all.n).padStart(6)} trades  win ${String(v.all.win).padStart(2)}%  avg ${v.all.avg >= 0 ? "+" : ""}${v.all.avg}R (spread ${v.all.cost}R)  older ${v.older.avg}  newer ${v.newer.avg} t ${v.newer.t}  ${v.promising ? "PROMISING" : ""}`);
    }
  }
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-v.json"), JSON.stringify(out, null, 1));
}

if (require.main === module) main();
module.exports = { trades, verdict };
