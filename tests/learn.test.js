// node --test tests/   What the desk learns (src/learn.js): confirmations and learned rules.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
for (const f of ["core", "indicators", "structure", "strategies", "practice", "learn"]) require(path.join(__dirname, "..", "src", f + ".js"));
const TD = globalThis.TD;

const T = (t, r, flags = [], method = "m", sym = "BTC") => ({ t, r, flags, method, sym });

test("Learn: a missing confirmation that lost in both halves becomes a rule; one bad stretch does not", () => {
  const trades = [];
  for (let t = 0; t < 80; t++) trades.push(T(t, t % 2 ? -1 : 0.6, t % 2 ? ["trend"] : []));              // "trend" always loses
  for (let t = 0; t < 80; t++) trades.push(T(t + 0.5, t < 40 ? -1 : 1, t % 3 ? [] : ["room"]));           // "room" lost only in the first half, then won
  const rules = TD.learnRules(trades);
  assert.deepEqual(rules.map(r => r.key), ["flag:trend"]);
  assert.equal(rules[0].n, 40); assert.ok(rules[0].halves.every(h => h < 0));
  assert.match(TD.ruleText(rules[0]), /^Setups on the wrong side of EMA 20 or VWAP: 40 trades averaged -1R/);
  assert.equal(TD.ruleBlocks(rules, { flags: ["trend", "rr"], method: "m", sym: "BTC" }).length, 1);
  assert.equal(TD.ruleBlocks(rules, { flags: ["rr"], method: "m", sym: "BTC" }).length, 0);
});

test("Learn: a method on one market needs enough trades in each half, and nothing is learned from too few", () => {
  const loser = Array.from({ length: 40 }, (_, t) => T(t, -1, [], "turtle", "GOLD")), rest = Array.from({ length: 40 }, (_, t) => T(t, 0.5, [], "vwap", "GOLD"));
  assert.deepEqual(TD.learnRules([...loser, ...rest]).map(r => r.key), ["method:turtle@GOLD"]);
  assert.deepEqual(TD.learnRules([...loser.slice(0, 20), ...rest]), [], "20 trades are too few");
  assert.deepEqual(TD.learnRules([...loser.map(x => ({ ...x, t: x.t + 100 })), ...rest]).length, 0, "all its trades in one half: not enough evidence");
});

test("Learn: confirmations come from the bars up to the signal", () => {
  const bars = Array.from({ length: 120 }, (_, i) => { const c = 100 + i * 0.5, o = c - 0.5; return [i * 5, o, c + 0.2, o - 0.2, c, 1000]; });
  const ctx = TD.strategyContext({ bars, session: false, rollingVwap: 78 });
  const long = TD.confirmations(bars, ctx, { i: 100, side: "long", ref: bars[100][4], stop: bars[100][4] - 3, target: bars[100][4] + 6 });
  const short = TD.confirmations(bars, ctx, { i: 100, side: "short", ref: bars[100][4], stop: bars[100][4] + 3, target: bars[100][4] - 6 });
  assert.ok(!long.includes("trend") && short.includes("trend"), "a steady rise: a long is on the right side of EMA 20 and VWAP, a short is not");
  assert.ok(short.includes("location") === false && long.includes("location"), "buying at the top of the range is chasing");
});
