// node --test tests/   Experiment of (scripts/experiment-orderflow.js): the absorption rule and the 15-minute candles by hand.
const test = require("node:test");
const assert = require("node:assert");
const OF = require("../scripts/experiment-orderflow");

const bar = (i, o, h, l, c, v = 10, buy = 5) => [i * 300, o, h, l, c, v, buy];

test("Order flow: heavy selling at a new low that closes high is a buy, 1.5R target, fees taken", () => {
  const b = Array.from({ length: 24 }, (_, i) => bar(i, 100, 101, 99, 100));
  b.push(bar(24, 100, 101, 98, 100.5, 10, 4)); // new low, delta -20% of volume, closes in its top 83%
  b.push(bar(25, 100.5, 101, 99, 100.5), bar(26, 100.5, 105, 100, 104));
  const t = OF.trades(b, OF.RULES.absorption);
  assert.equal(t.length, 1); assert.equal(t[0].side, 1); assert.equal(t[0].t, 25 * 300);
  const cost = 2 * 0.0005 * 100.5 / 2.5; // entry 100.5, stop 98
  assert.ok(Math.abs(t[0].r - (1.5 - cost)) < 1e-9, `${t[0].r}`);
  assert.equal(OF.trades(b.slice(0, 24).concat([bar(24, 100, 101, 98, 100.5, 10, 6)], b.slice(25)), OF.RULES.absorption).length, 0, "buyers at the low is not absorption");
});

test("Order flow: 15-minute candles add up volume and taker buys", () => {
  const m = OF.resample([bar(0, 1, 3, 1, 2, 10, 7), bar(1, 2, 4, 0, 3, 5, 1), bar(3, 3, 3, 3, 3, 1, 1)], 900);
  assert.deepEqual(m, [[0, 1, 4, 0, 3, 15, 8], [900, 3, 3, 3, 3, 1, 1]]);
  assert.equal(OF.delta(m[0]), 1);
});
