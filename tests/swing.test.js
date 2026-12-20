// node --test tests/   The daily-bar swing simulator and experiment f.
// Nothing here reads data/daily or writes to data/ or the vault.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const swing = require("../scripts/lib/swing.js");
const F = require("../scripts/experiment-swing.js");
const E = require("../scripts/experiments.js");
const notes = require("../scripts/experiment-notes.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "td-swing-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
// Sessions on consecutive calendar days from 2020-01-01. Each opens at the last close and ranges 0.5 past its open and close.
const day = i => new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10);
const series = closes => closes.map((c, i) => { const o = i ? closes[i - 1] : c; return { date: day(i), o, h: Math.max(o, c) + 0.5, l: Math.min(o, c) - 0.5, c }; });
const flat = (n, px = 100) => series(Array(n).fill(px)); // every bar: open 100, high 100.5, low 99.5, so the ATR is 1 and the stop 2 away

test("Swing: indicators read only the past", () => {
  const bars = flat(30), k = swing.indicators(bars);
  assert.equal(k.atr[13], null); assert.equal(k.atr[14], 1);
  assert.equal(k.sma(5, 3), null); assert.equal(k.sma(5, 4), 100);
  const up = swing.indicators(series([10, 11, 12, 13])), down = swing.indicators(series([13, 12, 11, 10]));
  assert.equal(up.rsi2[3], 100); assert.equal(down.rsi2[3], 0); assert.equal(k.rsi2[5], 50, "no movement reads as neutral");
  const longer = swing.indicators([...bars, { date: day(30), o: 100, h: 500, l: 1, c: 100 }]);
  assert.deepEqual(longer.atr.slice(0, 30), k.atr, "a later bar changes nothing before it");
});

test("Swing: enter at the next open, stop two ATRs away, out by the fifth close", () => {
  const bars = flat(30), k = swing.indicators(bars), t = swing.trade(bars, k, 20);
  assert.deepEqual([t.entry, t.stop, t.exit, t.exitReason, t.held, t.date, t.exitDate], [100.01, 98.01, 99.99, "eos", 5, day(21), day(25)]);
  const edit = (i, patch) => bars.map((b, j) => (j === i ? { ...b, ...patch } : b));
  const hit = swing.trade(edit(22, { l: 97 }), k, 20);
  assert.deepEqual([hit.exit, hit.exitReason, hit.held, hit.r], [98, "stop", 2, -1.01]);            // the stop, less a tick
  const gap = swing.trade(edit(23, { o: 90, l: 89 }), k, 20);
  assert.deepEqual([gap.exit, gap.exitReason, gap.held], [89.99, "stop", 3]); assert.ok(gap.r < -5); // opened through it: out at the open
  assert.equal(swing.trade(edit(21, { l: 98 }), k, 20).held, 1, "the entry day can stop it: the open is its first print");
  assert.equal(swing.trade(edit(21, { o: 97, l: 96.5 }), k, 20).exitReason, "eos", "a low open on the entry day sets the entry, it is not a gap");
  assert.equal(swing.trade(bars, k, 25), null, "the record ends before the fifth close");
  assert.equal(swing.trade(bars, k, 10), null, "no ATR yet");
  const early = swing.trade(bars, k, 20, (_, j) => j === 23);
  assert.deepEqual([early.held, early.exitReason], [3, "eos"]);
});

test("Swing: each setup fires only on its own signal, one position a stock", () => {
  // Flat, one jump to a new 20-day closing high, flat again.
  const jump = series([...Array(231).fill(100), ...Array(29).fill(105)]), b = swing.run(jump, "breakout20");
  assert.deepEqual(b.map(t => t.date), [day(232)], "the signal is the close of day 231;a close equal to the high is not a breakout");
  assert.equal(swing.run(flat(260), "breakout20").length, 0);
  // A steady rise, two down days, a sharp recovery.
  const rise = Array.from({ length: 230 }, (_, i) => 100 + i * 0.1), c = [...rise, rise.at(-1) - 1, rise.at(-1) - 2, rise.at(-1) + 1, ...Array.from({ length: 27 }, (_, i) => rise.at(-1) + 1.1 + i * 0.1)];
  const p = swing.run(series(c), "rsi2_pullback");
  assert.deepEqual(p.map(t => [t.date, t.exitDate, t.exitReason, t.held]), [[day(231), day(232), "eos", 2]], "in on the first oversold close, out on the first close above the 5-day average; the second down day finds the book busy");
  assert.equal(swing.run(series(c.map(x => 300 - x)), "rsi2_pullback").length, 0, "below the 200-day average there is no trade");
  assert.equal(swing.run(series(c.map(x => x / 30)), "rsi2_pullback").length, 0, "under $5 there is no trade");
  // The yardstick takes every day once 200 sessions exist and the trade can finish: days 200..254.
  assert.equal(swing.run(flat(260), "any_day").length, 55);
  assert.equal(swing.run(flat(205), "any_day").length, 0);
});

test("Swing: a week is the Monday it starts on", () => {
  assert.deepEqual(["2026-11-09", "2026-11-13", "2026-11-15", "2026-11-16"].map(swing.weekOf), ["2026-11-09", "2026-11-09", "2026-11-09", "2026-11-16"]);
  assert.deepEqual(swing.barsOf({ "2020-01-02": [2, 3, 1, 2.5, 9], "2020-01-01": [1, 2, 0.5, 1.5, 9] }), [{ date: "2020-01-01", o: 1, h: 2, l: 0.5, c: 1.5 }, { date: "2020-01-02", o: 2, h: 3, l: 1, c: 2.5 }]);
});

test("Experiment f is stated up front, and scores every setup after costs against the yardstick", () => {
  const e = E.EXPERIMENTS.f;
  for (const k of ["name", "hypothesis", "rule", "metric", "threshold"]) assert.ok(e[k]?.length > 20, k);
  assert.deepEqual(e.trials(), ["breakout20", "rsi2_pullback", "any_day"]);
  const jump = series([...Array(231).fill(100), ...Array(29).fill(105)]), pool = [{ symbol: "AAA", bars: jump }, { symbol: "BBB", bars: flat(260) }];
  const res = F.run(1600, pool), rows = res.summary.rows;
  assert.deepEqual(Object.keys(res.byTrial), e.trials());
  assert.equal(rows.breakout20.n, 1); assert.equal(rows.rsi2_pullback.n, 0); assert.equal(rows.any_day.n, 110);
  assert.ok(rows.any_day.mean < rows.any_day.grossMean || rows.any_day.costR > 0, "costs are taken off");
  assert.ok(rows.any_day.costR < 0.05, "against a two-ATR stop, costs are a small share of the risk");
  assert.equal(rows.any_day.gap, undefined); assert.ok("value" in rows.breakout20.gap);
  assert.equal(res.pass, false, "one trade is not a pass");
  assert.deepEqual(res.trades.map(t => t.slice(0, 3)), [[day(232), "AAA", "breakout20"]], "the shadow book holds the setups' trades, not the yardstick's");
  const t = F.trades(pool, "breakout20")[0];
  assert.deepEqual([t.date, t.day, t.market, t.unit], [swing.weekOf(day(232)), day(232), "us", "R"]);
});

test("Experiment f's note prints its rows and never calls a miss a pass", () => {
  const dir = path.join(tmp, "shadow"), vault = path.join(tmp, "vault"), e = E.EXPERIMENTS.f;
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(vault, { recursive: true });
  const res = F.run(1600, [{ symbol: "AAA", bars: series([...Array(231).fill(100), ...Array(29).fill(105)]) }]);
  fs.writeFileSync(path.join(dir, "exp-f.json"), JSON.stringify({ id: "exp-f", name: e.name, registeredAt: "2026-11-15T10:00:00.000Z", generated: "2026-11-15T10:01:00.000Z", trials: 1633, skipped: null, pass: false, trades: res.trades,
    hypothesis: e.hypothesis, rule: e.rule, metric: e.metric, threshold: e.threshold, summary: res.summary }));
  fs.writeFileSync(path.join(dir, "exp-q.json"), "{}"); // a book with no writer is left out, not crashed on
  const text = notes.write({ dir, vault });
  for (const s of ["## F. Wider stops, longer holds", "did not pass its threshold", "| breakout20 | 1 |", "Minus any_day", "survivors"]) assert.ok(text.includes(s), s);
  assert.ok(!text.includes("**passed its threshold**")); assert.ok(!text.includes("NaN"));
});
