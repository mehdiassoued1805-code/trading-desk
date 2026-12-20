// node --test tests/   The evidence gate's statistics.
const test = require("node:test");
const assert = require("node:assert");
const S = require("../scripts/lib/stats.js");
const { TD } = require("../scripts/lib/deskrun.js");

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
// Seeded normal draws (Box-Muller), so the tests never flake.
const normals = (n, seed) => { const u = TD.rng(seed); return Array.from({ length: n }, () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u())); };

test("Normal distribution: known values and a round trip", () => {
  near(S.normCdf(0), 0.5); near(S.normCdf(1.959964), 0.975, 1e-6); near(S.normInv(0.975), 1.959964, 1e-5);
  for (const p of [0.001, 0.02, 0.3, 0.5, 0.9, 0.999]) near(S.normCdf(S.normInv(p)), p, 1e-6);
  assert.throws(() => S.normInv(1));
});

test("Clustering by day widens the error when a day's trades move together", () => {
  // Four days, each with three identical trades: really four observations, not twelve.
  const x = [1, 1, 1, -1, -1, -1, 2, 2, 2, -1, -1, -1], keys = x.map((_, i) => `d${Math.floor(i / 3)}`);
  const naive = S.moments(x).sd / Math.sqrt(x.length);
  assert.ok(S.clusterSe(x, keys) > naive * 1.5);
  assert.equal(S.clusterSe([1, 2, 3], ["a", "a", "a"]), null); // one day cannot be clustered
});

test("Max drawdown is the largest fall from a peak of the running total", () => {
  near(S.maxDrawdown([2, -1, -2, 4, -1]), 3);
  near(S.maxDrawdown([1, 1, 1]), 0);
});

test("Deflated Sharpe: more trials demand more evidence", () => {
  const one = S.dsr({ sr: 0.15, n: 400, trials: 1 }), many = S.dsr({ sr: 0.15, n: 400, trials: 500 });
  near(one, S.normCdf(0.15 * Math.sqrt(399) / Math.sqrt(1 + 0.5 * 0.15 ** 2)), 1e-9); // one trial: the plain Sharpe test (normal returns: skew 0, kurtosis 3)
  assert.ok(many < one && many < 0.95 && one > 0.99);
  assert.ok(S.expMaxZ(500) > S.expMaxZ(10) && S.expMaxZ(1) === 0);
});

test("The gate: PASS needs size, a positive mean, t of 3 and a deflated Sharpe of 0.95", () => {
  const days = n => Array.from({ length: n }, (_, i) => `d${String(i % 60).padStart(2, "0")}`);
  const mk = (n, edge, seed) => normals(n, seed).map((z, i) => ({ r: edge + 1.8 * z, date: days(n)[i] }));
  const strong = S.rowStats(mk(900, 0.5, 3), { trials: 500 });
  assert.equal(strong.status, "PASS");
  assert.ok(strong.t >= 3 && strong.dsr >= 0.95 && strong.ci[0] > 0);
  const none = S.rowStats(mk(400, -0.1, 4), { trials: 500 });
  assert.equal(none.status, "FAIL");
  const small = S.rowStats(mk(120, 0.5, 5), { trials: 500 });
  assert.equal(small.status, "COLLECTING"); // a good mean on too few trades is not an edge
  assert.ok(small.needed >= 180);
  const lucky = S.rowStats(mk(320, 0.25, 6), { trials: 500 });
  assert.notEqual(lucky.status, "PASS"); // 0.25R on 320 trades cannot clear 500 trials
  assert.equal(S.rowStats([], {}).status, "COLLECTING");
});

test("Overfitting check: noise scores about one half, a real edge scores near zero", () => {
  const days = Array.from({ length: 80 }, (_, i) => `d${String(i).padStart(2, "0")}`);
  const variant = (edge, seed) => Object.fromEntries(normals(80, seed).map((z, i) => [days[i], { sum: edge + z, n: 1 }]));
  const noise = Object.fromEntries(Array.from({ length: 20 }, (_, k) => [`v${k}`, variant(0, 100 + k)]));
  const pNoise = S.cscv(noise, days).pbo;
  assert.ok(pNoise > 0.25 && pNoise < 0.75, `noise PBO ${pNoise}`);
  const real = S.cscv({ ...noise, good: variant(1.5, 999) }, days);
  assert.ok(real.pbo < 0.05 && real.oosMedian > 0.5);
  assert.equal(S.combos(8, 4).length, 70);
});

test("Held-out folds: a fixed rule is scored on every pair of blocks", () => {
  const days = Array.from({ length: 16 }, (_, i) => `d${String(i).padStart(2, "0")}`);
  const perDay = S.byDay(days.map((d, i) => ({ date: d, r: i < 8 ? 1 : -1 })));
  const c = S.cpcv(perDay, days, 8, 2);
  assert.equal(c.folds, 28);
  near(c.positive, 6 / 28); // only pairs inside the first half are positive
});
