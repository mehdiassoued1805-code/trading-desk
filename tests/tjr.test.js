// node --test tests/   TJR's model (src/tjr.js): sweep, break of structure, fair value gap, confirmation.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
for (const f of ["core", "tjr"]) require(path.join(__dirname, "..", "src", f + ".js"));
const TD = globalThis.TD;

// 5-minute bars [t, o, h, l, c, v, spread]. Jan 13-14 2026 are winter days: New York = UTC - 5 h.
const NY = (d, h, m = 0) => Date.UTC(2026, 0, d, h + 5, m) / 1000;
const bar = (t, o, h, l, c) => [t, o, h, l, c, 1, 0.05];
// Jan 13: a quiet day between 100.9 and 101.3, with its high (102) at 15:00 and low (100) at 16:00, outside the
// London/New York window. Jan 14:
// quiet until `at` (New York hour), then a fall that takes the Asia low, a sweep of the PDL (100), a strong
// break back up, a gap, a pull back into it with a candle closing back out, and a run up.
function day(at) {
  const out = [];
  for (let m = 0; m < 1440; m += 5) out.push(bar(NY(13, 0, m), 101.1, m === 900 ? 102 : 101.3, m === 960 ? 100 : 100.9, 101.1));
  for (let m = 0; m < at * 60; m += 5) out.push(bar(NY(14, 0, m), 101.1, 101.3, 100.9, 101.1));
  const seq = [[101.1, 101.15, 100.65, 100.7], [100.7, 100.75, 100.35, 100.4], [100.4, 100.45, 100.15, 100.2],
    [100.2, 100.5, 99.8, 100.3],      // sweep of the PDL: low 99.8, close back above 100
    [100.3, 101.0, 100.25, 100.9], [100.9, 101.9, 100.85, 101.8], // break: closes above 101.3, the top of the leg
    [101.8, 102.1, 101.7, 102.05],    // the gap 101.0-101.7 between the 2nd and this candle
    [102.05, 102.1, 101.75, 101.8], [101.8, 102.0, 101.6, 101.95]]; // into the gap, closes back above it: confirmation
  let p = 101.95;
  for (let k = 0; k < 12; k++) { seq.push([p, p + 0.55, p - 0.05, p + 0.5]); p += 0.5; }
  seq.forEach((x, k) => out.push(bar(NY(14, at, 5 * k), ...x)));
  return out;
}

test("TJR: sweep of the PDL in the London/New York window, BOS, gap, confirmation, then 2R", () => {
  const r = TD.tjr(day(4), [], 3600);
  assert.deepEqual(r.events.filter(e => e.kind !== "exit").map(e => [e.kind, e.label]), [["sweep", "swept PDL"], ["bos", "BOS"], ["fvg", "FVG"], ["entry", "long after PDL"]]);
  assert.equal(r.trades.length, 1);
  const t = r.trades[0];
  assert.deepEqual([t.side, t.entry, t.stop, t.why], [1, 101.95, 99.8, "target"]);
  assert.ok(Math.abs(t.target - (101.95 + 2 * 2.15)) < 1e-9, "no untouched liquidity 1R away: 2R");
  assert.ok(Math.abs(t.r - (2 - 0.05 / 2.15)) < 1e-9, "the spread is paid once");
  assert.deepEqual([t.gap.lo, t.gap.hi], [101.0, 101.7]);
});

test("TJR: outside the window nothing is armed, unless the window is switched off", () => {
  assert.equal(TD.tjr(day(1), [], 3600).events.filter(e => e.kind === "sweep").length, 0, "01:00 New York is outside 03:00-11:00");
  assert.equal(TD.tjr(day(1), [], 3600, { killzone: false }).trades.length, 1);
});

test("TJR: on the newest candle a confirmation waits for the next open; New York time keeps daylight saving", () => {
  const bars = day(4), cut = bars.findIndex(b => b[0] === NY(14, 4, 40)) + 1; // up to the confirmation candle
  const r = TD.tjr(bars.slice(0, cut), [], 3600);
  assert.equal(r.trades.length, 0);
  assert.equal(r.events.at(-1).kind, "confirm");
  assert.equal(r.setup.stage, "fvg", "it enters once the next candle opens");
  assert.deepEqual(TD.nyTime(Date.UTC(2026, 6, 1, 12) / 1000).min, 8 * 60, "July: UTC - 4 h");
  assert.deepEqual(TD.nyTime(Date.UTC(2026, 0, 14, 12) / 1000).min, 7 * 60, "January: UTC - 5 h");
});

// The clip version (TD.TJR_CLIP): the turn may be a close past 79% of the leg into the sweep, the entry zone the
// gap, the 50% (equilibrium), the order block or the breaker; 4-hour swings from hourly bars.
function clipDay(overlap) {
  const out = day(4).filter(b => b[0] < NY(14, 4, overlap ? 0 : 15)); // Jan 13, the quiet night and (its own) fall into the sweep
  // The fall leaves a gap 100.45-100.65 (an inverse FVG once closed through) unless its candles overlap.
  if (overlap) [[101.1, 101.15, 100.6, 100.7], [100.7, 100.95, 100.35, 100.4], [100.4, 100.65, 100.15, 100.2]].forEach((x, k) => out.push(bar(NY(14, 4, 5 * k), ...x)));
  const seq = [[100.2, 100.5, 99.8, 100.3],   // sweep of the PDL; the leg's top (6 candles before) is 101.3
    [100.3, 101.15, 100.25, 101.1],            // closes past 99.8 + 79% of 1.5 = 100.985, not past 101.3: no BOS
    [101.1, 101.2, 100.9, 101.0],              // gap 100.5-100.9 (sweep candle's high to this low)
    [100.8, 101.0, 100.6, 100.98]];            // into the gap, closes back above it: confirmation
  let p = 100.98;
  for (let k = 0; k < 12; k++) { seq.push([p, p + 0.55, p - 0.05, p + 0.5]); p += 0.5; }
  seq.forEach((x, k) => out.push(bar(NY(14, 4, 15 + 5 * k), ...x)));
  return out;
}

test("TJR clip: closing through the leg's gap is an inverse FVG turn", () => {
  assert.equal(TD.tjr(clipDay(), [], 3600, { clip: true }).trades[0].shift, "IFVG");
});

test("TJR clip: a close past 79% of the leg is the turn, then the gap; the old rule waits for a full break", () => {
  const r = TD.tjr(clipDay(true), [], 3600, { clip: true }), old = TD.tjr(clipDay(true), [], 3600);
  const bos = r.events.find(e => e.kind === "bos");
  assert.equal(bos.label, "79% Fib");
  assert.deepEqual(r.events.filter(e => e.kind === "zone").map(e => e.label).sort(), ["Equilibrium", "Order block"]);
  assert.equal(r.trades.length, 1);
  const t = r.trades[0];
  assert.deepEqual([t.side, t.shift, t.zone, t.stop, t.why], [1, "79% Fib", "FVG", 99.8, "target"]);
  assert.ok(old.events.find(e => e.kind === "bos").t > bos.t, "without the clip the turn needs a close past 101.3, later");
});

test("TJR clip: window limits the sweep's New York time; 4-hour swings come from hourly bars", () => {
  assert.equal(TD.tjr(day(4), [], 3600, { window: [570, 690] }).events.filter(e => e.kind === "sweep").length, 0, "04:00 is before 09:30");
  const h1 = []; for (let h = 0; h < 48; h++) h1.push([Date.UTC(2026, 0, 12, h) / 1000, 101, h >= 24 && h < 28 ? 110 : 101.5, 100.5, 101]);
  const labels = TD.tjr(day(4), h1, 3600, { clip: true, swingDays: 10 }).levels.map(l => l.label);
  assert.ok(labels.includes("4H swing high") && labels.includes("1H swing high"), labels.join(", "));
  assert.ok(!TD.tjr(day(4), h1, 3600, { swingDays: 10 }).levels.some(l => l.label === "4H swing high"), "only with h4");
});
