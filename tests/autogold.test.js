// node --test tests/   Gold AUTO 1.20 (scripts/experiment-autogold.js): out before the candle turns.
const test = require("node:test");
const assert = require("node:assert");
const X = require("../scripts/experiment-autogold.js");
const v = X.VARIANTS.find(x => !x.old && x.body === 0.6 && x.give === 0.6 && !x.trend);
const path = mids => mids.map((m, i) => [86400 + i, m - 0.05, m + 0.05]);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("Gold AUTO: in on the candle's push, out when it gives back $0.60 from its best, commission paid", () => {
  const [a] = X.day(path([100, 100.7, 100.8, 101.5, 101.9, 101.3, 101.3]), v);
  assert.equal(a.side, 1); near(a.usd, 101.25 - 100.85 - 0.07);
});

test("Gold AUTO: out when ahead but no new best for 20 seconds", () => {
  const [a] = X.day(path([100, 100.7, 101, 101.6, ...Array(25).fill(101.6)]), v);
  near(a.usd, 101.55 - 101.05 - 0.07);
});

test("Gold AUTO: no entry when the candle only creeps there, without the push of the last seconds", () => {
  const creep = path(Array.from({ length: 55 }, (_, i) => 100 + 0.015 * i)); // $0.60 from the open after 40 s, but only $0.075 in any 5 s
  assert.equal(X.day(creep, v).length, 0);
  assert.ok(X.day(creep, X.VARIANTS.find(x => x.old)).length > 0, "AUTO 1.10 does enter on it");
});

const P = require("../scripts/experiment-probgold.js");
test("Chart reading: a steady climb votes up on every timeframe, a steady fall down, only after the warm-up", () => {
  const up = Array.from({ length: 240 * 25 }, (_, m) => [m, 1000 + m * 0.01]), down = up.map(([m, c]) => [m, 2000 - c]);
  const su = P.votes(up), sd = P.votes(down), last = up.at(-1)[0];
  assert.equal(su.get(last), 5); assert.equal(sd.get(last), -5);
  assert.equal(su.has(0), false, "no score before every timeframe has 20 closed candles");
});
test("Chart reading: AUTO skips a candle the timeframes do not agree with", () => {
  const base = X.VARIANTS.find(x => !x.old && x.body === 0.6 && x.give === 0.6 && !x.trend), q = path([100, 100.7, 100.8, 101.5, 101.9, 101.3, 101.3]), m = Math.floor(q[1][0] / 60);
  assert.equal(X.day(q, { ...base, agree: 3, votes: new Map([[m, -3]]) }).length, 0);
  assert.equal(X.day(q, { ...base, agree: 3, votes: new Map([[m, 3]]) }).length > 0, true);
});
