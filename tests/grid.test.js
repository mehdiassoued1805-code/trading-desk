// node --test tests/   The gold grid robot's rules (scripts/lib/gridbook.js) and its replay
// (scripts/experiment-grid.js). Nothing here fetches or writes.
const test = require("node:test");
const assert = require("node:assert");
const G = require("../scripts/lib/gridbook.js");
const X = require("../scripts/experiment-grid.js");
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);

test("Grid: sizes from the balance, pays the spread, and each level is where the round really ends", () => {
  const S = G.fresh({ spread: 0.2 }); // $20, wiped by $3: 6 ounces, one at a time
  for (let i = 0; i < 6; i++) assert.equal(G.add(S, 4000), true);
  assert.equal(G.add(S, 4000), false, "the round is full"); assert.equal(S.q, 6); near(S.avg, 4000.1);
  near(G.floating(S, 4000), -1.2); // 6 ounces x $0.20
  const L = G.levels(S);
  near(G.floating(S, L.win), 30, 1e-6); near(G.floating(S, L.wipe), -20, 1e-6);
  assert.equal(G.tick(S, 4001), null);
  assert.equal(G.move(S, 4001, 4100), "round", "ends at its level, not at the far end of the move"); near(S.balance, 50, 1e-6); assert.equal(S.q, 0);
  const W = G.fresh(); for (let i = 0; i < 6; i++) G.add(W, 4000);
  assert.equal(G.move(W, 4000, 3990), "wiped"); assert.equal(W.balance, 0, "never below zero");
  const N = G.fresh({ side: -1 }); for (let i = 0; i < 6; i++) G.add(N, 4000);
  near(N.avg, 3999.9); assert.equal(G.move(N, 4000, 3900), "round", "the mirrored robot wins when gold falls");
});

test("Grid: the video's first step, an ounce of gold on 4 cents, is wiped by any spread wider than 4 cents", () => {
  const S = G.fresh({ start: 0.04, spread: 0.05 }); G.add(S, 4035.85);
  assert.equal(G.tick(S, 4035.85), "wiped");
});

test("Grid: won at ten times the start, and the goal stops the attempt", () => {
  const S = G.fresh({ spread: 0, goal: 2 }); for (let i = 0; i < 6; i++) G.add(S, 4000);
  assert.equal(G.move(S, 4000, 4200), "won"); assert.equal(S.rounds, 1);
});

test("Grid: the replay takes the bar's bad end first when told to, and a walk without drift or spread gives back about what it was given", () => {
  const up = [[0, 4000, 4000, 4000, 4000], ...Array.from({ length: 12 }, (_, i) => [60 * (i + 1), 4000, 4040, 3960, 4000])];
  assert.equal(X.attempt(up, 0, { spread: 0 }, true).end, "wiped");
  assert.notEqual(X.attempt(up, 0, { spread: 0 }, false).rounds, 0, "good end first: at least one round closes in profit");
  let s = 7; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296), bars = []; let p = 4000;
  for (let t = 0; t < 60000; t++) { const q = [p]; for (let k = 0; k < 8; k++) q.push(p += rnd() < 0.5 ? 0.25 : -0.25); bars.push([t * 60, q[0], Math.max(...q), Math.min(...q), p]); }
  const worst = X.score(bars, { spread: 0 }, true).perDollar, kind = X.score(bars, { spread: 0 }, false).perDollar;
  assert.ok(worst < 1.15 && kind > 0.85 && worst <= kind, `a fair game gives 1 back for 1: between ${worst} and ${kind}`);
  assert.ok(X.score(bars, { spread: 0.5 }, true).perDollar < worst, "the spread only takes");
});
