const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
globalThis.window = globalThis;
require(path.join(__dirname, "..", "app", "sessions.js"));
const S = globalThis.TDSessions;

test("Sessions: each exchange gets its own time zone and open", () => {
  assert.deepEqual(S.exchange("SHEL.L"), ["Europe/London", 480, "London"]);
  assert.deepEqual(S.exchange("0700.HK"), ["Asia/Hong_Kong", 570, "HK"]);
  assert.equal(S.exchange("NVDA")[0], "America/New_York");
});

test("Sessions: trade boxes land on the bars that contain entry and exit, once per trade", () => {
  const d = { bars: Array(10).fill([0, 1, 1, 1, 1, 0]), time: i => 1000 + i * 300 };
  const t = { account: "Crabel (main)", side: "long", entry: 10, stop: 9, target: 12, exit: 12, entrySec: 1000 + 2 * 300 + 30, exitSec: 1000 + 6 * 300, status: "CLOSED", r: 2 };
  const boxes = S.tradeBoxes(d, null, [t, { ...t, account: "Practice US" }, { ...t, entrySec: 99999 }], s => s);
  assert.equal(boxes.length, 1, "the duplicate merges and the trade after the chart is left out");
  assert.equal(boxes[0].i0, 2); assert.equal(boxes[0].i1, 6);
  assert.equal(boxes[0].label, "Crabel + Practice · long +2R"); assert.equal(boxes[0].win, true);
});

test("Sessions: every futures symbol has a real name and charts on New York time", () => {
  assert.ok(S.list.futures.symbols.length >= 10);
  for (const s of S.list.futures.symbols) { assert.ok(S.names[s], s); assert.equal(S.exchange(s)[0], "America/New_York"); }
  assert.equal(S.names["GC=F"], "Gold (XAU/USD)");
});

test("Sessions: Hyperliquid markets chart on UTC and each has a name", () => {
  for (const s of S.list.hyperliquid.symbols) { assert.deepEqual(S.exchange(s), ["UTC", 0, "UTC"]); assert.match(S.names[s], /perp$/); }
  const hl = require("../scripts/lib/hyperliquid");
  for (const s of hl.symbolsAll()) assert.ok(S.list.hyperliquid.symbols.includes(s), `${s} is traded but not chartable`);
});
