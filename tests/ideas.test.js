// node --test tests/   Experiment w's rules (scripts/experiment-ideas.js).
const test = require("node:test");
const assert = require("node:assert");
const I = require("../scripts/experiment-ideas");

const NY = (d, min) => Date.UTC(2026, 0, d, 5) / 1000 + min * 60; // January: New York = UTC - 5 h
const bar = (t, o, h, l, c, sp = 0.1) => [t, o, h, l, c, 1, sp];

test("Ideas: intraday momentum trades the last half hour the way of the first; overnight pays spread and swap", () => {
  const raw = [bar(NY(13, 955), 99, 100, 99, 100), bar(NY(13, 960), 100, 100, 100, 100), bar(NY(14, 570), 101, 101, 101, 101),
    bar(NY(14, 595), 101, 101, 101, 101), bar(NY(14, 930), 102, 102, 102, 102), bar(NY(14, 955), 102, 103, 102, 103)];
  const [m] = I.intradayMomentum(raw, 300);
  assert.ok(Math.abs(m.r - ((103 - 102) / 102 * 100 - 0.1 / 102 * 100)) < 1e-9, "long: 10:00 was above the prior close");
  const [o] = I.overnight(raw, 300, "US500.c");
  assert.ok(Math.abs(o.r - (1 - 0.1 - 0.2)) < 1e-9, "100 to 101 overnight, less 0.1% spread and one night of 0.2 swap");
});

test("Ideas: Wilder RSI(2) and a Supertrend flip", () => {
  assert.deepEqual(I.rsiSeries([1, 2, 3, 2]), [null, null, 100, 50]);
  const up = Array.from({ length: 40 }, (_, i) => 100 + i), down = Array.from({ length: 40 }, (_, i) => 139 - 2 * i);
  const raw = [...up, ...down].map((c, i, a) => bar(i * 3600, i ? a[i - 1] : c, Math.max(c, i ? a[i - 1] : c) + 0.3, Math.min(c, i ? a[i - 1] : c) - 0.3, c, 0));
  const t = I.supertrend(raw);
  assert.ok(t.length >= 1 && t[0].r > 0, "the long caught the rise and closed when the line flipped");
});
