// Experiment h: the session zones again (experiment g), with the two things that were off in
// how g traded them put right. g sold or bought the first touch with a stop inside the noise:
// its fades earned nothing before costs. Here the first visit to a zone has to finish first
// (TD.zoneTrade in src/zones.js), and what it showed is traded at that bar's close:
//   reject  the visit ended with a close back out: trade away from the zone, target 2R
//   break   the visit ended with a close through: trade with the break, hold to the close
// Each against the same rule on random bands of the same width.
//   node scripts/experiments.js h      (needs data/futures, data/pool and data/daily, as g does)
// Paper only: nothing here trades.
const fs = require("node:fs");
const E = require("./experiments");
const S = require("./lib/stats");
const { TD } = require("./lib/deskrun");
const { gapOver } = require("./experiment-swing");
const G = require("./experiment-zones");

const RULES = ["reject", "break"], SETUPS = [...G.KINDS, "control"].flatMap(k => RULES.map(r => `${k}|${r}`));
const r2 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);

// units as in experiment g. Every real zone gets a control band of its width at a random spot within 3.2 sigma of the open.
function study(units, trials, { seed = 23 } = {}) {
  const rand = TD.rng(seed), lists = Object.fromEntries(SETUPS.map(s => [s, []])); let used = 0;
  for (const u of units) {
    const Z = TD.sessionZones(u.prior, u.bars[0][1]);
    if (!Z) continue;
    used++;
    const control = Z.zones.map(z => { const c = Z.open + (rand() * 2 - 1) * 3.2 * Z.sigma, h = (z.hi - z.lo) / 2; return { ...z, lo: c - h, hi: c + h }; });
    for (const [set, zones] of [["today", Z.zones], ["control", control]]) for (const z of zones) {
      const f = TD.zoneTrade(u.bars, z); if (!f) continue;
      const hit = f.exitReason === "target", stopped = f.exitReason === "stop";
      lists[`${set === "control" ? "control" : G.kindOf(z)}|${f.rule}`].push({ symbol: u.symbol, date: u.date, kind: "shadow", book: "exp-h", market: u.market, session: "us", setup: `${z.label} ${f.rule}`, unit: "R", cur: "USD",
        side: f.side, entry: f.entry, stop: f.stop, r: f.r, exitReason: f.exitReason, entryLimit: false, notional: 1000 * f.entry / Math.abs(f.entry - f.stop), pnl: 1000 * f.r, // sized to risk $1,000
        // Futures costs, assumed as in g, with a market order in: half the 2 bp spread in, half out unless the target fills, 1 bp slippage on a stop, 1 bp of fees.
        ...(u.market === "futures" ? { builtIn: { spread: 1 + (hit ? 0 : 1), slip: stopped ? 1 : 0, fees: 1, funding: 0 } } : {}) });
    }
  }
  const scored = Object.fromEntries(SETUPS.map(s => [s, E.score(lists[s].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)), trials)])), rows = {};
  for (const s of SETUPS) {
    const { net, ...row } = scored[s];
    row.costR = net.length ? Math.round(S.mean(net.map(t => t.costR)) * 1000) / 1000 : null;
    row.exits = Object.fromEntries(["target", "stop", "eos"].map(k => [k, net.filter(t => t.exitReason === k).length]));
    if (!s.startsWith("control")) { row.gap = gapOver(net, scored[`control|${s.split("|")[1]}`].net); row.pass = row.status === "PASS" && row.gap.ci?.[0] > 0; }
    rows[s] = row;
  }
  const dates = [...new Set(units.map(u => u.date))].sort();
  return { sessions: used, days: dates.length, from: dates[0], to: dates.at(-1), symbols: new Set(units.map(u => u.symbol)).size, rows, net: scored };
}
// A setup passes when it clears the gate and beats its control on one data set, and is not net negative on any other with 150+ trades.
const passes = (sets, s) => Object.values(sets).some(r => r.rows[s].pass) && Object.values(sets).every(r => r.rows[s].n < 150 || r.rows[s].mean > 0);

E.EXPERIMENTS.h = {
  name: "Session zones, corrected: wait for the visit to finish, then trade the rejection or the break",
  hypothesis: "Experiment g's fades earned nothing before costs because they entered on the touch, before the zone had shown anything, with a stop inside the noise. Entering only after the first visit to a zone has finished, in the direction it showed (away after a close back out, with the move after a close through), has a positive net mean R that is also higher than the same rule on random bands of the same width.",
  rule: "Zones and data sets exactly as in experiment g (src/zones.js; 12 futures on 5-minute and on hourly bars, the US stock pool on 5-minute bars). For each zone, the first visit only: a bar trades into it from outside. reject: when a bar closes back out on the side price came from, enter at that close away from the zone; stop at the visit's extreme or the zone's far edge, whichever is further; target 2R. break: when a bar closes beyond the far side, enter at that close with the break; stop at the edge price came from; no target. Both are out at the session's last close; a bar that touches stop and target is a stop; never enters on the last bar. Market entry, so the spread is paid going in. Control: the same rule on a band of the same width at a random spot within 3.2 sigma of the open (seed 23). Nothing is tuned: the 2R target is g's wider one.",
  metric: "Net mean R of each setup and its day-bootstrap 95% interval over the same rule on random bands.",
  threshold: "Passes only if a real-zone setup meets the PASS gate (300+ trades, net mean above 0, t of 3 or more, Deflated Sharpe 0.95 or more) with an interval over its control above 0 on at least one data set, and is not net negative on any other data set where it has 150+ trades.",
  trials: () => G.DATASETS.flatMap(d => SETUPS.map(s => `${d}|${s}`)),
  run(trials) {
    if (!fs.existsSync(G.DIR) || fs.readdirSync(G.DIR).filter(f => f.endsWith(".json")).length < 6) return { skipped: "no futures history: run node scripts/experiment-zones.js --fetch first" };
    if (!fs.existsSync(G.POOL) || !fs.existsSync(G.DAILY)) return { skipped: "the stock pool needs data/pool and data/daily (scripts/fetch-bars.mjs)" };
    const byTrial = {}, sets = {}; let shadow = [];
    for (const [d, units] of [["futures-5m", G.futuresUnits("m5")], ["futures-1h", G.futuresUnits("h1")], ["stocks-5m", G.stockUnits().units]]) {
      const { net, ...res } = study(units, trials);
      for (const s of SETUPS) byTrial[`${d}|${s}`] = res.rows[s];
      sets[d] = res;
      if (d === "futures-5m") shadow = G.KINDS.flatMap(k => RULES.flatMap(r => net[`${k}|${r}`].net));
    }
    return { byTrial, summary: { sets }, pass: SETUPS.some(s => !s.startsWith("control") && passes(sets, s)),
      trades: shadow.sort((a, b) => (a.date < b.date ? -1 : 1)).map(t => [t.date, t.symbol, t.setup, t.side, r2(t.grossR), r2(t.r), t.exitReason]) };
  },
};

module.exports = { study, passes, SETUPS, RULES };
