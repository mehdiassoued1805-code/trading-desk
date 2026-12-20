// node --test tests/   The candle robot that leaves when gold turns (scripts/experiment-flip.js).
const test = require("node:test");
const assert = require("node:assert");
const X = require("../scripts/experiment-flip.js");
const v = id => X.VARIANTS.find(x => x.id === `with the candle|${id}`);
// One quote a second, spread 0.2.
const path = mids => mids.map((m, i) => [86400 + i, m - 0.1, m + 0.1]);

test("Flip: a blue candle is bought a second later at the ask, and left when the candle turns", () => {
  const q = path([100, 100.4, 100.5, 101, 100, 99.3, 99.2, ...Array(50).fill(99.2)]);
  const [first] = X.day(q, v("out on a $0.6 turn, no profit target"));
  assert.equal(first.side, 1);
  assert.ok(Math.abs(first.r - (99.1 - 100.6) / 30) < 1e-9, "in at the 100.6 ask, turned at 99.3, out a second later at the 99.1 bid");
});

test("Flip: the reversing version sells in the same second it leaves the buy", () => {
  const q = path([100, 100.4, 100.5, 101, 100, 99.3, 99.2, 98, ...Array(40).fill(97)]);
  const R = X.day(q, v("out on a $0.6 turn, no profit target, then the other way"));
  assert.deepEqual(R.map(r => r.side), [1, -1]);
  assert.ok(Math.abs(R[1].r - (99.1 - 97.1) / 30) < 1e-9);
});

test("Flip: one round a candle, and growing size only bets the profit", () => {
  const q = path([100, 100.4, ...Array(55).fill(101)]);
  assert.equal(X.day(q, v("v1.50: profit 1%")).length, 1);
  assert.deepEqual(X.money([{ r: 0.1 }, { r: 0.1 }], 1), { tries: 1, won: 0, net: 210 });
  assert.deepEqual(X.money([{ r: 0.1 }, { r: 0.1 }], 3), { tries: 1, won: 0, net: 230 });
  assert.deepEqual(X.money([{ r: -0.6 }], 3), { tries: 2, won: 0, net: -600 });
});
