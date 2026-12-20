// node --test tests/   The decision chain, paper book, data checks and safe storage.
// "Unit" tests use small made-up bars to force exact cases. "Integration" tests run
// real stored sessions. None of them proves live behaviour; docs/OPERATIONS.md lists that.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { TD, ROOT, US, read, accounts, feedFor } = require("../scripts/lib/deskrun");
const { writeJson, readJson, withLock } = require("../scripts/lib/store");

const RULES = TD.DEFAULT_RULES, POLICY = TD.DESK_POLICY;
const bar = (m, o, h, l, c, v = 1000) => [m, o, h, l, c, v];
const flatBars = (from, n, px = 100) => Array.from({ length: n }, (_, k) => bar(from + 5 * k, px, px + .1, px - .1, px));

// A book fed one instrument with a hand-placed long signal on the bar at signalM.
function scenario({ bars, signalM, stop = 99, target = 102, delaySec = 0, requireGrade = false, sessionOpen = true, finished = false, book = null }) {
  const i = bars.findIndex(b => b[0] === signalM), index = {}, ts = {};
  bars.forEach((b, k) => { index[b[0]] = k; ts[b[0]] = 1e9 + b[0] * 60; });
  const c = { bars, vwap: bars.map(() => 90), atr: () => 1, profile: { slot: Object.fromEntries(bars.map(b => [b[0], 500])) } };
  const f = { symbol: "TEST", bars, c, index, ts, quality: k => TD.validateBars(bars.slice(0, k + 1)),
    scan: i < 0 ? [] : [{ symbol: "TEST", i, m: signalM, ref: bars[i][4], side: 1, stop, target, note: "test signal", blocked: null }] };
  const b = book || TD.newBook({ date: "2026-01-02", account: "t", name: "T", policy: "p", requireGrade, startEur: 50, strategy: "x", variantId: "x" });
  TD.bookStep(b, { TEST: f }, { rules: RULES, policy: POLICY, strategyName: "Test", sessionOpen, finished, recvAt: s => s + 300 + delaySec,
    confirm: () => ({ ok: true, detail: "ok" }), evidence: { ok: true, detail: "ok" }, news: () => ({ status: "CLEAR", detail: "clear" }) });
  return b;
}
const item = b => Object.values(b.items)[0];

test("Unit: validateBars finds duplicates, gaps, order and impossible prices", () => {
  const codes = bars => TD.validateBars(bars).issues.map(x => x.code);
  assert.deepEqual(codes(flatBars(570, 5)), []);
  assert.ok(codes([bar(570, 1, 2, .5, 1), bar(570, 1, 2, .5, 1)]).includes("duplicate"));
  assert.ok(codes([bar(575, 1, 2, .5, 1), bar(570, 1, 2, .5, 1)]).includes("out_of_order"));
  assert.ok(codes([bar(570, 1, 2, .5, 1), bar(585, 1, 2, .5, 1)]).includes("gap"));
  assert.ok(codes([bar(570, 5, 2, .5, 1)]).includes("bad_ohlc"));
  assert.ok(codes([bar(570, 0, 2, 0, 1)]).includes("non_positive"));
  assert.ok(codes([[570, 1, null, 1, 1, 0]]).includes("malformed"));
  assert.equal(TD.validateBars([bar(570, 1, 2, .5, 1), bar(585, 1, 2, .5, 1)]).usable, true, "a gap is reported but the bars stay usable");
});

test("Unit: cleanRows drops bad and repeated rows and never repairs them", () => {
  const good = { ts: 300, o: 1, h: 2, l: .5, c: 1, v: 5 };
  const { rows, dropped } = TD.cleanRows([good, { ...good }, { ts: 600, o: 1, h: .9, l: .5, c: 1 }, { ts: 900, o: NaN, h: 2, l: .5, c: 1 }]);
  assert.equal(rows.length, 1); assert.equal(dropped, 3); assert.deepEqual(rows[0], good);
});

test("Unit: freshness labels data age", () => {
  assert.equal(TD.freshness(0, 1000, 30).status, "none");
  assert.equal(TD.freshness(1000, 1300, 30).status, "fresh");
  assert.equal(TD.freshness(1000, 2500, 30).status, "delayed");
  assert.equal(TD.freshness(1000, 5000, 30).status, "stale");
});

test("Unit: no fill at a price from before the signal was received", () => {
  const bars = flatBars(600, 30);
  const b = scenario({ bars, signalM: 610, delaySec: 15 * 60 });
  const it = item(b);
  assert.equal(it.status, "OPEN");
  assert.ok(it.entrySec >= it.receivedAt, "the fill bar started after receipt");
  assert.equal(it.entryMin, 630, "15 minutes late means the 09:30+ bar three later than the next one");
});

test("Unit: a signal too old to fill expires instead of filling", () => {
  const b = scenario({ bars: flatBars(600, 30), signalM: 610, delaySec: 35 * 60 });
  assert.notEqual(item(b).status, "OPEN"); assert.equal(item(b).entry, undefined);
});

test("Unit: delayed fills cancel past the chase limit, the stop or the target", () => {
  const moved = px => { const bars = flatBars(600, 6); for (let k = 2; k < 6; k++) bars[k] = bar(600 + 5 * k, px, px + .1, px - .1, px); return bars; };
  assert.equal(item(scenario({ bars: moved(100.8), signalM: 605 })).status, "CANCELLED", "chase");
  assert.equal(item(scenario({ bars: moved(98), signalM: 605 })).status, "CANCELLED", "beyond the stop");
  assert.equal(item(scenario({ bars: moved(103), signalM: 605 })).status, "CANCELLED", "past the target");
});

test("Unit: stop is checked before target when one bar touches both", () => {
  const bars = flatBars(600, 6); bars[3] = bar(615, 100, 103, 98, 100);
  assert.equal(item(scenario({ bars, signalM: 605 })).exitReason, "stop");
});

test("Unit: a gap through the stop exits at the worse open, not the stop", () => {
  const bars = flatBars(600, 6); bars[3] = bar(615, 97, 97.5, 96, 97);
  const it = item(scenario({ bars, signalM: 605 }));
  assert.equal(it.exitReason, "stop"); assert.ok(it.exit < 98);
});

test("Unit: the bar that fills an order can already stop it out", () => {
  const bars = flatBars(600, 6); bars[2] = bar(610, 100, 100.2, 98.5, 99);
  const it = item(scenario({ bars, signalM: 605 }));
  assert.equal(it.entryMin, 610); assert.equal(it.exitReason, "stop"); assert.equal(it.exitMin, 610);
});

test("Unit: limit entry waits for the signal price and never chases", () => {
  const run = (bars, o = {}) => { const b = TD.newBook({ date: "2026-01-02", account: "t", name: "T", policy: "p", requireGrade: false, startEur: 50, strategy: "x", variantId: "x" });
    const index = {}, ts = {}, i = 1; bars.forEach((x, k) => { index[x[0]] = k; ts[x[0]] = 1e9 + x[0] * 60; });
    const c = { bars, vwap: bars.map(() => 90), atr: () => 1, profile: { slot: {} } };
    TD.bookStep(b, { TEST: { symbol: "TEST", bars, c, index, ts, quality: k => TD.validateBars(bars.slice(0, k + 1)), scan: [{ symbol: "TEST", i, m: bars[i][0], ref: bars[i][4], side: 1, stop: 99, target: 103, note: "x", blocked: null }] } },
      { rules: RULES, policy: { ...POLICY, entryMode: "limit", ...o }, strategyName: "T", sessionOpen: true, finished: false, recvAt: s => s + 300, confirm: () => ({ ok: true, detail: "" }), evidence: null, news: () => ({ status: "CLEAR", detail: "" }) });
    return item(b); };
  const away = flatBars(600, 10, 101); away[0] = bar(600, 100, 100.1, 99.9, 100); away[1] = bar(605, 100, 100.1, 99.9, 100);
  assert.equal(run(away).entry, undefined, "price never came back, so no fill");
  assert.equal(run(away).status, "EXPIRED");
  const back = away.map(x => [...x]); back[4] = bar(620, 101, 101, 99.8, 100.5);
  assert.equal(run(back).entry, 100, "filled at the signal price, not the open");
});

test("Unit: open positions are flat at the session end", () => {
  const atFlat = item(scenario({ bars: flatBars(895, 13), signalM: 900 }));
  assert.equal(atFlat.exitReason, "end of session"); assert.equal(atFlat.exitMin, 955);
  const b = scenario({ bars: flatBars(600, 6), signalM: 605, finished: true });
  assert.equal(item(b).exitReason, "end of session");
});

test("Unit: replaying the same bars twice adds nothing (no duplicate orders)", () => {
  const bars = flatBars(600, 10), b = scenario({ bars, signalM: 610 }), before = JSON.stringify(b);
  scenario({ bars, signalM: 610, book: b });
  assert.equal(JSON.stringify(b), before);
});

test("Unit: a restart mid-session gives the same book as no restart", () => {
  const bars = flatBars(600, 12); bars[8] = bar(640, 100, 102.5, 99.9, 102);
  const straight = scenario({ bars, signalM: 610 });
  const part = JSON.parse(JSON.stringify(scenario({ bars: bars.slice(0, 5), signalM: 610 }))); // saved to disk and loaded back
  const resumed = scenario({ bars, signalM: 610, book: part });
  assert.deepEqual({ ...item(resumed), trace: 0 }, { ...item(straight), trace: 0 });
  assert.equal(resumed.realized, straight.realized);
});

const plan = { instrument: "AAPL", direction: "long", stop: 99, target: 102, entryPrice: 100 };
const fresh = { status: "fresh", delayMin: 1 };
const hydra = (book, over = {}) => TD.hydra({ plan: { ...plan, ...over.plan }, book: { startEur: 50, realized: 0, streak: 0, open: [], pendingSymbols: [], ...book }, px: "px" in over ? over.px : 100, fresh: over.fresh || fresh, sessionOpen: over.sessionOpen ?? true, m: over.m ?? 600, rules: RULES, policy: POLICY });
const pos = (symbol, unrealized = 0, notional = 10) => ({ symbol, unrealized, notional });

test("Unit: HYDRA sizes at 1% risk and enforces every hard limit", () => {
  const ok = hydra({});
  assert.equal(ok.decision, "PASS"); assert.equal(ok.riskEur, 0.5); assert.equal(ok.notional, 50);
  for (const [name, r] of Object.entries({
    realized: hydra({ realized: -1.5 }), unrealized: hydra({ open: [pos("MSFT", -1.6)] }), streak: hydra({ streak: 3 }),
    positions: hydra({ open: [pos("MSFT"), pos("JPM"), pos("XOM")] }), sameTicker: hydra({ open: [pos("AAPL")] }), pending: hydra({ pendingSymbols: ["AAPL"] }),
    correlated: hydra({ open: [pos("NVDA"), pos("AMD")] }, { plan: { instrument: "MU" } }), closedMarket: hydra({}, { sessionOpen: false }), late: hydra({}, { m: 905 }),
    stale: hydra({}, { fresh: { status: "stale", delayMin: 90 } }), noData: hydra({}, { fresh: { status: "none", delayMin: null } }), noPrice: hydra({}, { px: null }), stopWrongSide: hydra({}, { plan: { stop: 101 } }),
    noRoom: hydra({ open: [pos("MSFT", 0, 200)] }),
  })) assert.equal(r.decision, "VETO", name);
});

test("Unit: buying power caps size without breaking the 1% limit", () => {
  const r = hydra({ open: [pos("MSFT", 0, 180)] }, { plan: { stop: 99.9 }, px: 100 });
  assert.equal(r.decision, "PASS"); assert.ok(r.notional <= 20);
});

test("Unit: no path through the Head Trader turns a veto into an approval", () => {
  const D = TD.HEAD_DECISIONS, veto = { decision: "VETO", code: "positions", reason: "x" };
  for (const grade of ["A", "B", "C"]) for (const requireGrade of [true, false]) for (const retry of [true, false]) for (const status of ["CLEAR", "UNKNOWN", "BLACKOUT"]) {
    const lumen = { grade, passed: 8, total: 8, checks: [] };
    assert.notEqual(TD.headTrader({ missing: [], lumen, news: { status, detail: "" }, hydra: veto, requireGrade, retry }).decision, D.approve);
  }
});

test("Unit: the Head Trader's table", () => {
  const D = TD.HEAD_DECISIONS, H = (o = {}) => TD.headTrader({ missing: [], lumen: { grade: "A", passed: 8, total: 8, checks: [] }, news: { status: "CLEAR", detail: "" }, hydra: { decision: "PASS" }, requireGrade: true, ...o }).decision;
  assert.equal(H(), D.approve);
  assert.equal(H({ lumen: { grade: "B", passed: 6, total: 8, checks: [] } }), D.wait);
  assert.equal(H({ lumen: { grade: "B", passed: 6, total: 8, checks: [] }, retry: true }), D.reject);
  assert.equal(H({ lumen: { grade: "C", passed: 2, total: 8, checks: [] } }), D.reject);
  assert.equal(H({ hydra: { decision: "VETO", code: "stale", reason: "old" } }), D.reeval);
  assert.equal(H({ news: { status: "BLACKOUT", detail: "CPI" } }), D.wait);
  assert.equal(H({ missing: ["stop"] }), D.reject);
});

test("Unit: an incomplete plan never reaches an order", () => {
  const b = scenario({ bars: flatBars(600, 6), signalM: 605, target: null });
  assert.notEqual(item(b).status, "OPEN"); assert.equal(item(b).head, TD.HEAD_DECISIONS.reject);
});

test("Unit: LUMEN follows its documented grades and reports counts, not odds", () => {
  const bars = flatBars(600, 4), mk = (o = {}) => TD.lumen({ cand: { i: 1, side: 1, ref: 100, stop: 99, blocked: null, ...o.cand }, plan: { rr: 2 }, c: { bars, vwap: bars.map(() => o.vwap ?? 90), atr: () => 1, profile: { slot: { 605: o.slot ?? 500 } } },
    quality: { usable: true }, fresh, confirm: { ok: o.confirm ?? true }, evidence: { ok: o.evidence ?? true }, policy: POLICY, rules: RULES });
  assert.equal(mk().grade, "A");
  assert.equal(mk({ evidence: false }).grade, "A", "3 of 4 soft checks");
  assert.equal(mk({ evidence: false, confirm: false }).grade, "B");
  assert.equal(mk({ evidence: false, confirm: false, slot: 5000 }).grade, "C");
  assert.equal(mk({ vwap: 110 }).grade, "C", "a failed hard check");
  assert.ok(!("probability" in mk()) && !("confidence" in mk()));
  assert.equal(mk().total, 8);
});

test("Unit: the news check blocks events and earnings, and unknown stays unknown", () => {
  const n = cal => TD.newsCheck({ symbol: "AAPL", signalSec: 1000, cal, rules: RULES }).status;
  assert.equal(n({ known: false }), "UNKNOWN");
  assert.equal(n({ known: true, events: [] }), "CLEAR");
  assert.equal(n({ known: true, events: [{ ts: 1200, name: "CPI" }] }), "BLACKOUT");
  assert.equal(n({ known: true, events: [], earnings: { AAPL: "pre-market" } }), "BLACKOUT");
});

test("Unit: the Coach's gate on grades keeps 0.03R and 40 trades on both halves", () => {
  const s = (avgR, trades) => ({ avgR, trades });
  assert.equal(TD.gradeGate(s(0, 100), s(0, 100), s(.03, 40), s(.03, 40)).pass, true);
  assert.equal(TD.gradeGate(s(0, 100), s(0, 100), s(.02, 40), s(.5, 40)).pass, false);
  assert.equal(TD.gradeGate(s(0, 100), s(0, 100), s(.5, 39), s(.5, 40)).pass, false);
});

test("Unit: NYSE holidays and early closes, with no change on a normal day", () => {
  assert.equal(TD.usDay("2026-11-26").holiday, "Thanksgiving");
  assert.equal(TD.usDay("2026-11-05").holiday, null);
  assert.equal(TD.sessionRules(RULES, "2026-11-05"), RULES, "normal days use the same rules");
  const e = TD.sessionRules(RULES, "2026-11-27");
  assert.equal(e.entryEnd, 720); assert.equal(e.flatBy, 775); assert.equal(e.riskPerTradePct, RULES.riskPerTradePct);
});

test("Unit: every plan lists why it could fail, from the checks only", () => {
  const notes = TD.failureNotes({ lumen: { checks: [{ pass: true, label: "A", detail: "a" }, { pass: false, label: "Volume", detail: "0.8x" }] }, news: { status: "UNKNOWN", detail: "no calendar" }, plan: { stop: 99 } });
  assert.equal(notes.length, 3); assert.ok(notes[0].startsWith("Volume")); assert.ok(notes[2].includes("99"));
  const it = item(scenario({ bars: flatBars(600, 6), signalM: 605 }));
  assert.ok(it.plan.risks.length >= 1); assert.ok(!it.plan.risks.join(" ").includes("%"), "no odds");
});

test("Unit: feed comparison counts missing bars, price gaps and volume share", () => {
  const r = TD.compareFeeds([bar(570, 100, 101, 99, 100, 1000), bar(575, 100, 101, 99, 100, 1000)], [bar(570, 100, 101, 99, 100.1, 100)]);
  assert.deepEqual(r, { barsA: 2, barsB: 1, matched: 1, missingB: 1, medianCloseDiffBps: 10, volumeShare: 0.1 });
});

test("Unit: the Alpaca adapter reads .env text and contains no order path", () => {
  const { parseEnv } = require("../scripts/lib/alpaca");
  const CRLF = String.fromCharCode(13, 10), BOM = String.fromCharCode(0xFEFF);
  assert.deepEqual(parseEnv(`${BOM}# note${CRLF}A=1${CRLF}B="two"${CRLF}`), { A: "1", B: "two" });
  const src = fs.readFileSync(path.join(ROOT, "scripts", "lib", "alpaca.js"), "utf8");
  assert.ok(!["method:", "/orders", "/positions"].some(x => src.includes(x)), "GET only, no order endpoints");
});

test("Unit: practice gate pauses a method only with 40 trades per half and 0.03R on both", () => {
  const mk = (strategy, r, n) => Array.from({ length: n }, () => ({ strategy, r }));
  const mix = (a, b) => a.flatMap((x, k) => [x, b[k]]);
  const bad = TD.practiceGate(mix(mk("good", 0.2, 100), mk("bad", -0.3, 100)));
  assert.equal(bad.pause.strategy, "bad");
  assert.equal(TD.practiceGate(mix(mk("good", 0.2, 30), mk("bad", -0.3, 30))).pause, null, "too few trades");
  assert.equal(TD.practiceGate(mix(mk("a", 0.1, 100), mk("b", 0.1, 100))).pause, null, "no difference");
});

test("Unit: every session has its own practice book", () => {
  assert.deepEqual(Object.keys(TD.PRACTICE.sessions).map(TD.practiceBookId), ["practice-asia:all", "practice-europe:all", "practice-us:all"]);
});

test("Unit: focus books are the delay study's setups, and fixed accounts are untouched", () => {
  assert.equal(TD.PRACTICE.focus.europe.strategy, "aziz_abcd"); assert.equal(TD.PRACTICE.focus.asia.strategy, "crabel_orb");
  assert.equal(TD.PRACTICE.focus.us, undefined, "US data is near real time");
  assert.equal(TD.apolloPlan({ cand: { id: "x", symbol: "A", ref: 100, stop: 99, target: 102, side: 1, m: 600 }, account: "a", strategyName: "s", policy: { ...POLICY, entryMode: "limit" } }).entryCondition.startsWith("Limit"), true);
});

test("Unit: practice limits stay separate from the accounts' limits", () => {
  assert.equal(RULES.riskPerTradePct, 1); assert.equal(RULES.maxOpenPositions, 3); assert.equal(RULES.maxConsecutiveLosses, 3);
  assert.equal(TD.PRACTICE.rules.dailyLossLimitPct, 6, "practice books stop at a 6% day loss");
  assert.equal(TD.PRACTICE.startUsd, 100000); assert.equal(POLICY.maxPerGroup, 2);
});

test("Unit: 5-minute bars aggregate into longer candles without mixing sessions", () => {
  const days = { "2026-11-05": [bar(570, 10, 12, 9, 11), bar(575, 11, 13, 10, 12), bar(585, 12, 14, 11, 13)], "2026-11-06": [bar(570, 20, 21, 19, 20)] };
  const m15 = TD.aggregateBars(days, 15);
  assert.deepEqual(m15.slice(0, 2).map(c => [c.open, c.high, c.low, c.close]), [[10, 13, 9, 12], [12, 14, 11, 13]]);
  assert.equal(m15.length, 3);
  assert.equal(m15[0].volume, 2000, "volume adds up across the merged bars");
  assert.deepEqual(TD.aggregateBars(days, 0).map(c => [c.open, c.close]), [[10, 13], [20, 20]], "one candle per session");
  assert.deepEqual(TD.aggregateBars(null, 5), []);
  assert.equal(TD.aggregateBars(days, 5, 2).length, 2);
});

test("Unit: storage survives a damaged file, and a dead run's lock is taken over", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "td-")), f = path.join(dir, "a.json");
  writeJson(f, { n: 1 }); writeJson(f, { n: 2 });
  fs.writeFileSync(f, "{ broken");
  assert.deepEqual(readJson(f), { value: { n: 1 }, recovered: true });
  const lock = path.join(dir, "x.lock");
  assert.equal(withLock(lock, () => withLock(lock, () => 1).skipped).result, true, "a running owner blocks a second run");
  fs.writeFileSync(lock, "999999");
  assert.equal(withLock(lock, () => 7).result, 7, "a lock from a dead process is cleared");
});

// ---- real sessions ---------------------------------------------------------
if (!fs.existsSync(path.join(ROOT, "data", "bars", "SPY.json"))) return void test("needs downloaded price data (see README)", { skip: true }, () => {});
const market = Object.fromEntries(["SPY", ...US].map(s => [s, read(path.join(ROOT, "data", "bars", s + ".json"))]));
const state = read(path.join(ROOT, "data", "forward", "state.json"));

test("Integration: the official days still recompute to the recorded results", () => {
  for (const [d, rows] of [["2026-11-03", state.days[0]], ["2026-11-04", state.days[1]]]) {
    const fx = market.SPY && read(path.join(ROOT, "data", "bars", "EURUSD=X.json")).days[d].at(-1)[4];
    const r = TD.championDay({ market, date: d, watchlist: US, variant: state.variant, equityEur: rows.startEur, eurusd: fx, tieBreak: state.tieBreak && d >= state.tieBreak.from ? state.tieBreak.mode : "alpha" });
    assert.equal(r.pnlEur, rows.pnlEur, d); assert.equal(r.trades.length, rows.trades, d);
  }
});

test("Integration: fixed accounts keep their rules and every balance starts at €50", () => {
  assert.equal(TD.variantId(state.tjr.variant), "tjr_sweep_fvg|own|both|day|any");
  assert.equal(TD.variantId(state.world[0].variant), "aziz_abcd|2|long|am|any");
  assert.equal(TD.variantId(state.world[1].variant), "shannon_vwap|3|long|am|any");
  for (const a of [state, state.tjr, ...state.world]) assert.equal(a.startEur, 50);
  assert.equal(RULES.riskPerTradePct, 1); assert.equal(RULES.dailyLossLimitPct, 3); assert.equal(RULES.maxOpenPositions, 3); assert.equal(RULES.maxConsecutiveLosses, 3);
});

test("Integration: a real day through the book respects every limit at every fill", () => {
  const a = accounts(state)[0], date = "2026-11-03", strat = TD.STRATEGIES.find(s => s.id === a.variant.strategy), spyAbove = TD.spyTrendMap(market.SPY.days[date]);
  const tsOf = m => 1e9 + m * 60, feed = {};
  for (const s of US) if (market[s].days[date]) feed[s] = feedFor({ symbol: s, days: market[s].days, date, tsOf, strat, variant: a.variant, spyAbove });
  const b = TD.newBook({ date, account: "crabel", name: "C", policy: "mirror", requireGrade: false, startEur: 50, strategy: a.variant.strategy, variantId: "x" });
  TD.bookStep(b, feed, { rules: RULES, policy: POLICY, strategyName: strat.name, sessionOpen: true, finished: true, recvAt: s => s + 300, confirm: () => ({ ok: true, detail: "" }), evidence: null, news: () => ({ status: "UNKNOWN", detail: "" }) });
  const done = Object.values(b.items).filter(x => x.status === "CLOSED");
  assert.ok(done.length > 0);
  for (const t of done) {
    assert.ok(t.riskEur <= 0.5 * 1.15, `${t.id} risk ${t.riskEur}`);
    assert.ok(t.trace.some(x => x.stage === "hydra") && t.trace.some(x => x.stage === "head") && t.trace.some(x => x.stage === "coach"), "full trace");
    assert.ok(done.filter(o => o.entryMin <= t.entryMin && o.exitMin > t.entryMin).length <= 3);
  }
  assert.equal(new Set(Object.keys(b.items)).size, Object.keys(b.items).length);
});
