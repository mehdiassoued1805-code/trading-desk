// node --test tests/   Experiment j's trend follower (scripts/experiment-trend.js).
const test = require("node:test");
const assert = require("node:assert");
const { trendTrades, verdict } = require("../scripts/experiment-trend.js");

const RULES = { look: 5, fast: 3, slow: 6, atrN: 3, mult: 2 };
// [t, o, h, l, c, v, spread] from closes; open = previous close, range 0.5 around the body.
const bars = cs => cs.map((c, i) => { const o = i ? cs[i - 1] : c; return [i, o, Math.max(o, c) + 0.5, Math.min(o, c) - 0.5, c, 1, 0.1]; });

test("Trend: a breakout in an uptrend enters at the next open, trails, and exits when a bar touches the stop", () => {
  const up = [100, 100, 100, 100, 100, 100, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 103, 102];
  const t = trendTrades(bars(up), RULES);
  assert.equal(t.length, 1);
  assert.equal(t[0].side, 1); assert.equal(t[0].t, 8, "bar 7 closes above the 5 before it, so the entry is bar 8's open");
  assert.ok(t[0].r > 1, "the trailing stop locked in a gain");
  assert.ok(t[0].costR > 0 && t[0].costR < 0.1, "the spread is paid in R");
});

test("Trend: no entry against the averages, and a still-open position is not counted", () => {
  const flat = Array(30).fill(100);
  assert.equal(trendTrades(bars(flat), RULES).length, 0);
  const runaway = Array.from({ length: 30 }, (_, i) => 100 + i);
  assert.equal(trendTrades(bars(runaway), RULES).length, 0, "it never touched its stop");
});

test("Trend: the verdict needs both halves above zero and the newer one with t of 2", () => {
  const mk = (n, r, t0) => Array.from({ length: n }, (_, i) => ({ t: t0 + i, r: r + (i % 2 ? 0.5 : -0.5), costR: 0.01 }));
  assert.equal(verdict([...mk(150, 0.3, 0), ...mk(150, 0.3, 1000)]).promising, true);
  assert.equal(verdict([...mk(150, 0.3, 0), ...mk(150, -0.1, 1000)]).promising, false, "the newer half lost");
  assert.equal(verdict([...mk(50, 0.3, 0), ...mk(50, 0.3, 1000)]).promising, false, "too few trades");
});
