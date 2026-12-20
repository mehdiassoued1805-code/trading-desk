// The tick reduction behind experiment ay's real order filter (scripts/valentini-ticks.js), on hand-built prints.
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseTicks, reduceTicks, coverage } = require("../scripts/valentini-ticks");

const T0 = Date.UTC(2026, 11, 10, 14, 30) / 1000;
const at = (ms, price, size) => [T0 * 1e6 + ms * 1000, price, size]; // milliseconds after the window's start
const one = (ticks, minutes = 1) => reduceTicks(ticks, T0, T0 + 60 * minutes);

test("parse: nanosecond UTC times become whole microseconds", () => {
  const rows = parseTicks('"time","price","size","kind"\n"2026-12-10 14:30:00.000491999",26574.25,3,"trade"\n"2026-12-10 14:30:01",26574,1,"trade"\n');
  assert.deepEqual(rows, [[T0 * 1e6 + 491, 26574.25, 3], [T0 * 1e6 + 1e6, 26574, 1]]);
  assert.throws(() => parseTicks("nope"), /no tick columns/);
});

test("tick rule: up-tick buy, down-tick sell, unchanged keeps the side, no side before the first change", () => {
  const [r] = one([at(0, 100, 50), at(1000, 100.25, 30), at(2000, 100.25, 31), at(3000, 100, 40), at(4000, 100, 35)]);
  assert.equal(r.buy30, 61); assert.equal(r.buyOrders, 2); assert.equal(r.maxBuy, 31); // two orders: a second apart
  assert.equal(r.sell30, 75); assert.equal(r.sellOrders, 2); assert.equal(r.maxSell, 40);
  assert.equal(r.vol, 186); assert.equal(r.prints, 5); assert.equal(r.big, 5); // the first print counts as volume, not as an order
});

test("an order: one side, each print at most 50 ms after the last, 30 contracts or more", () => {
  const order = gap => one([at(-500, 100, 1), at(0, 100.25, 10), at(gap, 100.25, 10), at(2 * gap, 100.5, 10)])[0];
  assert.equal(order(50).buy30, 30); assert.equal(order(50).big, 0); // each gap is 50 ms, the whole lasts 100
  assert.equal(order(51).buy30, 0); assert.equal(order(51).maxBuy, 10);
  const cut = one([at(-500, 100, 1), at(0, 100.25, 20), at(10, 100, 5), at(20, 100.25, 20)])[0]; // a sell in between
  assert.equal(cut.buy30, 0); assert.equal(cut.maxBuy, 20); assert.equal(cut.maxSell, 5);
  assert.equal(one([at(-500, 100, 1), at(0, 100.25, 29)])[0].buy30, 0);
});

test("window edges: the lead only gives the side, orders are cut at the minute, the end is out", () => {
  const rows = one([at(-30, 100, 1), at(-20, 100.25, 25), at(10, 100.25, 29), at(59990, 100.25, 20), at(60010, 100.25, 20), at(119999, 100.25, 40), at(120000, 100.25, 99)], 2);
  assert.deepEqual(rows.map(r => r.t), [T0, T0 + 60]);
  assert.deepEqual(rows.map(r => r.buy30), [0, 40]); // 25 before the start do not join 29; 20 and 20 sit in two bars
  assert.deepEqual(rows.map(r => r.maxBuy), [29, 40]); assert.deepEqual(rows.map(r => r.vol), [49, 60]);
  assert.deepEqual(one([]).map(r => [r.vol, r.prints, r.bounce]), [[0, 0, null]]);
});

test("the bounce: price changes answered by the other direction in the first ten seconds", () => {
  const [r] = one([at(0, 100, 1), at(100, 100.5, 1), at(200, 100.5, 1), at(300, 100.25, 1), at(400, 100, 1), at(500, 100.75, 1), at(11000, 100, 1)]);
  assert.equal(r.flips, 2); assert.equal(r.bounce, 0.5); // 0.25 down after the up-tick, then 0.75 up after a down-tick
  assert.deepEqual([r.p0, r.p1], [100, 100.75]);
});

test("coverage: only dates whose every window has ticks", () => {
  const w = (date, t0) => ({ date, t0, t1: t0 + 120 }), all = [w("2026-01-02", 0), w("2026-01-05", 600), w("2026-01-06", 1200), w("2026-01-06", 1800), w("2026-01-07", 2400)];
  const have = new Map([600, 660, 1200, 1260, 1800, 2400, 2460].map(t => [t, {}])), c = coverage(all, have); // 2026-01-06 lacks a minute
  assert.equal(c.from, "2026-01-05"); assert.deepEqual(c.gaps, ["2026-01-06"]);
  assert.deepEqual(["2026-01-02", "2026-01-05", "2026-01-06", "2026-01-07"].map(c.has), [false, true, false, true]);
});
