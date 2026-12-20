// node --test tests/   The re-test of signal 2 (scripts/experiment-retest.js): no early look, nothing retuned.
const test = require("node:test");
const assert = require("node:assert");
const R = require("../scripts/experiment-retest.js");
const X = require("../scripts/experiment-scalper.js");

function weekdays(from, to) { const out = []; for (let t = Date.parse(from); t <= Date.parse(to); t += 86400e3) { const w = new Date(t).getUTCDay(), d = new Date(t).toISOString().slice(0, 10); if (w > 0 && w < 6 && !["2026-12-25", "2027-01-01"].includes(d)) out.push(d); } return out; }
const counts = (names, n) => names.map(() => n);

test("Retest: the version is one of experiment s's, not a new one", () => {
  assert.ok(X.variants().some(([sig, v]) => sig === R.SIG && v.n === R.VERSION.n && v.t === R.VERSION.t && v.s === R.VERSION.s && v.mins === R.VERSION.mins));
});

test("Retest: nothing is looked at before January 29, however many trades there are", () => {
  const d = weekdays("2026-11-24", "2027-01-28");
  assert.match(R.windowEnd(d, counts(d, 50)).wait, /not looked at before/);
});

test("Retest: it ends on the first day from January 29 with 300 trades", () => {
  const d = weekdays("2026-11-24", "2027-02-10"), few = d.map((x, i) => (i === 0 ? 290 : 0)), at = d.indexOf("2027-02-03"); few[at] = 10;
  assert.equal(d[R.windowEnd(d, few).end], "2027-02-03");
  assert.equal(d[R.windowEnd(d, counts(d, 50)).end], "2027-01-29");
});

test("Retest: it waits when a weekday is missing", () => {
  const d = weekdays("2026-11-24", "2027-02-10").filter(x => x !== "2026-12-08");
  assert.match(R.windowEnd(d, counts(d, 50)).wait, /2026-12-08/);
});
