// node --test tests/   GoldScalper 2.0 (scripts/experiment-scalper.js): the direction comes from closed
// candles only, orders follow it, costs and limits hold.
const test = require("node:test");
const assert = require("node:assert");
const { TD } = require("../scripts/lib/deskrun.js");
const X = require("../scripts/experiment-scalper.js");
const DAY = 86400e3, START = Date.parse("2026-07-06T00:00:00Z");

// Days of random prices, one tick every 5 seconds from 01:00 on.
function made(days, spread = 0.1, seed = 5) {
  const rand = TD.rng(seed); let m = 3500;
  return Array.from({ length: days }, (_, d) => {
    const n = 23 * 720 - 10, q = { start: START + d * DAY, t: new Uint32Array(n), b: new Float32Array(n), a: new Float32Array(n) };
    for (let i = 0; i < n; i++) { m += (rand() - 0.5) * 1.6; q.t[i] = 3600e3 + i * 5000; q.b[i] = m; q.a[i] = m + spread; }
    return q;
  });
}
const wide = Array(24).fill(9);
const V = { t: 1.5, s: 1, mins: 60 };

test("Scalper: the direction does not change when every later tick is taken away", () => {
  const days = made(6), B = X.build(days), last = days[5];
  let seen = 0;
  for (const sig of Object.keys(X.SIGNALS)) {
    const bars = X.SIGNALS[sig].tf === 1 ? B.m1 : B.m5, n = sig === "quiet" ? 1 : X.SIGNALS[sig].n;
    const ends = bars.filter(b => b.end > last.start && X.direction(B, sig, n, b.end).dir).map(b => b.end).slice(0, 8);
    for (const at of ends) {
      const k = last.t.findIndex(t => last.start + t >= at), cut = { start: last.start, t: last.t.slice(0, k), b: last.b.slice(0, k), a: last.a.slice(0, k) };
      const C = X.build([...days.slice(0, 5), cut]);
      assert.deepEqual(X.direction(C, sig, n, at), X.direction(B, sig, n, at), `${sig} at ${at}`); seen++;
    }
  }
  assert.ok(seen > 15, "enough signals to check");
});

test("Scalper: a fresh price on the wrong side of the level cancels the direction", () => {
  const days = made(6), B = X.build(days), at = B.m5.find(b => b.end > days[5].start && X.direction(B, "failed", 20, b.end).dir).end, s = X.direction(B, "failed", 20, at);
  assert.equal(X.direction(B, "failed", 20, at, s.level - s.dir * 1).dir, 0);
  assert.equal(X.direction(B, "failed", 20, at, s.level + s.dir * 1).dir, s.dir);
});

test("Scalper: every order is the function's direction, one position at a time, and the limits hold", () => {
  const days = made(6), B = X.build(days); let buys = 0, sells = 0, pauses = 0;
  for (const sig of Object.keys(X.SIGNALS)) {
    const v = { ...V, n: sig === "quiet" ? 1 : X.SIGNALS[sig].n }, list = [4, 5].map(d => X.day(days[d], B, wide, sig, v));
    for (const T of list) for (let i = 0, run = 0; i < T.length; i++) {
      const x = T[i]; if (run === 2) { pauses++; assert.ok(x.t - T[i - 1].end >= 300e3, "5 minutes after two losses"); run = 0; }
      run = x.usd > 0 ? 0 : run + 1; x.order === "BUY" ? buys++ : sells++;
      assert.equal(x.dir, x.order === "BUY" ? 1 : -1); assert.ok(x.end >= x.t); assert.ok(x.t - x.bar < 60e3 + 10e3);
      if (i) { assert.ok(x.t > T[i - 1].end, "one position at a time"); }
      assert.ok(T.filter(y => y.t > x.t - 3600e3 && y.t <= x.t).length <= 10);
    }
    for (const T of list) { let s = 0; for (const x of T) { assert.ok(s > -200, "no entry after losing 2%"); s += x.usd; } }
    assert.equal(X.wrong(B, sig, v, list.flat()), 0);
  }
  assert.ok(buys > 5 && sells > 5 && pauses > 0);
});

test("Scalper: no entry when the spread is above its 80th percentile, or the target under three times the cost", () => {
  const days = made(6), B = X.build(days), skip = {};
  assert.equal(X.day(days[5], B, Array(24).fill(0.05), "failed", { ...V, n: 20 }, skip).length, 0);
  assert.ok(skip["spread above its 80th percentile"] > 0);
  const dear = made(6, 30), D = X.build(dear), why = {};
  assert.equal(X.day(dear[5], D, Array(24).fill(99), "failed", { ...V, n: 20 }, why).length, 0);
  assert.ok(why["target under 3 times the cost"] > 0);
});

test("Scalper: a loss at the stop is worse than the stop by the tick, and size keeps it near 0.25%", () => {
  const days = made(6), B = X.build(days), T = [4, 5].flatMap(d => X.day(days[d], B, wide, "failed", { ...V, n: 20 })), lost = T.filter(x => x.why === "stop"), won = T.filter(x => x.why === "target");
  assert.ok(lost.length && won.length);
  for (const x of lost) assert.ok(x.usd < -0.6 * 25 && x.usd > -2.5 * 25, String(x.usd));
  for (const x of won) assert.ok(x.usd > 0 && x.usd < 30);
});

test("Scalper: the spread table of a day comes from the ten days before it", () => {
  const days = made(11).map((q, d) => (d === 10 ? { ...q, a: q.b.map(b => b + 5) } : q)), P = X.spreads(days);
  assert.equal(P[9], null); assert.ok(Math.abs(P[10][12] - 0.1) < 0.011, "day 11's own wide spread is not in it");
});
