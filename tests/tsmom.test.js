const test = require("node:test");
const assert = require("node:assert");
const M = require("../scripts/experiment-tsmom");

test("a market up over 12 months is held long for the next month at 10% volatility, paying spread and swap", () => {
  const rows = Array.from({ length: 14 }, (_, i) => ({ t: i * 30 * 86400, m: `m${i}`, c: 100 * 1.01 ** i, vol: 0.1 }));
  const tr = M.trades(rows, [12], { spread: 0.0001, swapLong: -0.01, swapShort: 0.002 });
  assert.strictEqual(tr.length, 1);
  assert.strictEqual(tr[0].side, 1);
  assert.ok(Math.abs(tr[0].r - (1 - 0.01 * 30 - 0.01)) < 1e-9); // +1% move, 30 nights of -0.01% swap, one 0.01% spread
});

test("month-end rows keep each month's last close", () => {
  const day = 86400, start = Date.UTC(2020, 0, 1) / 1000;
  const daily = Array.from({ length: 120 }, (_, i) => [start + i * day, 1, 1, 1, 100 + i]);
  const rows = M.months(daily);
  assert.deepStrictEqual(rows.map(r => r.m), ["2020-03", "2020-04"]); // the first 63 days only warm up the volatility
  assert.strictEqual(rows[0].c, 100 + 90); // Mar 31 is day 90
});
