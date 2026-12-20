// Experiment aw's rule (scripts/experiment-framework.js) on a hand-built breakout and pullback.
const test = require("node:test");
const assert = require("node:assert/strict");
const { framework } = require("../scripts/experiment-framework");
const { profile } = require("../scripts/experiment-vwap");

// Dec 2026 is EST: 09:30 New York = 14:30 UTC. One 5-minute candle per row: [UTC sec, o, h, l, c, volume, spread].
const at = (d, k) => Date.UTC(2026, 11, d, 14, 30) / 1000 + k * 300;
const flat = d => Array.from({ length: 78 }, (_, k) => [at(d, k), 100, 100.5, 99.5, 100, 10, 0]);

test("balance edge entry: breakout, pullback to the edge, target 2R", () => {
  const vah = profile([...flat(7), ...flat(8)]).vah, day = flat(9).slice(0, 6);
  day.push([at(9, 6), 100, vah + 1.2, 100, vah + 1, 10, 0]);             // the breakout close
  day.push([at(9, 7), vah + 1, vah + 1, vah - 0.1, vah + 0.3, 10, 0]);   // back to the edge, closes above it: the signal
  day.push([at(9, 8), vah + 0.3, vah + 20, vah + 0.2, vah + 19, 10, 0]); // in at this open, runs past 2R
  for (let k = 9; k < 78; k++) day.push([at(9, k), vah + 19, vah + 19.5, vah + 18.5, vah + 19, 10, 0]);
  const raw = [...flat(7), ...flat(8), ...day];
  const [t, more] = framework(raw, { arm: "A", exit: "2R" });
  assert.equal(more, undefined); assert.equal(t.side, 1); assert.equal(t.t, at(9, 8)); assert.ok(Math.abs(t.r - 2) < 1e-9);
  const [h] = framework(raw, { arm: "A", exit: "close" }); // held to 15:55: far more than 2R here
  assert.ok(h.r > 2);
  assert.equal(framework(flat(7).concat(flat(8), flat(9)), { arm: "A" }).length, 0); // no breakout, no trade
});
