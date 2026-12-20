// Experiment av (scripts/experiment-liqsweep.js): a hand case, and no look-ahead (a shorter history gives the same early trades).
const test = require("node:test");
const assert = require("node:assert/strict");
const { trades } = require("../scripts/experiment-liqsweep");
const B = 9e5, bar = (i, o, h, l, c) => ({ t: i * B, o, h, l, c });

test("a bar that sweeps the long levels starts a long at the next open, closed `hold` bars later, after fees", () => {
  const bars = [0, 1, 2, 3].map(i => bar(i, 100, 100.5, 99.5, 100)).concat([bar(4, 100, 100, 89, 95), bar(5, 95, 96, 94, 95), bar(6, 96, 97, 95, 96)]);
  const oi = [1000, 1200, 1200, 1200, 1200, 1200, 1200].map((v, i) => [i * B + B - 1000, v]); // stamped at each bar's close
  const tr = trades(bars, oi, { window: 2, q: 0.5, hold: 1, est: { mix: [[10, 1]], mmr: 0 } });
  assert.equal(tr.length, 1); assert.equal(tr[0].side, "long"); assert.equal(tr[0].t, 5 * B / 1000);
  assert.ok(Math.abs(tr[0].share - 100 / 1200) < 1e-12); // half of the 200 new OI sat at 90
  assert.ok(Math.abs(tr[0].r - ((96 / 95 - 1) * 100 - 0.1)) < 1e-12);
});

test("no look-ahead: trades from a cut-off history match the full history's early trades", () => {
  let p = 100, o = 1e6; const bars = [], oi = [];
  for (let i = 0; i < 900; i++) { const x = Math.sin(i * 1.7) * 0.8 + Math.cos(i * 0.31) * 1.5, c = p * (1 + x / 100); bars.push(bar(i, p, Math.max(p, c) * 1.004, Math.min(p, c) * 0.996, c)); p = c; o *= 1 + Math.sin(i * 0.9) * 0.01; oi.push([i * B + B - 1000, o]); }
  const full = trades(bars, oi, { window: 100 }), cut = trades(bars.slice(0, 600), oi.slice(0, 600), { window: 100 });
  assert.ok(cut.length > 3, `too few trades to compare: ${cut.length}`);
  assert.deepEqual(cut, full.slice(0, cut.length));
});

test("the demo robot waits for the bar's open interest, gives up 10 minutes after the close, and then follows the backtest's rule", () => {
  const { decide } = require("../scripts/lib/liqsweeplive"), { shares, sideAt } = require("../scripts/experiment-liqsweep");
  let p = 100, o = 1e6; const bars = [], oi = [];
  for (let i = 0; i < 800; i++) { const x = Math.sin(i * 1.7) * 0.8 + Math.cos(i * 0.31) * 1.5, c = p * (1 + x / 100); bars.push(bar(i, p, Math.max(p, c) * 1.004, Math.min(p, c) * 0.996, c)); p = c; o *= 1 + Math.sin(i * 0.9) * 0.01; oi.push([(i + 1) * B, o]); } // Binance stamps the value at the bar's close
  const close = 800 * 900; // seconds: the last bar (index 799) closed here
  assert.deepEqual(decide(bars, oi.slice(0, -1), close + 120), { bar: close - 900, wait: true }); // its open interest is not out yet
  assert.ok(decide(bars, oi.slice(0, -1), close + 700).skip);
  const d = decide(bars, oi, close + 120); assert.equal(d.bar, close - 900); assert.equal(d.side, sideAt(shares(bars, oi), 799));
  assert.ok(decide(bars.slice(0, -1), oi.slice(0, -1), close + 120).wait); // Binance has not closed that candle for us yet
  let n = 0; for (let k = 700; k < 800; k++) n += Math.abs(decide(bars.slice(0, k), oi.slice(0, k), k * 900 + 60).side); assert.ok(n > 0, "the rule fires sometimes"); // same call path as live
});

test("Telegram: one start message, the same problem at most every 6 h, and a failed message never stops the robot", async () => {
  const { run } = require("../scripts/lib/liqsweeplive"), sent = [], now = 1796500000, done = Math.floor(now / 900) * 900 - 900;
  const S = { liqDone: { BTCUSDT: done, ETHUSDT: done } }, args = (bridge, send) => ({ bridge, env: {}, say: () => {}, send, S, nowSec: now });
  const down = async () => ({ ok: false, reason: "terminal closed" });
  await run(args(down, async t => { sent.push(t); }));
  await run(args(down, async t => { sent.push(t); }));
  assert.equal(sent.length, 2); assert.match(sent[0], /is running on the MT5 demo/); assert.match(sent[1], /MetaTrader did not answer: terminal closed/);
  await run({ ...args(async () => ({ ok: true, open: [] }), async () => { throw new Error("Telegram sendMessage: Bad Gateway"); }), S: { liqDone: { ...S.liqDone } } }); // must not throw (bars already done: no download)
});
