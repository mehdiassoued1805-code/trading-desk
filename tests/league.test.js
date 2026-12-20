// node --test tests/   The Bot League (scripts/league.js): the shared window, money on $10,000, the stay rule.
const test = require("node:test");
const assert = require("node:assert");
const L = require("../scripts/league");
const t = (y, m) => Date.UTC(y, m, 15) / 1000;

test("league: only trades inside Dec 2022 - Dec 2026 count, as money on $10,000, with the worst drop", () => {
  const s = L.summary([{ t: t(2021, 5), a: 50 }, { t: t(2023, 0), a: 2 }, { t: t(2023, 1), a: -3 }, { t: t(2024, 0), a: 1 }, { t: t(2026, 11), a: 9 }]);
  assert.equal(s.trades, 3); assert.equal(s.money, 0); assert.equal(s.worstDrop, -300); assert.deepEqual(s.years, { 2023: -100, 2024: 100 });
});

test("league: a bot stays only if it made money in the past and did not lose live", () => {
  const P = Object.fromEntries(L.BOTS.map((b, i) => [b.id, { money: [500, -100, 300, 200][i] }]));
  const rows = L.table(P, { trend: { money: 10 }, breakout: { money: -5 }, rsi2: { money: 0 } });
  assert.deepEqual(rows.map(r => [r.id, r.stays]), [["trend", true], ["rsi2", true], ["ibs", true], ["breakout", false]]);
});
