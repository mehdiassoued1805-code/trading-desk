// node --test tests/   The trend follower's live hourly step (scripts/lib/trendlive.js).
const test = require("node:test");
const assert = require("node:assert");
const { step } = require("../scripts/lib/trendlive");

// 1-hour bars [t, o, h, l, c, v, spread] from closes, 300 flat then a climb; the newest starts at T.
const T = 1e9, H = 3600;
const make = cs => cs.map((c, i) => { const o = i ? cs[i - 1] : c; return [T - (cs.length - 1 - i) * H, o, Math.max(o, c) + 0.5, Math.min(o, c) - 0.5, c, 1, 0.1]; });
const flatThenUp = k => [...Array(300).fill(100).map((x, i) => x + (i % 2) * 0.2), ...Array.from({ length: k }, (_, i) => 101 + i)];

test("Trend live: a breakout on the candle that just closed opens a trade with a 3 ATR stop", () => {
  const bars = make(flatThenUp(30));
  const s = step(bars, null, T + H + 5); // 5 s after the newest candle closed
  assert.equal(s.open.side, 1);
  assert.ok(s.open.stopPct > 0 && s.open.stopPct < 0.2);
  assert.deepEqual(step(bars, null, T + 10), step(bars.slice(0, -1), null, T + 10), "while a candle forms, only the closed ones count");
  assert.deepEqual(step(bars, null, T + 5 * H), {}, "a market shut for hours sends nothing");
});

test("Trend live: the stop trails behind the best close and is never loosened", () => {
  const bars = make(flatThenUp(30)), now = T + H + 5, best = bars.at(-1)[4];
  const pos = { side: 1, price: 105, sl: 100, time: bars.at(-20)[0] };
  const s = step(bars, pos, now);
  assert.ok(s.trail > pos.sl && s.trail < best, "moved up, still under the best close");
  assert.deepEqual(step(bars, { ...pos, sl: best }, now), {}, "a tighter stop already set is kept");
});
