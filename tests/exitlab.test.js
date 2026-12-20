// node --test tests/   Gold Buttons' exit replay (scripts/lib/exitlab.js): the robot's ExitWhy rules second by
// second on bid/ask, rounds grouped by press, settings refused outside their ranges. Made-up prices, no files.
const test = require("node:test");
const assert = require("node:assert");
const X = require("../scripts/lib/exitlab.js");

// One price a second from t=1000, spread 0.1: bid = mid - 0.05, ask = mid + 0.05.
const T = mids => ({ n: mids.length, t: Float64Array.from(mids, (_, i) => 1000 + i), b: Float64Array.from(mids, m => m - 0.05), a: Float64Array.from(mids, m => m + 0.05) });
const BUY = { t: 1000, out: 1010, side: 1 };
const x = (o = {}) => ({ ...X.CURRENT, stall_sec: 0, minutes: 0, ...o });

test("each exit rule closes where the robot's ExitWhy would", () => {
  assert.equal(X.replay(T([100, 97]), BUY, x()).why, "loss limit"); // a jump: the loss limit is checked first
  assert.equal(X.replay(T([100, 99, 98]), BUY, x()).why, "wrong way"); // a slide: give-back fires long before the loss limit
  assert.equal(X.replay(T([100, 101, 102, 103.5]), BUY, x()).why, "win cap");
  const g = X.replay(T([100, 100.5, 101, 100.3]), BUY, x());
  assert.equal(g.why, "gave back"); assert.ok(Math.abs(g.gain - 0.2) < 1e-6, "out at the bid: 100.25 - 100.05");
  assert.equal(X.replay(T([100, 99.3]), BUY, x()).why, "wrong way"); // never ahead, 0.6 worse than its first second
  assert.equal(X.replay(T([100, 100.4, ...Array(30).fill(100.4)]), BUY, x({ stall_sec: 20 })).why, "stalled");
  assert.equal(X.replay(T(Array(400).fill(100)), BUY, x({ minutes: 5 })).sec, 300);
  assert.equal(X.replay(T([100, 101, 99]), { ...BUY, side: -1 }, x()).why, "wrong way", "a sell gains when price falls");
});

test("rounds: one press is one round; settings outside the form are refused", () => {
  const R = X.rounds([{ t: 5, out: 9, side: 1, money: -1 }, { t: 5, out: 8, side: 1, money: -2 }, { t: 5, out: 7, side: -1, money: 1 }, { t: 3, out: 4, side: 1, money: 0 }]);
  assert.deepEqual(R.map(r => [r.t, r.side, r.trades, r.money, r.out]), [[3, 1, 1, 0, 4], [5, 1, 2, -3, 9], [5, -1, 1, 1, 7]]);
  assert.ok(X.check(X.CURRENT).ok);
  for (const bad of [{ give_back: 0 }, { stop_move: 50 }, { minutes: -1 }, { cap_move: "x" }]) assert.equal(X.check({ ...X.CURRENT, ...bad }).ok, false);
  assert.equal(X.replay(T([100]), { ...BUY, t: 50 }, x()), null, "no price near the entry: no replay");
});

test("compare: the paired difference against today's settings on the same rounds", () => {
  const P = T([100, 100.5, 101, 101.5, 102, 102.5, 103, 103.5, 104]), R = [BUY], base = new Map([[BUY, X.replay(P, BUY, X.CURRENT)]]);
  const c = X.compare(P, R, x({ cap_move: 1 }), base);
  assert.equal(c.rounds, 1); assert.ok(c.better < 0, "a closer cap on a straight rise wins less");
});
