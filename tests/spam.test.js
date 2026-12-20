// node --test tests/   The spammer (scripts/experiment-spam.js): fills and costs.
const test = require("node:test");
const assert = require("node:assert");
const X = require("../scripts/experiment-spam.js");
const v = (entry, tp, sl) => X.VARIANTS.find(x => x.entry === entry && x.tp === tp && x.sl === sl);
const path = mids => mids.map((m, i) => [86400 + i, m - 0.05, m + 0.05]);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("Spam: a market order fills a second later, the profit order at its price, commission paid", () => {
  const [a] = X.day(path([100, 100.4, 100.5, 102, 102, 102]), v("with", 1, 1));
  assert.equal(a.side, 1); near(a.usd, 1 - 0.07);
});

test("Spam: a stop fills at the quote that passed it, not at its price", () => {
  const [a] = X.day(path([100, 100.4, 100.5, 98, 98]), v("with", 1, 1));
  near(a.usd, 97.95 - 100.55 - 0.07);
});

test("Spam: the limit order fills at its price only when the quote reaches it, and is dropped after a minute", () => {
  const limit = v("limit", 1, 1), [a] = X.day(path([100, 100.4, 100.6, 100.9, 99.6, 99.6]), limit);
  assert.equal(a.side, -1, "up candle: sells higher"); near(a.usd, 1 - 0.07);
  assert.equal(X.day(path([100, 100.4, ...Array(20).fill(100.4)]), limit).length, 0);
});

test("Spam: the day stops after losing 30%", () => {
  near(X.ride([{ r: 0.1 }, { r: -0.4 }, { r: 5 }]).b, 1.1 * 0.6);
});
