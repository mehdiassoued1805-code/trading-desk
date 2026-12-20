// node --test tests/   Phone alerts (scripts/alerts.js): which setups are sent, and only once.
const test = require("node:test");
const assert = require("node:assert");
const { setups, history, text, orderFor, mt5Line } = require("../scripts/alerts.js");

// 40 rising 5-minute bars, [sec, o, h, l, c, v], the newest at t = 1e6.
const raw = Array.from({ length: 40 }, (_, i) => { const c = 100 + i, o = i ? c - 1 : c; return [1e6 - (39 - i) * 300, o, c + 0.2, o - 0.2, c, 1000]; });
const now = (k, side = 1) => ({ id: "now", name: "Test method", trader: "Tester", minBar: 1, detect: i => (i === k ? { side, stop: raw[i][4] - 5, target: raw[i][4] + 20, note: "fired" } : null) });

test("Alerts: a setup on the newest bars is sent once, with its levels and record", () => {
  const out = setups("NQ=F", raw, {}, 1e6 + 60, [now(38)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].key, `NQ=F|now|${raw[38][0]}`);
  assert.match(text(out[0]), /LONG NQ=F · Test method[\s\S]*stop 133[\s\S]*Why: fired/);
  assert.equal(setups("NQ=F", raw, { [out[0].key]: 1 }, 1e6 + 60, [now(38)]).length, 0, "already sent");
});

test("Alerts: nothing from a closed market, an old signal, or a method that lost money on the chart", () => {
  assert.equal(setups("NQ=F", raw, {}, 1e6 + 3600, [now(38)]).length, 0, "newest bar an hour old");
  assert.equal(setups("NQ=F", raw, {}, 1e6 + 60, [now(20)]).length, 0, "fired 18 bars ago");
  // Shorts every other bar in a steady rise: 10+ losses, then a setup now.
  const loser = { id: "loser", name: "L", trader: "T", minBar: 1, detect: i => ((i % 3 === 0 && i < 36) || i === 38 ? { side: -1, stop: raw[i][4] + 1.5, target: raw[i][4] - 3, note: "" } : null) };
  assert.equal(setups("NQ=F", raw, {}, 1e6 + 60, [loser]).length, 0);
  const ok = { ...loser, detect: i => (i === 38 ? loser.detect(i) : null) };
  assert.equal(setups("NQ=F", raw, {}, 1e6 + 60, [ok]).length, 1, "the same setup now, without the losing record, is sent");
});

test("Alerts: the MetaTrader demo order keeps the stop and target as distances, and the message says what happened", () => {
  const a = setups("xyz:GOLD", raw, {}, 1e6 + 60, [now(38)])[0]; // a long at 138, stop 133, target 158
  const o = orderFor(a, 1);
  assert.deepEqual([o.sym, o.side, o.riskPct, o.comment], ["xyz:GOLD", 1, 1, "desk now"]);
  assert.ok(Math.abs(o.stopPct - 5 / 138) < 1e-12 && Math.abs(o.targetPct - 20 / 138) < 1e-12);
  assert.match(text(a, mt5Line({ ok: true, lots: 0.05, symbol: "XAUUSD", price: 3629.6, sl: 3700, tp: 3100, ticket: 7 })), /LONG xyz:GOLD[\s\S]*MT5 demo: placed 0.05 lots XAUUSD at 3629.6/);
  assert.equal(mt5Line({ ok: false, reason: "refused: not a demo account." }), "MT5 demo: not placed. refused: not a demo account.");
});

test("Alerts: right after a candle closes, a setup on that candle counts at once, with its checklist", () => {
  assert.equal(setups("BTC", raw, {}, 1e6 + 60, [now(39)]).length, 0, "the newest candle is still forming");
  const out = setups("BTC", raw, {}, 1e6 + 303, [now(39)]);
  assert.equal(out.length, 1, "3 s after it closed");
  assert.equal(out[0].key, `BTC|now|${raw[39][0]}`);
  assert.ok(Array.isArray(out[0].flags));
  assert.match(text({ ...out[0], flags: ["trend"], feed: "TenTrade BTCUSD" }), /TenTrade BTCUSD prices[\s\S]*Checklist: ⚠ on the wrong side of EMA 20 or VWAP/);
  assert.match(text({ ...out[0], flags: [] }), /Checklist: ✅ every confirmation present/);
});

test("Alerts: history keeps every finished past setup with its result and checklist", () => {
  const h = history("BTC", raw, [now(5), now(38)]);
  assert.deepEqual(h.map(x => [x.key, x.method, x.side, x.r > 0]), [[`BTC|now|${raw[5][0]}`, "now", "long", true]], "the setup at bar 38 is still open");
  assert.ok(Array.isArray(h[0].flags) && h[0].t === raw[5][0]);
});
