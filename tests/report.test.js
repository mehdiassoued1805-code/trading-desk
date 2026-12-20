// node --test tests/   The report's scorecard math.
const test = require("node:test");
const assert = require("node:assert");
const { stats } = require("../scripts/report.js");

test("Win rate, average R, profit factor and max drawdown", () => {
  const s = stats({ name: "x", startEur: 50, days: [
    { date: "d1", endEur: 52, pnlEur: 2, trades: [{ r: 2, pnlEur: 2 }] },
    { date: "d2", endEur: 49, pnlEur: -3, trades: [{ r: -1, pnlEur: -1 }, { r: -2, pnlEur: -2 }] },
    { date: "d3", endEur: 50, pnlEur: 1, trades: [{ r: 1, pnlEur: 1 }] },
  ] });
  assert.equal(s.trades, 4);
  assert.equal(s.winRate, 0.5);
  assert.equal(s.avgR, 0);
  assert.equal(s.profitFactor, 1);
  assert.ok(Math.abs(s.maxDdPct - 3 / 52) < 1e-12); // peak 52 → trough 49
  assert.equal(s.returnPct, 0);
  assert.equal(s.best.date, "d1");
  assert.equal(s.worst.date, "d2");
});

test("An account with no days or no losses doesn't divide by zero", () => {
  const empty = stats({ name: "e", startEur: 50, days: [] });
  assert.equal(empty.winRate, null);
  assert.equal(empty.maxDdPct, 0);
  assert.equal(empty.best, null);
  const noLoss = stats({ name: "w", startEur: 50, days: [{ date: "d", endEur: 51, pnlEur: 1, trades: [{ r: 1, pnlEur: 1 }] }] });
  assert.equal(noLoss.profitFactor, null);
});

test("trade notes: a book file becomes rows at real prices, newest book file per day", () => {
  const os = require("node:os"), fs = require("node:fs"), path = require("node:path");
  const { bookTrades } = require("../scripts/lib/vault-trades");
  const f = path.join(os.tmpdir(), `td-book-${process.pid}.json`);
  fs.writeFileSync(f, JSON.stringify({ "us:all": { name: "Practice US", policy: "all", currency: "USD", startEur: 100000, realized: -10, items: {
    a: { symbol: "AAPL", side: 1, entry: 200, exit: 198, entrySec: 1, exitSec: 2, status: "CLOSED", pnlEur: -10, r: -1, exitReason: "stop", cand: { strategy: "crabel_orb" } },
    b: { symbol: "MSFT", side: -1, status: "REJECTED", cand: {} } } } }));
  const [b] = bookTrades(f);
  fs.unlinkSync(f);
  assert.equal(b.trades.length, 1, "only filled trades");
  assert.deepEqual([b.trades[0].symbol, b.trades[0].buy, b.trades[0].pnl, b.end], ["AAPL", true, -10, 99990]);
});
