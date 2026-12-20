const test = require("node:test");
const assert = require("node:assert");
const { trades } = require("../scripts/experiment-fib");

// One New York day (June 10, 2025, UTC-4) on 5-minute bars: quiet pre-market, a 100 -> 130 rally from 09:30,
// a pullback to the 0.5 level (115), then `after` decides the rest. Bars: [UTC sec, o, h, l, c, vol, spread].
function day(after) {
  const t0 = Date.UTC(2025, 5, 10, 12, 0) / 1000, raw = [];
  let t = t0, px = 100;
  const bar = (o, h, l, c) => { raw.push([t, o, h, l, c, 1, 0.3]); t += 300; };
  for (let i = 0; i < 18; i++) bar(px, px + 0.5, px - 0.5, px);           // 08:00-09:25: ATR about 1
  for (let i = 0; i < 10; i++) { bar(px, px + 3, px - (i ? 0 : 0), px + 3); px += 3; } // 09:30 rally to 130
  bar(130, 130, 127, 127); bar(127, 127, 122, 122);                         // armed: 8 points back, over 0.236 x 30
  bar(122, 122, 118, 118); bar(118, 118, 114, 115);                         // fills the 0.5 limit at 115
  for (const b of after) bar(...b);
  return raw;
}

test("a pullback to the 0.5 level fills and reaches the extreme for 1R less the spread", () => {
  const T = trades(day([[115, 122, 115, 121], [121, 131, 120, 130]]), { f: 0.5, stop: 1, sn: "1.0", target: "0" });
  assert.strictEqual(T.length, 1);
  assert.strictEqual(T[0].side, 1);
  assert.strictEqual(T[0].exit, "target");
  assert.ok(Math.abs(T[0].r - (1 - 0.3 / 15)) < 1e-9, `r ${T[0].r}`);
});

test("the stop at the move's start loses 1R plus the spread", () => {
  const T = trades(day([[115, 116, 105, 106], [106, 107, 99, 100]]), { f: 0.5, stop: 1, sn: "1.0", target: "0" });
  assert.strictEqual(T.length, 1);
  assert.strictEqual(T[0].exit, "stop");
  assert.ok(Math.abs(T[0].r - (-1 - 0.3 / 15)) < 1e-9, `r ${T[0].r}`);
});

test("a level price never reaches places no trade", () => {
  const T = trades(day([[115, 131, 115, 130]]), { f: 0.786, stop: 1.13, sn: "1.13", target: "2R" });
  assert.strictEqual(T.length, 0);
});
