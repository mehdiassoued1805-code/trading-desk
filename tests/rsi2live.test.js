// node --test tests/   The RSI(2) forward test's daily decision (scripts/lib/rsi2live.js).
const test = require("node:test");
const assert = require("node:assert");
const { decide } = require("../scripts/lib/rsi2live");

const DAY = 86400, T0 = 1.7e9;
const days = cs => cs.map((c, i) => [T0 + i * DAY, c, c + 1, c - 1, c]);
// 230 days climbing, then two sharp down days: above the 200-day average, RSI(2) near 0.
const up = Array.from({ length: 230 }, (_, i) => 100 + i * 0.5), dip = [...up, 210, 200];

test("RSI(2) live: buys a dip above the 200-day average, sells the first close above the 5-day average", () => {
  const now = T0 + dip.length * DAY + 3600; // an hour after the last candle closed
  const d = decide(days(dip), null, now);
  assert.equal(d.buy, true); assert.ok(d.rsi < 10); assert.equal(d.t, T0 + (dip.length - 1) * DAY);
  assert.deepEqual(decide(days(up), null, T0 + up.length * DAY + 3600).buy, undefined, "no dip, no buy");
  const back = [...dip, 222];
  assert.equal(decide(days(back), { ticket: 1 }, T0 + back.length * DAY + 3600).close, true, "222 is above the 5-day average");
  assert.equal(decide(days(dip), { ticket: 1 }, now).close, undefined, "still below it: hold");
  assert.equal(decide(days(back), null, T0 + (back.length - 1) * DAY + 3600).buy, true, "while today's candle forms, yesterday's close decides");
});
