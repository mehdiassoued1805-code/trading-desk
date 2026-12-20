// Experiment ax's engine (scripts/lib/regimetrend.js) on hand-built daily bars, with short indicator periods.
const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../scripts/lib/regimetrend");

const date = i => new Date(Date.UTC(2020, 0, 1) + i * 86400000).toISOString().slice(0, 10);
const mk = closes => closes.map((c, i) => { const o = i ? closes[i - 1] : c; return [date(i), o, Math.max(o, c) + 0.5, Math.min(o, c) - 0.5, c, 1000]; });
const SMALL = { fast: 2, slow: 4, regime: 5, atrN: 3, warmup: 5, dayLossPct: 1, maxDdPct: 1 };
const rising = [...Array(10).fill(100), ...Array.from({ length: 11 }, (_, k) => 101 + k)]; // flat, then up from bar 10

test("indicators: EMA, SMA and Wilder ATR", () => {
  assert.deepEqual(R.ema([1, 2, 3], 2).map(x => +x.toFixed(4)), [1, 1.6667, 2.5556]);
  assert.deepEqual(R.sma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
  assert.deepEqual(R.atr(mk([100, 100, 100, 100]), 2), [null, 1, 1, 1]);
});

test("data checks: duplicates, bad bars and gaps", () => {
  const b = mk([100, 101, 102]);
  const { bars, issues } = R.validate([b[0], b[0], [b[1][0], 101, 99, 100, 101, 5], [date(1), -1, 1, 1, 1, 1], b[2], [date(20), 100, 101, 99, 100, 1]]);
  assert.deepEqual(issues.map(x => x.why), ["duplicate date", "high/low outside the bar", "missing or non-positive price", "gap of 18 days before it"]);
  assert.equal(bars.length, 3); assert.equal(bars[2].stale, true);
});

test("sizing: risk, per-symbol cap, total exposure, cash and rejection", () => {
  const c = R.DEFAULTS, base = { equity: 10000, cash: 10000, exposure: 0, px: 100, nSyms: 2 };
  assert.deepEqual([R.sizeEntry({ ...base, atrNow: 5 }, c).qty, R.sizeEntry({ ...base, atrNow: 5 }, c).why], [5, "risk 0.5%"]); // 50 / (2 x 5)
  assert.deepEqual(R.sizeEntry({ ...base, atrNow: 0.5 }, c).why, "20% per symbol"); // 50 shares by risk, 20 by notional
  assert.equal(R.sizeEntry({ ...base, atrNow: 0.5 }, c).qty, 20);
  assert.deepEqual([R.sizeEntry({ ...base, atrNow: 0.5, exposure: 5000 }, c).qty, R.sizeEntry({ ...base, atrNow: 0.5, exposure: 5000 }, c).why], [10, "total exposure"]);
  assert.equal(R.sizeEntry({ ...base, atrNow: 0.5, cash: 300 }, c).qty, 2);
  assert.match(R.sizeEntry({ ...base, atrNow: 0.5, cash: 50 }, c).why, /^rejected/);
  assert.equal(R.sizeEntry({ ...base, atrNow: 5 }, c).stop, 90);
});

test("costs: commission minimum, spread and slippage", () => {
  assert.equal(R.fee(10, R.DEFAULTS), 1); assert.equal(R.fee(1000, R.DEFAULTS), 5);
  assert.equal(+R.fillPx(100, "buy", R.DEFAULTS).toFixed(4), 100.03); assert.equal(+R.fillPx(100, "sell", R.DEFAULTS).toFixed(4), 99.97);
});

test("next-bar entry, trailing stop, and a gap below the stop fills at the open", () => {
  const bars = [...mk(rising), [date(21), 90, 90.5, 89.5, 90, 1000]], run = R.backtest({ X: bars }, SMALL), t = run.trades[0];
  assert.equal(t.entryDate, date(11)); // the signal closed on bar 10
  assert.equal(+t.entryPx.toFixed(4), +(101 * 1.0003).toFixed(4));
  assert.equal(t.exitDate, date(21)); assert.match(t.why, /gap/); assert.equal(+t.exitPx.toFixed(4), +(90 * 0.9997).toFixed(4));
});

test("daily loss: everything out at the next open; drawdown: the kill switch stays on", () => {
  const drop = [...rising, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101];
  const daily = R.backtest({ X: mk(drop) }, { ...SMALL, stopsOn: false, dayLossPct: 0.015 });
  assert.ok(daily.log.some(x => /daily loss/.test(x.why))); assert.equal(daily.trades[0].why, "daily loss"); assert.equal(daily.trades[0].exitDate, date(22));
  const dd = R.backtest({ X: mk([...drop, ...Array.from({ length: 20 }, (_, k) => 102 + k)]) }, { ...SMALL, stopsOn: false, maxDdPct: 0.01 });
  assert.equal(dd.halted, "drawdown"); assert.equal(dd.trades.length, 1); assert.equal(dd.trades[0].why, "kill switch"); assert.equal(dd.open.length, 0);
});

test("same input, same result; metrics on a known curve", () => {
  const s = { X: mk([...rising, 90]), Y: mk(rising.map(c => c * 2)) };
  assert.equal(JSON.stringify(R.backtest(s, SMALL)), JSON.stringify(R.backtest(s, SMALL)));
  const m = R.metrics({ curve: [{ d: date(0), eq: 12000 }, { d: date(1), eq: 9000 }, { d: date(2), eq: 10000 }], trades: [{ pnl: 30, ret: 0.1 }, { pnl: -10, ret: -0.05 }] });
  assert.equal(m.maxDd, -0.25); assert.equal(m.profitFactor, 3); assert.equal(m.winRate, 0.5); assert.equal(m.totalReturn, 0);
  assert.deepEqual(R.monthly([{ d: "2020-01-31", eq: 11000 }, { d: "2020-02-28", eq: 9900 }]), { "2020-01": 0.10000000000000009, "2020-02": -0.09999999999999998 });
});

// The Dec 9 spec's JSON signal contract, and the short side.
const falling = [...Array(10).fill(100), ...Array.from({ length: 11 }, (_, k) => 99 - k)];
const D = (bars, position, config = {}) => R.decide({ symbol: "X", timestamp: "2020-01-22T21:00:00Z", bars, position, config: { ...SMALL, ...config } });

test("signal JSON: history, bad data, entries and the shorts switch", () => {
  const keys = ["symbol", "timestamp", "signal", "position_side", "data_valid", "atr", "initial_stop_distance", "next_stop_price", "reason_codes"];
  const few = R.decide({ symbol: "X", timestamp: "t", bars: mk(rising), position: { side: "FLAT" } });
  assert.deepEqual(Object.keys(few), keys); assert.deepEqual([few.signal, few.reason_codes], ["HOLD", ["INSUFFICIENT_HISTORY"]]);
  const broken = mk(rising); broken[5] = [broken[5][0], NaN, 1, 1, 1];
  assert.deepEqual([D(broken, { side: "FLAT" }).signal, D(broken, { side: "FLAT" }).data_valid], ["HOLD", false]);
  assert.deepEqual(D(broken, { side: "LONG", entry: 100, stop: 95 }).reason_codes, ["DATA_INVALID"]);
  assert.equal(D(broken, { side: "LONG", entry: 100, stop: 95 }).signal, "EXIT_LONG");
  const e = D(mk(rising), { side: "FLAT" });
  assert.equal(e.signal, "ENTER_LONG"); assert.equal(e.initial_stop_distance, 2 * e.atr); assert.equal(e.next_stop_price, null);
  assert.deepEqual([D(mk(falling), { side: "FLAT" }).signal, D(mk(falling), { side: "FLAT" }).reason_codes], ["HOLD", ["SHORTS_DISABLED"]]);
  assert.equal(D(mk(falling), { side: "FLAT" }, { short: true }).signal, "ENTER_SHORT");
});

test("signal JSON: stops trail one way only, gaps are named", () => {
  const bars = mk(rising), c = bars.at(-1)[4], low = D(bars, { side: "LONG", entry: 101, stop: 90 });
  assert.equal(low.signal, "HOLD"); assert.equal(low.next_stop_price, c - 2 * low.atr);
  const tight = bars.at(-1)[3] - 0.1; // just under the bar's low, above close - 2 ATR
  assert.equal(D(bars, { side: "LONG", entry: 101, stop: tight }).next_stop_price, tight); // never lowered
  const gap = [...bars.slice(0, -1), [bars.at(-1)[0], 95, 112, 94.5, 111, 1]];
  assert.deepEqual(D(gap, { side: "LONG", entry: 101, stop: 100 }).reason_codes, ["LONG_STOP_GAP"]);
  const fb = mk(falling), s = D(fb, { side: "SHORT", entry: 99, stop: 120 }, { short: true });
  assert.equal(s.signal, "HOLD"); assert.equal(s.next_stop_price, fb.at(-1)[4] + 2 * s.atr);
  assert.deepEqual(D(fb, { side: "SHORT", entry: 99, stop: fb.at(-1)[2] }, { short: true }).reason_codes, ["SHORT_STOP"]);
});

test("backtest: a short gains in a fall and pays borrow; long-only ignores the fall", () => {
  const run = R.backtest({ X: mk(falling) }, { ...SMALL, short: true }), t = run.open[0];
  assert.equal(run.trades.length, 0); assert.equal(t.side, "short"); assert.equal(t.entryDate, date(11));
  assert.ok(run.curve.at(-1).eq > 10000); assert.ok(run.fees > 1); // commission plus borrow
  assert.equal(R.backtest({ X: mk(falling) }, SMALL).open.length, 0);
});

test("bear-market gate: a short needs a close 20% under the year's high", () => {
  const mild = [...Array(10).fill(100), ...Array.from({ length: 11 }, (_, k) => 99 - k)]; // ends 11% down
  const deep = [...Array(10).fill(100), ...Array.from({ length: 11 }, (_, k) => 97 - 3 * k)]; // ends 33% down
  const cfg = { short: true, bearPct: 0.2, bearN: 252 };
  assert.deepEqual(D(mk(mild), { side: "FLAT" }, cfg).reason_codes, ["NOT_BEAR_MARKET"]);
  assert.equal(D(mk(deep), { side: "FLAT" }, cfg).signal, "ENTER_SHORT");
  assert.equal(R.backtest({ X: mk(mild) }, { ...SMALL, ...cfg }).open.length, 0);
  assert.equal(R.backtest({ X: mk(deep) }, { ...SMALL, ...cfg }).open[0].side, "short");
});

test("buy and hold: a symbol with no bars yet keeps its share in cash", () => {
  const run = R.buyHold({ X: mk([100, 110]), Y: mk([50, 60]).map(b => ["2030" + b[0].slice(4), ...b.slice(1)]) }, {}, { to: "2025-01-01" });
  assert.equal(run.curve.length, 2); assert.ok(run.curve.at(-1).eq > 10000 && run.curve.at(-1).eq < 10500); // half in X (+10%), half cash
});
