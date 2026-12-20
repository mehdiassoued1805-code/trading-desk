// The Futures page's clock, session levels, COT rows and calendars (scripts/lib/futuresmath.js) against hand-checked cases.
const test = require("node:test");
const assert = require("node:assert/strict");
const X = require("../scripts/lib/futuresmath");
const { etAt } = require("../scripts/lib/futuresviews");

test("Globex clock in New York time, both sides of daylight saving", () => {
  assert.equal(X.sessionKey(Date.UTC(2026, 11, 7, 23, 0)), "2026-12-08"); // Mon 18:00 EST opens Tuesday's session
  assert.equal(X.sessionKey(Date.UTC(2026, 11, 7, 21, 0)), "2026-12-07"); // Mon 16:00 EST
  assert.equal(X.sessMin(Date.UTC(2026, 6, 7, 13, 30)), 930); // 09:30 EDT
  assert.deepEqual(X.globex(Date.UTC(2026, 11, 7, 14, 45)), { open: true, part: "New York", nyTime: "09:45" });
  assert.equal(X.globex(Date.UTC(2026, 11, 7, 22, 30)).part, "daily halt"); // 17:30 EST
  assert.equal(X.globex(Date.UTC(2026, 11, 12, 12, 0)).open, false); // Saturday
  assert.equal(X.globex(Date.UTC(2026, 11, 13, 23, 5)).part, "Asia"); // Sunday 18:05 EST
  assert.equal(etAt("2026-12-11", 930), Date.UTC(2026, 11, 11, 20, 30)); // 15:30 EST
  assert.equal(etAt("2026-07-10", 930), Date.UTC(2026, 6, 10, 19, 30)); // 15:30 EDT
});

test("session levels: overnight, opening range, initial balance, VWAP", () => {
  // Tuesday's session (opens Mon 18:00 EST = 23:00 UTC): one 5-minute bar every hour overnight, then 09:30-10:35.
  const bar = (h, m, o, hi, lo, c, v = 10) => ({ t: Date.UTC(2026, 11, 8, h, m) , o, h: hi, l: lo, c, v });
  const bars = [{ t: Date.UTC(2026, 11, 7, 23, 0), o: 100, h: 101, l: 99, c: 100, v: 10 }, bar(9, 0, 100, 103, 100, 102), bar(14, 30, 102, 104, 101, 103), bar(14, 45, 103, 106, 102, 105), bar(15, 0, 105, 105, 98, 99), bar(15, 30, 99, 100, 97, 98)];
  const [s] = X.sessions(bars);
  assert.equal(s.key, "2026-12-08");
  assert.deepEqual(s.asia, { h: 101, l: 99 }); assert.deepEqual(s.london, { h: 103, l: 100 }); assert.deepEqual(s.on, { h: 103, l: 99 });
  assert.deepEqual(s.or15, { h: 104, l: 101, done: true }); assert.deepEqual(s.or30, { h: 106, l: 101, done: true });
  assert.deepEqual(s.ib, { h: 106, l: 98, done: true }); // the 10:30 bar (low 97) is after the IB: done, but not inside it
  assert.equal(s.rth.open, 102); assert.equal(s.rth.done, false);
  const tp = bars.map(b => (b.h + b.l + b.c) / 3); assert.ok(Math.abs(s.vwap - tp.reduce((a, x) => a + x, 0) / tp.length) < 1e-9);
  assert.equal(s.fromStart, true);
  const st = X.ibStats([{ ...s, rth: { ...s.rth, h: 107, l: 98, done: true } }]);
  assert.equal(st.n, 1); assert.equal(st.up, 1);
});

test("COT rows: fields with and without _all, oldest first, index", () => {
  const rec = (d, ml, ms) => ({ report_date_as_yyyy_mm_dd: `${d}T00:00:00.000`, open_interest_all: "1000", prod_merc_positions_long: "1", prod_merc_positions_short: "2", swap_positions_long_all: "3", swap__positions_short_all: "4", m_money_positions_long_all: String(ml), m_money_positions_short_all: String(ms), other_rept_positions_long: "0", other_rept_positions_short: "0", nonrept_positions_long_all: "5", nonrept_positions_short_all: "6" });
  const r = X.cotRows([rec("2026-12-01", 50, 10), rec("2026-11-24", 20, 30)], "dis");
  assert.equal(r[0].date, "2026-11-24"); assert.deepEqual(r[1].g.m_money, [50, 10]); assert.deepEqual(r[1].g.swap, [3, 4]);
  assert.equal(X.cotIndex([0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 5]), 0.5);
  assert.equal(X.cotIndex([1, 2]), null);
});

test("contract months and expiry calendars", () => {
  const now = Date.UTC(2026, 11, 7);
  assert.deepEqual(X.contracts("ES", "HMUZ", "CME", now, 3).map(c => c.sym), ["ESZ26.CME", "ESH27.CME", "ESM27.CME"]);
  assert.deepEqual(X.contracts("GC", "GJMQVZ", "CMX", now, 2).map(c => c.sym), ["GCZ26.CMX", "GCG27.CMX"]);
  assert.equal(X.thirdFriday(2026, 11), Date.UTC(2026, 11, 18)); assert.equal(X.thirdFriday(2027, 2), Date.UTC(2027, 2, 19));
  const [e] = X.indexExpiries(now, 1); assert.equal(e.expiry, Date.UTC(2026, 11, 18)); assert.equal(e.roll, Date.UTC(2026, 11, 10));
  assert.equal(X.clLastTrade(2027, 0), Date.UTC(2026, 11, 22)); // Jan 2027 crude: Dec 25 is a Friday, 3 business days earlier = Tue Dec 22 (holidays ignored)
  assert.equal(X.clLastTrade(2027, 1), Date.UTC(2027, 0, 20)); // Feb 2027: Jan 25 is a Monday -> Wed Jan 20
});
