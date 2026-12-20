// Experiment ag: the smarter AUTO the user asked for on Dec 1 for Gold Buttons: in fast when the one-minute
// candle moves a little, and out as soon as the move stalls or gives back a little from its best point,
// before the candle turns, with a hard stop, a cap on the win, and daily loss and win limits.
// Compared with AUTO 1.10 as it runs now (out at a $1 profit, a $5 loss or a $1 turn from the candle open).
//   node --max-old-space-size=6000 scripts/experiments.js ag
const fs = require("node:fs");
const E = require("./experiments");
const S = require("./lib/stats");
const C = require("./experiment-cost");
const COMMISSION = 0.07, PUSH = 0.10, PUSH_S = 5, STALL = 20, STOP = 2, CAP = 3, MAX_S = 300, COOL = 10, DAY_LOSS = 5, DAY_WIN = 5, EMA = 20;
const NEW = [0.3, 0.6].flatMap(body => [0.3, 0.6].flatMap(give => [false, true].map(trend => ({ body, give, trend, id: `body $${body}, give-back $${give}${trend ? ", with the 20-minute trend" : ""}` }))));
const VARIANTS = [{ old: true, body: 0.3, id: "AUTO 1.10: $1 profit, $5 loss, $1 turn from the candle open" }, ...NEW];
const r4 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);

// One day of one-second quotes [t, bid, ask]. Results in dollars of gold per ounce, after the spread and commission.
function day(q, v) {
  const out = [];
  let min = -1, open = 0, lastClose = 0, ema = 0, side = 0, px = 0, at = 0, peak = 0, peakAt = 0, want = 0, until = 0, total = 0;
  for (let i = 0; i < q.length; i++) {
    const [t, bid, ask] = q[i], last = i === q.length - 1, m = Math.floor(t / 60);
    if (m !== min) { if (min >= 0) { ema = ema ? ema + (lastClose - ema) * 2 / (EMA + 1) : lastClose; } min = m; open = bid; }
    lastClose = bid;
    if (want && !last) { side = want; px = side > 0 ? ask : bid; at = peakAt = t; peak = 0; }
    else if (side) {
      const gain = side * ((side > 0 ? bid : ask) - px);
      if (gain > peak) { peak = gain; peakAt = t; }
      const move = bid - open;
      const done = last || (v.old ? gain >= 1 || gain <= -5 || side * move <= -1 || t - at >= MAX_S
        : gain <= -STOP || gain >= CAP || gain <= peak - v.give || (peak > 0 && t - peakAt >= STALL) || t - at >= MAX_S);
      if (done) { const usd = gain - COMMISSION; out.push({ usd, t: at, side }); total += usd; side = 0; until = t + (usd < 0 ? COOL : 0); }
    }
    want = 0;
    if (side || last || t < until || total <= -DAY_LOSS || (!v.old && total >= DAY_WIN)) continue;
    const move = bid - open; if (Math.abs(move) < v.body) continue;
    const dir = Math.sign(move);
    if (!v.old) {
      let j = i; while (j > 0 && t - q[j - 1][0] <= PUSH_S) j--;
      if (dir * (bid - q[j][1]) < PUSH) continue; // the last seconds must push the same way
      if (v.trend && (!ema || Math.sign(lastClose - ema) !== dir)) continue;
      if (v.agree && dir * (v.votes?.get(m) ?? 0) < v.agree) continue; // experiment ah: enough timeframes must point the same way
    }
    want = dir;
  }
  return out;
}
function score(days) {
  const all = days.flat(), m = S.bootstrapDays(days, ds => S.mean(ds.flat().map(x => x.usd))), win = all.filter(x => x.usd > 0), loss = all.filter(x => x.usd <= 0), per = days.map(d => S.sum(d.map(x => x.usd)));
  return { n: all.length, perDay: r4(all.length / (days.length || 1)), wonShare: r4(win.length / (all.length || 1)), avgWin: r4(S.mean(win.map(x => x.usd))), avgLoss: r4(S.mean(loss.map(x => x.usd))), mean: r4(m.value), ci: m.ci?.map(r4) ?? null,
    dayAvg: r4(S.mean(per)), daysUp: per.filter(x => x > 0).length, days: days.length, worstDay: r4(Math.min(...per)), bestDay: r4(Math.max(...per)) };
}
function run(q) {
  const half = Math.ceil(q.length / 2), rows = {};
  for (const v of VARIANTS) { const d = q.map(x => day(x, v)); rows[v.id] = { older: score(d.slice(0, half)), newer: score(d.slice(half)) }; }
  const best = NEW.map(v => v.id).sort((a, b) => rows[b].older.mean - rows[a].older.mean)[0], on = d => new Date(d[0][0] * 1000).toISOString().slice(0, 10);
  return { byTrial: rows, pass: rows[best].newer.ci?.[0] > 0, trades: [], summary: { best, days: q.length, older: half, from: on(q[0]), to: on(q.at(-1)), unit: "dollars of gold per ounce per trade, after spread and $0.07 commission", rows } };
}

E.EXPERIMENTS.ag = {
  name: "Gold AUTO: out before the candle turns",
  hypothesis: "On the ECN gold, entering when the one-minute candle has moved a little and the last seconds push the same way, and leaving as soon as the move gives back a little from its best point or stops making new highs, has a positive average trade after the spread and the commission, and beats AUTO 1.10's exits.",
  rule: `The demo broker's XAUUSD.ecn quotes, one a second, $${COMMISSION} an ounce commission. In when the one-minute candle has moved $0.30 or $0.60 from its open and the last ${PUSH_S} seconds moved $${PUSH} the same way, optionally only with the 20-minute average; filled a second later. Out when it gives back $0.30 or $0.60 from its best point, makes no new best for ${STALL} s while ahead, loses $${STOP}, wins $${CAP}, or after ${MAX_S / 60} minutes; ${COOL} s pause after a loss; no new trades that day after -$${DAY_LOSS} or +$${DAY_WIN} an ounce. AUTO 1.10 for comparison.`,
  metric: "Average trade in dollars of gold an ounce, the day as the independent unit (bootstrap 95% interval); the new variant with the best average on the older half of the days is judged on the newer half.",
  threshold: "Pass only if that variant's interval on the newer half is above 0.",
  trials: () => VARIANTS.map(v => v.id),
  run() { return fs.existsSync(C.file("XAUUSD.ecn_1s.bin")) ? run(C.loadQuotes("XAUUSD.ecn_1s.bin")) : { skipped: "no ECN gold quotes: run py -3 scripts/gold_ticks.py 75 XAUUSD.ecn first" }; },
};
module.exports = { day, run, score, VARIANTS };
