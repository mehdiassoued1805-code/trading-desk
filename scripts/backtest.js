// Backtest every Strategy Lab method on the fetched bars and write the
// results the Chart Analysis page shows: node scripts/backtest.js
// The bars are years of London Strategic Edge 5-minute bars (data/lse/bars, from node scripts/lse-bars.js, which the desk tops up
// every night and then reruns this), and each method is a registered trial (family backtest-lse) with its older and newer half.
// --yahoo, or no LSE files yet, uses the desk's ~60 days of Yahoo bars in data/bars instead.
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
for (const f of ["core", "indicators", "agents", "session", "coach", "strategies"]) require(path.join(ROOT, "src", f + ".js"));
const TD = globalThis.TD;
const LSE = !process.argv.includes("--yahoo") && fs.existsSync(path.join(ROOT, "data", "lse", "bars", "SPY.json")), BARS = path.join(ROOT, "data", ...(LSE ? ["lse", "bars"] : ["bars"]));
const registry = LSE ? require("./registry") : null;

const ALL = ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO", "JPM", "BAC", "XOM", "PLTR", "COIN", "UBER", "MU", "INTC", "SMCI", "MARA"];
// With LSE, the tickers whose files are downloaded so far (scripts/lse-bars.js fills them over two days on the free plan).
const TICKERS = LSE ? ALL.filter(s => fs.existsSync(path.join(BARS, s + ".json"))) : ALL;
const market = Object.fromEntries(["SPY", ...TICKERS].map(s => [s, JSON.parse(fs.readFileSync(path.join(BARS, s + ".json"), "utf8"))]));
const dates = TD.replayableDates(market);

// Context for one ticker on one day, from prior sessions only. Each ticker's dates are sorted once (years of days made a sort per call slow).
const sortedDays = new WeakMap();
TD.dayContext = (days, date) => {
  let ds = sortedDays.get(days); if (!ds) sortedDays.set(days, ds = Object.keys(days).sort());
  let i = ds.indexOf(date); if (i < 0) i = ds.filter(d => d < date).length;
  const prior = ds.slice(Math.max(0, i - 10), i).map(d => ({ date: d, bars: days[d], ...TD.daySummary(days[d]) }));
  return TD.strategyContext({ bars: days[date], prior, profile: TD.slotProfile(prior.map(p => p.bars)) });
};

const mid = dates[Math.floor(dates.length / 2)];
const out = { source: LSE ? "London Strategic Edge" : "Yahoo", generated: new Date().toISOString(), from: dates[0], to: dates.at(-1), days: dates.length, tickers: TICKERS, strategies: [] };
for (const strat of TD.STRATEGIES) {
  const trades = [], id = `backtest-lse|${strat.id}|${TICKERS.length} stocks|from ${dates[0]}`; // a night's extra days rerun the same trial; more stocks or years make a new one
  if (LSE) registry.register({ id, family: "backtest-lse", hypothesis: `${strat.id} has a positive average R over years of data, in both halves`, rule: `${strat.id} as in src/strategies.js, ${TICKERS.length} US stocks, 5m LSE bars ${dates[0]}..${dates.at(-1)}, 1 tick slippage, no commissions`, metric: "avg_r", threshold: "> 0 in both halves" });
  for (const t of TICKERS) for (const d of dates) if (market[t].days[d]) { // a ticker missing a day SPY has (halt, data gap) skips it
    for (const s of TD.strategySignals(strat, TD.dayContext(market[t].days, d))) trades.push({ ticker: t, date: d, ...s });
  }
  const byTicker = TICKERS.map(t => ({ ticker: t, ...TD.strategyStats(trades.filter(x => x.ticker === t)) })).filter(x => x.signals >= 3)
    .sort((a, b) => b.avg_r - a.avg_r);
  out.strategies.push({
    id: strat.id, stats: TD.strategyStats(trades),
    long: TD.strategyStats(trades.filter(x => x.side === "long")), short: TD.strategyStats(trades.filter(x => x.side === "short")),
    best: byTicker.slice(0, 3), worst: byTicker.slice(-3).reverse(),
    recent: trades.filter(x => x.result.status === "closed").slice(-25).map(x => ({ ticker: x.ticker, date: x.date, time: TD.fmtTime(x.time + 5), side: x.side, r: x.result.r, reason: x.result.reason })),
  });
  const s = TD.strategyStats(trades);
  if (LSE) { const older = TD.strategyStats(trades.filter(x => x.date < mid)), newer = TD.strategyStats(trades.filter(x => x.date >= mid));
    Object.assign(out.strategies.at(-1), { older, newer }); registry.record(id, { trades: s.signals, avgR: s.avg_r, olderAvgR: older.avg_r, newerAvgR: newer.avg_r, pf: s.profit_factor }); }
  console.log(`${strat.id.padEnd(24)} signals ${String(s.signals).padStart(4)}  win ${s.win_rate}%  avgR ${s.avg_r}  totalR ${s.total_r}  PF ${s.profit_factor}`);
}

// TJR trades index futures, so also test his method on the closest index ETFs.
const qqq = JSON.parse(fs.readFileSync(path.join(BARS, "QQQ.json"), "utf8"));
const tjr = TD.STRATEGIES.find(s => s.id === "tjr_sweep_fvg"), idx = [];
for (const [sym, m] of [["SPY", market.SPY], ["QQQ", qqq]]) for (const d of dates) if (m.days[d]) for (const s of TD.strategySignals(tjr, TD.dayContext(m.days, d))) idx.push({ sym, ...s });
const entry = out.strategies.find(x => x.id === tjr.id);
entry.indexes = TD.strategyStats(idx);
console.log(`tjr on SPY+QQQ            signals ${entry.indexes.signals}  win ${entry.indexes.win_rate}%  avgR ${entry.indexes.avg_r}  totalR ${entry.indexes.total_r}  PF ${entry.indexes.profit_factor}`);
fs.writeFileSync(path.join(ROOT, "data", "backtest.json"), JSON.stringify(out));
