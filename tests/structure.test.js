const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
for (const f of ["core", "structure"]) require(path.join(__dirname, "..", "src", f + ".js"));
const TD = globalThis.TD;

// Bars from closes: open = previous close, high/low 0.2 beyond the body.
const fromCloses = cs => cs.map((c, i) => { const o = i ? cs[i - 1] : c; return [570 + 5 * i, o, Math.max(o, c) + 0.2, Math.min(o, c) - 0.2, c, 1000]; });

test("Structure: swings are labelled and confirmed only after k bars", () => {
  const bars = fromCloses([10, 11, 12, 13, 12, 11, 10, 11, 12, 13, 14, 15, 14, 13, 12, 13, 14]);
  const s = TD.structure(bars, { k: 2 });
  const highs = s.swings.filter(x => x.type === "high");
  assert.deepEqual(highs.map(x => [x.i, x.label]), [[3, "H"], [11, "HH"]]);
  assert.ok(s.swings.every(x => x.at === x.i + 2), "known k bars later");
  const lows = s.swings.filter(x => x.type === "low");
  assert.deepEqual(lows.map(x => [x.i, x.label]), [[6, "L"], [14, "HL"]]);
});

test("Structure: a new low in the last k bars shows as a forming LL, not a confirmed swing", () => {
  const s = TD.structure(fromCloses([10, 11, 12, 11, 10, 9, 10, 11, 12, 11, 10, 9, 8, 9]), { k: 2 });
  assert.deepEqual(s.swings.filter(x => x.type === "low").map(x => [x.i, x.label]), [[5, "L"]]);
  assert.deepEqual(s.forming.filter(x => x.type === "low").map(x => [x.i, x.label]), [[12, "LL"]]);
  assert.equal(TD.structure(fromCloses([10, 11, 12, 11, 10, 9, 10, 11, 12, 11, 10, 9, 8, 9, 10, 11]), { k: 2 }).forming.some(x => x.i === 12), false, "once confirmed it is no longer forming");
});

test("Structure: a close above the last swing high is a break, with a demand zone below", () => {
  const bars = fromCloses([10, 11, 12, 13, 12, 11, 10, 11, 12, 13, 14, 15, 14, 13, 12, 13, 14]);
  const s = TD.structure(bars, { k: 2 });
  const up = s.breaks.find(b => b.dir > 0);
  assert.equal(up.from, 3); assert.equal(up.i, 10, "first close above 13.2");
  assert.equal(up.kind, "BOS");
  assert.ok(s.zones.some(z => z.kind === "demand" && z.from < up.i));
  // The zone is where the move up began: the 9.8 low and the body of that down candle (open 11), not a candle mid-move.
  assert.deepEqual(s.zones.filter(z => z.kind === "demand").map(z => [z.from, z.lo, z.hi]), [[6, 9.8, 11]]);
});

test("Structure: a break against the trend is a CHoCH", () => {
  const bars = fromCloses([10, 11, 12, 13, 12, 11, 10, 11, 12, 13, 14, 15, 14, 13, 12, 11, 10, 9, 8]);
  const s = TD.structure(bars, { k: 2 });
  const down = s.breaks.find(b => b.dir < 0);
  assert.equal(down.kind, "CHoCH"); assert.equal(down.from, 6);
});

test("Structure: fair value gaps are found and closed when price trades back", () => {
  const bars = [[570, 10, 10.5, 9.8, 10.4, 1], [575, 10.4, 12, 10.4, 11.9, 1], [580, 11.9, 12.4, 11.2, 12.2, 1]];
  let s = TD.structure(bars, { k: 2 });
  assert.deepEqual(s.gaps.map(g => [g.dir, g.lo, g.hi]), [[1, 10.5, 11.2]]);
  s = TD.structure(bars.concat([[585, 12.2, 12.3, 10.4, 10.6, 1]]), { k: 2 });
  assert.equal(s.gaps.length, 0, "filled gap is dropped");
  assert.deepEqual(s.filled.map(g => [g.dir, g.lo, g.hi, g.from, g.end]), [[1, 10.5, 11.2, 1, 3]], "and kept as a past gap, from the bar that left it to the bar that filled it");
});

test("Heikin-Ashi: first bar opens at the body midpoint and closes at the OHLC mean", () => {
  const ha = TD.heikinAshi([[570, 10, 12, 9, 11, 5], [575, 11, 13, 10, 12, 5]]);
  assert.deepEqual(ha[0], [570, 10.5, 12, 9, 10.5, 5]);
  assert.equal(ha[1][1], 10.5); assert.equal(ha[1][4], 11.5);
});

test("Structure: the overnight gap between two sessions is not a fair value gap", () => {
  const bars = [[950, 10, 10.5, 9.8, 10.4, 1], [955, 10.4, 10.6, 10.3, 10.5, 1], [570, 12, 12.4, 11.8, 12.2, 1]];
  assert.equal(TD.structure(bars, { k: 2 }).gaps.length, 0);
});

test("Structure: a wick through the last swing high that closes back below is a liquidity sweep, not a break", () => {
  const bars = fromCloses([10, 11, 12, 13, 12, 11, 10, 11, 12, 12.5]);
  bars.push([620, 12.5, 13.6, 12.3, 12.6, 1000]); // high 13.6 takes out the 13.2 swing high, close 12.6 is back under it
  const s = TD.structure(bars, { k: 2 });
  assert.deepEqual(s.sweeps.map(x => [x.i, x.from, x.dir]), [[10, 3, -1]]);
  assert.equal(s.breaks.filter(b => b.dir > 0).length, 0, "no close above the swing, so no BOS");
});
