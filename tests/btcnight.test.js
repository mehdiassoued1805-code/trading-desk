const test = require("node:test");
const assert = require("node:assert");
const B = require("../scripts/experiment-btcnight");
const { swapOf } = require("../scripts/experiment-5y");

const at = (d, h) => Date.UTC(2026, 0, d, h) / 1000, bar = (t, o, c) => [t, o, Math.max(o, c), Math.min(o, c), c, 1, 0.01];

test("buys the 21:00 UTC open, sells the 22:00 bar's close; pays the spread and, across 17:00 New York, one night's swap", () => {
  const bars = [bar(at(6, 20), 99, 100), bar(at(6, 21), 100, 100.5), bar(at(6, 22), 100.5, 101), bar(at(7, 21), 100, 100), bar(at(7, 23), 100, 102)];
  const tr = B.trades(bars, 21, swapOf("BTCUSD"));
  assert.strictEqual(tr.length, 1); // Jan 7 has no 22:00 bar: skipped
  assert.ok(tr[0].roll); // January: 21:00-23:00 UTC is 16:00-18:00 New York
  assert.ok(Math.abs(tr[0].r - (1 - 0.01 - 20 / 360)) < 1e-9);
  assert.ok(Math.abs(B.trades(bars, 21, swapOf("Ethereum"))[0].r - (1 - 0.01)) < 1e-9); // no swap on Ethereum
});
