// node --test tests/   Experiment i (scripts/experiment-setups.js): the three published entries
// read only what is known at the signal day's close. Nothing here fetches or writes.
const test = require("node:test");
const assert = require("node:assert");
const X = require("../scripts/experiment-setups.js");
const swing = require("../scripts/lib/swing.js");
const E = require("../scripts/experiments.js");

// 260 sessions on weekdays from 2025-01-01, a gentle uptrend; f(i, bar) may change a bar.
function stock(symbol, f = () => {}, slope = 0.05) {
  const bars = [], d = new Date("2025-01-01T00:00:00Z");
  for (let i = 0; bars.length < 260; i++, d.setUTCDate(d.getUTCDate() + 1)) {
    if ([0, 6].includes(d.getUTCDay())) continue;
    const c = 50 + bars.length * slope, b = { date: d.toISOString().slice(0, 10), o: c, h: c + 0.5, l: c - 0.5, c };
    f(bars.length, b); bars.push(b);
  }
  return { symbol, bars };
}

test("Experiment i: reversal5 marks only the pool's bottom tenth of 5-session returns, from that day's close", () => {
  const pool = Array.from({ length: 20 }, (_, n) => stock(`S${n}`, (i, b) => { if (n === 0 && i >= 230 && i <= 234) { b.c -= (i - 229) * 2; b.l = Math.min(b.l, b.c); } }, n === 0 ? 0.1 : 0.05 + n * 0.001)); // distinct trends, S0 the strongest until it falls
  const lag = X.laggards(pool), day = pool[0].bars[234].date;
  assert.ok(lag.has(`S0|${day}`), "the stock that fell is a laggard on the day it closed lowest");
  assert.equal([...lag].filter(k => k.endsWith(`|${day}`)).length, 2, "a tenth of 20 stocks");
  assert.ok(!lag.has(`S0|${pool[0].bars[229].date}`), "not before the fall happened");
});

test("Experiment i: turn_of_month enters on the open of the month's last session; ibs_low needs a close near the low in an uptrend", () => {
  const x = stock("T", (i, b) => { if (i === 240) { b.l = b.c - 1; b.h = b.c + 5; } }), k = swing.indicators(x.bars);
  const tom = X.tradesOf(x, "turn_of_month", new Set());
  assert.ok(tom.length >= 2);
  for (const t of tom) { const j = x.bars.findIndex(b => b.date === t.day); assert.notEqual(x.bars[j].date.slice(0, 7), x.bars[j + 1].date.slice(0, 7), `${t.day} is a month's last session`); }
  assert.equal(X.SIGNAL.ibs_low.signal(k, 240, x), true, "close in the bottom fifth of the range, above the 200-day average");
  assert.equal(X.SIGNAL.ibs_low.signal(k, 241, x), false, "a close mid-range is not");
  assert.ok(X.tradesOf(x, "ibs_low", new Set()).every(t => t.setup === "ibs_low" && t.unit === "R" && t.stop < t.entry));
});

test("Experiment i registers itself with its trials and its pass threshold", () => {
  const e = E.EXPERIMENTS.i;
  assert.deepEqual(e.trials(), ["reversal5", "turn_of_month", "ibs_low", "any_day"]);
  for (const k of ["name", "hypothesis", "rule", "metric", "threshold"]) assert.ok(e[k].length > 20, k);
});
