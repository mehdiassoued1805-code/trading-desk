// node --test tests/   The opening range simulator, the experiment runner and its note.
// Registry and shadow books go to a temp folder: no test writes to data/ or to the vault.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const orb = require("../scripts/lib/orb-sip.js");
const E = require("../scripts/experiments.js");
const notes = require("../scripts/experiment-notes.js");
const registry = require("../scripts/registry.js");
const S = require("../scripts/lib/stats.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "td-exp-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
// Bars are [minute, open, high, low, close, volume].
const bar = (m, o, h, l, c, v = 1000) => [m, o, h, l, c, v];
const flat = (m, px) => bar(m, px, px + 0.05, px - 0.05, px);
const ATR = 10; // so the stop is 1.00 from the entry

test("Opening range: first candle's direction, stop order at its extreme, stop at 10% of ATR", () => {
  const up = bar(570, 100, 101, 99.5, 100.8); // an up candle: long above 101
  const held = orb.orbTrade([up, flat(575, 100.9), bar(580, 100.9, 101.6, 100.8, 101.5), flat(585, 102), bar(590, 102, 103.1, 101.9, 103)], ATR);
  assert.deepEqual([held.side, held.entry, held.stop, held.exitReason, held.entryMin], [1, 101.01, 100.01, "eos", 580]);
  assert.equal(held.exit, 102.99); assert.equal(held.r, 1.98);       // close 103 less a tick
  const stopped = orb.orbTrade([up, bar(575, 100.9, 101.2, 100.8, 101.1), bar(580, 101.1, 101.2, 99.9, 100), flat(585, 100)], ATR);
  assert.deepEqual([stopped.exitReason, stopped.exit, stopped.r, stopped.exitMin], ["stop", 100, -1.01, 580]);
  const gap = orb.orbTrade([up, bar(575, 100.9, 101.2, 100.8, 101.1), bar(580, 99, 99.5, 98.5, 99), flat(585, 99)], ATR);
  assert.equal(gap.exit, 98.99);                                      // opened through the stop: out at the open
  const short = orb.orbTrade([bar(570, 100, 100.5, 99, 99.2), bar(575, 99.2, 99.3, 98.5, 98.6), flat(580, 98), flat(585, 97)], ATR);
  assert.deepEqual([short.side, short.entry, short.stop, short.exit], [-1, 98.99, 99.99, 97.01]);
  assert.equal(orb.orbTrade([bar(570, 100, 101, 99, 100), flat(575, 102), flat(580, 103)], ATR), null);            // a flat first candle: no trade
  assert.equal(orb.orbTrade([up, flat(575, 100.5), flat(580, 100.4), flat(585, 100.3)], ATR), null);               // never broke out
  assert.equal(orb.orbTrade([up, bar(575, 100.9, 101.5, 100.8, 101.4), flat(580, 101.5)], 0.1), null);             // a stop of one cent is not a plan
});

test("Opening range: the entry bar's stop has a cautious and a lenient reading", () => {
  const up = bar(570, 100, 101, 99.5, 100.8), rest = [flat(580, 102), flat(585, 103)];
  // Dipped under the stop BEFORE breaking out, then closed strong: neither reading stops it.
  const before = [up, bar(575, 100.2, 101.8, 99.9, 101.7), ...rest];
  assert.equal(orb.orbTrade(before, ATR, { cautious: true }).exitReason, "eos");
  assert.equal(orb.orbTrade(before, ATR, { cautious: false }).exitReason, "eos");
  // Broke out, touched the stop and closed back under the entry: only the cautious reading stops it.
  const faded = [up, bar(575, 100.5, 101.3, 99.9, 100.6), ...rest];
  assert.equal(orb.orbTrade(faded, ATR, { cautious: true }).exitReason, "stop");
  assert.equal(orb.orbTrade(faded, ATR, { cautious: false }).exitReason, "eos");
  // Closed beyond the stop: both stop it.
  const failed = [up, bar(575, 100.5, 101.3, 99.5, 99.8), ...rest];
  assert.equal(orb.orbTrade(failed, ATR, { cautious: false }).exitReason, "stop");
});

test("Stocks in Play: the paper's four filters, ranked by first-bar relative volume", () => {
  const day = (first, px = 50, range = 2) => [bar(570, px, px + range / 2, px - range / 2, px, first), bar(575, px, px + range / 2, px - range / 2, px, 2e6)];
  const hist = (first, px, range) => Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`2026-01-${String(i + 1).padStart(2, "0")}`, day(first, px, range)]));
  const stock = (symbol, todayFirst, o = {}) => ({ symbol, days: { ...hist(o.first ?? 1e5, o.px ?? 50, o.range ?? 2), "2026-02-01": day(todayFirst, o.px ?? 50, o.range ?? 2) } });
  const pool = [stock("HOT", 5e5), stock("WARM", 2e5), stock("QUIET", 5e4), stock("PENNY", 5e5, { px: 4, range: 1 }), stock("DULL", 5e5, { range: 0.4 }),
    { symbol: "THIN", days: { ...Object.fromEntries(Object.entries(hist(1e5)).map(([d, b]) => [d, b.map(x => [...x.slice(0, 5), 1000])])), "2026-02-01": day(5e5) } },
    { symbol: "YOUNG", days: { "2026-01-31": day(1e5), "2026-02-01": day(9e5) } }];
  const picked = orb.stocksInPlay(pool, "2026-02-01");
  assert.deepEqual(picked.map(p => p.symbol), ["HOT", "WARM"]); // quiet volume, a $4 price, a small ATR, thin volume and a short history are all out
  assert.equal(picked[0].rvol, 5); assert.equal(picked[0].atr, 2);
  assert.equal(orb.stocksInPlay(pool, "2026-02-01", 1).length, 1);
  assert.equal(orb.before(pool[0].days, "2026-01-10"), null);   // fewer than 15 earlier sessions
  assert.deepEqual(orb.fixedList(pool, ["QUIET", "YOUNG"])("2026-02-01").map(s => s.symbol), ["QUIET"]); // the fixed list skips the volume filter
});

test("An experiment is registered before it runs, and its result is appended afterwards", () => {
  const file = path.join(tmp, "trials.jsonl"), dir = path.join(tmp, "shadow");
  let seenAtRun = null;
  E.EXPERIMENTS.z = { name: "test", hypothesis: "h", rule: "r", metric: "m", threshold: "t", trials: () => ["one", "two"],
    run(trials) { seenAtRun = registry.read(file); return { byTrial: { one: { mean: 1 }, two: { mean: 2 } }, summary: { trials }, pass: false, trades: [["2026-01-01", "X", "s", 1, 1, 0.9, "eos"]] }; } };
  try {
    const book = E.runOne("z", { file, dir });
    assert.deepEqual([seenAtRun.has("exp-z|one"), seenAtRun.get("exp-z|one").result, seenAtRun.get("exp-z|two").threshold], [true, undefined, "t"]); // on record, with no result yet
    assert.deepEqual(registry.read(file).get("exp-z|two").result, { mean: 2 });
    assert.deepEqual([book.pass, book.trials, book.summary.trials, book.trades.length], [false, 2, 2, 1]);
    const first = registry.read(file).get("exp-z|one").registeredAt;
    E.runOne("z", { file, dir });                                                                   // a rerun
    assert.equal(registry.read(file).get("exp-z|one").registeredAt, first);                         // keeps the first registration
    assert.equal(fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length, 6);              // 2 registrations + 2 x 2 results
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "exp-z.json"), "utf8")).id, "exp-z");
    E.EXPERIMENTS.z.run = () => ({ skipped: "no data" });
    assert.deepEqual([E.runOne("z", { file, dir }).pass, fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length], [null, 6]); // a skipped run records no result
  } finally { delete E.EXPERIMENTS.z; }
});

test("Every experiment states a hypothesis, rule, metric and threshold, and its trials are listed up front", () => {
  assert.deepEqual(Object.keys(E.EXPERIMENTS), ["a", "b", "c", "d", "e"]);
  for (const e of Object.values(E.EXPERIMENTS)) {
    for (const k of ["name", "hypothesis", "rule", "metric", "threshold"]) assert.ok(e[k]?.length > 20, k);
    assert.ok(e.trials().length >= 1 && new Set(e.trials()).size === e.trials().length);
  }
  assert.equal(E.EXPERIMENTS.b.trials().length, 2 * (9 * 2 + 1)); // nine setups a region at two delays, and each region's grid
});

test("Scoring a shadow book takes costs off before anything is judged", () => {
  const days = Array.from({ length: 20 }, (_, i) => `2026-03-${String(i + 1).padStart(2, "0")}`);
  const gross = days.flatMap(date => [1, 2].map(k => ({ market: "us", symbol: "AAPL", side: 1, entry: 100, stop: 99.9, exitReason: "stop", entryLimit: false, r: 0.2, unit: "R", notional: 1e5, pnl: 20, date, id: `${date}${k}` })));
  const s = E.score(gross, 1600);
  assert.equal(s.n, 40); assert.equal(s.grossMean, 0.2); assert.equal(s.mean, -0.1); // 3 bps against a 0.1% stop is 0.3R: a gross winner is a net loser
  assert.equal(s.folds.positive, 0); assert.equal(s.status, "COLLECTING");
  assert.equal(E.score([], 10).n, 0);
});

test("The experiments note prints what was registered and never calls a miss a pass", () => {
  const dir = path.join(tmp, "note"), vault = path.join(tmp, "vault");
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(vault, { recursive: true });
  const book = { id: "exp-d", name: "Coach sizing", registeredAt: "2026-11-13T02:43:00.000Z", generated: "2026-11-13T02:44:00.000Z", trials: 1627, skipped: null, pass: false, trades: [],
    hypothesis: "HYP", rule: "RULE", metric: "METRIC", threshold: "THRESHOLD", summary: { rows: { "us|replay": { n: 10, days: 2, resized: 3, fixedMean: -0.1, coachMean: -0.2, gap: -0.1, ci: [-0.2, 0], pass: false } } } };
  fs.writeFileSync(path.join(dir, "exp-d.json"), JSON.stringify(book));
  fs.writeFileSync(path.join(dir, "exp-a.json"), JSON.stringify({ ...book, id: "exp-a", skipped: "no pool", pass: null, summary: null }));
  const text = notes.write({ dir, vault });
  for (const s of ["HYP", "RULE", "METRIC", "THRESHOLD", "Registered 2026-11-13 02:43 UTC", "did not pass its threshold", "not run (no pool)", "| us replay | 10 | 2 | 3 | -0.1R | -0.2R | -0.1R | -0.2 to 0 | no |"]) assert.ok(text.includes(s), s);
  assert.ok(!text.includes("**passed its threshold**"));
  assert.equal(fs.readFileSync(path.join(vault, "Experiments.md"), "utf8"), text);
  assert.equal(notes.write({ dir: path.join(tmp, "missing"), vault }), null);
});

test("Day bootstrap of a gap between two books is repeatable and brackets the value", () => {
  const days = Array.from({ length: 30 }, (_, i) => ({ a: 1 + (i % 3), b: i % 3 }));
  const gap = ds => S.mean(ds.map(d => d.a)) - S.mean(ds.map(d => d.b)), one = S.bootstrapDays(days, gap), two = S.bootstrapDays(days, gap);
  assert.deepEqual(one, two); assert.equal(one.value, 1);
  assert.ok(one.ci.every(v => Math.abs(v - 1) < 1e-9)); // the gap is 1 on every day, so every resample gives 1
  assert.equal(S.bootstrapDays([{ a: 1, b: 0 }], gap).ci, null);
});
