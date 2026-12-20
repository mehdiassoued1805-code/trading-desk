// Experiment an: would a take-profit help the bots that trade without one? (The user, Dec 3, 2026: "why every trade
// doesnt have a tp, fix the problem".) The trend follower (3 ATR trailing stop) and the hourly breakout robots
// (HourlyBreakout, GoldTrend: 2 ATR trailing exit) let winners run by design. Each is replayed as it trades now and
// with a take-profit at 1, 1.5, 2, 3 and 5 times its risk, on the same markets and hourly bars as the Bot League
// (scripts/league.js), after spread and swap. The take-profit fills inside the bar like a broker's order; a bar
// that touches the stop too counts as the stop (trend follower). Rules fixed Dec 3, before any result.
//   node scripts/experiment-tp.js
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { bars } = require("./experiment-tjr");
const { breakout } = require("./experiment-5y");
const { trendSwap, BOTS } = require("./league");
const { RULES } = require("./experiment-trend");
const { verdict } = require("./experiment-2y");
const ROOT = path.join(__dirname, "..");
const TPS = [0, 1, 1.5, 2, 3, 5];
const PLAN = [
  { id: "trend", markets: BOTS.find(b => b.id === "trend").markets, run: (raw, sym, tp) => trendSwap(raw, sym, tp ? { ...RULES, tp } : RULES) },
  { id: "breakout", markets: ["XAUUSD", "DE40.c"], run: (raw, sym, tp) => breakout(raw, sym, tp) },
];
const TRIAL = {
  family: "experiment",
  hypothesis: "A take-profit at a fixed multiple of the risk earns more a trade than the bot's own trailing exit.",
  metric: "Mean R a trade after spread and swap, pooled over the bot's markets, older and newer half by entry time, with t; compared with the same bot without a take-profit.",
  threshold: "A take-profit replaces the trailing exit only if it beats no take-profit in BOTH halves; one of 5 levels tried per bot, so a small edge in one half is noise.",
};
const id = (bot, tp) => `exp-an|${bot} tp ${tp ? `${tp}R` : "none"}`;

function main() {
  for (const p of PLAN) for (const tp of TPS) registry.register({ id: id(p.id, tp), ...TRIAL, rule: `scripts/experiment-tp.js: ${p.id} on ${p.markets.join(", ")} hourly bars, ${tp ? `take-profit at ${tp} x the risk` : "its own exit only"}.` });
  const out = { ran: new Date().toISOString(), bots: {} };
  for (const p of PLAN) {
    const raw = Object.fromEntries(p.markets.map(s => [s, bars(s, "H1", 99000)]));
    const base = verdict(p.markets.flatMap(s => p.run(raw[s], s, 0)));
    console.log(`\n${p.id} on ${p.markets.length} markets`);
    for (const tp of TPS) {
      const T = p.markets.flatMap(s => p.run(raw[s], s, tp)), v = tp ? verdict(T) : base, hit = T.filter(x => x.tp).length;
      const better = !!tp && v.older.avg > base.older.avg && v.newer.avg > base.newer.avg;
      registry.record(id(p.id, tp), { trades: v.all.n, avg: v.all.avg, older: v.older, newer: v.newer, tpHit: hit, beatsNoTp: better });
      (out.bots[p.id] ||= []).push({ tp, all: v.all, older: v.older, newer: v.newer, tpHit: hit, beatsNoTp: better });
      console.log(`  tp ${String(tp ? `${tp}R` : "none").padEnd(5)} ${String(v.all.n).padStart(5)} trades  win ${String(v.all.win).padStart(2)}%  ${v.all.avg >= 0 ? "+" : ""}${v.all.avg}R t ${v.all.t} | older ${v.older.avg} newer ${v.newer.avg}${tp ? ` | target hit ${hit}${better ? "  BEATS NO TP" : ""}` : ""}`);
    }
  }
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-tp.json"), JSON.stringify(out, null, 1));
}

if (require.main === module) main();
module.exports = { TPS, PLAN };
