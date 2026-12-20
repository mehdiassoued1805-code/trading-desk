const test = require("node:test");
const assert = require("node:assert");
const N = require("../scripts/experiment-noise");

// 5-minute bars 09:30-16:00 New York (January, UTC-5). 15 quiet days moving 0.1% from the open, then a day rising 0.05% a bar.
const day = (i, px) => px.map((p, j) => [Date.UTC(2026, 0, 5 + i, 14, 30) / 1000 + 300 * j, j ? p : 100, p, p, p, 1, 0]);
const quiet = i => day(i, Array.from({ length: 78 }, (_, j) => 100 * (1 + (j % 2 ? 0.001 : -0.001))));
const trend = day(15, Array.from({ length: 78 }, (_, j) => 100 * (1 + 0.0005 * (j + 1))));

test("a day leaving the noise area at 10:00 goes long there and holds to 16:00 above the band and VWAP", () => {
  const list = N.days([...Array.from({ length: 15 }, (_, i) => quiet(i)).flat(), ...trend]);
  assert.strictEqual(list.length, 16);
  const tr = N.trades(list, { vwap: true });
  assert.strictEqual(tr.length, 1);
  assert.deepStrictEqual([tr[0].side, tr[0].why], [1, "16:00"]);
  assert.ok(Math.abs(tr[0].r - (103.9 / 100.3 - 1) * 100) < 1e-9);
});
