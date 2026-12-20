// The arithmetic behind the Crypto page (live/crypto.html, scripts/lib/cryptofeed.js): pure functions, no network.
// Every number the page shows comes from here, so tests/crypto.test.js pins them with hand-checked fixtures.
// Conventions: prices and sizes as plain numbers (display only, nothing here is ever ordered), times in ms UTC,
// crypto trades every day so a year is 365 days, missing data stays null (never zero).
// Loads under Node (module.exports) and in the browser as window.CM (the chart computes indicators with the user's settings).
(function (root) {
const round = (v, d = 8) => Math.round(v * 10 ** d) / 10 ** d;
const lvl = (p, step) => round(Math.floor(p / step + 1e-9) * step);
const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const sd = a => { if (a.length < 2) return null; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

// ---- order book ------------------------------------------------------------------------------------
// levels: [[price, qty]]; notional (price x qty) resting within `bps` of the mid.
const depthWithin = (levels, mid, bps) => levels.reduce((s, [p, q]) => (Math.abs(p - mid) / mid * 1e4 <= bps ? s + p * q : s), 0);
const imbalance = (bid, ask) => (bid + ask > 0 ? (bid - ask) / (bid + ask) : null);
// The book summed into fixed price buckets: { price bucket: notional }. Bids and asks share one map (a crossed book is refused).
function bucketBook(bids, asks, step) {
  if (bids.length && asks.length && bids[0][0] >= asks[0][0]) return null; // crossed or locked: the snapshot is not used
  const out = {};
  for (const [p, q] of [...bids, ...asks]) { const k = lvl(p, step); out[k] = (out[k] || 0) + p * q; }
  return out;
}
// Buckets holding at least `x` times the median bucket in at least `minShare` of the snapshots: candidate walls, not proven intent.
function wallCandidates(snaps, x = 4, minShare = 0.6) {
  const seen = {};
  for (const s of snaps) {
    const vals = Object.values(s.book), med = median(vals) || 0;
    for (const [k, v] of Object.entries(s.book)) if (med && v >= x * med) { const w = (seen[k] ||= { price: +k, hits: 0, sum: 0 }); w.hits++; w.sum += v; }
  }
  return Object.values(seen).filter(w => w.hits >= minShare * snaps.length).map(w => ({ price: w.price, avgNotional: w.sum / w.hits, share: w.hits / snaps.length })).sort((a, b) => b.avgNotional - a.avgNotional);
}

// ---- trades: footprint, delta, profile ------------------------------------------------------------
// A trade is { t, p, q, m }: m true = the buyer was the maker, so the seller was the aggressor (Binance's flag).
// m undefined = side unknown: counted apart, never guessed. Minute cells: { minute: { level: [buy, sell, unknown] } }.
function addTrade(cells, tr, step) {
  const min = Math.floor(tr.t / 60000) * 60000, k = lvl(tr.p, step), c = ((cells[min] ||= {})[k] ||= [0, 0, 0]);
  c[tr.m === true ? 1 : tr.m === false ? 0 : 2] += tr.q;
}
// Minute cells merged into bars of `barMin` minutes, with delta, CVD (reset at the window start), POC and the 70% value area.
// Minutes listed in `gaps` (feed down) mark their bar incomplete instead of counting as quiet.
function footprintBars(cells, barMin, gaps = []) {
  const bars = new Map(), gap = new Set(gaps.map(g => Math.floor(g / (barMin * 60000)) * barMin * 60000));
  for (const [min, levels] of Object.entries(cells).sort((a, b) => a[0] - b[0])) {
    const t = Math.floor(+min / (barMin * 60000)) * barMin * 60000, b = bars.get(t) || { t, levels: {} };
    for (const [k, [bu, se, un]] of Object.entries(levels)) { const c = (b.levels[k] ||= [0, 0, 0]); c[0] += bu; c[1] += se; c[2] += un; }
    bars.set(t, b);
  }
  let cvd = 0;
  return [...bars.values()].sort((a, b) => a.t - b.t).map(b => {
    const rows = Object.entries(b.levels).map(([k, [bu, se, un]]) => ({ p: +k, buy: bu, sell: se, unknown: un })).sort((x, y) => x.p - y.p);
    const buy = rows.reduce((s, r) => s + r.buy, 0), sell = rows.reduce((s, r) => s + r.sell, 0), unknown = rows.reduce((s, r) => s + r.unknown, 0);
    cvd += buy - sell;
    const va = valueArea(rows.map(r => ({ p: r.p, v: r.buy + r.sell + r.unknown })));
    const minVol = median(rows.map(r => r.buy + r.sell + r.unknown)) || 0; // the strong side must reach the bar's median level
    return { t: b.t, rows, buy, sell, unknown, delta: buy - sell, cvd, poc: va.poc, vah: va.vah, val: va.val, incomplete: gap.has(b.t), imbalances: stacked(rows, 3, minVol) };
  });
}
// Value area: start at the point of control, add the bigger neighbour each step until `pct` of the volume is in.
function valueArea(rows, pct = 0.7) {
  if (!rows.length) return { poc: null, vah: null, val: null };
  const r = [...rows].sort((a, b) => a.p - b.p), total = r.reduce((s, x) => s + x.v, 0);
  let i = r.reduce((bi, x, j) => (x.v > r[bi].v ? j : bi), 0), lo = i, hi = i, got = r[i].v;
  const poc = r[i].p;
  while (got < pct * total && (lo > 0 || hi < r.length - 1)) {
    const up = hi < r.length - 1 ? r[hi + 1].v : -1, dn = lo > 0 ? r[lo - 1].v : -1;
    if (up >= dn) got += r[++hi].v; else got += r[--lo].v;
  }
  return { poc, vah: r[hi].p, val: r[lo].p };
}
// Diagonal imbalance: aggressive buys at a level against aggressive sells one level lower (and the mirror), ratio >= 3 and
// at least `minVol` on the strong side. A zero on the weak side counts only if the strong side clears minVol.
function stacked(rows, ratio = 3, minVol = 0) {
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i], b = rows[i - 1];
    if (a.buy >= minVol && a.buy > 0 && (b.sell === 0 ? a.buy > minVol : a.buy / b.sell >= ratio)) out.push({ p: a.p, side: "buy" });
    if (b.sell >= minVol && b.sell > 0 && (a.buy === 0 ? b.sell > minVol : b.sell / a.buy >= ratio)) out.push({ p: b.p, side: "sell" });
  }
  return out;
}

// A footprint bar regrouped into price rows of `size` (a multiple of its step): point of control and imbalances recomputed.
function coarsenBar(b, size) {
  const m = new Map();
  for (const r of b.rows) { const p = Math.round(Math.floor(r.p / size + 1e-9) * size * 1e8) / 1e8, c = m.get(p) || { p, buy: 0, sell: 0, unknown: 0 }; c.buy += r.buy; c.sell += r.sell; c.unknown += r.unknown; m.set(p, c); }
  const rows = [...m.values()].sort((x, y) => x.p - y.p), v = rows.map(r => ({ p: r.p, v: r.buy + r.sell + r.unknown }));
  return { ...b, rows, poc: valueArea(v).poc, imbalances: stacked(rows, 3, median(v.map(x => x.v)) || 0) };
}

// ---- chart indicators (no look-ahead: value i uses bars 0..i only) ------------------------------
function ema(xs, n) { const k = 2 / (n + 1), out = []; let e = null; xs.forEach((x, i) => { e = i < n - 1 ? null : i === n - 1 ? mean(xs.slice(0, n)) : x * k + e * (1 - k); out.push(e); }); return out; }
const sma = (xs, n) => xs.map((_, i) => (i < n - 1 ? null : mean(xs.slice(i - n + 1, i + 1))));
function rsi(xs, n = 14) { // Wilder's smoothing
  const out = Array(xs.length).fill(null); let g = 0, l = 0;
  for (let i = 1; i < xs.length; i++) {
    const d = xs[i] - xs[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up / n; l += dn / n; if (i < n) continue; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}
// VWAP of typical price, reset at 00:00 UTC each day. bars: { t (ms), h, l, c, v }.
// key(bar) names the period the VWAP resets on: the UTC day by default (the Futures page passes its 18:00 New York session).
function vwap(bars, key = b => Math.floor(b.t / 864e5)) { let day = null, pv = 0, vv = 0; return bars.map(b => { const d = key(b); if (d !== day) { day = d; pv = 0; vv = 0; } pv += (b.h + b.l + b.c) / 3 * b.v; vv += b.v; return vv ? pv / vv : null; }); }
function bollinger(xs, n = 20, k = 2) { return xs.map((_, i) => { if (i < n - 1) return null; const w = xs.slice(i - n + 1, i + 1), m = mean(w), s = Math.sqrt(w.reduce((a, x) => a + (x - m) ** 2, 0) / n); return [m - k * s, m, m + k * s]; }); }

// ---- derivatives -------------------------------------------------------------------------------------
// Funding per interval -> simple annual percent. Shown with its interval; it is a carry rate, not a promised yield.
const annualFunding = (rate, hours) => (rate == null || !hours ? null : rate * (24 / hours) * 365 * 100);
// Dated future basis against spot; annualised only when time to expiry is known and positive.
const basis = (fut, spot, days) => { const b = (fut - spot) / spot; return { pct: b * 100, annual: days > 0 ? b * 365 / days * 100 : null }; };
// Inverse contracts (e.g. Deribit BTC options priced in BTC) to USD: price in coin x underlying.
const inverseToUsd = (coinPrice, underlying) => coinPrice * underlying;

// ---- options: Black-76 on the forward, rates at zero (Deribit's convention) --------------------------
function erf(x) { // Abramowitz-Stegun 7.1.26, |error| < 1.5e-7
  const s = Math.sign(x), a = Math.abs(x), t = 1 / (1 + 0.3275911 * a);
  return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a));
}
const ncdf = x => 0.5 * (1 + erf(x / Math.SQRT2)), npdf = x => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
function b76(F, K, T, vol, call) {
  if (!(F > 0 && K > 0 && T > 0 && vol > 0)) return null;
  const sT = vol * Math.sqrt(T), d1 = (Math.log(F / K) + sT * sT / 2) / sT, d2 = d1 - sT;
  return { price: call ? F * ncdf(d1) - K * ncdf(d2) : K * ncdf(-d2) - F * ncdf(-d1), delta: call ? ncdf(d1) : ncdf(d1) - 1, gamma: npdf(d1) / (F * sT), vega: F * npdf(d1) * Math.sqrt(T) / 100 };
}
// Implied vol by bisection (monotone in vol). Null when the price breaks the no-arbitrage bounds.
function impliedVol(price, F, K, T, call) {
  const lo0 = Math.max(call ? F - K : K - F, 0), hi0 = call ? F : K;
  if (!(price > lo0 && price < hi0) || !(T > 0)) return null;
  let lo = 1e-4, hi = 10;
  for (let i = 0; i < 100; i++) { const m = (lo + hi) / 2; if (b76(F, K, T, m, call).price > price) hi = m; else lo = m; }
  return (lo + hi) / 2;
}
// Read the IV at a target delta from points { delta, iv } by straight lines between the two nearest; null outside the range.
function ivAtDelta(points, target) {
  const p = points.filter(x => x.iv != null).sort((a, b) => a.delta - b.delta);
  for (let i = 1; i < p.length; i++) if (p[i - 1].delta <= target && target <= p[i].delta) { const w = (target - p[i - 1].delta) / (p[i].delta - p[i - 1].delta || 1); return p[i - 1].iv + w * (p[i].iv - p[i - 1].iv); }
  return null;
}
// Realised volatility, annualised (percent), from closes sampled `perYear` times a year.
function realizedVol(closes, perYear = 365) { const r = []; for (let i = 1; i < closes.length; i++) if (closes[i] > 0 && closes[i - 1] > 0) r.push(Math.log(closes[i] / closes[i - 1])); const s = sd(r); return s == null ? null : s * Math.sqrt(perYear) * 100; }

// ---- cross-venue ---------------------------------------------------------------------------------------
// quotes: { venue, bid, ask, quote: "USD"|"USDT"|"USDC", at, fee (taker, fraction) }. fx: { USDT: usd per usdt, USDC: ... }.
// A quote older than maxAgeMs or without a conversion is left out and says why.
function venues(quotes, fx, now, maxAgeMs = 30000) {
  const rows = quotes.map(q => {
    const k = q.quote === "USD" ? 1 : fx[q.quote];
    if (!k) return { ...q, out: `no ${q.quote}/USD rate` };
    if (!(q.bid > 0 && q.ask > 0) || q.bid > q.ask) return { ...q, out: "bad quote" };
    if (now - q.at > maxAgeMs) return { ...q, out: `stale ${Math.round((now - q.at) / 1000)} s` };
    return { ...q, bidUsd: q.bid * k, askUsd: q.ask * k, midUsd: (q.bid + q.ask) / 2 * k, spreadBps: (q.ask - q.bid) / ((q.ask + q.bid) / 2) * 1e4 };
  });
  const ok = rows.filter(r => !r.out), ref = median(ok.map(r => r.midUsd));
  for (const r of ok) r.devBps = (r.midUsd - ref) / ref * 1e4;
  let best = null;
  for (const a of ok) for (const b of ok) if (a !== b) { const gross = (b.bidUsd - a.askUsd) / a.askUsd * 1e4, net = gross - (a.fee + b.fee) * 1e4; if (!best || net > best.netBps) best = { buy: a.venue, sell: b.venue, grossBps: gross, netBps: net }; }
  return { ref, rows, best };
}

// ---- regimes (daily closes; each day labelled from its own past only) ------------------------------
// Trend: close against a rising/falling 50-day average. Volatility: 30-day realised vol's percentile within the past year.
// A new label must hold `dwell` days in a row before it replaces the old one (fewer flips; costs a few days of lag).
function regimes(days, dwell = 3) {
  const c = days.map(d => d.c), s50 = sma(c, 50), out = [];
  let trend = "unknown", vol = "unknown", runT = [null, 0], runV = [null, 0];
  const vols = c.map((_, i) => (i < 30 ? null : realizedVol(c.slice(i - 30, i + 1))));
  for (let i = 0; i < c.length; i++) {
    let t = "unknown", v = "unknown";
    if (s50[i] != null && s50[i - 10] != null) t = c[i] > s50[i] && s50[i] > s50[i - 10] ? "trend up" : c[i] < s50[i] && s50[i] < s50[i - 10] ? "trend down" : "range";
    const past = vols.slice(Math.max(0, i - 365), i).filter(x => x != null);
    if (vols[i] != null && past.length >= 180) { const pr = past.filter(x => x < vols[i]).length / past.length; v = pr >= 0.8 ? "high vol" : pr <= 0.2 ? "low vol" : "normal vol"; }
    runT = runT[0] === t ? [t, runT[1] + 1] : [t, 1]; runV = runV[0] === v ? [v, runV[1] + 1] : [v, 1];
    if (runT[1] >= dwell || trend === "unknown") trend = t; if (runV[1] >= dwell || vol === "unknown") vol = v;
    out.push({ t: days[i].t, c: c[i], trend, vol, vol30: vols[i] });
  }
  return out;
}

// ---- similar past days (MEM) ---------------------------------------------------------------------------
// Features from closes only. Scaling uses days that ended (outcome known) before the query day, so neither the scaler
// nor the neighbours see anything after it. Outcome windows that reach the query day are excluded.
function dayFeatures(c, i) { if (i < 50) return null; const r = k => Math.log(c[i] / c[i - k]) * 100, v = realizedVol(c.slice(i - 30, i + 1)), m = mean(c.slice(i - 49, i + 1)); return [r(1), r(7), v, (c[i] / m - 1) * 100]; }
function similar(days, q = days.length - 1, k = 20, horizons = [1, 7]) {
  const c = days.map(d => d.c), H = Math.max(...horizons), fq = dayFeatures(c, q);
  if (!fq) return null;
  const pool = []; for (let i = 50; i + H < q; i++) pool.push({ i, f: dayFeatures(c, i) });
  if (pool.length < 100) return { features: fq, neighbours: [], note: "under 100 past days" };
  const mu = fq.map((_, j) => mean(pool.map(p => p.f[j]))), sg = fq.map((_, j) => sd(pool.map(p => p.f[j])) || 1);
  const z = f => f.map((x, j) => (x - mu[j]) / sg[j]), zq = z(fq);
  const out = h => p => (c[p.i + h] / c[p.i] - 1) * 100;
  const ranked = pool.map(p => ({ ...p, d: Math.sqrt(z(p.f).reduce((s, x, j) => s + (x - zq[j]) ** 2, 0)) })).sort((a, b) => a.d - b.d || a.i - b.i);
  const near = ranked.slice(0, k), summary = Object.fromEntries(horizons.map(h => { const a = near.map(out(h)), b = pool.map(out(h)); return [h, { mean: mean(a), up: a.filter(x => x > 0).length / a.length, baseMean: mean(b), baseUp: b.filter(x => x > 0).length / b.length, n: a.length, baseN: b.length }]; }));
  return { features: fq, names: ["1-day %", "7-day %", "30-day vol %", "vs 50-day avg %"], neighbours: near.map(p => ({ t: days[p.i].t, dist: p.d, f: p.f, ...Object.fromEntries(horizons.map(h => [`r${h}`, out(h)(p)])) })), summary };
}

// ---- baseline range (ORACLE) ---------------------------------------------------------------------------
// Random-walk band close x exp(+-z sigma sqrt(h)), sigma from the previous 30 daily returns; coverage = share of past days whose
// close h days later landed inside. A band that covers about its nominal share is calibrated; it says nothing about direction.
function rangeCoverage(closes, h = 1, z = 1, from = 31) {
  let n = 0, hit = 0;
  for (let i = from; i + h < closes.length; i++) {
    const s = realizedVol(closes.slice(i - 30, i + 1)) / 100 / Math.sqrt(365), w = z * s * Math.sqrt(h);
    const lo = closes[i] * Math.exp(-w), hi = closes[i] * Math.exp(w); n++; if (closes[i + h] >= lo && closes[i + h] <= hi) hit++;
  }
  return { n, coverage: n ? hit / n : null, nominal: 2 * ncdf(z) - 1 };
}

// ---- funding signal (ALPHA, the funding bot) ------------------------------------------------------------
// The q-quantile of the `window` values before i: the cut-off a trader could have known at i.
function pastQuantile(xs, i, window, q) { if (i < window) return null; const s = xs.slice(i - window, i).sort((a, b) => a - b); return s[Math.floor(q * (s.length - 1))]; }

// ---- more chart indicators (bars: { o, h, l, c, v }; value i uses bars 0..i only, null until enough history) -------
// EMA over a series that may start with nulls: seeded with the SMA of its first n real values.
function emaN(xs, n) { const out = Array(xs.length).fill(null), k = 2 / (n + 1); let e = null, seen = []; xs.forEach((x, i) => { if (x == null) return; if (e == null) { seen.push(x); if (seen.length === n) e = mean(seen); else return; } else e = x * k + e * (1 - k); out[i] = e; }); return out; }
// SMA that is null whenever its window holds a null.
const smaN = (xs, n) => xs.map((_, i) => { if (i < n - 1) return null; const w = xs.slice(i - n + 1, i + 1); return w.some(x => x == null) ? null : mean(w); });
function macd(c, fast = 12, slow = 26, sig = 9) { const f = emaN(c, fast), s = emaN(c, slow), m = c.map((_, i) => (f[i] != null && s[i] != null ? f[i] - s[i] : null)), g = emaN(m, sig); return { macd: m, signal: g, hist: m.map((x, i) => (x != null && g[i] != null ? x - g[i] : null)) }; }
// Average true range, Wilder's smoothing seeded with the mean of the first n true ranges (the first bar's TR is high - low).
function atr(bars, n = 14) { const tr = bars.map((b, i) => (i ? Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c)) : b.h - b.l)), out = Array(bars.length).fill(null); let a = null; tr.forEach((x, i) => { if (i < n - 1) return; a = i === n - 1 ? mean(tr.slice(0, n)) : (a * (n - 1) + x) / n; out[i] = a; }); return out; }
// Stochastic RSI: where RSI sits in its own n-bar range (0-100), smoothed to %K, then %D.
function stochRsi(c, rsiN = 14, stN = 14, kN = 3, dN = 3) { const r = rsi(c, rsiN), st = r.map((x, i) => { if (x == null || i < stN - 1) return null; const w = r.slice(i - stN + 1, i + 1); if (w.some(v => v == null)) return null; const lo = Math.min(...w), hi = Math.max(...w); return hi === lo ? null : (x - lo) / (hi - lo) * 100; }), k = smaN(st, kN); return { k, d: smaN(k, dN) }; }
// Ichimoku. spanA/spanB at i are computed from bars up to i and are DRAWN `shift` bars later; chikou is the close drawn `shift` bars earlier.
function ichimoku(bars, tN = 9, kN = 26, bN = 52, shift = 26) { const mid = n => bars.map((_, i) => { if (i < n - 1) return null; const w = bars.slice(i - n + 1, i + 1); return (Math.max(...w.map(b => b.h)) + Math.min(...w.map(b => b.l))) / 2; }); const t = mid(tN), k = mid(kN); return { tenkan: t, kijun: k, spanA: t.map((x, i) => (x != null && k[i] != null ? (x + k[i]) / 2 : null)), spanB: mid(bN), shift }; }
function obv(bars) { let o = 0; return bars.map((b, i) => (i === 0 ? 0 : (o += b.c > bars[i - 1].c ? b.v : b.c < bars[i - 1].c ? -b.v : 0))); }
const momentum = (c, n = 10) => c.map((x, i) => (i < n ? null : x - c[i - n]));
// Volume by price from candles: each bar's volume spread evenly over its high-low range (an approximation; FLOW has the trade-built one).
function candleProfile(bars, rows = 40) { if (!bars.length) return null; const lo = Math.min(...bars.map(b => b.l)), hi = Math.max(...bars.map(b => b.h)), step = (hi - lo) / rows || 1, v = Array(rows).fill(0); for (const b of bars) { const a = Math.min(rows - 1, Math.floor((b.l - lo) / step)), z = Math.min(rows - 1, Math.floor((b.h - lo) / step)); for (let j = a; j <= z; j++) v[j] += b.v / (z - a + 1); } return { lo, step, v }; }

// ---- sub-minute candles ------------------------------------------------------------------------------------
// rows [[t ms, o, h, l, c, v, takerBuyV]] of 1-second candles (exchange or trade-built), merged into `sec`-second buckets.
// Seconds absent from the input stay absent: a bucket only exists where trades did. `open` marks the bucket still forming.
function aggSeconds(rows, sec, now = Date.now()) {
  const ms = sec * 1000, out = [];
  for (const r of [...rows].sort((a, b) => a[0] - b[0])) {
    const t = Math.floor(r[0] / ms) * ms, b = out.at(-1);
    if (b && b.t === t) { b.h = Math.max(b.h, r[2]); b.l = Math.min(b.l, r[3]); b.c = r[4]; b.v += r[5]; b.tb += r[6] || 0; }
    else out.push({ t, o: r[1], h: r[2], l: r[3], c: r[4], v: r[5], tb: r[6] || 0 });
  }
  for (const b of out) b.open = b.t + ms > now;
  return out;
}
// One trade into per-second OHLC rows (Map second ms -> [t, o, h, l, c, v, takerBuyV]); trades must arrive in id order.
function addSecond(secs, tr) { const t = Math.floor(tr.t / 1000) * 1000, r = secs.get(t); if (!r) secs.set(t, [t, tr.p, tr.p, tr.p, tr.p, tr.q, tr.m ? 0 : tr.q]); else { r[2] = Math.max(r[2], tr.p); r[3] = Math.min(r[3], tr.p); r[4] = tr.p; r[5] += tr.q; if (!tr.m) r[6] += tr.q; } }
// Cumulative depth curve within `pct` of the mid: [[price, cumulative notional]] for each side, nearest first.
function depthCurve(bids, asks, pct = 0.01) { const mid = (bids[0][0] + asks[0][0]) / 2, cum = side => { let s = 0; return side.filter(([p]) => Math.abs(p - mid) / mid <= pct).map(([p, q]) => [p, (s += p * q)]); }; return { mid, bids: cum(bids), asks: cum(asks) }; }

// Estimated liquidation levels: a model, as CoinGlass and Hyblock run (no exchange publishes real ones). Each rise in open interest
// over a bar is taken as new positions at the bar's typical price, half long and half short, spread over an assumed leverage mix;
// a level is liquidated (removed, counted in `hit`) once price trades through it; a fall in OI shrinks every open level in proportion.
// bars [{t,h,l,c}], oi [[t, usd]] (value at or before each bar's close is used). Returns per-bar columns bucketed by `step`.
const LIQ_MIX = [[10, 0.35], [25, 0.3], [50, 0.2], [100, 0.15]];
function liqEstimate(bars, oi, { mix = LIQ_MIX, mmr = 0.004, step = 1, longShare = 0.5, cells = true } = {}) {
  let lv = []; const cols = [], ms = bars.length > 1 ? bars[1].t - bars[0].t : 0, key = p => Math.round(Math.floor(p / step) * step * 1e8) / 1e8;
  let j = -1, prev = null;
  for (const b of bars) {
    let hitL = 0, hitS = 0;
    for (const x of lv) if (x.v > 0 && (x.side === "long" ? b.l <= x.p : b.h >= x.p)) { if (x.side === "long") hitL += x.v; else hitS += x.v; x.v = 0; }
    if (hitL + hitS > 0) lv = lv.filter(x => x.v > 0);
    while (j + 1 < oi.length && oi[j + 1][0] <= b.t + ms) j++;
    const o = j >= 0 ? oi[j][1] : null;
    if (o != null && prev != null && prev > 0) {
      const d = o - prev, tp = (b.h + b.l + b.c) / 3;
      if (d > 0) for (const [L, w] of mix) { lv.push({ p: tp * (1 - 1 / L + mmr), v: d * longShare * w, side: "long" }); lv.push({ p: tp * (1 + 1 / L - mmr), v: d * (1 - longShare) * w, side: "short" }); }
      else if (d < 0) for (const x of lv) x.v *= o / prev;
    }
    if (o != null) prev = o;
    const cell = {}; if (cells) for (const x of lv) if (x.v > 0) cell[key(x.p)] = (cell[key(x.p)] || 0) + x.v;
    cols.push({ t: b.t, hit: hitL + hitS, hitL, hitS, oi: o, cells: Object.entries(cell).map(([p, v]) => [+p, v]) });
  }
  const side = s => { const c = {}; for (const x of lv) if (x.side === s && x.v > 0) c[key(x.p)] = (c[key(x.p)] || 0) + x.v; return Object.entries(c).map(([p, v]) => [+p, v]).sort((a, z) => a[0] - z[0]); };
  return { cols, now: { long: side("long"), short: side("short") } };
}
// IV on a moneyness grid (K/F - 1) for one expiry, linear between listed out-of-the-money strikes; null outside them (no extrapolation).
function ivGrid(otm, F, grid) { const xs = otm.filter(x => x.iv).sort((a, b) => a.K - b.K); return grid.map(m => { const K = F * (1 + m), e = K * 1e-9; for (let i = 1; i < xs.length; i++) if (xs[i - 1].K <= K + e && K <= xs[i].K + e) return xs[i - 1].iv + (K - xs[i - 1].K) / (xs[i].K - xs[i - 1].K || 1) * (xs[i].iv - xs[i - 1].iv); return null; }); }
// How often the close h days later was up more than `band`, within it, or down more than it (fractions), over closes[from..].
function baseRates(closes, h, band, from = 0) { let up = 0, flat = 0, down = 0; for (let i = Math.max(0, from); i + h < closes.length; i++) { const r = closes[i + h] / closes[i] - 1; if (r > band) up++; else if (r < -band) down++; else flat++; } const n = up + flat + down; return n ? { up: up / n, flat: flat / n, down: down / n, n } : null; }

const API = { round, lvl, mean, sd, median, depthWithin, imbalance, bucketBook, wallCandidates, addTrade, footprintBars, valueArea, stacked, coarsenBar, ema, sma, rsi, vwap, bollinger,
  annualFunding, basis, inverseToUsd, ncdf, b76, impliedVol, ivAtDelta, realizedVol, venues, regimes, dayFeatures, similar, rangeCoverage, pastQuantile,
  emaN, smaN, macd, atr, stochRsi, ichimoku, obv, momentum, candleProfile, aggSeconds, addSecond, depthCurve, liqEstimate, LIQ_MIX, ivGrid, baseRates };
if (typeof module === "object" && module.exports) module.exports = API; else root.CM = API;
})(typeof globalThis !== "undefined" ? globalThis : this);
