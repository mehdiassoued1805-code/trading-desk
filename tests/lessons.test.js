// node --test tests/   The practice Coach's lessons and the practice-only fill rules.
const test = require("node:test");
const assert = require("node:assert");
const { TD, practiceEnv } = require("../scripts/lib/deskrun");

const RULES = TD.DEFAULT_RULES, POLICY = TD.DESK_POLICY;
const bar = (m, o, h, l, c, v = 1000) => [m, o, h, l, c, v];
const flatBars = (from, n, px = 100) => Array.from({ length: n }, (_, k) => bar(from + 5 * k, px, px + .1, px - .1, px));
// n trades on each of two days; the days sort so that d1 is the first half.
const trades = (strategy, side, m, r1, r2, n = 8) => [...Array(n)].flatMap(() => [{ date: "2026-01-01", strategy, side, m, r: r1 }, { date: "2026-01-02", strategy, side, m, r: r2 }]);

function run({ stop = 99, policy = {}, lesson, delaySec = 0 }) {
  const bars = flatBars(600, 10), i = 1, index = {}, ts = {};
  bars.forEach((x, k) => { index[x[0]] = k; ts[x[0]] = 1e9 + x[0] * 60; });
  const c = { bars, vwap: bars.map(() => 90), atr: () => 1, profile: { slot: {} } };
  const b = TD.newBook({ date: "2026-01-05", account: "t", name: "T", policy: "all", requireGrade: false, startEur: 100000, strategy: "all", variantId: "all" });
  TD.bookStep(b, { TEST: { symbol: "TEST", bars, c, index, ts, quality: k => TD.validateBars(bars.slice(0, k + 1)), scan: [{ symbol: "TEST", i, m: bars[i][0], ref: 100, side: 1, stop, target: 103, note: "x", blocked: null, strategy: "s" }] } },
    { rules: RULES, policy: { ...POLICY, ...policy }, strategyName: "T", sessionOpen: true, finished: false, recvAt: s => s + 300 + delaySec, lesson, confirm: () => ({ ok: true, detail: "" }), evidence: null, news: () => ({ status: "CLEAR", detail: "" }) });
  return Object.values(b.items)[0];
}

test("Unit: a trait is cut only when both halves lose, and pressed only when both win", () => {
  const h = [...trades("bad", 1, 600, -0.5, -0.4), ...trades("good", -1, 800, 0.6, 0.3), ...trades("mixed", 1, 700, -0.5, 0.5)];
  const L = TD.lessons(h, "2026-01-03");
  assert.equal(L["method bad"].x, 0.5); assert.equal(L["method good"].x, 1.5); assert.equal(L["method mixed"].x, 1);
  assert.equal(L["side short"].x, 1.5, "all shorts came from the winning method");
  assert.deepEqual(TD.lessons(h, "2026-01-02"), {}, "one earlier day cannot be split in two");
  assert.equal(TD.lessons(trades("few", 1, 600, -1, -1, 7), "2026-01-03")["method few"], undefined, "7 a half is too few to judge");
});

test("Unit: lessons never read the day being traded or later", () => {
  const h = [...trades("bad", 1, 600, -0.5, -0.4), ...[...Array(50)].map(() => ({ date: "2026-01-03", strategy: "bad", side: 1, m: 600, r: 5 }))];
  assert.equal(TD.lessons(h, "2026-01-03")["method bad"].x, 0.5);
});

test("Unit: a setup's size is the product of its traits, between 0.25x and 2x", () => {
  const L = TD.lessons([...trades("bad", 1, 600, -0.5, -0.4), ...trades("good", -1, 800, 0.6, 0.3)], "2026-01-03");
  const bad = TD.lessonFor(L, { strategy: "bad", side: 1, m: 600 });
  assert.equal(bad.x, 0.25, "method, side and time of day were all cut: 0.125 is held at 0.25");
  assert.equal(TD.lessonFor(L, { strategy: "good", side: -1, m: 800 }).x, 2, "three pressed traits are held at 2x");
  assert.equal(TD.lessonFor(L, { strategy: "new", side: 1, m: 700 }).x, 0.5, "an unknown method still carries the long side's record");
  assert.equal(bad.evidence.ok, false); assert.equal(TD.lessonFor(L, { strategy: "good", side: -1, m: 800 }).evidence.ok, true);
  assert.equal(TD.lessonFor({}, { strategy: "x", side: 1, m: 600 }).x, 1, "no record means normal size");
});

test("Unit: a lesson scales the risk and fills the evidence check, and is absent on the accounts", () => {
  const plain = run({}), cut = run({ lesson: () => ({ x: 0.5, detail: "cut", evidence: { ok: true, detail: "record" } }) });
  assert.equal(plain.status, "OPEN"); assert.equal(cut.status, "OPEN");
  assert.ok(Math.abs(cut.riskEur / plain.riskEur - 0.5) < 0.02, "half the risk");
  assert.equal(cut.lumen.find(l => l.id === "evidence").pass, true);
  assert.equal(plain.lumen.find(l => l.id === "evidence").pass, false);
  assert.ok(cut.trace.some(t => t.stage === "coach" && t.status === "size cut"));
  assert.equal(plain.riskX, undefined); assert.ok(!plain.trace.some(t => t.stage === "coach"));
});

test("Unit: a stop inside the spread and a late fill are cancelled only where the policy says so", () => {
  // Limit entry fills at the signal price, so the 0.02 stop is not rejected as a chase.
  assert.notEqual(run({ stop: 99.98, policy: { entryMode: "limit" } }).status, "CANCELLED", "the accounts' policy has no minimum stop");
  const tight = run({ stop: 99.98, policy: { entryMode: "limit", minStopPct: 0.05 } });
  assert.equal(tight.status, "CANCELLED"); assert.match(tight.trace.at(-1).detail, /inside a normal spread/);
  assert.equal(run({ stop: 99, policy: { minStopPct: 0.05 } }).status, "OPEN");
  assert.equal(run({ delaySec: 600 }).status, "OPEN", "the accounts accept a late fill");
  assert.equal(run({ delaySec: 600, policy: { maxFillDelayMin: 5 } }).status, "CANCELLED");
  assert.equal(run({ delaySec: 300, policy: { maxFillDelayMin: 5 } }).status, "OPEN", "one bar late is still in time");
});

test("Unit: the new limits belong to the practice books only", () => {
  assert.equal(POLICY.minStopPct, undefined); assert.equal(POLICY.maxFillDelayMin, undefined);
  assert.equal(RULES.riskPerTradePct, 1); assert.equal(RULES.dailyLossLimitPct, 3);
  const us = practiceEnv("2026-11-10", "us"), eu = practiceEnv("2026-11-10", "europe"), hl = practiceEnv("2026-11-10", "hl-asia");
  assert.equal(us.rules.riskPerTradePct, 0.5); assert.equal(us.rules.maxOpenPositions, 12); assert.equal(us.policy.maxPerGroup, 4);
  assert.equal(us.policy.maxFillDelayMin, 5); assert.equal(hl.policy.maxFillDelayMin, 5);
  assert.equal(eu.policy.maxFillDelayMin, undefined, "Europe's data is 20 minutes late by licence");
  assert.equal(TD.PRACTICE.lessons.europe, true, "the Coach sizes every practice book since Nov 12, at the user's request");
});
