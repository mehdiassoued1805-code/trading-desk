// node --test tests/   The hourly gold breakout (scripts/experiment-hourly.js): only its own variant can
// pass, and the overnight cost follows the price.
const test = require("node:test");
const assert = require("node:assert");
const { TD } = require("../scripts/lib/deskrun.js");
const C = require("../scripts/experiment-cost.js");
const Q = require("../scripts/experiment-hourly.js");

test("Hourly: growing with a share at risk, and the deepest fall", () => {
  assert.deepEqual(Q.grow([{ r: 1 }, { r: -1 }], 0.5, 20), { end: 15, dip: 0.5 });
});

test("Hourly: a random walk does not pass, and the overnight cost is a share of the price", () => {
  const rand = TD.rng(7); let m = 1500;
  const bars = Array.from({ length: 12000 }, (_, i) => { const o = m; m += (rand() - 0.5) * 6; return [1.6e9 + i * 3600, o, Math.max(o, m) + 1, Math.min(o, m) - 1, m]; });
  const out = Q.run(bars);
  assert.ok(out.byTrial[Q.MAIN.id].n > 50); assert.equal(out.pass, false);
  const at = per => C.slow(bars, Q.MAIN, { long: -1, short: 0, per }, 0), free = C.slow(bars, Q.MAIN, { long: 0, short: 0 }, 0), a = at(1500), b = at(3000);
  const k = free.findIndex((x, i) => x.side > 0 && a[i].usd !== x.usd);
  assert.ok(k >= 0); assert.ok(Math.abs((free[k].usd - b[k].usd) * 2 - (free[k].usd - a[k].usd)) < 1e-9);
});
