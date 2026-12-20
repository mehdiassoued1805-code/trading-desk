// The four Strategy Lab variants the desk once picked on 49 Yahoo days (data/evidence.json), each checked unchanged on years
// of London Strategic Edge 5-minute bars (data/lse/bars, scripts/lse-bars.js). Each is a registered trial (family backtest-lse)
// with its older and newer half. Same fills as scripts/backtest.js: next bar's open, 1 tick slippage, flat by 15:55, no commissions.
//   node scripts/variants-lse.js   -> data/variants-lse.json
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
for (const f of ["core", "indicators", "agents", "session", "coach", "strategies", "forward"]) require(path.join(ROOT, "src", f + ".js"));
const TD = globalThis.TD;
const registry = require("./registry");

const BARS = path.join(ROOT, "data", "lse", "bars");
const ALL = ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO", "JPM", "BAC", "XOM", "PLTR", "COIN", "UBER", "MU", "INTC", "SMCI", "MARA"];
const TICKERS = ALL.filter(s => fs.existsSync(path.join(BARS, s + ".json")));
const market = Object.fromEntries(["SPY", ...TICKERS].map(s => [s, JSON.parse(fs.readFileSync(path.join(BARS, s + ".json"), "utf8"))]));
const dates = TD.replayableDates(market), mid = dates[Math.floor(dates.length / 2)];
// Each ticker's dates sorted once: the library's version sorts on every call, too slow for years of days. Same result.
const sorted = new WeakMap();
TD.dayContextFor = (days, date) => {
  let ds = sorted.get(days); if (!ds) sorted.set(days, ds = Object.keys(days).sort());
  const i = ds.indexOf(date), prior = ds.slice(Math.max(0, i - 10), i).map(d => ({ date: d, bars: days[d], ...TD.daySummary(days[d]) }));
  return TD.strategyContext({ bars: days[date], prior, profile: TD.slotProfile(prior.map(p => p.bars)) });
};

const fromId = id => { const [strategy, t, side, window, trend] = id.split("|"); return { strategy, targetR: t === "own" ? null : +t, longOnly: side === "long", window, trend: trend === "trend" }; };
const picked = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, "data", "evidence.json"), "utf8")));
const spy = Object.fromEntries(dates.map(d => [d, TD.spyTrendMap(market.SPY.days[d])]));
const out = { generated: new Date().toISOString(), source: "London Strategic Edge", from: dates[0], to: dates.at(-1), days: dates.length, tickers: TICKERS, variants: [] };
for (const vid of picked) {
  const v = fromId(vid), strat = TD.STRATEGIES.find(s => s.id === v.strategy), id = `backtest-lse|variant|${vid}|${TICKERS.length} stocks|from ${dates[0]}`;
  registry.register({ id, family: "backtest-lse", hypothesis: `The variant ${vid}, picked on 49 Yahoo days, keeps a positive average R on years of unseen data, in both halves`, rule: `${TD.variantLabel(v)}; ${TICKERS.length} US stocks, LSE 5m bars ${dates[0]}..${dates.at(-1)}, 1 tick slippage, no commissions`, metric: "avg_r", threshold: "> 0 in both halves" });
  const trades = [];
  for (const t of TICKERS) for (const d of dates) if (market[t].days[d]) { const c = TD.dayContextFor(market[t].days, d); for (const x of TD.variantTrades(TD.rawDetections(strat, c), c.bars, v, spy[d])) trades.push({ date: d, ...x }); }
  const all = TD.strategyStats(trades), older = TD.strategyStats(trades.filter(x => x.date < mid)), newer = TD.strategyStats(trades.filter(x => x.date >= mid));
  registry.record(id, { trades: all.signals, avgR: all.avg_r, olderAvgR: older.avg_r, newerAvgR: newer.avg_r, pf: all.profit_factor });
  out.variants.push({ id: vid, label: TD.variantLabel(v), all, older, newer });
  console.log(`${vid.padEnd(34)} ${String(all.signals).padStart(5)} trades  avgR ${all.avg_r}  PF ${all.profit_factor}  older ${older.avg_r}  newer ${newer.avg_r}`);
}
fs.writeFileSync(path.join(ROOT, "data", "variants-lse.json"), JSON.stringify(out));
