// Experiment i: three entries from published research, on the same daily trade template as
// experiment f (lib/swing.js: next open in, stop 2 x the 14-day ATR, out after at most 5
// sessions), so only the entry differs and costs stay about a hundredth of the risk.
//   node scripts/experiments.js i
// The user asked on Nov 18 for setups with a real edge before costs. Each is judged against
// any_day (every stock, every day) on the same pool and dates, which also carries the pool's
// survivor bias, so the gap over any_day is the fair number.
//   reversal5      the stock's 5-session return is in the bottom tenth of the pool that day
//                  (short-term reversal: Lehmann 1990, Jegadeesh 1990); out on the first close
//                  above the 5-day average
//   turn_of_month  enter on the open of the month's last session (Ariel 1987, Lakonishok and
//                  Smidt 1988); held to the 5th session's close, so through the first four of
//                  the next month
//   ibs_low        close above the 200-day average and in the bottom fifth of the day's range
//                  (internal bar strength under 0.2); out on the first close above the 5-day
//                  average
// Nothing was tuned: the cut-offs are the published ones, chosen before the first run.
const fs = require("node:fs");
const path = require("node:path");
const E = require("./experiments");
const S = require("./lib/stats");
const swing = require("./lib/swing");
const { gapOver } = require("./experiment-swing");
const ROOT = path.join(__dirname, ".."), DAILY = path.join(ROOT, "data", "daily");
const r2 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const SIGNALS = ["reversal5", "turn_of_month", "ibs_low"], YARDSTICK = "any_day", WARMUP = 200, MIN_PRICE = 5;
const back5 = (k, i) => (i >= 5 ? k.c[i] / k.c[i - 5] - 1 : null);

// The dates on which each stock's 5-session return is in the pool's bottom tenth (at least 20 stocks that day).
function laggards(pool) {
  const byDate = {};
  for (const x of pool) { const k = swing.indicators(x.bars); x.bars.forEach((b, i) => { const v = i >= WARMUP && k.c[i] > MIN_PRICE ? back5(k, i) : null; if (v != null) (byDate[b.date] ||= []).push([x.symbol, v]); }); }
  const out = new Set();
  for (const [date, l] of Object.entries(byDate)) {
    if (l.length < 20) continue;
    l.sort((a, b) => a[1] - b[1]);
    for (const [sym] of l.slice(0, Math.floor(l.length / 10))) out.add(`${sym}|${date}`);
  }
  return out;
}
// Signal at day i's close, read only from what is known then (the calendar is known in advance).
const lastOfMonth = (bars, j) => bars[j] && bars[j + 1] && bars[j].date.slice(0, 7) !== bars[j + 1].date.slice(0, 7);
const SIGNAL = {
  reversal5: { signal: (k, i, x, lag) => lag.has(`${x.symbol}|${x.bars[i].date}`), exit: (k, j) => k.c[j] > k.sma(5, j) },
  turn_of_month: { signal: (k, i, x) => lastOfMonth(x.bars, i + 1) },
  ibs_low: { signal: (k, i, x) => { const b = x.bars[i]; return b.h > b.l && (b.c - b.l) / (b.h - b.l) < 0.2 && k.c[i] > k.sma(200, i); }, exit: (k, j) => k.c[j] > k.sma(5, j) },
  any_day: { signal: () => true, overlap: true },
};

// One setup's trades on one stock, one position at a time (swing.run's loop with a stock-aware signal).
function tradesOf(x, setup, lag) {
  const s = SIGNAL[setup], k = swing.indicators(x.bars), out = [];
  let busyUntil = -1;
  for (let i = WARMUP; i < x.bars.length - 1; i++) {
    if ((!s.overlap && i < busyUntil) || !(k.c[i] > MIN_PRICE) || !s.signal(k, i, x, lag)) continue;
    const t = swing.trade(x.bars, k, i, s.exit); if (!t) continue;
    busyUntil = t.last; out.push(t);
  }
  return out.map(t => ({ ...t, id: `exp-i|${setup}|${t.date}|${x.symbol}`, symbol: x.symbol, kind: "shadow", book: `exp-i-${setup}`, market: "us", session: "us", setup, unit: "R",
    entryLimit: false, day: t.date, date: swing.weekOf(t.date), notional: 1000 * t.entry / (t.entry - t.stop), pnl: 1000 * t.r, cur: "USD" })); // sized to risk $1,000
}

function run(trials, pool) {
  const lag = laggards(pool), out = Object.fromEntries([...SIGNALS, YARDSTICK].map(s => [s, E.score(pool.flatMap(x => tradesOf(x, s, lag)), trials)])), base = out[YARDSTICK].net, byTrial = {}, rows = {};
  for (const [setup, sc] of Object.entries(out)) {
    const { net, ...row } = sc;
    Object.assign(row, { weeks: row.days, exits: { stop: net.filter(t => t.exitReason === "stop").length, close: net.filter(t => t.exitReason === "eos").length }, held: r2(S.mean(net.map(t => t.held))), costR: Math.round(S.mean(net.map(t => t.grossR - t.r)) * 1000) / 1000 });
    if (setup !== YARDSTICK) { row.gap = gapOver(net, base); row.pass = row.status === "PASS" && row.gap.ci?.[0] > 0; }
    byTrial[setup] = rows[setup] = row;
  }
  const days = base.map(t => t.day).sort(), shadow = SIGNALS.flatMap(s => out[s].net).sort((a, b) => (a.day < b.day ? -1 : 1));
  return { byTrial, pass: SIGNALS.some(s => rows[s].pass), trades: shadow.map(t => [t.day, t.symbol, t.setup, t.side, r2(t.grossR), r2(t.r), t.exitReason]),
    summary: { pool: pool.length, from: days[0], to: days.at(-1), rows } };
}

E.EXPERIMENTS.i = {
  name: "Published daily entries: short-term reversal, turn of the month, low internal bar strength",
  hypothesis: "Entries with a published record (5-session losers rebound, stocks rise around the turn of the month, a close near the day's low in an uptrend rebounds) earn more than entering on any day, after costs, on the experiment f trade template.",
  rule: "Ten years of daily bars for the stock pool, long only. reversal5: 5-session return in the pool's bottom tenth that day (20+ stocks), out on the first close above the 5-day average. turn_of_month: enter on the open of the month's last session. ibs_low: close above the 200-day average and (close - low) / (high - low) under 0.2, out on the first close above the 5-day average. All: 200 earlier sessions, close above $5, entry at the next open plus a tick, stop 2 x the 14-day ATR, out at the 5th session's close at the latest, one position a stock at a time. any_day: every stock, every day.",
  metric: "Net mean R a trade with entry weeks as the independent unit, and the week-bootstrap 95% interval of each setup minus any_day.",
  threshold: "A setup passes only if it meets the PASS gate (300+ trades, net mean above 0, t of 3 or more, Deflated Sharpe 0.95 or more) and its interval over any_day is above 0. A pass earns a forward shadow book, not a live one.",
  trials: () => [...SIGNALS, YARDSTICK],
  run(trials) {
    const inPool = f => fs.existsSync(path.join(ROOT, "data", "pool", f)); // the same stocks as experiments a and f: no index funds
    const files = fs.existsSync(DAILY) ? fs.readdirSync(DAILY).filter(f => f.endsWith(".json") && inPool(f)) : [];
    if (files.length < 50) return { skipped: `data/daily has ${files.length} files: run scripts/fetch-bars.mjs --daily --out=daily first` };
    return run(trials, files.map(f => JSON.parse(fs.readFileSync(path.join(DAILY, f), "utf8"))).map(x => ({ symbol: x.symbol, bars: swing.barsOf(x.days) })));
  },
};

module.exports = { run, tradesOf, laggards, SIGNAL };
