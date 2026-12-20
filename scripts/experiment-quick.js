// Experiment l: the gold grid robot made calmer, as the user asked on Nov 24: small size, take the
// profit quickly, a stop for each round, a time limit, stop for the day at a 10% loss, and let the
// balance grow little by little. Rules in lib/gridbook.js, data from experiment-grid.js --fetch.
//   node scripts/experiments.js l
// Taking profits quickly wins most rounds whatever the market does; the stop's losses are rarer and
// bigger. Only the average round after the spread says whether it earns, and the sold mirror whether
// the direction of that month did it.
const fs = require("node:fs");
const path = require("node:path");
const E = require("./experiments");
const S = require("./lib/stats");
const G = require("./lib/gridbook");
const FILE = path.join(__dirname, "..", "data", "futures", "GC_1m.json");
const BASE = { start: 100, spread: 0.24, wipe: 30, buys: 3, goal: 1e9 }, DAY_LOSS = 0.1;
// [profit, stop] as shares of the balance, and the minutes a round may last. The first is the one the
// robot gets, chosen before the run; the others show whether the choice matters.
// The last two, 1 ounce per $100 in one buy, were added after the first run (Nov 24): the spread was a third of the target.
const SETS = [[0.01, 0.02, 15], [0.01, 0.01, 15], [0.02, 0.02, 30], [0.005, 0.02, 15], [0.01, 0.02, 30, { wipe: 100, buys: 1 }], [0.02, 0.02, 60, { wipe: 100, buys: 1 }]];
const VARIANTS = SETS.flatMap(([target, stop, minutes, size]) => [1, -1].map(side => ({ id: `${side > 0 ? "buy" : "sell"}|profit ${target * 100}%, stop ${stop * 100}%, ${minutes} min${size ? ", 1 oz per $100" : ""}`, rules: { ...BASE, ...size, target, stop, side }, minutes })));
const r4 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);

// The rounds of one day: that day's bars, a fresh $100, round after round.
function day(bars, rules, minutes, worst) {
  const A = G.fresh(rules), rounds = [];
  let last = bars[0][1], from = null, opened = 0, cost = 0;
  const done = end => { rounds.push({ r: A.balance / from - 1, end, cost: cost / from }); from = null; };
  for (let i = 0; i < bars.length; i++) {
    const [t, o, h, l, c] = bars[i];
    if (from != null) { const e = G.move(A, last, o); if (e) done(e); else if (t - opened >= minutes * 60) { G.close(A, o); done("time"); } }
    last = o;
    if (from == null) {
      if (A.balance <= rules.start * (1 - DAY_LOSS) || i === bars.length - 1) continue; // the day's limit, or nothing left to trade in
      from = A.balance; opened = t; cost = 0;
    }
    if (G.add(A, o)) cost += A.per * rules.spread;
    let e = G.tick(A, o);
    for (const p of (A.rules.side > 0) === worst ? [l, h, c] : [h, l, c]) { if (e) break; e = G.move(A, last, p); last = p; }
    if (e) done(e);
    last = c;
  }
  if (from != null) { G.close(A, last); done("day end"); }
  return { rounds, result: A.balance / rules.start - 1 };
}
function score(byDay, rules, minutes, worst) {
  const days = Object.entries(byDay).map(([date, b]) => ({ date, ...day(b, rules, minutes, worst) })), all = days.flatMap(d => d.rounds);
  const m = S.bootstrapDays(days.map(d => d.rounds), ds => S.mean(ds.flat().map(x => x.r)));
  return { n: all.length, days: days.length, wonShare: r4(all.filter(x => x.r > 0).length / all.length), mean: r4(m.value), ci: m.ci?.map(r4) ?? null, cost: r4(S.mean(all.map(x => x.cost))),
    day: r4(S.mean(days.map(d => d.result))), ends: all.reduce((o, x) => ((o[x.end] = (o[x.end] || 0) + 1), o), {}), limitDays: days.filter(d => d.result <= -DAY_LOSS).length };
}
function run(trials, bars, variants = VARIANTS) {
  const byDay = {};
  for (const b of bars) (byDay[new Date(b[0] * 1000).toISOString().slice(0, 10)] ||= []).push(b);
  for (const d of Object.keys(byDay)) if (byDay[d].length < 300) delete byDay[d]; // stubs of days
  const byTrial = {}, rows = {}, on = t => new Date(t * 1000).toISOString().slice(0, 10);
  for (const v of variants) {
    const worst = score(byDay, v.rules, v.minutes, true), kind = score(byDay, v.rules, v.minutes, false);
    byTrial[v.id] = rows[v.id] = { worst, kind, pass: worst.ci?.[0] > 0 };
  }
  return { byTrial, pass: Object.values(rows).some(r => r.pass), trades: [], summary: { bars: bars.length, from: on(bars[0][0]), to: on(bars.at(-1)[0]), rows } };
}

E.EXPERIMENTS.l = {
  name: "The gold robot made calmer: small size, quick profits, a stop, a time limit",
  hypothesis: "Taking a small profit quickly, with a small stop, a time limit and a daily loss limit, makes the gold robot's average round positive after the spread, so the balance grows little by little.",
  rule: "One-minute GC=F bars, each day from $100. A round: up to 3 buys of whole ounces, one a minute, sized so that a $30 move with all of them open is the balance; closed at a profit of 1% (or 0.5%, 2%) of the balance, at a loss of 2% (or 1%), or after 15 (30) minutes; the next round starts at the next bar; no new round that day after a 10% loss. Spread $0.24 an ounce (measured on the demo). Bought and, mirrored, sold. The path inside a bar is taken both ways. Primary: profit 1%, stop 2%, 15 minutes, bought.",
  metric: "Average round as a share of the balance, with the day as the independent unit (bootstrap 95% interval).",
  threshold: "Pass only if the interval is above 0 with the bad end of each bar first.",
  trials: () => VARIANTS.map(v => v.id),
  run(trials) {
    if (!fs.existsSync(FILE)) return { skipped: "no one-minute gold bars: run node scripts/experiment-grid.js --fetch first" };
    return run(trials, JSON.parse(fs.readFileSync(FILE, "utf8")).bars);
  },
};
module.exports = { day, score, run, VARIANTS };
