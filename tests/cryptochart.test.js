// The chart's indicators and sub-minute candles (scripts/lib/cryptomath.js) against hand values and against
// independent brute-force versions written here from the textbook definitions.
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../scripts/lib/cryptomath");
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
const series = n => Array.from({ length: n }, (_, i) => 100 + 10 * Math.sin(i / 3) + 4 * Math.cos(i / 1.7) + i * 0.2);
const barsOf = c => c.map((x, i) => ({ t: i * 60000, o: i ? c[i - 1] : x, h: Math.max(x, i ? c[i - 1] : x) + 0.5 + (i % 3) * 0.2, l: Math.min(x, i ? c[i - 1] : x) - 0.4 - (i % 4) * 0.1, c: x, v: 10 + (i % 7) }));

test("MACD on a straight line is exactly (slow-fast)/2 with a flat signal", () => {
  const c = Array.from({ length: 60 }, (_, i) => i), m = M.macd(c);
  assert.equal(m.macd[24], null);
  for (let i = 25; i < 60; i++) near(m.macd[i], 7); // EMA(n) of a line lags it by (n-1)/2: 12.5 - 5.5
  near(m.signal[33], 7); near(m.hist[59], 0); assert.equal(m.signal[32], null);
});

test("MACD matches a brute-force EMA written from the definition", () => {
  const c = series(120), k = n => 2 / (n + 1);
  const ema = (xs, n) => { const out = []; let e = null, start = xs.findIndex(x => x != null); xs.forEach((x, i) => { if (i < start + n - 1) return out.push(null); if (i === start + n - 1) { e = xs.slice(start, i + 1).reduce((a, b) => a + b, 0) / n; return out.push(e); } e = k(n) * x + (1 - k(n)) * e; out.push(e); }); return out; };
  const f = ema(c, 12), s = ema(c, 26), m = c.map((_, i) => (s[i] == null ? null : f[i] - s[i])), g = ema(m, 9), got = M.macd(c);
  for (let i = 0; i < c.length; i++) { if (m[i] == null) assert.equal(got.macd[i], null); else near(got.macd[i], m[i]); if (g[i] == null) assert.equal(got.signal[i], null); else near(got.signal[i], g[i]); }
});

test("ATR: Wilder smoothing seeded with the mean true range, by hand", () => {
  const b = [{ h: 10, l: 8, c: 9 }, { h: 11, l: 9, c: 10 }, { h: 12, l: 9.5, c: 11 }, { h: 11.5, l: 10, c: 10.5 }, { h: 14, l: 10.5, c: 13 }];
  // true ranges: 2, max(2, 2, 0)=2, max(2.5, 2, 0.5)=2.5, max(1.5, 0.5, 1)=1.5, max(3.5, 3.5, 0)=3.5
  const a = M.atr(b, 3);
  assert.deepEqual(a.slice(0, 2), [null, null]);
  near(a[2], (2 + 2 + 2.5) / 3); near(a[3], (a[2] * 2 + 1.5) / 3); near(a[4], (a[3] * 2 + 3.5) / 3);
});

test("Stochastic RSI matches a brute-force version; a flat RSI range gives null, never a made-up 0 or 100", () => {
  const c = series(150), r = M.rsi(c, 14), got = M.stochRsi(c);
  const st = r.map((x, i) => { const w = r.slice(Math.max(0, i - 13), i + 1); if (i < 13 || w.includes(null)) return null; const lo = Math.min(...w), hi = Math.max(...w); return hi > lo ? (x - lo) / (hi - lo) * 100 : null; });
  const sma3 = xs => xs.map((_, i) => (i < 2 || xs.slice(i - 2, i + 1).includes(null) ? null : (xs[i] + xs[i - 1] + xs[i - 2]) / 3)), k = sma3(st), d = sma3(k);
  for (let i = 0; i < c.length; i++) { if (k[i] == null) assert.equal(got.k[i], null); else near(got.k[i], k[i]); if (d[i] == null) assert.equal(got.d[i], null); else near(got.d[i], d[i]); }
  const up = M.stochRsi(Array.from({ length: 60 }, (_, i) => i)); assert.ok(up.k.every(x => x == null)); // RSI stuck at 100
});

test("Ichimoku lines by hand, and later bars never change earlier values", () => {
  const b = [{ h: 5, l: 1 }, { h: 6, l: 2 }, { h: 4, l: 3 }, { h: 8, l: 2 }];
  const I = M.ichimoku(b, 2, 3, 4, 2);
  assert.deepEqual(I.tenkan, [null, 3.5, 4, 5]); assert.deepEqual(I.kijun, [null, null, 3.5, 5]);
  assert.deepEqual(I.spanA, [null, null, 3.75, 5]); assert.deepEqual(I.spanB, [null, null, null, 4.5]); assert.equal(I.shift, 2);
  const bars = barsOf(series(120)), a = M.ichimoku(bars), z = M.ichimoku([...bars.slice(0, 80), ...bars.slice(80).map(x => ({ ...x, h: x.h * 2, l: x.l / 2 }))]);
  for (const k of ["tenkan", "kijun", "spanA", "spanB"]) assert.deepEqual(a[k].slice(0, 80), z[k].slice(0, 80));
});

test("OBV, momentum, candle volume profile", () => {
  const b = [{ c: 10, v: 5 }, { c: 11, v: 3 }, { c: 11, v: 4 }, { c: 9, v: 2 }];
  assert.deepEqual(M.obv(b), [0, 3, 3, 1]);
  assert.deepEqual(M.momentum([1, 2, 4, 7], 2), [null, null, 3, 5]);
  const bars = barsOf(series(50)), p = M.candleProfile(bars, 20);
  near(p.v.reduce((s, x) => s + x, 0), bars.reduce((s, x) => s + x.v, 0), 1e-9);
});

test("sub-minute candles: exact OHLCV from 1-second rows, missing seconds stay missing, forming bucket flagged", () => {
  const T = 1_800_000_000_000; // a multiple of 5 s
  const rows = [[T + 1000, 10, 11, 9, 10.5, 1, 0.6], [T, 10, 10.2, 9.8, 10, 2, 1], [T + 4000, 10.5, 12, 10.4, 11.8, 3, 2], [T + 11000, 12, 12, 11, 11.5, 1, 0]];
  const a = M.aggSeconds(rows, 5, T + 12000);
  assert.equal(a.length, 2); // T+5s..T+10s had no trade: no candle is invented
  assert.deepEqual({ ...a[0] }, { t: T, o: 10, h: 12, l: 9, c: 11.8, v: 6, tb: 3.6, open: false });
  assert.equal(a[1].t, T + 10000); assert.equal(a[1].open, true);
});

test("trade-built seconds equal a brute-force aggregation of the same trades", () => {
  const T = 1_800_000_000_000, secs = new Map(), trades = [];
  for (let i = 0; i < 300; i++) trades.push({ t: T + Math.floor(i * 137.3), p: 100 + Math.sin(i) * 2, q: 0.1 + (i % 5) / 10, m: i % 3 === 0 });
  for (const tr of trades) M.addSecond(secs, tr);
  const bars = M.aggSeconds([...secs.values()], 15, T + 1e9);
  for (const b of bars) {
    const inB = trades.filter(x => x.t >= b.t && x.t < b.t + 15000);
    assert.equal(b.o, inB[0].p); assert.equal(b.c, inB.at(-1).p); near(b.h, Math.max(...inB.map(x => x.p))); near(b.l, Math.min(...inB.map(x => x.p)));
    near(b.v, inB.reduce((s, x) => s + x.q, 0)); near(b.tb, inB.filter(x => !x.m).reduce((s, x) => s + x.q, 0));
  }
});

test("depth curve accumulates notional outward from the mid and stops at the band", () => {
  const d = M.depthCurve([[100, 1], [99.5, 2], [90, 9]], [[100.5, 1], [101, 1], [120, 9]], 0.01);
  near(d.mid, 100.25); assert.deepEqual(d.bids, [[100, 100], [99.5, 299]]); assert.deepEqual(d.asks, [[100.5, 100.5], [101, 201.5]]);
});

test("cryptomath loads in a browser-like scope as CM", () => {
  const vm = require("node:vm"), src = require("node:fs").readFileSync(require.resolve("../scripts/lib/cryptomath"), "utf8"), ctx = { Math, Array, Object, Number, Map, Set, Date, JSON };
  vm.runInNewContext(src, ctx);
  assert.equal(typeof ctx.CM.macd, "function");
});

test("price alerts fire on a wick through the level, never on rows from before they were set, and refuse bad input", () => {
  const A = require("../scripts/lib/cryptoalerts");
  const al = [{ sym: "BTCUSDT", price: 100, dir: "above", at: 5000, hit: null }, { sym: "BTCUSDT", price: 90, dir: "below", at: 5000, hit: null }, { sym: "BTCUSDT", price: 98.5, dir: "below", at: 5000, hit: null }];
  assert.equal(A.check(al, { BTCUSDT: [[3000, 99, 101, 98, 99, 1, 0], [6000, 95, 99.5, 89.9, 92, 1, 0]] }, 7000), true);
  assert.deepEqual(al.map(a => a.hit), [null, 6000, 6000]); assert.equal(al[1].hitPrice, 89.9);
  assert.match(A.change({ action: "add", sym: "BTCUSDT", price: -1 }).error, /positive/);
  assert.match(A.change({ action: "add", sym: "DOGEUSDT", price: 1 }).error, /unknown symbol/);
  assert.match(A.change({ action: "zap" }).error, /action/);
});

test("liquidation estimate: an OI rise makes long and short levels at the leverage distance; price through a level removes it; an OI fall shrinks the rest", () => {
  const b = (t, h, l, c) => ({ t: t * 60000, h, l, c });
  const bars = [b(0, 100.5, 99.5, 100), b(1, 101, 99, 100), b(2, 101, 99, 100), b(3, 101, 99, 100), b(4, 100, 89, 95)];
  const oi = [[0, 1000], [60000, 1200], [120000, 1200], [180000, 600], [240000, 600]].map(([t, v]) => [t + 59000, v]); // stamped inside each bar
  const E = M.liqEstimate(bars, oi, { mix: [[10, 1]], mmr: 0, step: 1 });
  assert.deepEqual(E.cols[1].cells.sort((a, z) => a[0] - z[0]), [[90, 100], [110, 100]]); // typical price 100: long liq 90, short 110
  assert.deepEqual(E.cols[3].cells.sort((a, z) => a[0] - z[0]), [[90, 50], [110, 50]]); // OI halved
  assert.equal(E.cols[4].hit, 50); assert.deepEqual(E.now, { long: [], short: [[110, 50]] }); // low 89 went through 90
  assert.equal(E.cols[0].cells.length, 0); // the first OI print only sets the base
  const S = M.liqEstimate(bars, oi, { step: 1 }); const tot = S.cols[1].cells.reduce((s, x) => s + x[1], 0); near(tot, 200, 1e-6); // the default mix sums to 1
});

test("IV grid interpolates between listed strikes only; base rates add up", () => {
  const otm = [{ K: 90, iv: 60 }, { K: 100, iv: 50 }, { K: 110, iv: 55 }];
  const g = M.ivGrid(otm, 100, [-0.2, -0.05, 0, 0.1, 0.2]); assert.equal(g[0], null); assert.equal(g[4], null); near(g[1], 55); near(g[2], 50); near(g[3], 55, 1e-9); // 110 is listed: kept despite 100 x 1.1 rounding above it
  const r = M.baseRates([100, 102, 101, 99, 99.5, 103], 1, 0.01);
  assert.deepEqual([r.up, r.flat, r.down, r.n], [2 / 5, 2 / 5, 1 / 5, 5]); // +2%, -0.98%, -1.98%, +0.5%, +3.5%
});

test("footprint rows regroup into coarser prices with the totals kept and the point of control recomputed", () => {
  const b = { t: 0, delta: 3, rows: [{ p: 100, buy: 1, sell: 0, unknown: 0 }, { p: 101, buy: 0, sell: 2, unknown: 1 }, { p: 102, buy: 4, sell: 1, unknown: 0 }, { p: 103, buy: 1, sell: 1, unknown: 0 }] };
  const c = M.coarsenBar(b, 2);
  assert.deepEqual(c.rows, [{ p: 100, buy: 1, sell: 2, unknown: 1 }, { p: 102, buy: 5, sell: 2, unknown: 0 }]);
  assert.equal(c.poc, 102); assert.equal(c.delta, 3); assert.equal(c.t, 0);
  assert.deepEqual(M.coarsenBar({ rows: [{ p: 0.3, buy: 1, sell: 0, unknown: 0 }, { p: 0.7, buy: 1, sell: 0, unknown: 0 }] }, 0.4).rows.map(r => r.p), [0.0, 0.4]); // float-safe buckets
});
