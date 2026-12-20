// node --test tests/   The desk's chart file for MetaTrader (scripts/lib/mt5charts.js).
const test = require("node:test");
const assert = require("node:assert");
const { chartRows } = require("../scripts/lib/mt5charts");

test("MT5 charts: zones, gaps, breaks, swings, sweeps and setups in server time, plus a summary", () => {
  const raw = Array.from({ length: 10 }, (_, i) => [1000 + i * 300, 1, 2, 0.5, 1.5, 9]);
  const S = { trend: 1, zones: [{ from: 2, end: null, lo: 1, hi: 1.2, kind: "demand" }], gaps: [{ from: 3, lo: 1.3, hi: 1.4, dir: -1 }],
    breaks: [{ from: 1, i: 4, price: 1.9, dir: 1, kind: "BOS" }], swings: [{ i: 1, price: 1.9, type: "high", label: "HH" }], sweeps: [{ from: 1, i: 5, price: 1.9, dir: -1 }] };
  const setups = [{ x: { s: { name: "ABCD pattern" }, now: { i: 10, side: "long", ref: 1.5, stop: 1.2, target: 2.1 } }, flags: ["room"] }];
  const lines = chartRows({ sym: "XAUUSD", raw, S, offset: 7200, setups, rules: [{ key: "method:turtle_soup@XAUUSD" }, { key: "method:x@BTCUSD" }], now: Date.UTC(2026, 10, 23, 15, 4) }).trim().split("\r\n");
  assert.deepEqual(lines.slice(0, 6), [
    "Z,8800,10900,1,1.2,demand,Demand", "Z,9100,10900,1.3,1.4,fvg,FVG down", "B,8500,9400,1.9,1,BOS",
    "S,8500,1.9,high,HH", "W,8500,9700,1.9,-1", "T,10900,long,1.5,1.2,2.1,ABCD pattern long"], "a setup on the placeholder bar is drawn at the last real bar");
  assert.deepEqual(lines.slice(6), ["I,Trading Desk - XAUUSD 5m - updated 15:04 UTC", "I,Structure up - last BOS up at 1.9",
    "I,Setup now: ABCD pattern long - checklist: missing room", "I,The desk skips here: turtle_soup"]);
  assert.ok(lines.every(l => /^[\x20-\x7e]*$/.test(l)), "ASCII only, no commas inside a field");
});
