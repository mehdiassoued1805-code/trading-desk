// The Crypto page's arithmetic (scripts/lib/cryptomath.js) against hand-checked numbers.
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../scripts/lib/cryptomath");
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

test("depth within a band, imbalance, zero denominator", () => {
  const bids = [[99.9, 10], [99, 5]], asks = [[100.1, 4], [101, 50]];
  near(M.depthWithin(bids, 100, 20), 999); near(M.depthWithin(asks, 100, 20), 400.4);
  near(M.imbalance(999, 400.4), (999 - 400.4) / 1399.4);
  assert.equal(M.imbalance(0, 0), null);
});

test("book buckets sum to the source and a crossed book is refused", () => {
  const b = M.bucketBook([[99.9, 1], [99.6, 2]], [[100.2, 1], [100.4, 1]], 0.5);
  near(b["99.5"], 99.9 + 99.6 * 2); near(b["100"], 100.2 + 100.4);
  near(Object.values(b).reduce((s, x) => s + x, 0), 99.9 + 199.2 + 100.2 + 100.4);
  assert.equal(M.bucketBook([[100, 1]], [[99.9, 1]], 1), null);
});

test("footprint: buy/sell/unknown, delta, CVD, POC and out-of-order trades", () => {
  const cells = {}, T = Date.UTC(2026, 11, 5, 10, 0);
  // out of order on purpose: the second minute's trade first
  for (const tr of [{ t: T + 61000, p: 101, q: 3, m: true }, { t: T + 1000, p: 100, q: 2, m: false }, { t: T + 2000, p: 100.4, q: 1, m: true }, { t: T + 3000, p: 101.2, q: 4, m: false }, { t: T + 4000, p: 100, q: 0.5 }])
    M.addTrade(cells, tr, 1);
  const one = M.footprintBars(cells, 1);
  assert.equal(one.length, 2);
  assert.deepEqual([one[0].buy, one[0].sell, one[0].unknown, one[0].delta, one[0].cvd], [6, 1, 0.5, 5, 5]);
  assert.equal(one[0].poc, 101); // 4 at 101 vs 3.5 at 100
  assert.deepEqual([one[1].delta, one[1].cvd], [-3, 2]);
  const five = M.footprintBars(cells, 5);
  assert.equal(five.length, 1); assert.equal(five[0].delta, 2);
  const row100 = five[0].rows.find(r => r.p === 100); assert.deepEqual([row100.buy, row100.sell, row100.unknown], [2, 1, 0.5]);
  const gap = M.footprintBars(cells, 1, [T + 60000]); assert.equal(gap[1].incomplete, true); assert.equal(gap[0].incomplete, false);
});

test("value area grows from the POC toward the bigger neighbour", () => {
  const va = M.valueArea([{ p: 1, v: 1 }, { p: 2, v: 5 }, { p: 3, v: 10 }, { p: 4, v: 3 }, { p: 5, v: 1 }]);
  assert.deepEqual(va, { poc: 3, vah: 3, val: 2 }); // 10+5 = 15 of 20 >= 70%
  assert.deepEqual(M.valueArea([{ p: 1, v: 1 }, { p: 2, v: 3 }, { p: 3, v: 10 }, { p: 4, v: 5 }, { p: 5, v: 1 }]), { poc: 3, vah: 4, val: 3 }); // bigger neighbour is above this time
});

test("diagonal imbalances", () => {
  const im = M.stacked([{ p: 1, buy: 1, sell: 1 }, { p: 2, buy: 9, sell: 1 }, { p: 3, buy: 1, sell: 2 }]);
  assert.deepEqual(im, [{ p: 2, side: "buy" }]); // 9 bought at 2 vs 1 sold at 1
});

test("indicators: SMA, EMA, Wilder RSI, VWAP daily reset", () => {
  assert.deepEqual(M.sma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
  const e = M.ema([1, 2, 3, 4], 2); near(e[1], 1.5); near(e[2], 3 * 2 / 3 + 1.5 / 3); near(e[3], 4 * 2 / 3 + e[2] / 3);
  const r = M.rsi([1, 2, 3, 2, 3], 2); // gains/losses: +1 +1 -1 +1
  near(r[2], 100); near(r[3], 100 - 100 / (1 + (0.5) / (0.5))); near(r[4], 100 - 100 / (1 + 0.75 / 0.25));
  const d = Date.UTC(2026, 0, 1), v = M.vwap([{ t: d, h: 2, l: 0, c: 1, v: 1 }, { t: d + 36e5, h: 4, l: 2, c: 3, v: 1 }, { t: d + 864e5, h: 10, l: 10, c: 10, v: 5 }]);
  near(v[1], 2); near(v[2], 10);
});

test("funding annualised by its own interval; basis and inverse contracts", () => {
  near(M.annualFunding(0.0001, 8), 10.95); near(M.annualFunding(0.0000125, 1), 10.95);
  assert.equal(M.annualFunding(null, 8), null);
  const b = M.basis(101, 100, 36.5); near(b.pct, 1); near(b.annual, 10);
  assert.equal(M.basis(101, 100, 0).annual, null);
  near(M.inverseToUsd(0.05, 40000), 2000);
});

test("Black-76: put-call parity, delta by finite difference, IV round trip, bounds", () => {
  const F = 44000, K = 46000, T = 30 / 365, v = 0.55, c = M.b76(F, K, T, v, true), p = M.b76(F, K, T, v, false);
  near(c.price - p.price, F - K, 1e-6);
  const h = 1, fd = (M.b76(F + h, K, T, v, true).price - M.b76(F - h, K, T, v, true).price) / (2 * h);
  near(c.delta, fd, 1e-5); near(p.delta, c.delta - 1, 1e-12);
  near(M.impliedVol(c.price, F, K, T, true), v, 1e-6); near(M.impliedVol(p.price, F, K, T, false), v, 1e-6);
  assert.equal(M.impliedVol(F + 1, F, K, T, true), null); // above the forward: impossible
  assert.equal(M.impliedVol(0, F, K, T, true), null);
  near(M.ncdf(0), 0.5, 1e-7); near(M.ncdf(1.96), 0.9750021, 2e-7);
});

test("IV read at a delta, null outside the quoted range", () => {
  const pts = [{ delta: -0.4, iv: 50 }, { delta: -0.2, iv: 56 }, { delta: 0.2, iv: 48 }, { delta: 0.3, iv: 47 }];
  near(M.ivAtDelta(pts, 0.25), 47.5); near(M.ivAtDelta(pts, -0.25), 54.5);
  assert.equal(M.ivAtDelta(pts, 0.45), null);
});

test("cross-venue: USDT converted, stale and bad quotes left out, fees taken off", () => {
  const now = 1e6, q = [
    { venue: "A", bid: 100, ask: 100.1, quote: "USD", at: now, fee: 0.001 },
    { venue: "B", bid: 100.6, ask: 100.7, quote: "USDT", at: now, fee: 0.001 },
    { venue: "C", bid: 90, ask: 91, quote: "USD", at: now - 60000, fee: 0 },
    { venue: "D", bid: 101, ask: 100, quote: "USD", at: now, fee: 0 },
    { venue: "E", bid: 1, ask: 1, quote: "EUR", at: now, fee: 0 }];
  const r = M.venues(q, { USDT: 0.998 }, now);
  assert.deepEqual(r.rows.filter(x => x.out).map(x => x.venue), ["C", "D", "E"]);
  near(r.rows[1].bidUsd, 100.6 * 0.998);
  assert.equal(r.best.buy, "A"); near(r.best.grossBps, (100.6 * 0.998 - 100.1) / 100.1 * 1e4); near(r.best.netBps, r.best.grossBps - 20);
});

test("regimes are causal: changing later days never changes an earlier label", () => {
  const days = Array.from({ length: 600 }, (_, i) => ({ t: i * 864e5, c: 100 * Math.exp(0.002 * i + 0.03 * Math.sin(i / 7)) }));
  const a = M.regimes(days), b = M.regimes([...days.slice(0, 400), ...days.slice(400).map(d => ({ ...d, c: d.c * 0.5 }))]);
  assert.deepEqual(a.slice(0, 400), b.slice(0, 400));
  assert.equal(a[300].trend, "trend up");
  assert.equal(M.regimes(days.slice(0, 20)).at(-1).trend, "unknown");
});

test("similar days: deterministic, no neighbour reaches the query day, future days change nothing", () => {
  const days = Array.from({ length: 700 }, (_, i) => ({ t: i * 864e5, c: 100 * Math.exp(0.001 * i + 0.05 * Math.sin(i / 5) + 0.02 * Math.cos(i / 3)) }));
  const q = 600, s1 = M.similar(days, q), s2 = M.similar([...days.slice(0, q + 1), ...days.slice(q + 1).map(d => ({ ...d, c: d.c * 3 }))], q);
  assert.deepEqual(s1, s2);
  assert.ok(s1.neighbours.every(n => n.t / 864e5 + 7 < q));
  assert.equal(s1.neighbours.length, 20);
  assert.equal(M.similar(days.slice(0, 120)).note, "under 100 past days");
});

test("baseline band coverage and the past-only funding cut-off", () => {
  const c = Array.from({ length: 400 }, (_, i) => 100 * Math.exp(0.01 * Math.sin(i * 1.7) + 0.0001 * i));
  const r = M.rangeCoverage(c); assert.ok(r.n > 300 && r.coverage >= 0 && r.coverage <= 1); near(r.nominal, 0.6826895, 1e-6);
  const xs = [5, 1, 4, 2, 3, 100];
  assert.equal(M.pastQuantile(xs, 5, 5, 0), 1); assert.equal(M.pastQuantile(xs, 5, 5, 1), 5); // 100 (day 5 itself) is never seen
  assert.equal(M.pastQuantile(xs, 3, 5, 0.5), null);
});

test("wall candidates need persistence", () => {
  const snaps = [{ book: { 1: 1, 2: 1, 3: 10, 4: 1 } }, { book: { 1: 1, 2: 1, 3: 10, 4: 9 } }, { book: { 1: 1, 2: 1, 3: 10, 4: 1 } }];
  const w = M.wallCandidates(snaps);
  assert.deepEqual(w.map(x => x.price), [3]);
});

test("funding experiment: past-only cut-off, fees and funding paid, one trade at a time", () => {
  const { trades, WINDOW } = require("../scripts/experiment-funding");
  const H = 36e5, fund = [], open = new Map();
  for (let i = 0; i < WINDOW + 6; i++) fund.push({ t: i * 8 * H, r: 0.0001 });
  fund[WINDOW].r = -0.001; fund[WINDOW + 1].r = 0.0002; fund[WINDOW + 3].r = -0.002; // signal, a print inside the hold, a second signal
  for (let h = 0; h <= (WINDOW + 8) * 8; h++) open.set(h * H, 100 + (h >= WINDOW * 8 + 24 ? 1 : 0));
  const tr = trades(fund, open);
  assert.equal(tr.length, 2);
  near(tr[0].gross, 1); near(tr[0].cost, 0.1 + (0.0002 + 0.0001) * 100); // prints at +8 h and +16 h; the one at +24 h is not held
  assert.equal(tr[1].t * 1000, (WINDOW + 3) * 8 * H);
  const late = fund.map((f, i) => (i > WINDOW ? { ...f, r: -1 } : f)); // later prints cannot change the first decision's cut-off
  assert.equal(trades(late, open)[0].cut, tr[0].cut);
});
