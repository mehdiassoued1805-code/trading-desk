// node --test tests/   The corrected zone trade (TD.zoneTrade) and experiment h.
// Nothing here reads data/futures or writes to data/ or the vault.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const H = require("../scripts/experiment-zones2.js");
const E = require("../scripts/experiments.js");
const notes = require("../scripts/experiment-notes.js");
const { TD } = require("../scripts/lib/deskrun.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "td-zones2-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const bar = (o, h, l, c) => [0, o, h, l, c, 0];
const z = { lo: 100, hi: 101 }, quiet = bar(99, 99.5, 98.5, 99);
const pick = (t, ks) => ks.map(k => t[k]);

test("Zone trade: a rejection is sold after the close back out, stop beyond the visit's high", () => {
  // Wicks to 100.6, closes back at 99.4: sell 99.4, stop at the zone's far edge 101, target 2R.
  const t = TD.zoneTrade([quiet, bar(99, 100.6, 98.9, 99.4), bar(99.4, 99.6, 96, 96.5), quiet], z);
  assert.deepEqual(pick(t, ["rule", "side", "entry", "stop", "exitReason"]), ["reject", -1, 99.4, 101, "target"]);
  assert.ok(Math.abs(t.target - 96.2) < 1e-9 && Math.abs(t.r - 2) < 1e-9);
  // The visit poked above the zone before closing back: the stop goes to that high.
  assert.equal(TD.zoneTrade([quiet, bar(99, 101.4, 98.9, 99.5), quiet, quiet], z).stop, 101.4);
  // From above: buy the close back above the zone, stop at its low edge.
  const up = TD.zoneTrade([bar(102, 102.5, 101.5, 102), bar(102, 102.1, 100.4, 101.5), bar(101.5, 104.6, 101.4, 104), bar(104, 104, 104, 104)], z);
  assert.deepEqual(pick(up, ["rule", "side", "entry", "stop", "target", "exitReason", "r"]), ["reject", 1, 101.5, 100, 104.5, "target", 2]);
  const lost = TD.zoneTrade([quiet, bar(99, 100.6, 98.9, 99.4), bar(99.4, 101.2, 99.3, 101.1), quiet], z);
  assert.deepEqual(pick(lost, ["exitReason", "exit", "r"]), ["stop", 101, -1]);
});

test("Zone trade: a break is traded with the move, stop at the edge it came from, held to the close", () => {
  const t = TD.zoneTrade([quiet, bar(99, 101.6, 98.9, 101.5), bar(101.5, 103, 101.2, 102.8), bar(102.8, 104.2, 102.5, 104)], z);
  assert.deepEqual(pick(t, ["rule", "side", "entry", "stop", "target", "exitReason", "exit"]), ["break", 1, 101.5, 100, null, "eos", 104]);
  assert.ok(Math.abs(t.r - 2.5 / 1.5) < 1e-9);
  const down = TD.zoneTrade([bar(102, 102.5, 101.5, 102), bar(102, 102.1, 99.4, 99.5), bar(99.5, 101.2, 99.4, 101), quiet], z);
  assert.deepEqual(pick(down, ["rule", "side", "entry", "stop", "exitReason", "r"]), ["break", -1, 99.5, 101, "stop", -1]);
  const gap = TD.zoneTrade([quiet, bar(99, 101.6, 98.9, 101.5), bar(99, 99.2, 98.8, 99), quiet], z);
  assert.deepEqual(pick(gap, ["exitReason", "exit"]), ["stop", 99], "opened through the stop: out at the open");
});

test("Zone trade: only the first visit counts, and it must finish before the last bar", () => {
  // Two bars inside before the close through: the entry is the third bar's close.
  const slow = TD.zoneTrade([quiet, bar(99, 100.5, 98.9, 100.4), bar(100.4, 100.9, 100.1, 100.6), bar(100.6, 101.4, 100.5, 101.3), quiet], z);
  assert.deepEqual(pick(slow, ["rule", "i", "entry"]), ["break", 3, 101.3]);
  assert.equal(TD.zoneTrade([quiet, bar(99, 100.5, 98.9, 100.4), bar(100.4, 100.9, 100.1, 100.6)], z), null, "the session ended inside the zone");
  assert.equal(TD.zoneTrade([quiet, quiet, bar(99, 100.6, 98.9, 99.4)], z), null, "never enters on the last bar");
  assert.equal(TD.zoneTrade([quiet, quiet, quiet], z), null, "never reached the zone");
  // A rejection first, a break later: the rejection is the trade.
  const first = TD.zoneTrade([quiet, bar(99, 100.2, 98.9, 99.5), bar(99.5, 101.6, 99.4, 101.5), quiet], z);
  assert.equal(first.rule, "reject");
});

test("Experiment h: registered like the others, scored against random bands, and written to the note", () => {
  const e = E.EXPERIMENTS.h;
  assert.equal(e.trials().length, 3 * H.SETUPS.length);
  for (const k of ["name", "hypothesis", "rule", "metric", "threshold"]) assert.ok(e[k].length > 20, k);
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
  const { net, ...res } = H.study(units, 10);
  assert.equal(res.sessions, 120);
  for (const s of H.SETUPS) assert.ok(res.rows[s].n > 0, s);
  assert.equal(res.rows["sigma|break"].exits.target, 0, "a break has no target");
  assert.ok(res.rows["sigma|reject"].gap.ci && !("gap" in res.rows["control|reject"]));
  assert.ok(res.rows["sigma|reject"].costR > 0, "futures costs are taken off");
  // A random walk has no edge either way: nothing may clear the gate on it.
  assert.ok(!H.SETUPS.some(s => !s.startsWith("control") && H.passes({ walk: res }, s)));
  const again = H.study(units, 10); assert.deepEqual(again.rows, res.rows, "seeded: a rerun gives the same numbers");
  const dir = path.join(tmp, "shadow"), vault = path.join(tmp, "vault"); fs.mkdirSync(dir); fs.mkdirSync(vault);
  fs.writeFileSync(path.join(dir, "exp-h.json"), JSON.stringify({ id: "exp-h", name: e.name, hypothesis: e.hypothesis, rule: e.rule, metric: e.metric, threshold: e.threshold, registeredAt: "2026-11-15T00:00:00.000Z", generated: "2026-11-15T00:00:00.000Z",
    trials: 10, skipped: null, pass: false, trades: [], summary: { sets: { "futures-5m": res } } }));
  const text = notes.write({ dir, vault });
  assert.match(text, /## H\. Session zones, corrected/); assert.match(text, /Sigma bands, trade the break \| \d/); assert.match(text, /did not pass its threshold/);
});
