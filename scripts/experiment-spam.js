// Experiment r: the spammer the user asked for on Nov 24: in quick, out quick, again and again, a small
// profit and a small risk that grow with the money. On the broker's ECN gold, the cheapest there is, with
// a profit order and a stop kept at the broker. New here: waiting with a limit order instead of buying at once.
//   node --max-old-space-size=6000 scripts/experiments.js r
const fs = require("node:fs");
const E = require("./experiments");
const S = require("./lib/stats");
const C = require("./experiment-cost");
const BODY = 0.3, WIPE = 30, WAIT = 60, COMMISSION = 0.07, DAY_LOSS = 0.3;
const EXITS = [[0.5, 0.5], [1, 1], [0.5, 1.5], [2, 1]]; // profit and stop, dollars of gold
const ENTRIES = ["with", "against", "limit"];
const VARIANTS = ENTRIES.flatMap(entry => EXITS.map(([tp, sl]) => ({ entry, tp, sl, id: `${{ with: "with the candle", against: "against the candle", limit: `against it, a limit order $${BODY} further` }[entry]}|profit $${tp}, stop $${sl}` })));
const r4 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);

// One day. Market orders fill a second later; a limit and a profit order at their price once the quote
// reaches it; a stop at the quote that passed it. A new trade as soon as the last one is out.
function day(q, v) {
  const rounds = [];
  let min = -1, open = 0, side = 0, px = 0, at = 0, want = 0, limit = null;
  for (let i = 0; i < q.length; i++) {
    const [t, bid, ask] = q[i], last = i === q.length - 1, m = Math.floor(t / 60);
    if (m !== min) { min = m; open = bid; }
    if (want && !last) { side = want; px = side > 0 ? ask : bid; at = t; }
    else if (limit && !last && (limit.side > 0 ? ask <= limit.px : bid >= limit.px)) { side = limit.side; px = limit.px; at = t; limit = null; }
    else if (side) {
      const gain = side * ((side > 0 ? bid : ask) - px);
      const usd = gain >= v.tp ? v.tp : gain <= -v.sl || last ? gain : null;
      if (usd != null) { rounds.push({ usd: usd - COMMISSION, r: (usd - COMMISSION) / WIPE, t: at, side }); side = 0; }
    }
    want = 0;
    if (limit && t > limit.until) limit = null;
    if (!side && !limit && !last && Math.abs(bid - open) >= BODY) {
      const color = Math.sign(bid - open);
      if (v.entry === "limit") limit = { side: -color, px: color > 0 ? ask + BODY : bid - BODY, until: t + WAIT };
      else want = v.entry === "with" ? color : -color;
    }
  }
  return rounds;
}
// The money of one day from 1, the size following the money, with the daily loss limit.
function ride(rounds) { let b = 1, top = 1; for (const x of rounds) { b *= 1 + x.r; top = Math.max(top, b); if (b <= 1 - DAY_LOSS) break; } return { b, top }; }
function score(days) {
  const all = days.flat(), m = S.bootstrapDays(days, ds => S.mean(ds.flat().map(x => x.r))), win = all.filter(x => x.r > 0), loss = all.filter(x => x.r <= 0), R = days.map(ride);
  return { n: all.length, perDay: r4(all.length / days.length), wonShare: r4(win.length / (all.length || 1)), avgWin: r4(S.mean(win.map(x => x.r))), avgLoss: r4(S.mean(loss.map(x => x.r))), mean: r4(m.value), ci: m.ci?.map(r4) ?? null, usd: r4(S.mean(all.map(x => x.usd))), daysUp: R.filter(x => x.b > 1).length, days: days.length, bestDay: r4(Math.max(...R.map(x => x.b - 1))), stoppedDays: R.filter(x => x.b <= 1 - DAY_LOSS).length, avgTop: r4(S.mean(R.map(x => x.top - 1))) };
}
function run(q) {
  const half = Math.ceil(q.length / 2), rows = {};
  for (const v of VARIANTS) { const d = q.map(x => day(x, v)); rows[v.id] = { older: score(d.slice(0, half)), newer: score(d.slice(half)) }; }
  const best = VARIANTS.map(v => v.id).sort((a, b) => rows[b].older.mean - rows[a].older.mean)[0], on = d => new Date(d[0][0] * 1000).toISOString().slice(0, 10);
  return { byTrial: rows, pass: rows[best].newer.ci?.[0] > 0, trades: [], summary: { best, days: q.length, older: half, from: on(q[0]), to: on(q.at(-1)), rows } };
}

E.EXPERIMENTS.r = {
  name: "The spammer: in quick, out quick, on the cheapest gold",
  hypothesis: "Many quick trades on the ECN gold with a small profit order and a small stop, following the candle, going against it, or waiting with a limit order, have a positive average trade after the spread and the commission.",
  rule: "The demo broker's XAUUSD.ecn quotes, one a second, $7 a lot commission assumed. While the one-minute candle has moved $0.30: a market order with it or against it, filled a second later, or a limit order against it $0.30 further, for a minute. Out at a profit of $0.50, $1 or $2, or a stop of $0.50, $1 or $1.50, at the broker; flat at the day's end. The next trade at once. Size: a $30 move is all the money; no more trades that day after losing 30%.",
  metric: "Average trade as a share of the money, the day as the independent unit (bootstrap 95% interval); the variant with the best average on the older half of the days is judged on the newer half.",
  threshold: "Pass only if that variant's interval on the newer half is above 0.",
  trials: () => VARIANTS.map(v => v.id),
  run() { return fs.existsSync(C.file("XAUUSD.ecn_1s.bin")) ? run(C.loadQuotes("XAUUSD.ecn_1s.bin")) : { skipped: "no ECN gold quotes: run py -3 scripts/gold_ticks.py 75 XAUUSD.ecn first" }; },
};
module.exports = { day, ride, run, VARIANTS };
