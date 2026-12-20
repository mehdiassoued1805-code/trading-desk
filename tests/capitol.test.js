const test = require("node:test");
const assert = require("node:assert");
const { trades, merge } = require("../scripts/capitol");

const filing = (doc_id, filed, rows) => ({ filing: { doc_id, name: "Hon. A B", district: "CA11", filed, url: `u/${doc_id}` }, report: rows && { rows } });
const row = (type_name, ticker) => ({ owner_name: "spouse", type_name, ticker, asset: ticker, amount: "$1,001 - $15,000", date: "2026-11-02", days_to_disclose: 20 });

test("new filings go first, a filing read again replaces the old copy, newest filed first", () => {
  const old = merge([], [filing("1", "2026-11-01", [row("sale", "X")])]);
  const all = merge(old, [filing("2", "2026-11-20", [row("purchase", "NVDA")]), filing("1", "2026-11-01", [row("purchase", "Y")])]);
  assert.deepStrictEqual(all.map(f => f.doc_id), ["2", "1"]);
  assert.strictEqual(all[1].rows[0].ticker, "Y");
});

test("one row per trade with who, side, ticker and amount; a PDF that could not be read gives none", () => {
  const T = trades(merge([], [filing("2", "2026-11-20", [row("purchase", "NVDA"), row("sale (partial)", "AAPL")]), filing("3", "2026-11-21", null)]));
  assert.strictEqual(T.length, 2);
  assert.deepStrictEqual([T[0].side, T[0].ticker, T[0].owner, T[0].days], ["purchase", "NVDA", "spouse", 20]);
  assert.strictEqual(T[1].ticker, "AAPL");
});
