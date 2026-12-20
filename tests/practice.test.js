// node --test tests/   My Practice (src/practice.js): the suggested stop and target, the
// checklist, how a trade settles on later bars, and the journal's sums.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
for (const f of ["core", "structure", "strategies", "practice"]) require(path.join(__dirname, "..", "src", f + ".js"));
const TD = globalThis.TD;

// Bars from closes: open = previous close, high/low 0.2 beyond the body.
const fromCloses = cs => cs.map((c, i) => { const o = i ? cs[i - 1] : c; return [570 + 5 * i, o, Math.max(o, c) + 0.2, Math.min(o, c) - 0.2, c, 1000]; });
// An uptrend: a swing low at 95.8, a break of the swing high at 101.2, price now 102.
const up = fromCloses([100, 99, 98, 97, 96, 97, 98, 99, 100, 101, 100, 99, 98.5, 99, 100, 101, 102]);
const plan = o => TD.tradePlan({ bars: up, side: 1, entry: 102, S: TD.structure(up, { k: 2 }), risk: 10, account: 1000, ...o });

test("Practice: the suggested stop sits beyond the last swing low, the target at the first level 1.5 risks away or at 2 risks", () => {
  const p = plan({});
  const low = TD.structure(up, { k: 2 }).swings.filter(w => w.type === "low").at(-1).price;
  assert.ok(p.suggest.stop < low && p.suggest.stop > low - p.atr, "below the swing low, by less than one ATR");
  assert.equal(p.stop, p.suggest.stop, "no stop of your own: the suggested one is used");
  assert.equal(p.rr, 2, "nothing in the way: 2 risks");
  const risk = 102 - p.stop, lvl = plan({ levels: [{ price: 102 + 0.5 * risk, label: "PDH" }, { price: 102 + 1.6 * risk, label: "Day high" }] });
  assert.ok(Math.abs(lvl.target - (102 + 1.6 * risk)) < 0.01, "the first level at least 1.5 risks away");
  assert.ok(lvl.flags.includes("room"), "a level half a risk away is flagged");
  assert.ok(Math.abs(p.units * risk - 10) < 1e-9, "the size loses exactly the risk at the stop");
});

test("Practice: the checklist flags a trade against the structure, a stop inside the noise and a poor reward", () => {
  assert.ok(!plan({}).flags.includes("structure"), "a long after a break up is with the structure");
  const short = TD.tradePlan({ bars: up, side: -1, entry: 102, S: TD.structure(up, { k: 2 }), risk: 10 });
  assert.equal(short.checks.find(c => c.id === "structure").tone, "bad");
  assert.ok(short.suggest.stop > 102 && short.suggest.target < 102, "a short's stop is above, its target below");
  const tight = plan({ stop: 101.9, target: 102.05 });
  assert.equal(tight.checks.find(c => c.id === "stop").tone, "bad");
  assert.equal(tight.checks.find(c => c.id === "rr").tone, "bad");
  assert.equal(plan({ stop: 103 }).valid, false, "a long's stop above the entry is refused");
  assert.equal(plan({ costFrac: 0.01 }).checks.find(c => c.id === "cost").tone, "bad", "1% of the price in costs is far too much for this stop");
});

test("Practice: a trade settles on the first later bar that touches a level, stop first, gaps at the open", () => {
  const t = { side: 1, entry: 100, stop: 99, target: 102, fromSec: 10, costR: 0.1, risk: 10 };
  const bar = (o, h, l, c) => [0, o, h, l, c, 1];
  assert.equal(TD.settleTrade(t, [bar(100, 103, 98, 101)], [10]), null, "the entry bar itself is not used");
  const both = TD.settleTrade(t, [bar(100, 103, 98, 101)], [20]);
  assert.deepEqual([both.reason, both.exit, both.r], ["stop", 99, -1.1], "both touched: the stop, and costs come off");
  assert.equal(TD.settleTrade(t, [bar(100, 101, 99.5, 100), bar(100, 102.5, 100, 102)], [20, 30]).r, 1.9);
  assert.equal(TD.settleTrade(t, [bar(97, 98, 96, 97)], [20]).exit, 97, "a gap through the stop fills at the open");
  const s = TD.settleTrade({ ...t, side: -1, stop: 101, target: 98 }, [bar(100, 100.5, 97.5, 98)], [20]);
  assert.deepEqual([s.reason, s.r], ["target", 1.9]);
});

test("Practice: the journal compares the trades entered against a warning with the others", () => {
  const J = TD.journal([...[-1, -1, -1].map(r => ({ r, risk: 10, flags: ["structure"] })), ...[1, 1, 2].map(r => ({ r, risk: 10, flags: [] })), { r: null, risk: 10, flags: ["rr"] }]);
  assert.deepEqual([J.n, J.wins, J.totalR, J.pnl], [6, 3, 1, 10]);
  assert.deepEqual(J.lessons, [{ id: "structure", n: 3, avgR: -1, others: 3, othersAvgR: 1.33 }]);
});

test("Practice: the strategy finder puts a setup on the newest bars first, then the better record, and skips methods this chart can't run", () => {
  const bars = fromCloses(Array.from({ length: 20 }, (_, i) => 100 + i)), n = bars.length;
  const at = (k, stop, target) => ({ id: "s" + k, minBar: 1, detect: i => (i === k ? { side: 1, stop, target, note: "fired" } : null) });
  const picks = TD.strategyPicks([{ ...at(5, 100, 107), id: "past" }, { id: "session", needsSession: true, minBar: 1, detect: () => null }, { ...at(n - 2, 110, 130), id: "now" }], { bars, session: false });
  assert.deepEqual(picks.map(p => p.s.id), ["now", "past", "session"]);
  assert.equal(picks[0].now.side, "long"); assert.equal(picks[0].now.result.status, "open");
  assert.equal(picks[1].now, null, "its only trade already hit the target");
  assert.deepEqual([picks[1].stats.signals, picks[1].stats.wins], [1, 1]);
  assert.ok(picks[2].off);
  // One big lucky win does not outrank a steady record of many trades.
  const long = fromCloses(Array.from({ length: 40 }, (_, i) => 100 + i));
  const many = { id: "many", minBar: 1, detect: i => (i % 2 && i < 30 ? { side: 1, stop: long[i][4] - 2, target: long[i][4] + 1.5, note: "" } : null) };
  const lucky = { id: "lucky", minBar: 1, detect: i => (i === 5 ? { side: 1, stop: 104, target: 130, note: "" } : null) };
  assert.deepEqual(TD.strategyPicks([lucky, many], { bars: long, session: false }).map(p => p.s.id), ["many", "lucky"]);
});
