// Experiment o: the candle robot (n) with the exit the user asked for on Nov 24, "when it feels like it
// is going down he closes the trade, same on the reverse", and size growing with the profit. On the demo
// broker's own quotes, the last of each second (scripts/gold_ticks.py), buying at the ask and selling at
// the bid, every order filled one second after its reason.
//   node scripts/experiments.js o
const fs = require("node:fs");
const path = require("node:path");
const E = require("./experiments");
const S = require("./lib/stats");
const FILE = path.join(__dirname, "..", "data", "futures", "XAUUSD_1s.bin");
const WIPE = 30, BODY = 0.3, STOP = 0.2, MINUTES = 30, START = 1000;
// Exits, in dollars of gold: target (profit), flip (the candle being drawn turned this far against the
// trade: close), reverse (and at once the other way), trail (this far back from the round's best price).
const EXITS = [
  { id: "v1.50: profit 1%", target: 0.3 },
  ...[0.3, 0.6, 1].flatMap(flip => [0.3, null].flatMap(target => [false, true].map(reverse => ({ id: `out on a $${flip} turn${target ? ", profit 1%" : ", no profit target"}${reverse ? ", then the other way" : ""}`, flip, target, reverse })))),
  ...[0.5, 1, 2, 4].map(trail => ({ id: `out $${trail} back from its best`, trail })),
];
// The mirror has no flip versions: it is in against the candle, so it would leave as it enters.
const VARIANTS = EXITS.flatMap(x => (x.flip ? [1] : [1, -1]).map(way => ({ ...x, way, id: `${way > 0 ? "with" : "against"} the candle|${x.id}` })));
const r4 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);

// One day's rounds: r is the share of the money made, with a size at which WIPE dollars is all of it.
function day(q, v) {
  const rounds = [];
  let min = -1, open = 0, used = -1, side = 0, px = 0, at = 0, best = 0, want = null; // want: the order sent a second ago
  for (let i = 0; i < q.length; i++) {
    const [t, bid, ask] = q[i], last = i === q.length - 1;
    if (want || (last && side)) {
      if (side) { rounds.push({ r: side * ((side > 0 ? bid : ask) - px) / WIPE, side, secs: t - at }); side = 0; }
      if (want && !last) { side = want.side; if (side) { px = side > 0 ? ask : bid; at = t; best = 0; } }
      want = null;
    }
    const m = Math.floor(t / 60);
    if (m !== min) { min = m; open = bid; }
    const body = bid - open, color = Math.abs(body) >= BODY ? Math.sign(body) : 0;
    if (side) {
      const gain = side * ((side > 0 ? bid : ask) - px);
      best = Math.max(best, gain);
      const turned = v.flip && -side * body >= v.flip;
      if ((v.target && gain >= v.target) || gain <= -STOP * WIPE || t - at >= MINUTES * 60 || (v.trail && best - gain >= v.trail) || turned) {
        want = { side: turned && v.reverse ? -side : 0 };
        if (want.side) used = m;
      }
    } else if (color && m !== used && !last) { want = { side: color * v.way }; used = m; }
  }
  return rounds;
}
function score(days, v) {
  const D = days.map(q => day(q, v)), all = D.flat(), m = S.bootstrapDays(D, ds => S.mean(ds.flat().map(x => x.r)));
  const win = all.filter(x => x.r > 0), loss = all.filter(x => x.r <= 0);
  return { n: all.length, perDay: r4(all.length / days.length), wonShare: r4(win.length / (all.length || 1)), avgWin: r4(S.mean(win.map(x => x.r))), avgLoss: r4(S.mean(loss.map(x => x.r))), mean: r4(m.value), ci: m.ci?.map(r4) ?? null };
}
// The money after the rounds in order: size from the start money plus `grow` times the profit, smaller
// after losses, and a try ends at half. Same rounds, only the size changes.
function money(rounds, grow) {
  let b = START, tries = 1, won = 0, kept = 0;
  for (const { r } of rounds) {
    b += r * Math.max(0, b > START ? START + grow * (b - START) : b);
    if (b <= START / 2 || b >= START * 10) { if (b > START) won++; kept += Math.max(0, b); tries++; b = START; }
  }
  return { tries, won, net: Math.round(kept + b - tries * START) };
}
function run(days) {
  const half = Math.ceil(days.length / 2), older = days.slice(0, half), newer = days.slice(half), byTrial = {}, rows = {};
  for (const v of VARIANTS) byTrial[v.id] = rows[v.id] = { older: score(older, v), newer: score(newer, v) };
  const id = VARIANTS.map(v => v.id).sort((a, b) => rows[b].older.mean - rows[a].older.mean)[0], v = VARIANTS.find(x => x.id === id);
  const grow = Object.fromEntries([1, 3, 5].map(g => [g, money(newer.flatMap(q => day(q, v)), g)]));
  return { byTrial, pass: rows[id].newer.ci?.[0] > 0, trades: [], summary: { days: days.length, older: half, from: date(days[0]), to: date(days.at(-1)), best: id, grow, rows } };
}
const date = q => new Date(q[0][0] * 1000).toISOString().slice(0, 10);
function load() {
  const b = fs.readFileSync(FILE), u = new Uint32Array(b.buffer, b.byteOffset, b.length / 4), f = new Float32Array(b.buffer, b.byteOffset, b.length / 4), by = {};
  for (let i = 0; i < u.length; i += 3) (by[Math.floor(u[i] / 86400)] ||= []).push([u[i], f[i + 1], f[i + 2]]);
  return Object.values(by);
}

E.EXPERIMENTS.o = {
  name: "The candle robot that leaves when gold turns against it, with size growing with the profit",
  hypothesis: "Closing when the one-minute candle turns against the trade (or when the price comes back from its best) instead of at a far stop gives a positive average round after the broker's real spread; betting more after profit then grows the money.",
  rule: "The demo broker's XAUUSD quotes, last of each second, every order filled at the next second's bid or ask. A candle that has moved $0.30 is bought (blue) or sold (red), one round a candle. Out: at a $0.30 profit (some variants), when the candle turns $0.30, $0.60 or $1 against the trade (some then go the other way), or $0.50, $1, $2 or $4 back from the round's best; always at a $6 loss, after 30 minutes or at the day's end. The mirror bets against the candle. Size: a $30 move is all the money.",
  metric: "Average round as a share of the money, with the day as the independent unit (bootstrap 95% interval). The variant with the best average on the older half of the days is judged on the newer half.",
  threshold: "Pass only if that variant's interval on the newer half is above 0.",
  trials: () => VARIANTS.map(v => v.id),
  run() { return fs.existsSync(FILE) ? run(load()) : { skipped: "no gold quotes: run py -3 scripts/gold_ticks.py first" }; },
};
module.exports = { day, score, money, run, VARIANTS };
