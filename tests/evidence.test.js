// node --test tests/   Costs, the trade reader, the trial registry, the scoreboard and the
// recommendations. Fixtures live in a temp folder: no test writes to data/ or to the vault.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const C = require("../scripts/lib/costs.js");
const T = require("../scripts/lib/tradelog.js");
const registry = require("../scripts/registry.js");
const scoreboard = require("../scripts/scoreboard.js");
const report = require("../scripts/costs-report.js");
const recommend = require("../scripts/recommend.js");
const { spreadBps, mergeFunding } = require("../scripts/fetch-costs.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "td-evidence-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === "string" ? v : JSON.stringify(v)); };
// A Hyperliquid snapshot: one growth-mode market, one full-fee market, two spread readings.
const hlDir = path.join(tmp, "costs");
write(path.join(hlDir, "hl-meta.json"), { at: "x", symbols: { "xyz:SP500": { scale: 1, growth: true }, "xyz:GOLD": { scale: 1, growth: false } } });
write(path.join(hlDir, "hl-spreads.jsonl"), `${JSON.stringify({ spreads: { "xyz:SP500": 0.2, BTC: 0.1 } })}\n${JSON.stringify({ spreads: { "xyz:SP500": 0.4 } })}\n`);
write(path.join(hlDir, "funding", "BTC.json"), { rates: { 7200: 0.0001, 10800: 0.0002 } });
const hl = C.loadHl(hlDir);
const trade = o => ({ market: "us", symbol: "AAPL", side: 1, entry: 100, stop: 99, exitReason: "stop", entryLimit: false, r: -1, unit: "R", notional: 10000, pnl: -100, ...o });

test("Stock costs: spread on market orders only, slippage on stops, taxes by exchange", () => {
  assert.equal(C.tradeCost(trade({}), hl).total, 3);                                  // 2 spread + 1 stop slippage
  assert.equal(C.tradeCost(trade({ exitReason: "target" }), hl).total, 1);            // entry's half spread only
  assert.equal(C.tradeCost(trade({ exitReason: "target", entryLimit: true }), hl).total, 0);
  assert.equal(C.tradeCost(trade({ exitReason: "eos" }), hl).total, 2);
  assert.equal(C.tradeCost(trade({ market: "europe", symbol: "SAP.DE" }), hl).total, 16);   // 4 + 2 + 2 x 5
  assert.equal(C.tradeCost(trade({ market: "europe", symbol: "SHEL.L" }), hl).total, 66);   // + 50 stamp duty on the buy
  assert.equal(C.tradeCost(trade({ market: "europe", symbol: "SHEL.L", side: -1 }), hl).total, 66); // a short still buys once
  assert.equal(C.tradeCost(trade({ market: "asia", symbol: "0700.HK" }), hl).total, 44);    // 6 + 2 + 16 + 10 a side
  assert.equal(C.tradeCost(trade({ market: "asia", symbol: "005930.KS" }), hl).total, 44);  // 6 + 2 + 16 + 20 on the sell
  assert.throws(() => C.tradeCost(trade({ market: "moon" }), hl));
});

test("Hyperliquid costs: published fees, growth mode, measured spread, hourly funding", () => {
  assert.deepEqual(C.hlFees("BTC", hl), { taker: 4.5, maker: 1.5, spread: 0.1 });
  near(C.hlFees("xyz:SP500", hl).taker, 0.9); near(C.hlFees("xyz:SP500", hl).spread, 0.4); // median of the snapshots
  near(C.hlFees("xyz:GOLD", hl).taker, 9); assert.equal(C.hlFees("xyz:GOLD", hl).spread, 5); // no snapshot: fallback
  near(C.hlFees("xyz:NEW", hl).taker, 9);                                                   // unknown builder market: full double fee
  const t = trade({ market: "hl", symbol: "BTC", entrySec: 3700, exitSec: 11000 });         // crosses the 7200 and 10800 hour marks
  const c = C.tradeCost(t, hl);
  near(c.funding, 3); assert.equal(c.fundingKnown, true);                                   // long pays 1 + 2 bps
  near(C.tradeCost({ ...t, side: -1 }, hl).funding, -3);                                    // short receives it
  near(c.total, 0.1 + 1 + 9 + 3);                                                           // spread, stop slip, two taker fees, funding
  near(C.tradeCost({ ...t, exitReason: "target" }, hl).fees, 6);                            // taker in, maker out
  assert.equal(C.tradeCost({ ...t, exitSec: 20000 }, hl).fundingKnown, false);              // an hour with no saved rate
  assert.equal(C.tradeCost({ ...t, entrySec: 7300, exitSec: 7400 }, hl).funding, 0);        // no hour mark inside
});

test("Net of costs: R falls by the cost measured against the stop distance", () => {
  const n = C.net(trade({}), hl);                    // 3 bps of 100 against a 1.00 stop distance
  near(n.costR, 0.03); near(n.r, -1.03); near(n.pnl, -103); near(n.grossR, -1); near(n.grossPnl, -100);
  near(C.net(trade({ stop: 99.9 }), hl).costR, 0.3); // a stop ten times closer costs ten times the R
  const bot = C.net({ unit: "%", r: 0.5, notional: 1000, pnl: 5, builtIn: { spread: 0, slip: 10, fees: 20, funding: 0 } }, hl);
  near(bot.r, 0.2); near(bot.pnl, 2);                // 30 bps of the cash put in
});

test("fetch-costs helpers: spread in bps, funding keyed by the hour", () => {
  near(spreadBps([[{ px: "99.99" }], [{ px: "100.01" }]]), 2);
  assert.equal(spreadBps([[{ px: "100" }], [{ px: "100" }]]), null);
  assert.equal(spreadBps([[], []]), null);
  assert.deepEqual(mergeFunding({ 3600: 1 }, [{ time: 7200021, fundingRate: "0.0000125" }]), { 3600: 1, 7200: 0.0000125 });
});

// A small desk on disk: one official day, one live book file, one BTC round trip.
const root = path.join(tmp, "desk");
const item = (id, o) => ({ id, symbol: "AAPL", side: 1, m: 575, status: "CLOSED", cand: { strategy: "crabel_orb" }, plan: { stop: 99, entryPrice: 100, entryCondition: "Next bar that opens after this signal" },
  entry: 100, exit: 98.99, exitReason: "stop", entrySec: 100, exitSec: 400, entryMin: 580, exitMin: 585, notional: 10000, pnlEur: -101, r: -1.01, ...o });
write(path.join(root, "data", "forward", "state.json"), { days: [{ date: "2026-11-03", rules: "crabel_orb|own|long|day|trend" }], tjr: { days: [] },
  world: [{ id: "asia", variant: { strategy: "shannon_vwap" }, days: [{ date: "2026-11-05", trades: [{ ticker: "0700.HK", side: "long", entryMin: 620, notional: 200, r: 1, pnlEur: 0.5, exitReason: "target", entry: 100, exit: 101, stop: 99.5 }] }] }] });
write(path.join(root, "data", "forward", "2026-11-03.json"), { eurusd: 1.1, trades: [{ ticker: "JPM", side: "long", shares: 0.11, entry: 330, exit: 327, stop: 327, r: -1, pnlEur: -0.3, entryMin: 580, exitReason: "flat by 15:55" }] });
write(path.join(root, "data", "live", "books", "2026-11-12-us.json"), { "practice-us:all": { date: "2026-11-12", currency: "USD", strategy: "all", regime: { label: "ranging" },
  items: { a: item("a"), b: item("b", { status: "REJECTED" }), c: item("c", { exit: 102, exitReason: "target", r: 2, pnlEur: 200, plan: { stop: 99, entryPrice: 100, entryCondition: "Limit at 100" } }) } } });
write(path.join(root, "data", "live", "books", "2026-11-12-hl-asia.json"), { "hl-asia:all": { date: "2026-11-12", currency: "USD", strategy: "all", items: { h: item("h", { symbol: "BTC", exitReason: "end of session" }) } } });
write(path.join(root, "btc-bot", "data", "state.json"), { trades: [{ side: "BUY", at: 1e12, price: 100, qty: 9.99, fee: 1 }, { side: "SELL", at: 1e12 + 6e5, price: 101, qty: 9.99, fee: 1.01, pnl: 7.98 }, { side: "BUY", at: 1e12 + 9e5, price: 100, qty: 1, fee: 0.1 }] });

test("The trade reader: every closed trade once, in one shape", () => {
  const all = T.loadTrades(root), by = k => all.filter(t => t.kind === k);
  assert.equal(all.length, 6); // 2 official, 2 practice (the rejected item is not a trade), 1 Hyperliquid, 1 BTC round trip (the open BUY is not one)
  const jpm = by("official").find(t => t.symbol === "JPM");
  assert.deepEqual([jpm.book, jpm.market, jpm.setup, jpm.side, jpm.exitReason], ["crabel", "us", "crabel_orb", 1, "eos"]);
  near(jpm.notional, 0.11 * 330 / 1.1);
  assert.equal(by("official").find(t => t.symbol === "0700.HK").market, "asia");
  const [stop, target] = by("practice");
  assert.deepEqual([stop.market, stop.session, stop.setup, stop.cur, stop.regime, stop.entryLimit], ["us", "us", "crabel_orb", "USD", "ranging", false]);
  assert.equal(target.entryLimit, true);
  assert.deepEqual([by("hl")[0].market, by("hl")[0].session, by("hl")[0].exitReason], ["hl", "asia", "eos"]);
  const bot = by("btc")[0], n = C.net(bot, hl);
  assert.equal(bot.unit, "%"); near(n.r, 7.98 / 1000 * 100, 1e-9); near(n.pnl, 7.98, 1e-9); // the saved result is the net one
  assert.ok(bot.r > n.r);
});

test("The registry: append only, registered before a result, safe to rerun", () => {
  const file = path.join(tmp, "reg", "trials.jsonl");
  assert.equal(registry.count(file), 0);
  assert.throws(() => registry.record("x|1", { mean: 1 }, file), /never registered/); // no result without a registration
  assert.equal(registry.register({ id: "x|1", family: "x", hypothesis: "h", threshold: "t" }, file), true);
  assert.equal(registry.register({ id: "x|1", family: "x", hypothesis: "changed afterwards" }, file), false); // the first registration stands
  registry.record("x|1", { mean: 0.1 }, file); registry.record("x|1", { mean: 0.2 }, file);
  fs.appendFileSync(file, '{"id":"torn');                                              // a crash mid-append
  const row = registry.read(file).get("x|1");
  assert.deepEqual([row.hypothesis, row.result.mean, registry.count(file)], ["h", 0.2, 1]);
  assert.equal(fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length, 4);   // nothing was rewritten
  assert.throws(() => registry.register({ id: "no-family" }, file));
});

test("The registry backfill finds every past study and adds nothing the second time", { skip: !fs.existsSync(path.join(__dirname, "..", "data", "search.json")) && "needs the saved studies (not in the repo)" }, () => {
  const file = path.join(tmp, "reg", "backfill.jsonl"), first = registry.backfill(undefined, file), again = registry.backfill(undefined, file);
  assert.ok(first.added >= 1500, `only ${first.added} past trials found`);
  assert.equal(again.added, 0);
  const fam = {}; for (const t of registry.read(file).values()) fam[t.family] = (fam[t.family] || 0) + 1;
  assert.equal(fam.search, 240); assert.equal(fam.lessons, 18); assert.equal(fam.delay, 224); assert.equal(fam.coach, 8); // 7 rule tests and the tie-break
});

test("The scoreboard: one row per setup, market, session and book; an edge only at PASS", () => {
  const days = i => `2026-01-${String(1 + i % 27).padStart(2, "0")}`; // 27 days, so a day holds a mix of wins and losses
  const mk = (n, setup, f) => Array.from({ length: n }, (_, i) => ({ kind: "practice", market: "us", session: "us", setup, date: days(i), unit: "R", grossR: f(i) + 0.1, r: f(i) }));
  const rows = scoreboard.build([...mk(400, "good", i => (i % 4 ? 0.9 : -1)), ...mk(200, "bad", i => (i % 3 ? -1 : 1.5)), ...mk(40, "new", () => 2)], 1600);
  const by = Object.fromEntries(rows.map(r => [r.setup, r]));
  assert.deepEqual([by.good.status, by.bad.status, by.new.status], ["PASS", "FAIL", "COLLECTING"]); // 40 winners in a row are still not an edge
  assert.equal(rows[0].setup, "good");
  assert.equal(by.good.n, 400); near(by.good.mean, 0.425, 0.006); near(by.good.grossMean, 0.525, 0.006); // rounded to two decimals
  assert.ok(by.good.t >= 3 && by.good.dsr >= 0.95 && by.good.needed === 0 && by.new.needed > 0);
  assert.equal(scoreboard.keyOf({ kind: "hl", market: "hl", session: "asia", setup: "x" }), "hl|hl|asia|x");
});

test("The scoreboard on the fixture desk registers its rows as trials and writes nothing", () => {
  const file = path.join(tmp, "reg", "sb.jsonl"), sb = scoreboard.run({ root, write: false, registryFile: file });
  assert.equal(sb.rows.length, 5); assert.equal(sb.trials, 5);
  assert.ok(sb.rows.every(r => r.status === "COLLECTING"));
  assert.equal(scoreboard.run({ root, write: false, registryFile: file }).trials, 5); // a rerun adds no trial
  assert.equal(fs.existsSync(path.join(root, "data", "scoreboard.json")), false);
});

test("The costs report: net is gross less costs, and a stop's extra loss is fully explained", () => {
  const rep = report.run({ root, write: false });
  for (const b of rep.books) near(b.net, b.gross - b.spread - b.slippage - b.fees - b.funding, 0.011);
  const us = rep.books.find(b => b.book === "Practice · practice-us");
  assert.deepEqual([us.trades, us.gross, us.spread, us.slippage, us.net], [2, 99, 2, 1, 96]); // the stop pays both spread halves ($2) and $1 slippage; limit in, target out is free
  const s = rep.stops.all;
  near(s.avgR + 1 + s.gap + s.tick + s.rest, 0, 0.002);
  const gapped = report.stopSplit([C.net(trade({ entry: 100, stop: 99, exit: 98.49, r: -1.51, exitReason: "stop", entryMin: 580, exitMin: 590, planEntry: 100.2 }), hl)]).all;
  assert.deepEqual([gapped.gap, gapped.tick, gapped.rest, gapped.gapped, gapped.chaseR], [0.5, 0.01, 0, 1, -0.167]); // opened 0.50 beyond the stop, then one tick
});

test("Recommendations: frozen accounts are never proposed for change, and nothing is applied", () => {
  const r = (o) => ({ setup: "s", market: "US stocks", session: "us", kind: "practice book", unit: "R", n: 200, mean: -0.2, t: -3, ci: [-0.3, -0.1], needed: 0, status: "FAIL", ...o });
  const sb = { trials: 9, rows: [r({ setup: "fails" }), r({ setup: "frozen", kind: "official account" }), r({ setup: "early", n: 40, status: "COLLECTING" }), r({ setup: "thin", n: 10, status: "COLLECTING", ci: [-2, -1] }),
    r({ setup: "open", n: 60, mean: 0.1, ci: [-0.2, 0.4], status: "COLLECTING", needed: 500 }), r({ setup: "edge", n: 900, mean: 0.5, t: 6, ci: [0.3, 0.7], dsr: 0.99, status: "PASS" })] };
  const exp = { b: { summary: { europe: { rows: [{ setup: "official Europe", survives: false, at20: { n: 100, mean: -1, t: -3, ci: null } }, { setup: "practice x|y", survives: false, at20: { n: 100, mean: -1, t: -3, ci: null } }] } } } };
  const d = recommend.build(sb, exp, hl), names = d.suspend.map(s => s.what);
  assert.deepEqual(names, ["fails", "early", "practice x|y"]);             // not the frozen account, not the 10-trade row
  assert.deepEqual(d.pass.map(p => p.setup), ["edge"]);
  assert.deepEqual(d.collect.map(c => c.setup), ["early", "thin", "open"].filter(s => s !== "early")); // the early-suspended row is not listed twice
  assert.equal(d.stops.find(s => s.name === "London stocks").minStopPct, 6.6);
  const text = recommend.note(d);
  assert.match(text, /Nothing on this page has been applied/);
  assert.match(text, /practice x \/ y/);                                    // a | inside a table cell is escaped
  assert.equal(recommend.build(null), null);
});
