// node --test tests/   Repairing the candle robot (scripts/experiment-cost.js): costs are paid, nothing looks ahead.
const test = require("node:test");
const assert = require("node:assert");
const X = require("../scripts/experiment-cost.js");
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test("Cost: a quick round buys at the ask a second later and pays the ECN commission", () => {
  const q = [100, 100.4, 100.5, 103, 101.9, 101.8, 101.8].map((m, i) => [86400 + i, m - 0.1, m + 0.1]);
  const [std] = X.quick(q, X.QUICK.find(v => v.sym === "standard" && v.tf === 1 && v.way > 0)), [ecn] = X.quick(q, X.QUICK.find(v => v.sym === "ecn" && v.tf === 1 && v.way > 0));
  close(std.usd, 101.7 - 100.6); close(ecn.usd, std.usd - 0.07);
});

test("Cost: a slow round enters at the next open and pays the spread and the nights", () => {
  const flat = Array.from({ length: 130 }, (_, i) => [i * 900, 100, 100.5, 99.5, 100]);
  const up = Array.from({ length: 200 }, (_, i) => [(130 + i) * 900, 100 + i, 101 + i, 100 + i, 101 + i]), down = Array.from({ length: 60 }, (_, i) => [(330 + i) * 900, 300 - i, 300 - i, 299 - i, 299 - i]);
  const v = X.SLOW.find(x => x.tf === 15 && x.kind === "breakout" && x.len === 20 && x.k === 4 && x.way > 0), bars = [...flat, ...up, ...down];
  const [a] = X.slow(bars, v, { long: 0, short: 0 }), [b] = X.slow(bars, v, { long: -0.63, short: 0.25 });
  assert.equal(a.side, 1); assert.equal(a.t, 131 * 900, "the bar after the breakout");
  assert.ok(a.usd > 100);
  const nights = Math.round((a.usd - b.usd) / 0.63); assert.ok(nights >= 1); close(a.usd - b.usd, nights * 0.63);
  const cut = X.slow(bars.slice(0, 250), v, { long: 0, short: 0 }); assert.equal(cut.length, 0, "still open: a later bar is not read");
});

test("Cost: bars are joined by time, and $20 is wiped by a loss its margin cannot carry", () => {
  assert.deepEqual(X.resample([[0, 1, 2, 0, 1], [900, 1, 5, 1, 4], [3600, 4, 4, 3, 3]], 60), [[0, 1, 5, 0, 4], [3600, 4, 4, 3, 3]]);
  const r = X.twenty([[{ usd: 1, low: -18 }], [{ usd: 21, low: 0 }], [{ usd: 1, low: 0 }]]);
  assert.deepEqual([r.wiped, r.doubled, r.neither], [1, 1, 1]);
});
