// Experiment f: wider stops, longer holds. It adds itself to the experiment list, so it is
// registered, run and written to data/shadow/ exactly like the first five:
//   node scripts/fetch-bars.mjs --daily --out=daily <tickers>    ten years of daily bars
//   node scripts/experiments.js f
// Costs are a fixed share of the position, so against a stop of two daily ATRs they are
// about a hundredth of the risk. What is left to test is whether the entry itself pays.
const fs = require("node:fs");
const path = require("node:path");
const E = require("./experiments");
const S = require("./lib/stats");
const swing = require("./lib/swing");
const ROOT = path.join(__dirname, ".."), DAILY = path.join(ROOT, "data", "daily");
const r2 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const SIGNALS = ["breakout20", "rsi2_pullback"], YARDSTICK = "any_day";

// Each setup's trades over the pool, in the shape the cost model reads. `date` is the entry
// week, the unit the statistics treat as independent; `day` keeps the entry date.
function trades(pool, setup) {
  return pool.flatMap(x => swing.run(x.bars, setup).map(t => ({ ...t, id: `exp-f|${setup}|${t.date}|${x.symbol}`, symbol: x.symbol, kind: "shadow", book: `exp-f-${setup}`, market: "us", session: "us", setup, unit: "R",
    entryLimit: false, day: t.date, date: swing.weekOf(t.date), notional: 1000 * t.entry / (t.entry - t.stop), pnl: 1000 * t.r, cur: "USD" }))); // sized to risk $1,000 a trade
}
// Mean of a setup minus mean of the yardstick, resampling whole weeks.
function gapOver(a, b) {
  const w = {};
  for (const [l, k] of [[a, "a"], [b, "b"]]) for (const t of l) { const x = (w[t.date] ||= { a: 0, na: 0, b: 0, nb: 0 }); x[k] += t.r; x[`n${k}`]++; }
  const tot = (ds, k) => ds.reduce((s, d) => s + d[k], 0), g = S.bootstrapDays(Object.values(w), ds => tot(ds, "a") / tot(ds, "na") - tot(ds, "b") / tot(ds, "nb"));
  return { value: r2(g.value), ci: g.ci?.map(r2) ?? null };
}

function run(trials, pool) {
  const out = Object.fromEntries([...SIGNALS, YARDSTICK].map(s => [s, E.score(trades(pool, s), trials)])), base = out[YARDSTICK].net, byTrial = {}, rows = {};
  for (const [setup, sc] of Object.entries(out)) {
    const { net, ...row } = sc, l = net;
    Object.assign(row, { weeks: row.days, exits: { stop: l.filter(t => t.exitReason === "stop").length, close: l.filter(t => t.exitReason === "eos").length }, held: r2(S.mean(l.map(t => t.held))), costR: Math.round(S.mean(l.map(t => t.costR)) * 1000) / 1000 });
    if (setup !== YARDSTICK) { row.gap = gapOver(l, base); row.pass = row.status === "PASS" && row.gap.ci?.[0] > 0; }
    byTrial[setup] = rows[setup] = row;
  }
  const days = base.map(t => t.day).sort(), shadow = SIGNALS.flatMap(s => out[s].net).sort((a, b) => (a.day < b.day ? -1 : 1));
  return { byTrial, pass: SIGNALS.some(s => rows[s].pass), trades: shadow.map(t => [t.day, t.symbol, t.setup, t.side, r2(t.grossR), r2(t.r), t.exitReason]),
    summary: { pool: pool.length, from: days[0], to: days.at(-1), rows } };
}

E.EXPERIMENTS.f = {
  name: "Wider stops, longer holds: daily-bar swing setups on US stocks",
  hypothesis: "With a stop of two daily ATRs and a hold of up to five sessions, costs fall to about a hundredth of the risk, and a published daily-bar entry (a 20-day breakout, or a 2-day RSI pullback in an uptrend) then has a positive net mean R that is also higher than entering on any day.",
  rule: "Ten years of daily bars for the stock pool, long only. Signal at the close (200 earlier sessions, close above $5); enter at the next open; stop 2 x the 14-day ATR below the entry; exit at the stop, the setup's own exit, or the close of the 5th session. One position a stock for each setup. breakout20: the close is above the 20 closes before it. rsi2_pullback: close above the 200-day average and 2-day RSI below 10, out on the first close above the 5-day average. any_day: every stock, every day, the yardstick. Parameters are the published ones; none is tuned.",
  metric: "Net mean R a trade with entry weeks as the independent unit, and the week-bootstrap 95% interval of each setup minus any_day.",
  threshold: "A setup passes only if it meets the PASS gate (300+ trades, net mean above 0, t of 3 or more, Deflated Sharpe 0.95 or more) and its interval over any_day is above 0. A pass earns a forward shadow book, not money: the pool is today's survivors and dividends are not counted.",
  trials: () => [...SIGNALS, YARDSTICK],
  run(trials) {
    const inPool = f => fs.existsSync(path.join(ROOT, "data", "pool", f)); // the same stocks as experiment a: no index funds
    const files = fs.existsSync(DAILY) ? fs.readdirSync(DAILY).filter(f => f.endsWith(".json") && inPool(f)) : [];
    if (files.length < 50) return { skipped: `data/daily has ${files.length} files: run scripts/fetch-bars.mjs --daily --out=daily first` };
    return run(trials, files.map(f => JSON.parse(fs.readFileSync(path.join(DAILY, f), "utf8"))).map(x => ({ symbol: x.symbol, bars: swing.barsOf(x.days) })));
  },
};

module.exports = { run, trades, gapOver };
