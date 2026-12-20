const test = require("node:test");
const assert = require("node:assert");
const st = require("../scripts/lib/lsestream");

// Monday 2026-12-14's CME session opens Sunday 18:00 New York = 23:00 UTC.
const sun2300 = Date.parse("2026-12-13T23:00:00Z") / 1000;

test("LSE stream: ticks become 1-minute bars, the stale first tick is only a price", () => {
  const since = sun2300 - 3600; // connected during the weekend break
  st.onTick("ES=F", 7000, sun2300 - 86400 * 2, 1, since); // Friday's last price, sent on subscribe
  st.onTick("ES=F", 7010, sun2300 + 5, 2, since);
  st.onTick("ES=F", 7015, sun2300 + 30, 1, since);
  st.onTick("ES=F", 7005, sun2300 + 50, 3, since);
  st.onTick("ES=F", 7008, sun2300 + 65, 1, since);
  assert.deepEqual(st._state["ES=F"].days.get("2026-12-14"), [[sun2300, 7010, 7015, 7005, 7005, 6], [sun2300 + 60, 7008, 7008, 7008, 7008, 1]]);
  assert.deepEqual(st.last("ES=F"), { price: 7008, t: sun2300 + 65 });
  assert.equal(st._state["ES=F"].days.size, 1);

  Object.assign(st.health, { connected: true, since });
  assert.deepEqual(st.barsAfter("ES=F", "2026-12-12", 300), [[sun2300, 7010, 7015, 7005, 7008, 7]]);
  assert.deepEqual(st.barsAfter("ES=F", "2026-12-12", "day"), [[sun2300, 7010, 7015, 7005, 7008, 7]]);
  // connected after the session opened: the stream missed its start, so no bars (the chart uses Yahoo instead)
  Object.assign(st.health, { since: sun2300 + 3600 });
  assert.equal(st.barsAfter("ES=F", "2026-12-12", 300), null);
  Object.assign(st.health, { connected: false, since: null });
  assert.equal(st.barsAfter("ES=F", "2026-12-12", 300), null);
});
