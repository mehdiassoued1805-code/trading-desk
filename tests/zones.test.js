// node --test tests/   Session zones (src/zones.js) and experiment g's two measurements.
// Nothing here reads data/futures or writes to data/ or the vault.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const G = require("../scripts/experiment-zones.js");
const E = require("../scripts/experiments.js");
const notes = require("../scripts/experiment-notes.js");
const { TD } = require("../scripts/lib/deskrun.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "td-zones-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const bar = (o, h, l, c) => [0, o, h, l, c, 0];
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
// Sessions that close up 1% and down 1% in turn, each ranging 1 above and below its open and close.
const sessions = (n, k = 1) => { let c = 100 * k; return Array.from({ length: n }, (_, i) => { const o = c; c = o * (i % 2 ? 0.99 : 1.01); return { open: o, high: Math.max(o, c) + k, low: Math.min(o, c) - k, close: c }; }); };

test("Zones: topographic prominence ranks peaks by how far you must descend to reach higher ground", () => {
  const p = TD.prominentPeaks([0, 3, 1, 5, 2, 4, 0]);
  assert.deepEqual(p.map(x => [x.i, x.prominence]), [[3, 5], [1, 2], [5, 2]]);
  assert.deepEqual(TD.prominentPeaks([5, 4, 3, 2, 1]), [], "a slope has no interior peak");
});

test("Zones: built from earlier sessions only, symmetric sigma bands, the prior session's pivot", () => {
  assert.equal(TD.sessionZones(sessions(20), 100), null, "needs 21 earlier sessions");
  const prior = sessions(60), Z = TD.sessionZones(prior, 100), by = l => Z.zones.find(z => z.label === l), mid = z => (z.lo + z.hi) / 2;
  assert.equal(Z.zones.length, 9);
  for (const k of [1, 2, 3]) { near(mid(by(`+${k}σ`)), 100 + k * Z.sigma); near(mid(by(`−${k}σ`)), 100 - k * Z.sigma); near(by(`+${k}σ`).hi - by(`+${k}σ`).lo, 0.4 * Z.sigma); }
  assert.ok(Z.sigma > 0.9 && Z.sigma < 1.2, "alternating 1% moves give a sigma of about 1% of the open");
  const p = prior.at(-1); near(mid(by("Pivot")), (p.high + p.low + p.close) / 3);
  assert.ok(mid(by("HOD zone")) > 100 && mid(by("LOD zone")) < 100);
  // The same history at ten times the price gives the same zones at ten times the price.
  const Z10 = TD.sessionZones(sessions(60, 10), 1000);
  Z.zones.forEach((z, i) => { near(Z10.zones[i].lo, z.lo * 10, 1e-6); near(Z10.zones[i].hi, z.hi * 10, 1e-6); });
});

test("Zones: sessions are cut by key, and a futures day starts at 18:00 New York", () => {
  const s = TD.zoneSessions([[1, 10, 12, 9, 11], [2, 11, 15, 10, 14], [3, 14, 14, 8, 9]], b => (b[0] < 3 ? "a" : "b"));
  assert.deepEqual(s, [{ key: "a", i0: 0, i1: 1, open: 10, high: 15, low: 9, close: 14 }, { key: "b", i0: 2, i1: 2, open: 14, high: 14, low: 8, close: 9 }]);
  assert.equal(G.tradeDate(Date.UTC(2026, 10, 8, 23, 0) / 1000), "2026-11-09", "Sunday 18:00 opens Monday's session");
  assert.equal(G.tradeDate(Date.UTC(2026, 10, 13, 21, 55) / 1000), "2026-11-13", "Friday 16:55 is still Friday's");
});

test("Experiment g: a touch is respected when a bar closes back out on the side it came from", () => {
  const z = { lo: 100, hi: 101 };
  assert.deepEqual(G.touches([bar(99, 99.5, 98.5, 99), bar(99, 100.4, 98.9, 99.5)], z), [{ i: 1, from: -1, respected: true }]);       // wicked in, closed back below
  assert.deepEqual(G.touches([bar(99, 99.5, 98.5, 99), bar(99, 100.6, 99, 100.5), bar(100.5, 101.6, 100.4, 101.5)], z), [{ i: 1, from: -1, respected: false }]); // closed through the top
  assert.deepEqual(G.touches([bar(102, 102.5, 101.5, 102), bar(102, 102.1, 100.8, 100.9)], z), [{ i: 1, from: 1, respected: null }]); // the session ended inside
  assert.deepEqual(G.touches([bar(99, 99.5, 98.5, 99), bar(99, 99.9, 98.9, 99.5)], z), [], "never reached the zone");
  const twice = [bar(99, 100.2, 98.9, 99.5), bar(99.5, 100.3, 99.2, 99.6)];
  assert.equal(G.touches(twice, z).length, 2, "each new entry from outside counts");
});

test("Experiment g: the fade sells a touch from below and buys one from above, stop beyond the far edge", () => {
  const z = { lo: 100, hi: 101 }, quiet = bar(99, 99.5, 98.5, 99);
  const won = G.fade([quiet, bar(99, 100.2, 98.9, 99.5), bar(99.5, 99.6, 98.4, 98.6), quiet], z, 1);
  assert.deepEqual([won.side, won.entry, won.stop, won.target, won.exitReason, won.r], [-1, 100, 101.5, 98.5, "target", 1]);
  const lost = G.fade([quiet, bar(99, 101.6, 98.9, 101.2), quiet], z, 1);
  assert.deepEqual([lost.exitReason, lost.exit, lost.r], ["stop", 101.5, -1], "a stop touched on the entry bar is a loss");
  const gap = G.fade([quiet, bar(99, 100.2, 98.9, 99.5), bar(102, 102.5, 101.8, 102), quiet], z, 1);
  assert.deepEqual([gap.exitReason, gap.exit], ["stop", 102], "opened through the stop: out at the open");
  const held = G.fade([quiet, bar(99, 100.2, 98.9, 99.5), bar(99.5, 100.5, 99.2, 99.8)], z, 2);
  assert.deepEqual([held.exitReason, held.exit, held.target], ["eos", 99.8, 97]);
  const long = G.fade([bar(102, 102.5, 101.5, 102), bar(102, 102.1, 100.9, 101.5), bar(101.5, 103.6, 101.4, 103.5), bar(103, 103, 103, 103)], z, 1);
  assert.deepEqual([long.side, long.entry, long.stop, long.exitReason, long.r], [1, 101, 99.5, "target", 1]);
  assert.equal(G.fade([quiet, bar(101.2, 101.4, 101.1, 101.3), quiet], z, 1), null, "opened beyond the whole zone");
  assert.equal(G.fade([quiet, quiet, bar(99, 100.2, 98.9, 99.5)], z, 1), null, "never enters on the last bar");
});

test("Experiment g: registered like the others, scored against random bands, and written to the note", () => {
  const e = E.EXPERIMENTS.g;
  assert.equal(e.trials().length, 3 * (1 + G.SETUPS.length));
  for (const k of ["name", "hypothesis", "rule", "metric", "threshold"]) assert.ok(e[k].length > 20, k);
  // A seeded random walk: 3 markets, 40 sessions of 80 bars after 30 sessions of history.
  const rand = TD.rng(7), units = [];
  for (const symbol of ["A", "B", "C"]) {
    let px = 100; const hist = [];
    for (let d = 0; d < 70; d++) {
      const bars = []; for (let i = 0; i < 80; i++) { const o = px; px *= 1 + (rand() - 0.5) * 0.004; bars.push([i, o, Math.max(o, px) * 1.0003, Math.min(o, px) * 0.9997, px, 0]); }
      const date = new Date(Date.UTC(2026, 0, 1 + d)).toISOString().slice(0, 10);
      if (d >= 30) units.push({ symbol, date, bars, prior: hist.slice(), market: "futures" });
      hist.push({ open: bars[0][1], high: Math.max(...bars.map(b => b[2])), low: Math.min(...bars.map(b => b[3])), close: px });
    }
  }
  const { net, ...res } = G.study(units, 10);
  assert.equal(res.sessions, 120);
  for (const s of G.SETUPS) assert.ok(res.rows[s].n > 0, s);
  for (const set of ["today", "yesterday", "control"]) assert.ok(res.respect[set].all.respected > 50 && res.respect[set].all.respected < 100, set);
  assert.ok(res.rows["sigma|1R"].gap.ci && !("gap" in res.rows["control|1R"]));
  assert.ok(res.rows["sigma|1R"].costR > 0, "futures costs are taken off");
  const again = G.study(units, 10); assert.deepEqual(again.respect, res.respect, "seeded: a rerun gives the same numbers");
  // The note renders from a saved book.
  const dir = path.join(tmp, "shadow"), vault = path.join(tmp, "vault"); fs.mkdirSync(dir); fs.mkdirSync(vault);
  fs.writeFileSync(path.join(dir, "exp-g.json"), JSON.stringify({ id: "exp-g", name: e.name, hypothesis: e.hypothesis, rule: e.rule, metric: e.metric, threshold: e.threshold, registeredAt: "2026-11-15T00:00:00.000Z", generated: "2026-11-15T00:00:00.000Z",
    trials: 10, skipped: null, pass: false, trades: [], summary: { mismatched: 0, sets: { "futures-5m": res } } }));
  const text = notes.write({ dir, vault });
  assert.match(text, /## G\. TikTok session zones/); assert.match(text, /Sigma bands from the open \| \d/); assert.match(text, /did not pass its threshold/);
});
