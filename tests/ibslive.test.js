// node --test tests/   The IBS forward test (scripts/lib/ibslive.js): the window, the cash-session range, short days.
const test = require("node:test");
const assert = require("node:assert");
const L = require("../scripts/lib/ibslive");
const US = L.MARKETS["US500.c"], GOLD = L.MARKETS.XAUUSD;
const at = (h, m) => Date.UTC(2026, 11, 3, h + 5, m) / 1000; // Dec 3, 2026: New York is UTC-5
// 5-minute bars from 09:30 New York (and some from the night before, which must not count) to 15:50.
const day = (last, night = 0) => { const out = []; for (let t = at(9, 30) - night * 300; t < at(15, 55); t += 300) { const c = t < at(9, 30) ? 50 : 105; out.push([t, c, c + 5, c - 5, c, 1, 0.5]); } out.at(-1)[4] = last; return out; };

test("IBS: at 15:55 New York a close in the bottom 20% of the cash session's range is bought", () => {
  const d = L.decide(day(101, 24), US, at(15, 55) + 3);
  assert.equal(d.day, "2026-12-03"); assert.equal(d.lo, 100, "the night's prices are left out"); assert.ok(Math.abs(d.ibs - 0.1) < 1e-9); assert.equal(d.buy, true);
  assert.equal(L.decide(day(105), US, at(15, 55) + 3).buy, false, "mid-range: no trade");
});

test("IBS: nothing outside the window, on a half day, or with old prices", () => {
  assert.equal(L.decide(day(101), US, at(15, 50) + 3).skip, "not the window");
  assert.equal(L.decide(day(101), US, at(16, 0) + 3).skip, "not the window");
  assert.match(L.decide(day(101).filter(b => b[0] < at(13, 0)), US, at(15, 55) + 3).skip, /no prices/);
  assert.match(L.decide(day(101).slice(-30), US, at(15, 55) + 3).skip, /only 30 bars/);
  assert.equal(L.decide(day(101), GOLD, at(15, 55) + 3).skip, "not the window", "gold acts at 16:55");
});

test("IBS: New York time follows daylight saving", () => {
  assert.deepEqual(L.ny(Date.UTC(2026, 6, 1, 19, 55) / 1000), { day: "2026-07-01", min: 955 }, "summer: UTC-4");
  assert.deepEqual(L.ny(at(15, 55)), { day: "2026-12-03", min: 955 });
});
