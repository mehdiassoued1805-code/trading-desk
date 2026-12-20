const test = require("node:test");
const assert = require("node:assert");
const J = require("../scripts/lib/journal");

// A long from 100 with a 1-point risk (r = -1 at 99), on 5-minute bars [t, o, h, l, c].
const T0 = 1_800_000_000, bar = (i, h, l) => [T0 + i * 300, (h + l) / 2, h, l, (h + l) / 2];
const trade = (extra = {}) => ({ bot: "trend", t: T0, out: T0 + 1200, side: 1, priceIn: 100, priceOut: 99, r: -1, exit: "stop loss", closedBy: "robot", ...extra });

test("a stop that never went its way is a false start; price kept going, so the stop saved money", () => {
  const m5 = [bar(0, 100.1, 99.8), bar(1, 99.9, 99.4), bar(2, 99.5, 99), bar(3, 99.2, 98.5), bar(10, 98.9, 98)];
  const p = J.path(m5, trade()), e = J.explain(trade(), p);
  assert.deepStrictEqual([e.kind, e.reason, e.after], ["loss", "false start", "price kept going: the stop saved money"]);
});

test("in profit by 1R or more first, then stopped, and price came back: noise", () => {
  const m5 = [bar(0, 101.5, 99.9), bar(1, 101, 99.5), bar(2, 99.6, 99), bar(8, 100.4, 99.5)];
  const e = J.explain(trade(), J.path(m5, trade()));
  assert.deepStrictEqual([e.reason, e.after], ["in profit first, then reversed", "price came back: stopped by noise"]);
});

test("winners: target, trailing stop, and a robot's trade closed by hand", () => {
  assert.strictEqual(J.explain(trade({ r: 2, exit: "take profit" }), null).reason, "target reached");
  assert.strictEqual(J.explain(trade({ r: 1.4, exit: "stop loss" }), null).reason, "trailing stop locked a run");
  assert.strictEqual(J.explain(trade({ r: 0.8, exit: "hand (desktop)", closedBy: "hand" }), null).reason, "closed by hand");
});

test("the summary counts reasons per bot and wins with and against the hourly trend", () => {
  const rows = [{ bot: "trend", botName: "T", out: 1, kind: "win", reason: "target reached", withTrend: true }, { bot: "trend", botName: "T", out: 2, kind: "loss", reason: "false start", after: "price came back: stopped by noise", withTrend: false }];
  const s = J.summary(rows).trend;
  assert.deepStrictEqual([s.wins["target reached"], s.losses["false start"], s.withTrend, s.againstTrend], [1, 1, [1, 1], [1, 0]]);
  assert.match(J.line(s), /wins: 1 target reached; losses: 1 false start; after the stops: 1 price came back/);
});

test("an open trade without a take-profit says its trailing stop is the exit, and what it locks", () => {
  const e = J.explain({ out: null, side: 1, priceIn: 100, sl: 101, tp: 0 }, null);
  assert.strictEqual(e.kind, "open");
  assert.match(e.why, /no take-profit by design: the trailing stop at 101 .* locks \+1\.0%/);
});
