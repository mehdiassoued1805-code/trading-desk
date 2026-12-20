// node --test tests/   Experiments aj/ak (scripts/experiment-5y.js): the broker's swap turned into slow()'s, and the breakout on made-up bars.
const test = require("node:test");
const assert = require("node:assert");
const X = require("../scripts/experiment-5y");

test("swap: points, yearly interest and none", () => {
  assert.deepEqual(X.swapOf("XAUUSD"), { long: -0.63, short: 0.25, per: 3661 }, "gold: -63 and +25 points of 0.01");
  const b = X.swapOf("BTCUSD"); assert.ok(Math.abs(b.long - -59190 * 0.2 / 360) < 1e-9, "bitcoin: -20% a year of the price, a night");
  assert.deepEqual(X.swapOf("Chainlink"), { long: 0, short: 0, per: 8.91 });
});

test("breakout: a long rise is bought and left on a 2 ATR drop", () => {
  const raw = []; let p = 100;
  for (let i = 0; i < 400; i++) { p += i < 200 ? (i % 2 ? 0.5 : -0.5) : i < 300 ? 1 : -3; raw.push([i * 3600, p, p + 0.5, p - 0.5, p, 1, 0.1]); }
  const t = X.breakout(raw, "Chainlink");
  assert.ok(t.length >= 1, "a trade"); assert.ok(t[0].r > 0, `the rise won: ${t[0].r}`); assert.ok(t[0].cost > 0);
});
