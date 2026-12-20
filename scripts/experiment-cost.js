// Experiment p: can the candle robot be repaired? Experiment o lost about the spread a round with every
// exit, so here the cost is made smaller in the two ways there are: a cheaper gold symbol (the broker's
// ECN one) and slower candles, where the same cost is a small part of the move. Then what $20 does.
//   py -3 scripts/gold_ticks.py 75 && py -3 scripts/gold_ticks.py 75 XAUUSD.ecn && py -3 scripts/gold_ticks.py bars
//   node --max-old-space-size=6000 scripts/experiments.js p
const fs = require("node:fs");
const path = require("node:path");
const E = require("./experiments");
const S = require("./lib/stats");
const DIR = path.join(__dirname, "..", "data", "futures"), file = n => path.join(DIR, n);
const WIPE = 30, SPREAD = 0.24, ATR = 100;
// The ECN symbol's commission is not known yet: $7 a lot for the whole trade is assumed.
const COSTS = { standard: { file: "XAUUSD_1s.bin", commission: 0 }, ecn: { file: "XAUUSD.ecn_1s.bin", commission: 0.07 } };
const QUICK = Object.keys(COSTS).flatMap(sym => [[1, 0.3, 1], [5, 0.7, 2], [15, 1.2, 4], [60, 2.4, 8]].flatMap(([tf, body, trail]) => [1, -1].map(way => ({ part: "quick", sym, tf, body, trail, way, id: `${sym}|${way > 0 ? "with" : "against"} the ${tf}-minute candle, out $${trail} back from its best` }))));
const SLOW = [15, 60, 240].flatMap(tf => [["candle", 0], ["breakout", 20], ["breakout", 100]].flatMap(([kind, len]) => [2, 4].flatMap(k => [1, -1].map(way => ({ part: "slow", tf, kind, len, k, way, id: `${way > 0 ? "with" : "against"} the ${tf}-minute ${kind}${len ? ` of ${len} bars` : ""}|out ${k} ATR back from its best` })))));
const r4 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000);
const dayOf = t => Math.floor(t / 86400);

// Quotes of one a second, orders filled a second later, one round a candle, flat at the day's end.
function quick(q, v) {
  const rounds = [], cost = COSTS[v.sym].commission;
  let min = -1, open = 0, used = -1, side = 0, px = 0, at = 0, best = 0, low = 0, want = null;
  for (let i = 0; i < q.length; i++) {
    const [t, bid, ask] = q[i], last = i === q.length - 1;
    if (want != null || (last && side)) {
      if (side) { const usd = side * ((side > 0 ? bid : ask) - px) - cost; rounds.push({ usd, r: usd / WIPE, low: Math.min(low, usd), side, t: at }); side = 0; }
      if (want && !last) { side = want; px = side > 0 ? ask : bid; at = t; best = low = 0; }
      want = null;
    }
    const m = Math.floor(t / (v.tf * 60));
    if (m !== min) { min = m; open = bid; }
    if (side) {
      const gain = side * ((side > 0 ? bid : ask) - px);
      best = Math.max(best, gain); low = Math.min(low, gain);
      if (best - gain >= v.trail) want = 0;
    } else if (Math.abs(bid - open) >= v.body && m !== used && !last) { want = Math.sign(bid - open) * v.way; used = m; }
  }
  return rounds;
}
function resample(bars, tf) {
  const out = [];
  for (const [t, o, h, l, c] of bars) { const s = Math.floor(t / (tf * 60)) * tf * 60, b = out.at(-1); if (b && b[0] === s) { b[2] = Math.max(b[2], h); b[3] = Math.min(b[3], l); b[4] = c; } else out.push([s, o, h, l, c]); }
  return out;
}
// Bars: everything is decided on a closed bar and filled at the next open, so the path inside a bar
// does not matter. r is in units of the distance risked (k times the ATR at entry). With swap.per the
// overnight cost is for gold at that price, and smaller when gold was cheaper.
function slow(bars, v, swap, spread = SPREAD) {
  const rounds = [], tr = bars.map((b, i) => (i ? Math.max(b[2], bars[i - 1][4]) - Math.min(b[3], bars[i - 1][4]) : b[2] - b[3]));
  let atr = S.mean(tr.slice(0, ATR)), side = 0, px = 0, at = 0, best = 0, low = 0, dist = 0;
  for (let i = ATR; i < bars.length - 1; i++) {
    const [t, o, h, l, c] = bars[i], next = bars[i + 1];
    atr += (tr[i] - atr) / ATR;
    if (side && v.tp) { // optional take-profit at v.tp x the risk, filled inside the bar like a broker's order (or at the open past it)
      const T = px + side * v.tp * dist;
      if (side > 0 ? h >= T : l <= T) {
        const fill = side > 0 ? Math.max(o, T) : Math.min(o, T), nights = dayOf(t) - dayOf(at), usd = side * (fill - px) - spread + nights * (side > 0 ? swap.long : swap.short) * (swap.per ? px / swap.per : 1);
        rounds.push({ usd, r: usd / dist, low: Math.min(low - spread, usd), side, t: at, tp: true }); side = 0;
      }
    }
    if (side) {
      best = Math.max(best, side * (c - px)); low = Math.min(low, side * ((side > 0 ? l : h) - px));
      if (best - side * (c - px) >= dist) {
        const nights = dayOf(next[0]) - dayOf(at), usd = side * (next[1] - px) - spread + nights * (side > 0 ? swap.long : swap.short) * (swap.per ? px / swap.per : 1);
        rounds.push({ usd, r: usd / dist, low: Math.min(low - spread, usd), side, t: at }); side = 0;
      }
    }
    if (!side) {
      let s = 0;
      if (v.kind === "candle") s = Math.abs(c - o) >= 0.5 * atr ? Math.sign(c - o) : 0;
      else if (i > v.len) { let hi = -Infinity, lo = Infinity; for (let j = i - v.len; j < i; j++) { if (bars[j][2] > hi) hi = bars[j][2]; if (bars[j][3] < lo) lo = bars[j][3]; } s = c > hi ? 1 : c < lo ? -1 : 0; }
      if (s) { side = s * v.way; px = next[1]; at = next[0]; best = low = 0; dist = v.k * atr; }
    }
  }
  return rounds;
}
// Weeks are the independent unit for the slow part, days for the quick one.
function score(rounds, unit, span) {
  const g = {}; for (const x of rounds) (g[Math.floor(x.t / 86400 / unit)] ||= []).push(x);
  const m = S.bootstrapDays(Object.values(g), ds => S.mean(ds.flat().map(x => x.r))), win = rounds.filter(x => x.r > 0), loss = rounds.filter(x => x.r <= 0), avg = side => r4(S.mean(rounds.filter(x => x.side === side).map(x => x.r)));
  return { n: rounds.length, perDay: r4(rounds.length / span), wonShare: r4(win.length / (rounds.length || 1)), avgWin: r4(S.mean(win.map(x => x.r))), avgLoss: r4(S.mean(loss.map(x => x.r))), mean: r4(m.value), ci: m.ci?.map(r4) ?? null, buys: avg(1), sells: avg(-1), usd: r4(S.mean(rounds.map(x => x.usd))) };
}
// $20 with the smallest order (1 ounce), from each start on: wiped when the loss in a round leaves less
// than the broker's stop out, doubled at $40.
function twenty(starts) {
  const out = { tries: 0, wiped: 0, doubled: 0, neither: 0, rounds: [] };
  for (const rounds of starts) {
    let b = 20, n = 0, end = "neither";
    for (const x of rounds) { n++; const oz = Math.max(1, Math.floor(b / WIPE)); if (b + x.low * oz <= 2.2 * oz) { end = "wiped"; break; } b += x.usd * oz; if (b >= 40) { end = "doubled"; break; } }
    out.tries++; out[end]++; out.rounds.push(n);
  }
  out.rounds = out.rounds.sort((a, b) => a - b)[Math.floor(out.rounds.length / 2)];
  return out;
}
function loadQuotes(name) {
  const b = fs.readFileSync(file(name)), u = new Uint32Array(b.buffer, b.byteOffset, b.length / 4), f = new Float32Array(b.buffer, b.byteOffset, b.length / 4), by = {};
  for (let i = 0; i < u.length; i += 3) (by[dayOf(u[i])] ||= []).push([u[i], f[i + 1], f[i + 2]]);
  return Object.values(by);
}
// One family: choose on the older half, judge on the newer, then try $20 from each day (week) of the newer half.
function family(variants, get, cut, unit, span) {
  const rows = {}, kept = {};
  for (const v of variants) { const all = get(v), older = all.filter(x => x.t < cut), newer = all.filter(x => x.t >= cut); kept[v.id] = newer; rows[v.id] = { older: score(older, unit, span.older), newer: score(newer, unit, span.newer) }; }
  const best = variants.map(v => v.id).sort((a, b) => rows[b].older.mean - rows[a].older.mean)[0], keys = [...new Set(kept[best].map(x => Math.floor(x.t / 86400 / unit)))];
  return { best, pass: rows[best].newer.ci?.[0] > 0, rows, twenty: twenty(keys.map(k => kept[best].filter(x => Math.floor(x.t / 86400 / unit) >= k))) };
}
function run() {
  const byTrial = {}, rounds = {};
  let days;
  for (const sym of Object.keys(COSTS)) { const q = loadQuotes(COSTS[sym].file); days = q.map(d => d[0][0]); for (const v of QUICK.filter(x => x.sym === sym)) rounds[v.id] = q.flatMap(d => quick(d, v)); }
  const half = Math.ceil(days.length / 2);
  const A = family(QUICK, v => rounds[v.id], days[half], 1, { older: half, newer: days.length - half });
  const M = JSON.parse(fs.readFileSync(file("XAUUSD_M15.json"), "utf8")), swap = { long: M.swapLong / 100, short: M.swapShort / 100 }, cut = M.bars[Math.ceil(M.bars.length / 2)][0], tfs = {};
  const len = (a, b) => new Set(M.bars.filter(x => x[0] >= a && x[0] < b).map(x => dayOf(x[0]))).size;
  const B = family(SLOW, v => slow(tfs[v.tf] ||= resample(M.bars, v.tf), v, swap), cut, 7, { older: len(0, cut), newer: len(cut, Infinity) });
  Object.assign(byTrial, A.rows, B.rows);
  const on = t => new Date(t * 1000).toISOString().slice(0, 10);
  return { byTrial, pass: !!(A.pass || B.pass), trades: [], summary: { quick: { ...A, days: days.length, older: half, from: on(days[0]), to: on(days.at(-1)) }, slow: { ...B, from: on(M.bars[0][0]), cut: on(cut), to: on(M.bars.at(-1)[0]) } } };
}

E.EXPERIMENTS.p = {
  name: "Repairing the candle robot: a cheaper gold symbol, and slower candles",
  hypothesis: "With the ECN symbol's smaller spread, or on slower candles and breakouts where the cost is a small part of the move, the robot that follows the candle and leaves when gold comes back from its best has a positive average round.",
  rule: "Quick: the demo broker's XAUUSD and XAUUSD.ecn quotes, one a second, filled a second later ($7 a lot commission assumed on ECN); the candle of 1, 5, 15 or 60 minutes that moved $0.30, $0.70, $1.20 or $2.40 is followed, out $1, $2, $4 or $8 back from its best, flat at the day's end. Slow: three years of 15-minute bars, also as 1 and 4 hour ones; a candle of half an ATR, or a close beyond the last 20 or 100 bars, entered at the next open, out on a close 2 or 4 ATR back from its best, $0.24 spread and the broker's overnight swap. The mirrors trade the other way.",
  metric: "Average round (quick: share of the money at a size where $30 is all of it; slow: units of the distance risked); day (slow: week) as the independent unit, bootstrap 95% interval. In each part the variant with the best average on the older half is judged on the newer half. Then $20 at the smallest order of 1 ounce.",
  threshold: "Pass only if the chosen variant of a part has an interval above 0 on the newer half.",
  trials: () => [...QUICK, ...SLOW].map(v => v.id),
  run() { return [COSTS.standard.file, COSTS.ecn.file, "XAUUSD_M15.json"].every(n => fs.existsSync(file(n))) ? run() : { skipped: "no gold quotes: see the top of experiment-cost.js" }; },
};
module.exports = { quick, slow, resample, score, twenty, file, loadQuotes, QUICK, SLOW };
