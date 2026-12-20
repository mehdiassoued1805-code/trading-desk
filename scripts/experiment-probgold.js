// Experiment ah: the chart reading the user asked for on Dec 1 for Gold Buttons. Every timeframe (1, 5, 15,
// 60 and 240 minutes) votes up, down or nothing from its last closed candle against its 20-candle average;
// the votes add up to a score from -5 to +5. Two questions:
//   1. How often does gold go up in the next 5 minutes at each score? (the "probability" the robot shows)
//   2. Does AUTO make money when it only trades in the direction most timeframes agree on?
//   node --max-old-space-size=6000 scripts/experiments.js ah
const fs = require("node:fs");
const E = require("./experiments");
const S = require("./lib/stats");
const C = require("./experiment-cost");
const G = require("./experiment-autogold");
const TFS = [1, 5, 15, 60, 240], EMA = 20, AHEAD = 5;
const NEW = [{ agree: 3, body: 0.6 }, { agree: 4, body: 0.6 }, { agree: 5, body: 0.6 }, { agree: 4, body: 0.3 }].map(x => ({ ...x, give: 0.6, id: `${x.agree} of 5 timeframes agree, candle $${x.body}` }));
const BASE = { body: 0.6, give: 0.6, trend: true, id: "1.20 as it runs: candle $0.6, 20-minute trend only" };
const r4 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);

// One vote per timeframe from closed candles: +1 above a rising 20 EMA, -1 below a falling one, else 0.
// `closes` is [[minute, close], ...] in time order; returns Map(minute -> score) for minutes after the warm-up.
function votes(closes, tfs = TFS) {
  const st = tfs.map(tf => ({ tf, bucket: null, close: 0, ema: 0, prev: 0, n: 0, vote: 0 })), out = new Map();
  for (const [m, c] of closes) {
    let ready = true, sum = 0;
    for (const s of st) {
      const b = Math.floor(m / s.tf);
      if (s.bucket !== null && b !== s.bucket) { // the last candle of this timeframe has just closed
        s.prev = s.ema; s.ema = s.n ? s.ema + (s.close - s.ema) * 2 / (EMA + 1) : s.close; s.n++;
        s.vote = s.n < 2 ? 0 : s.close > s.ema && s.ema > s.prev ? 1 : s.close < s.ema && s.ema < s.prev ? -1 : 0;
      }
      s.bucket = b;
      if (s.n < EMA) ready = false; sum += s.vote;
    }
    if (ready) out.set(m, sum);
    for (const s of st) s.close = c; // this minute's close belongs to the candle now forming
  }
  return out;
}
// How often the price is higher `ahead` minutes later, by score. `price` is Map(minute -> close).
function odds(score, price, ahead, keep = () => true) {
  const by = {};
  for (const [m, s] of score) {
    if (!keep(m)) continue;
    const a = price.get(m - 1), b = price.get(m - 1 + ahead);
    if (a == null || b == null || a === b) continue;
    const x = (by[s] ||= { n: 0, up: 0, move: 0 }); x.n++; x.up += b > a ? 1 : 0; x.move += b - a;
  }
  return Object.fromEntries(Object.entries(by).sort((p, q) => p[0] - q[0]).map(([s, x]) => [s, { n: x.n, up: r4(x.up / x.n), avgMove: r4(x.move / x.n) }]));
}
function minuteCloses(q) { const by = new Map(); for (const d of q) for (const [t, bid] of d) by.set(Math.floor(t / 60), bid); return [...by.entries()].sort((a, b) => a[0] - b[0]); }

function run(q, m15) {
  const half = Math.ceil(q.length / 2), cutMin = Math.floor(q[half][0][0] / 60), closes = minuteCloses(q), price = new Map(closes), score = votes(closes);
  const rows = {};
  for (const v of [BASE, ...NEW]) { const d = q.map(x => G.day(x, { ...v, votes: score })); rows[v.id] = { older: G.score(d.slice(0, half)), newer: G.score(d.slice(half)) }; }
  const best = NEW.map(v => v.id).sort((a, b) => rows[b].older.mean - rows[a].older.mean)[0], on = d => new Date(d[0][0] * 1000).toISOString().slice(0, 10);
  const table = { older: odds(score, price, AHEAD, m => m < cutMin), newer: odds(score, price, AHEAD, m => m >= cutMin) };
  let long = null;
  if (m15) { // three years of 15-minute candles: the 15, 60 and 240-minute votes, and the next hour
    const c = m15.bars.map(b => [Math.floor(b[0] / 60), b[4]]), sc = votes(c, [15, 60, 240]), pr = new Map(c.map(([m, x]) => [m + 14, x])); // a candle's close, known at its last minute
    long = { from: new Date(m15.bars[0][0] * 1000).toISOString().slice(0, 10), to: new Date(m15.bars.at(-1)[0] * 1000).toISOString().slice(0, 10), nextHour: odds(sc, pr, 60) };
  }
  return { byTrial: rows, pass: rows[best].newer.ci?.[0] > 0, trades: [], summary: { best, days: q.length, older: half, from: on(q[0]), to: on(q.at(-1)), unit: "dollars of gold per ounce per trade, after spread and $0.07 commission", rows, odds5min: table, odds3years: long } };
}

E.EXPERIMENTS.ah = {
  name: "Gold AUTO: trade only where the timeframes agree",
  hypothesis: "When most of the 1, 5, 15, 60 and 240-minute charts point the same way, gold moves that way more often than not over the next minutes, and AUTO trading only in that direction has a positive average trade after the spread and the commission.",
  rule: `The demo broker's XAUUSD.ecn quotes, one a second. Each timeframe votes +1 when its last closed candle is above a rising ${EMA}-candle EMA, -1 below a falling one, else 0; the score is the sum. AUTO 1.20's entry (candle moved $0.60 or $0.30 from its open, last 5 s pushing the same way) taken only when 3, 4 or 5 votes point that way; its exits (give-back $0.60, 20 s stall, $2 stop, $3 cap, 5 minutes, daily -$5/+$5 an ounce). 1.20 with its 20-minute trend for comparison.`,
  metric: "Average trade in dollars of gold an ounce, the day as the independent unit (bootstrap 95% interval); the new variant with the best average on the older half of the days is judged on the newer half. The share of up moves 5 minutes later by score is reported for both halves.",
  threshold: "Pass only if that variant's interval on the newer half is above 0.",
  trials: () => [BASE, ...NEW].map(v => v.id),
  run() {
    if (!fs.existsSync(C.file("XAUUSD.ecn_1s.bin"))) return { skipped: "no ECN gold quotes: run py -3 scripts/gold_ticks.py 75 XAUUSD.ecn first" };
    const m15 = fs.existsSync(C.file("XAUUSD_M15.json")) ? JSON.parse(fs.readFileSync(C.file("XAUUSD_M15.json"), "utf8")) : null;
    return run(C.loadQuotes("XAUUSD.ecn_1s.bin"), m15);
  },
};
module.exports = { votes, odds, run, NEW };
