// node --test tests/   Experiment v (scripts/experiment-timeframes.js): any timeframe, the spread paid in R.
const test = require("node:test");
const assert = require("node:assert");
const { trades } = require("../scripts/experiment-timeframes");

test("Timeframes: a signal on hourly bars is followed to its target and pays the entry candle's spread", () => {
  const raw = Array.from({ length: 30 }, (_, i) => { const c = 100 + i, o = i ? c - 1 : c; return [1e9 + i * 3600, o, c + 0.2, o - 0.2, c, 1, 0.5]; });
  const m = { id: "x", minBar: 1, detect: i => (i === 5 ? { side: 1, stop: 103, target: 109, note: "" } : null) };
  const [t] = trades(m, raw);
  const risk = 105.01 - 103; // entry at the next open (105) plus one tick
  assert.equal(t.t, raw[5][0]);
  assert.ok(Math.abs(t.cost - 0.5 / risk) < 1e-9);
  assert.ok(Math.abs(t.r - ((109 - 105.01 - 0.01) / risk - 0.5 / risk)) < 0.01, "target less the spread");
});
