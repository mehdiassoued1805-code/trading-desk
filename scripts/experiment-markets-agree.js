// Experiment ai: the user asked on Dec 1 whether another market suits Gold Buttons' chart reading better.
// The same votes as experiment ah (each timeframe: last closed candle vs a rising/falling 20 EMA), on the 13
// futures the desk has bars for: when every timeframe agrees, how often does the price keep going that way,
// and by how much, against the cost of one round trip? Direction only: no exits, no sizing.
//   node scripts/experiments.js ai
const fs = require("node:fs");
const path = require("node:path");
const E = require("./experiments");
const S = require("./lib/stats");
const P = require("./experiment-probgold");
const DIR = path.join(__dirname, "..", "data", "futures");
const MARKETS = ["GC", "SI", "CL", "NG", "HG", "ES", "NQ", "YM", "RTY", "6E", "ZN", "ZS"];
const SETS = [{ key: "m5", tfs: [5, 15, 60, 240], step: 5, ahead: 15, name: "5-minute candles, next 15 minutes" }, { key: "h1", tfs: [60, 240, 1440], step: 60, ahead: 240, name: "1-hour candles, next 4 hours" }];
const r4 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);

// Every time all timeframes agree: the move `ahead` minutes later in their direction, in basis points.
// A bar [t, o, h, l, c] is known at its last minute; the decision uses closed candles only and the price at that moment.
function follow(bars, set) {
  const closes = bars.filter(b => b[4] > 0).map(b => [Math.floor(b[0] / 60) + set.step - 1, b[4]]), price = new Map(closes), score = P.votes(closes, set.tfs), out = [];
  for (const [k, s] of score) {
    if (Math.abs(s) !== set.tfs.length) continue;
    const a = price.get(k - set.step), b = price.get(k - set.step + set.ahead);
    if (a == null || b == null) continue;
    out.push({ t: k * 60, bp: Math.sign(s) * (b - a) / a * 1e4 });
  }
  return out;
}
function stats(rows) {
  const days = Object.values(rows.reduce((m, x) => ((m[Math.floor(x.t / 86400)] ||= []).push(x), m), {})), b = S.bootstrapDays(days, ds => S.mean(ds.flat().map(x => x.bp)));
  return { n: rows.length, hit: r4(rows.filter(x => x.bp > 0).length / (rows.length || 1)), bp: r4(b.value), ci: b.ci?.map(r4) ?? null };
}
function run() {
  const byTrial = {}, table = [];
  for (const set of SETS) for (const m of MARKETS) {
    const f = path.join(DIR, `${m}_F.json`); if (!fs.existsSync(f)) continue;
    const bars = JSON.parse(fs.readFileSync(f, "utf8"))[set.key] || [], rows = follow(bars, set); if (rows.length < 20) continue;
    const cut = rows[Math.floor(rows.length / 2)].t, older = stats(rows.filter(x => x.t < cut)), newer = stats(rows.filter(x => x.t >= cut));
    byTrial[`${m}|${set.name}`] = { older, newer }; table.push({ market: m, set: set.key, older, newer });
  }
  const pass = table.filter(x => x.older.ci?.[0] > 0 && x.newer.ci?.[0] > 0).map(x => `${x.market} ${x.set}`);
  return { byTrial, pass: pass.length > 0, trades: [], summary: { passedBoth: pass, table } };
}

E.EXPERIMENTS.ai = {
  name: "Which market follows its timeframes?",
  hypothesis: "In some futures markets, when every timeframe's last closed candle sits on the same side of a rising or falling 20 EMA, the price keeps going that way on average, more than in gold.",
  rule: "Futures bars from the desk's files (12 markets). 5-minute bars (about 12 weeks): 5, 15, 60 and 240-minute votes, the move 15 minutes later. 1-hour bars (about 2.4 years): 60, 240 and 1,440-minute votes, the move 4 hours later. Only when every vote agrees; the move in their direction in basis points, before costs.",
  metric: "Average move in basis points in the votes' direction, the day as the independent unit (bootstrap 95% interval), older and newer half of each market's signals; and the share that went the votes' way.",
  threshold: "A market passes only if the interval is above 0 in both halves; even then it must beat that market's round-trip cost to be worth trading.",
  trials: () => SETS.flatMap(set => MARKETS.map(m => `${m}|${set.name}`)),
  run,
};
module.exports = { follow, stats, MARKETS };
