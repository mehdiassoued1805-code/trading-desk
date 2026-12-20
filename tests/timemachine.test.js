// node --test tests/   Time Machine, on fixed inputs.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
require(path.join(__dirname, "..", "scripts", "lib", "deskrun"));
const TD = globalThis.TD;

const h = (date, r, symbol = "SAP", strategy = "aziz_abcd") => ({ date, symbol, strategy, r });

test("Time Machine has no opinion with too few past trades", () => {
  const v = TD.timeMachine([h("2026-11-01", -1), h("2026-11-02", -1)], { date: "2026-11-09", symbol: "SAP", strategy: "aziz_abcd" });
  assert.equal(v.ok, true);
});

test("Time Machine skips a losing record and keeps a winning one", () => {
  const lose = Array.from({ length: 8 }, (_, i) => h(`2026-10-${10 + i}`, -0.5));
  assert.equal(TD.timeMachine(lose, { date: "2026-11-09", symbol: "SAP", strategy: "aziz_abcd" }).ok, false);
  const win = lose.map(x => ({ ...x, r: 0.5 }));
  assert.equal(TD.timeMachine(win, { date: "2026-11-09", symbol: "SAP", strategy: "aziz_abcd" }).ok, true);
});

test("Time Machine never reads today or later, nor other markets in symbol mode", () => {
  const today = Array.from({ length: 8 }, () => h("2026-11-09", -1));
  assert.equal(TD.timeMachine(today, { date: "2026-11-09", symbol: "SAP", strategy: "aziz_abcd" }).n, 0);
  const other = Array.from({ length: 8 }, (_, i) => h(`2026-10-${10 + i}`, -1, "ASML"));
  assert.equal(TD.timeMachine(other, { date: "2026-11-09", symbol: "SAP", strategy: "aziz_abcd" }).ok, true);
  const many = Array.from({ length: 20 }, (_, i) => h(`2026-10-${10 + (i % 9)}`, -1, "ASML"));
  assert.equal(TD.timeMachine(many, { date: "2026-11-09", symbol: "SAP", strategy: "aziz_abcd", mode: "method" }).ok, false);
});

test("Time Machine forgets trades older than its lookback", () => {
  const old = Array.from({ length: 8 }, () => h("2026-08-01", -1));
  assert.equal(TD.timeMachine(old, { date: "2026-11-09", symbol: "SAP", strategy: "aziz_abcd" }).n, 0);
});
