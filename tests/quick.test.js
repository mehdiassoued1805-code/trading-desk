// node --test tests/   The calmer gold robot (scripts/experiment-quick.js, rules in
// scripts/lib/gridbook.js): quick profit, stop, time limit, daily limit. Nothing here fetches or writes.
const test = require("node:test");
const assert = require("node:assert");
const G = require("../scripts/lib/gridbook.js");
const Q = require("../scripts/experiment-quick.js");
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);

test("Calmer grid: a round is cut at its stop, closed at its small profit, and can be closed at any price", () => {
  const S = G.fresh({ start: 100, spread: 0.24, wipe: 30, buys: 3, target: 0.01, stop: 0.02 });
  for (let i = 0; i < 3; i++) assert.equal(G.add(S, 4000), true);
  assert.equal(S.q, 3); near(G.floating(S, 4000), -0.72);
  assert.equal(G.move(S, 4000, 3990), "cut"); near(S.balance, 98); assert.equal(S.q, 0);
  for (let i = 0; i < 3; i++) G.add(S, 4000);
  assert.equal(G.move(S, 4000, 4010), "round"); near(S.balance, 98 * 1.01);
  G.add(S, 4000); near(G.close(S, 4000.5), 0.26); assert.equal(S.q, 0);
});

test("Calmer grid: the time limit closes a round, and the day stops near its 10% loss", () => {
  const v = Q.VARIANTS[0], flat = Array.from({ length: 40 }, (_, i) => [i * 60, 4000, 4000, 4000, 4000]), d = Q.day(flat, v.rules, 15, true);
  assert.ok(d.rounds.length >= 2); assert.equal(d.rounds[0].end, "time");
  assert.ok(d.rounds.every(r => r.r < 0), "a market that does not move costs the spread every round");
  const fall = Array.from({ length: 300 }, (_, i) => [i * 60, 4000 - i, 4000 - i, 3999 - i, 3999 - i]), f = Q.day(fall, v.rules, 15, true);
  assert.ok(f.result <= -0.1 && f.result > -0.13, `the day's result is ${f.result}`);
});
