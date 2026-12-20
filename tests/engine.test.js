// node --test tests/   (runs offline on the fetched Yahoo bars)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
if (!fs.existsSync(path.join(ROOT, "data", "catalysts", "2026-10-30.json"))) return void test("needs downloaded price data (see README)", { skip: true }, () => {});
for (const f of ["core", "agents", "session", "coach"]) require(path.join(ROOT, "src", f + ".js"));
const TD = globalThis.TD;

const DATE = "2026-10-30";
const WATCH = ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO", "JPM", "XOM", "PLTR", "COIN", "MU"];
const load = s => JSON.parse(fs.readFileSync(path.join(ROOT, "data", "bars", s + ".json"), "utf8"));
const market = Object.fromEntries(["SPY", "QQQ", ...WATCH].map(s => [s, load(s)]));
const catalysts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "catalysts", DATE + ".json"), "utf8"));
const R = TD.DEFAULT_RULES;

const plan = { time: "10:00", ticker: "AAPL", entry_est: 100, r_per_share: 1 };
const book = (o = {}) => ({ startEquity: 100000, realized: 0, unrealized: 0, open: [], consecutiveLosses: 0, ...o });

test("Risk Manager sizes at 1% of equity", () => {
  const r = TD.riskManager(plan, book(), R);
  assert.equal(r.decision, "APPROVE");
  assert.equal(r.shares, 1000);
  assert.equal(r.risk_dollars, 1000);
});

test("Risk Manager vetoes at the 3% daily loss limit", () => {
  const r = TD.riskManager(plan, book({ realized: -2000, unrealized: -1000 }), R);
  assert.equal(r.decision, "VETO");
  assert.match(r.reason, /Daily loss limit/);
});

test("Risk Manager vetoes a 4th position, averaging down and a 3-loss streak", () => {
  const pos = t => ({ ticker: t, entry: 10, sharesLeft: 1 });
  assert.match(TD.riskManager(plan, book({ open: [pos("X"), pos("Y"), pos("Z")] }), R).reason, /max 3/);
  assert.match(TD.riskManager(plan, book({ open: [pos("AAPL")] }), R).reason, /no adding or averaging down/);
  assert.match(TD.riskManager(plan, book({ consecutiveLosses: 3 }), R).reason, /3 losses in a row/);
});

test("A full replay day runs end to end and logs every agent's reasoning per trade", () => {
  const res = TD.createSession({ market, date: DATE, watchlist: WATCH, rules: R, catalysts }).runToEnd().result();
  assert.ok(res.trades.length >= 1);
  for (const tr of res.trades) {
    for (const k of ["scanner", "news", "entry", "exit", "risk", "head"]) assert.ok(tr.agents[k]?.reason, `trade ${tr.id} missing ${k}`);
    assert.ok(tr.shares > 0 && Number.isFinite(tr.r));
  }
  assert.ok(res.equityCurve.length === market.SPY.days[DATE].length);
});

test("The daily loss limit blocks a trade the desk would otherwise take, in a real replay", () => {
  const free = TD.createSession({ market, date: DATE, watchlist: WATCH, rules: R, catalysts }).runToEnd().result();
  const first = free.decisions.find(d => d.decision === "TRADE");
  assert.ok(first, "the unrestricted session takes a trade");
  const S = TD.createSession({ market, date: DATE, watchlist: WATCH, rules: R, catalysts });
  S.book.realized = -3000; // the day is already down 3% before the open
  const res = S.runToEnd().result();
  assert.equal(res.trades.length, 0);
  const blocked = res.decisions.find(d => d.time === first.time && d.ticker === first.ticker);
  assert.equal(blocked.decision, "NO TRADE");
  assert.equal(blocked.by, "risk_manager");
  assert.match(blocked.reason, /Daily loss limit/);
});

test("No look-ahead: scrambling bars after 12:00 leaves every earlier decision unchanged", () => {
  const cut = 720;
  const scrambled = JSON.parse(JSON.stringify(market));
  for (const s of Object.keys(scrambled))
    scrambled[s].days[DATE] = scrambled[s].days[DATE].map(b => (b[0] > cut ? [b[0], 1, 999, 0.5, 2, 1e9] : b));
  const run = m => TD.createSession({ market: m, date: DATE, watchlist: WATCH, rules: R, catalysts }).runToEnd().result()
    .decisions.filter(d => TD.fmtTime(cut + 5) >= d.time);
  assert.deepStrictEqual(run(scrambled), run(market));
});

test("Coach proposes at most 3 rule changes and approved ones apply", () => {
  const res = TD.createSession({ market, date: DATE, watchlist: WATCH, rules: R, catalysts }).runToEnd().result();
  const c = TD.coachReview(res, market, catalysts);
  assert.ok(c.proposals.length <= 3);
  for (const p of c.proposals) assert.deepStrictEqual(TD.applyProposal(R, p)[p.rule], p.to);
});

test("price decimals follow the size of the price", () => {
  assert.equal(TD.pxDigits(3968.7), 2); assert.equal(TD.pxDigits(51.47), 2);
  assert.equal(TD.fmtPx(1.11046), "1.1105"); assert.equal(TD.fmtPx(0.006276), "0.006276"); assert.equal(TD.fmtPx(-0.0004213), "-0.0004213");
  assert.equal(TD.fmtPx(null), "—");
});
