// node --test tests/   Experiment y (scripts/experiment-2y.js): the opening-range rule by hand.
const test = require("node:test");
const assert = require("node:assert");
const Y = require("../scripts/experiment-2y");

const NY = (d, h, m = 0) => Date.UTC(2026, 0, d, h + 5, m) / 1000; // January: New York is UTC-5
const bar = (t, o, h, l, c, sp = 0.1) => [t, o, h, l, c, 100, sp];

test("Two years: the 15-minute opening range, long on a close above, stop at its low, 1R", () => {
  const day = [bar(NY(14, 9, 30), 100, 101, 99, 100.5), bar(NY(14, 9, 45), 100.5, 101.5, 100.4, 101.2), // closes above 101
    bar(NY(14, 10), 101.2, 103.3, 101.1, 103), bar(NY(14, 10, 15), 103, 103.5, 102.8, 103.2)];
  const t = Y.orb(day);
  assert.equal(t.length, 1); assert.equal(t[0].t, NY(14, 10));
  assert.ok(Math.abs(t[0].r - (1 - 0.1 / 2.2)) < 1e-9, `entry 101.2, risk 2.2, target 103.4 reached: ${t[0].r}`);
  assert.ok(Y.CELLS.length > 40, "every strategy's cells are listed");
});

test("RSI(2) stocks: the 10% a year swap per night, trades a weekday and positions open at once", () => {
  const { load, nightOf } = require("../scripts/experiment-rsi2-stocks");
  assert.ok(Math.abs(nightOf({ swap_mode: 5, swap_long: -10 })(360) - 0.1) < 1e-12, "10% a year of 360 is 0.1 a night");
  const D = 86400, L = load([{ t: 0, out: 3 * D }, { t: D, out: 2 * D }, { t: 7 * D, out: 8 * D }]);
  assert.equal(L.maxOpen, 2); assert.equal(L.daysWithTrade, 3); assert.ok(Math.abs(L.perDay - 3 / 5) < 1e-9);
});

test("Spread experiment: adds the cost back for the before-spread mean and keeps only cheap trades", () => {
  const { split } = require("../scripts/experiment-spread");
  const s = split([{ t: 1, r: -0.5, cost: 0.6 }, { t: 2, r: 0.95, cost: 0.05 }], 0.1);
  assert.equal(s.gross.avg, 0.55); assert.equal(s.net.avg, 0.225);
  assert.equal(s.cheap.all.n, 1); assert.equal(s.cheap.all.avg, 0.95); assert.equal(s.share, 0.5);
});
