// node --test tests/   The AI's rule ideas (scripts/lib/ideabook.js, llm.idea in scripts/lib/advisors.js):
// the rule form refuses anything outside it, the backtest is fixed code, every idea is registered before it
// runs, and only a promising one becomes a proposal. Fake model, fake bars, fake registry: nothing in data/.
const test = require("node:test");
const assert = require("node:assert");
const IB = require("../scripts/lib/ideabook.js");
const ADV = require("../scripts/lib/advisors.js");

const SPEC = { hypothesis: "Deep pullbacks in an uptrend bounce on gold and silver.", why: "Test.", markets: ["XAUUSD", "XAGUSD"], timeframe: "H4", side: "long",
  conditions: [{ kind: "rsi_below", period: 2, level: 10 }, { kind: "close_above_sma", period: 50, level: 0 }], stop_atr: 2, target_atr: 2, max_bars: 10 };
// A rising saw-tooth: every 10th bar dips, then the trend carries on. spread column 6.
const bars = n => Array.from({ length: n }, (_, i) => { const c = 100 + i * 0.5 - (i % 10 === 9 ? 10 : 0); return [i * 14400, c - 0.1, c + 0.3, c - 0.3, c, 0, 0.01]; });
const fakeReg = () => { const m = new Map(); return { m, read: () => m, register: r => (m.has(r.id) ? false : (m.set(r.id, { ...r }), true)), record: (id, result) => m.set(id, { ...m.get(id), result }) }; };
const ctx = (over = {}) => ({ llm: { on: true, ask: async () => ({ ok: true, data: SPEC, usd: 0, model: "fake" }) }, llmLeft: 2, bots: [], idx: { search: () => [] }, registry: fakeReg(), getBars: () => bars(3000), ...over });

test("the rule form refuses what is outside it", () => {
  assert.ok(IB.check(SPEC).ok);
  for (const [k, v] of [["markets", ["NVDA"]], ["timeframe", "M5"], ["side", "both"], ["stop_atr", 0], ["target_atr", 0.1], ["max_bars", 500],
    ["conditions", [{ kind: "eval", period: 2, level: 1 }]], ["conditions", [{ kind: "rsi_below", period: 2, level: 150 }]], ["conditions", []]])
    assert.equal(IB.check({ ...SPEC, [k]: v }).ok, false, k);
});

test("the backtest pays the spread, trades one at a time and is repeatable", () => {
  const rule = IB.check(SPEC).rule, a = IB.trades(bars(3000), rule), b = IB.trades(bars(3000), rule);
  assert.ok(a.length > 100); assert.deepEqual(a, b);
  assert.ok(a.every(t => t.cost > 0));
  for (let i = 1; i < a.length; i++) assert.ok(a[i].t > a[i - 1].t);
  assert.equal(IB.idOf(rule), IB.idOf(IB.check({ ...SPEC }).rule));
});

test("an idea is registered before it runs, recorded after, and a promising one is only a proposal", async () => {
  const c = ctx(), task = { key: "llm.idea:2026-12-02", data: {} }, r = await ADV.HANDLERS["llm.idea"](task, c);
  const id = IB.idOf(IB.check(SPEC).rule), row = c.registry.m.get(id);
  assert.equal(row.family, "ai-idea"); assert.ok(row.result.trades > 0);
  assert.equal(r.followUps.length ? r.followUps[0].kind : "head.proposal", "head.proposal");
  assert.equal(r.followUps.length > 0, row.result.promising);
  // The same rule again is not re-tested.
  const again = await ADV.HANDLERS["llm.idea"]({ key: "x", data: {} }, ctx({ registry: c.registry }));
  assert.match(again.summary, /Already tested/);
});

test("a refused idea is recorded as refused; missing bars keep the task open without a second model call", async () => {
  const bad = await ADV.HANDLERS["llm.idea"]({ data: {} }, ctx({ llm: { on: true, ask: async () => ({ ok: true, data: { ...SPEC, timeframe: "M1" } }) } }));
  assert.match(bad.summary, /Refused/);
  let asks = 0; const c = ctx({ llm: { on: true, ask: async () => (asks++, { ok: true, data: SPEC }) }, getBars: () => { throw new Error("MetaTrader not answering"); } }), task = { data: {} };
  assert.equal((await ADV.HANDLERS["llm.idea"](task, c)).keepOpen, true);
  c.getBars = () => bars(3000); c.llmLeft = 0;
  const done = await ADV.HANDLERS["llm.idea"](task, c);
  assert.equal(asks, 1); assert.ok(!done.keepOpen);
});

test("the history digest groups every study, reads its mean and stays under the size limit", () => {
  const D = require("../scripts/lib/digest.js");
  const rows = [{ id: "exp-a|x", family: "experiment", hypothesis: "A", result: { mean: -0.1, status: "FAIL" } }, { id: "exp-a|y", family: "experiment", result: { all: { avgPct: 0.3 }, promising: true } },
    ...Array.from({ length: 300 }, (_, i) => ({ id: `s${i}|v`, family: "search", hypothesis: "x".repeat(200) }))];
  const a = D.tests(rows).find(s => s.study === "experiment|exp-a");
  assert.deepEqual([a.variants, a.results, a.passed, a.worst, a.asked], [2, 2, 1, -0.1, "A"]);
  assert.match(a.best, /exp-a\|y 0.3/);
  const t = { t: 1796000000, out: 1796003600, sym: "XAUUSD", side: 1, r: 1 };
  const out = D.build({ rows, bots: [{ bot: { name: "b" }, k: "r", trades: Array(6).fill(t) }], maxChars: 5000 });
  assert.ok(JSON.stringify(out).length <= 5000 || out.all_tests.length === 10);
  assert.equal(out.all_tests[0].study, "experiment|exp-a");
  assert.equal(out.all_past_trades[0].n, 6);
});
