// node --test tests/   Experiment x, emir's VWAP scalp (scripts/experiment-vwap.js): the profile and one trade by hand.
const test = require("node:test");
const assert = require("node:assert");
const X = require("../scripts/experiment-vwap");

const NY = (d, h, m = 0) => Date.UTC(2026, 0, d, h + 5, m) / 1000; // January: New York is UTC-5
const bar = (t, o, h, l, c, v = 100, sp = 0.01) => [t, o, h, l, c, v, sp];

test("VWAP: the volume profile's point of control and 70% value area", () => {
  const p = X.profile([bar(0, 100, 101, 99, 100, 1000), bar(60, 100, 105, 95, 100, 10)]);
  assert.ok(p.poc > 99 && p.poc < 101, `POC ${p.poc}: inside the heavy candle`);
  assert.ok(p.val >= 98.9 && p.vah <= 101.1, `${p.val}-${p.vah}: the heavy candle's range`);
});

test("VWAP: a rotational day, a dip through -1 SD that closes back is bought, half at VWAP, the rest at +1 SD", () => {
  const raw = [];
  for (let m = 570; m < 700; m++) raw.push(bar(NY(14, 0, m), 100, m % 2 ? 101 : 100.2, m % 2 ? 99.8 : 99, 100)); // flat around 100: VWAP 100
  const k = raw.length;
  raw.push(bar(NY(14, 0, 700), 100, 100, 98.9, 99.5));   // through -1 SD, closes back above, below VWAP
  raw.push(bar(NY(14, 0, 701), 99.5, 100.1, 99.4, 100)); // in at 99.5, VWAP reached: half out, stop to break-even
  raw.push(bar(NY(14, 0, 702), 100, 101.5, 99.9, 101.4)); // the rest at +1 SD
  for (let m = 703; m < 720; m++) raw.push(bar(NY(14, 0, m), 101.4, 101.5, 101.3, 101.4));
  const t = X.vwapScalp(raw, { session: "cash", step: 60 });
  assert.equal(t.length, 1); assert.equal(t[0].side, 1); assert.equal(t[0].t, raw[k + 1][0]);
  assert.ok(t[0].r > 0.5, `won: ${t[0].r}`); assert.equal(t[0].out, raw[k + 2][0], "the rest waits for +1 SD, not out with the first half");
});
