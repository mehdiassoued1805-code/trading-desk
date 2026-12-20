// node --test tests/   The candle version of the gold robot (scripts/experiment-candle.js): the signal
// reads only closed candles, and sells mirror buys. Nothing here fetches or writes.
const test = require("node:test");
const assert = require("node:assert");
const X = require("../scripts/experiment-candle.js");

test("Candle: up buys, down sells, flat nothing; 'big' needs a large body closing at its end", () => {
  const small = Array.from({ length: 25 }, (_, i) => [i * 60, 100, 100.3, 99.9, 100.2]);
  assert.equal(X.signal(small, 24, "any"), 1);
  assert.equal(X.signal([[0, 100, 101, 99, 100]], 0, "any"), 0);
  assert.equal(X.signal(small, 24, "big"), 0, "an ordinary body is not big");
  const bars = [...small.slice(0, 24), [24 * 60, 100, 101.1, 99.9, 101]];
  assert.equal(X.signal(bars, 24, "big"), 1);
  bars[24] = [24 * 60, 100, 103, 99.9, 100.4]; assert.equal(X.signal(bars, 24, "big"), 0, "a big body that closed in the middle of its range is not");
  bars[24] = [24 * 60, 101, 101.1, 99.9, 100]; assert.equal(X.signal(bars, 24, "big"), -1);
});

test("Candle: a sell earns when gold falls, and a round opens only after a candle in its direction", () => {
  const v = X.VARIANTS.find(x => x.way > 0 && x.candle === "any"), down = Array.from({ length: 30 }, (_, i) => [i * 60, 4000 - i * 2, 4000 - i * 2, 3997.5 - i * 2, 3998 - i * 2]);
  const d = X.day(down, v, true);
  assert.ok(d.rounds.length > 0 && d.rounds.every(r => r.side === -1), "every candle fell, so every round sold");
  assert.ok(d.result > 0);
  const flat = Array.from({ length: 30 }, (_, i) => [i * 60, 4000, 4001, 3999, 4000]);
  assert.equal(X.day(flat, v, true).rounds.length, 0, "no direction, no round");
});
