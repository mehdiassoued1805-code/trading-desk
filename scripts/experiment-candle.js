// Experiment n: the gold robot on one-minute candles, both ways, as the user asked on Nov 24: after an
// up candle buy the round at once, after a down candle sell it, close quickly, and win about 90% of
// the rounds. Rules in lib/gridbook.js, data from experiment-grid.js --fetch.
//   node scripts/experiments.js n
// Winning 90% of the rounds needs a stop about nine times the profit: in a game without an edge the
// share won is stop / (profit + stop), and the spread takes some of it. Whether the candle adds
// anything is what is tested: against the same robot betting the other way (after an up candle sell).
const fs = require("node:fs");
const path = require("node:path");
const E = require("./experiments");
const S = require("./lib/stats");
const G = require("./lib/gridbook");
const FILE = path.join(__dirname, "..", "data", "futures", "GC_1m.json");
const BASE = { start: 100, spread: 0.24, buys: 1, goal: 1e9 }, DAY_LOSS = 0.5, AVG = 20;
// [ounces: a move of `wipe` dollars is all the money, profit, stop, minutes]
const SIZES = [[10, 0.03, 0.27, 10], [30, 0.01, 0.09, 10], [30, 0.01, 0.2, 30]]; // the last was added after the first run, to reach 90% won
// "any": the candle closed up (down). "big": its body is 1.5 times the average body of the last 20 and
// it closed in the outer quarter of its range. The mirror bets against the candle.
const CANDLES = ["any", "big"];
const VARIANTS = SIZES.flatMap(([wipe, target, stop, minutes]) => CANDLES.flatMap(c => [1, -1].map(m => ({ id: `${m > 0 ? "with" : "against"} the ${c} candle|profit ${target * 100}%, stop ${stop * 100}%, ${minutes} min, $${wipe} size`, rules: { ...BASE, wipe, target, stop }, minutes, candle: c, way: m }))));
const r4 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);

// The side to take after bar i closes: 1 up, -1 down, 0 none. Reads nothing after it.
function signal(bars, i, candle) {
  const [, o, h, l, c] = bars[i], body = c - o;
  if (!body) return 0;
  if (candle === "big") {
    if (i < AVG) return 0;
    const avg = S.mean(bars.slice(i - AVG, i).map(b => Math.abs(b[4] - b[1]))), pos = (c - l) / (h - l || 1);
    if (Math.abs(body) < 1.5 * avg || (body > 0 ? pos < 0.75 : pos > 0.25)) return 0;
  }
  return Math.sign(body);
}
function day(bars, v, worst) {
  const A = G.fresh(v.rules), rounds = [];
  let last = bars[0][1], from = null, opened = 0, side = 1;
  const done = end => { rounds.push({ r: A.balance / from - 1, end, side }); from = null; };
  for (let i = 1; i < bars.length; i++) {
    const [t, o, h, l, c] = bars[i];
    if (from != null) { const e = G.move(A, last, o); if (e) done(e); else if (t - opened >= v.minutes * 60) { G.close(A, o); done("time"); } }
    last = o;
    if (from == null && A.balance > v.rules.start * (1 - DAY_LOSS) && i < bars.length - 1) {
      const way = signal(bars, i - 1, v.candle) * v.way;
      if (way) { side = A.rules.side = way; from = A.balance; opened = t; G.add(A, o); }
    }
    if (from != null) {
      let e = G.tick(A, o);
      for (const p of (side > 0) === worst ? [l, h, c] : [h, l, c]) { if (e) break; e = G.move(A, last, p); last = p; }
      if (e) done(e);
    }
    last = c;
  }
  if (from != null) { G.close(A, last); done("day end"); }
  return { rounds, result: A.balance / v.rules.start - 1 };
}
function score(byDay, v, worst) {
  const days = Object.values(byDay).map(b => day(b, v, worst)), all = days.flatMap(d => d.rounds);
  const m = S.bootstrapDays(days.map(d => d.rounds), ds => S.mean(ds.flat().map(x => x.r)));
  const buys = all.filter(x => x.side > 0), sells = all.filter(x => x.side < 0), won = l => r4(l.filter(x => x.r > 0).length / (l.length || 1));
  return { n: all.length, days: days.length, perDay: r4(all.length / days.length), wonShare: won(all), buysWon: won(buys), sellsWon: won(sells), mean: r4(m.value), ci: m.ci?.map(r4) ?? null, avgWin: r4(S.mean(all.filter(x => x.r > 0).map(x => x.r))), avgLoss: r4(S.mean(all.filter(x => x.r < 0).map(x => x.r))), day: r4(S.mean(days.map(d => d.result))) };
}
function run(trials, bars) {
  const byDay = {}; for (const b of bars) (byDay[new Date(b[0] * 1000).toISOString().slice(0, 10)] ||= []).push(b);
  for (const d of Object.keys(byDay)) if (byDay[d].length < 300) delete byDay[d];
  const byTrial = {}, rows = {}, on = t => new Date(t * 1000).toISOString().slice(0, 10);
  for (const v of VARIANTS) { const worst = score(byDay, v, true), kind = score(byDay, v, false); byTrial[v.id] = rows[v.id] = { worst, kind, pass: v.way > 0 && worst.ci?.[0] > 0 }; }
  return { byTrial, pass: Object.values(rows).some(r => r.pass), trades: [], summary: { bars: bars.length, from: on(bars[0][0]), to: on(bars.at(-1)[0]), rows } };
}

E.EXPERIMENTS.n = {
  name: "The gold robot on one-minute candles, buying and selling, winning 90% of the rounds",
  hypothesis: "Buying (selling) the full size after an up (down) one-minute candle, with a profit of 3% (or 1%) and a stop nine times that, has a positive average round after the spread, and wins about 90% of the rounds.",
  rule: "One-minute GC=F bars, each day from $100. After a bar that closed up the round buys at the next bar's open, after one that closed down it sells ('any'), or only when the body is 1.5 times the average of the last 20 and the close is in the outer quarter of the range ('big'); one round at a time, closed at the profit or the stop (shares of the balance) or after 10 minutes. No new round that day after a 50% loss. Spread $0.24 an ounce. The path inside a bar is taken both ways. The mirror bets against the candle.",
  metric: "Average round as a share of the balance, with the day as the independent unit (bootstrap 95% interval); the share of rounds won.",
  threshold: "Pass only if 'with the candle' has an interval above 0 with the bad end of each bar first.",
  trials: () => VARIANTS.map(v => v.id),
  run(trials) {
    if (!fs.existsSync(FILE)) return { skipped: "no one-minute gold bars: run node scripts/experiment-grid.js --fetch first" };
    return run(trials, JSON.parse(fs.readFileSync(FILE, "utf8")).bars);
  },
};
module.exports = { signal, day, score, run, VARIANTS };
