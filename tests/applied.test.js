// node --test tests/   The decisions applied to the live practice books on 2026-11-13.
const test = require("node:test");
const assert = require("node:assert");
const { TD, practiceEnv, practiceFeed, applied } = require("../scripts/lib/deskrun");
const recommend = require("../scripts/recommend.js");

const A = TD.PRACTICE.applied, DAY = "2026-11-16";
const hl = { meta: { "xyz:GOLD": { scale: 1, growth: false } }, spread: () => null, funding: () => ({}) }; // no snapshot: the model's fallbacks

test("Applied: nothing changes before the start date, and replays keep the rules they registered", () => {
  assert.equal(applied("2026-11-13", "us"), null);
  assert.ok(applied(A.from, "us"));
  const replay = practiceEnv(DAY, "us");
  assert.deepEqual([replay.rules.riskPerTradePct, replay.rules.maxOpenPositions, replay.policy.maxPerGroup, replay.policy.minStopPct], [0.5, 12, 4, 0.05]);
  assert.equal(TD.DESK_POLICY.minStopPct, undefined, "the four accounts' policy is untouched");
});

test("Applied: stock books go back to the old limits and fixed sizing; Hyperliquid keeps its limits", () => {
  const us = applied(DAY, "us"), h = applied(DAY, "hl-asia", false, hl);
  assert.deepEqual(us.rules, { riskPerTradePct: 0.25, maxOpenPositions: 8, maxConsecutiveLosses: 8, dailyLossLimitPct: 3 });
  assert.equal(us.policy.maxPerGroup, 3); assert.equal(us.lessons, false);
  assert.deepEqual(h.rules, {}); assert.equal(h.policy.maxPerGroup, undefined); assert.equal(h.lessons, false);
});

test("Applied: suspended setups, taxed stocks and the Focus books give no new signal", () => {
  const us = applied(DAY, "us"), eu = applied(DAY, "europe"), asia = applied(DAY, "asia");
  assert.equal(us.skip("AAPL", "crabel_orb"), true); assert.equal(us.skip("AAPL", "turtle_soup"), false);
  assert.equal(eu.skip("SAP.DE", "tjr_sweep_fvg"), true); assert.equal(asia.skip("7203.T", "tjr_sweep_fvg"), false);
  assert.equal(eu.skip("SHEL.L", "raschke_holy_grail"), true); assert.equal(eu.skip("SAP.DE", "raschke_holy_grail"), false);
  assert.equal(asia.skip("0700.HK", "raschke_holy_grail"), true); assert.equal(asia.skip("005930.KS", "raschke_holy_grail"), true);
  assert.equal(applied(DAY, "hl-europe", false, hl).skip("BTC", "shannon_vwap"), true);
  assert.equal(applied(DAY, "hl-asia", false, hl).skip("BTC", "shannon_vwap"), false);
  const focus = applied(DAY, "europe", true);
  assert.equal(focus.off, true); assert.equal(focus.skip("SAP.DE", "raschke_holy_grail"), true); assert.equal(eu.off, false);
  // Through the real feed: the suspended methods scan nothing, the others still do.
  const bars = Array.from({ length: 30 }, (_, k) => [570 + 5 * k, 100, 100.2, 99.8, 100, 1000]), seen = [];
  practiceFeed({ list: [{ symbol: "AAPL", days: { [DAY]: bars } }], date: DAY, tsFor: () => m => m * 60, spyAbove: null, skip: (s, id) => { seen.push(id); return us.skip(s, id); } });
  assert.deepEqual(seen, TD.PRACTICE.strategies, "the feed asks about every method");
});

test("Applied: the minimum stop keeps a stopped round trip's costs to a tenth of the risk", () => {
  assert.equal(applied(DAY, "us").policy.minStopPct("AAPL"), 0.3);
  assert.equal(applied(DAY, "europe").policy.minStopPct("SAP.DE"), 1.6);
  assert.equal(applied(DAY, "asia").policy.minStopPct("7203.T"), 2.4);
  const h = applied(DAY, "hl-us", false, hl).policy.minStopPct;
  assert.equal(h("BTC"), 1.1);       // 4.5 + 4.5 taker, 1 spread, 1 slip = 11 bps
  assert.equal(h("xyz:GOLD"), 2.4);  // full fee doubled by the deployer: 18 + 5 + 1 = 24 bps
});

test("Applied: the book cancels a fill whose stop is too close for its costs", () => {
  const bars = Array.from({ length: 10 }, (_, k) => [600 + 5 * k, 100, 100.1, 99.9, 100, 1000]), index = {}, ts = {};
  bars.forEach((x, k) => { index[x[0]] = k; ts[x[0]] = 1e9 + x[0] * 60; });
  const run = (stop, minStopPct) => {
    const b = TD.newBook({ date: "2026-01-05", account: "t", name: "T", policy: "all", requireGrade: false, startEur: 100000, strategy: "all", variantId: "all" });
    TD.bookStep(b, { TEST: { symbol: "TEST", bars, c: { bars, vwap: bars.map(() => 90), atr: () => 1, profile: { slot: {} } }, index, ts, quality: k => TD.validateBars(bars.slice(0, k + 1)), scan: [{ symbol: "TEST", i: 1, m: bars[1][0], ref: 100, side: 1, stop, target: 103, note: "x", blocked: null, strategy: "s" }] } },
      { rules: TD.DEFAULT_RULES, policy: { ...TD.DESK_POLICY, minStopPct }, strategyName: "T", sessionOpen: true, finished: false, recvAt: s => s + 300, confirm: () => ({ ok: true, detail: "" }), evidence: null, news: () => ({ status: "CLEAR", detail: "" }) });
    return Object.values(b.items)[0];
  };
  const asked = [], close = run(99.8, s => { asked.push(s); return 0.3; });
  assert.equal(close.status, "CANCELLED"); assert.match(close.trace.at(-1).detail, /too close for its costs, min 0.3%/);
  assert.deepEqual(asked, ["TEST"]);
  assert.equal(run(99, () => 0.3).status, "OPEN");
  assert.equal(run(99.8, () => 0).status, "OPEN", "no minimum for that instrument");
});

test("Applied: the note lists what is in force from the config, and only then", () => {
  const sb = { rows: [], trials: 1 }, d = recommend.build(sb, {}, hl), text = recommend.note(d, A);
  for (const s of ["## Applied", `from ${A.from}`, "Suspended in us: crabel_orb, shannon_vwap, aziz_abcd", "0.25% risk, 8 positions, 3 a group, 8 losses, 3% day stop", "Coach sizing off", "Both Focus books", ".L, .HK, .KS"]) assert.ok(text.includes(s), s);
  assert.ok(!text.includes("Nothing on this page has been applied"));
  assert.ok(!recommend.note(d).includes("## Applied"));
});
