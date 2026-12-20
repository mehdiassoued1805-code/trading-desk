// Causal indicators: the value at bar i uses bars 0..i only.
// Bars are [mins, open, high, low, close, volume] (TD.BAR).
(function (root) {
  const TD = root.TD;
  const { H, L, C, V } = TD.BAR;

  const ema = (xs, n) => {
    const k = 2 / (n + 1), out = [];
    xs.forEach((x, i) => out.push(i ? x * k + out[i - 1] * (1 - k) : x));
    return out;
  };
  const sma = (xs, n) => xs.map((_, i) => (i + 1 >= n ? xs.slice(i + 1 - n, i + 1).reduce((a, b) => a + b, 0) / n : null));
  const stdev = (xs, n) => xs.map((_, i) => {
    if (i + 1 < n) return null;
    const w = xs.slice(i + 1 - n, i + 1), m = w.reduce((a, b) => a + b, 0) / n;
    return Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / n);
  });

  // Wilder's RSI.
  const rsi = (closes, n = 14) => {
    const out = [null]; let ag = 0, al = 0;
    for (let i = 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1], g = Math.max(d, 0), l = Math.max(-d, 0);
      if (i <= n) { ag += g / n; al += l / n; out.push(i === n ? (al === 0 ? 100 : 100 - 100 / (1 + ag / al)) : null); continue; }
      ag = (ag * (n - 1) + g) / n; al = (al * (n - 1) + l) / n;
      out.push(al === 0 ? 100 : 100 - 100 / (1 + ag / al));
    }
    return out;
  };

  // Wilder's ATR and ADX with +DI / -DI.
  const adx = (bars, n = 14) => {
    const tr = [], pdm = [], ndm = [];
    bars.forEach((b, i) => {
      if (!i) { tr.push(b[H] - b[L]); pdm.push(0); ndm.push(0); return; }
      const p = bars[i - 1], up = b[H] - p[H], dn = p[L] - b[L];
      tr.push(Math.max(b[H] - b[L], Math.abs(b[H] - p[C]), Math.abs(b[L] - p[C])));
      pdm.push(up > dn && up > 0 ? up : 0); ndm.push(dn > up && dn > 0 ? dn : 0);
    });
    const wilder = xs => { const out = []; let s = 0; xs.forEach((x, i) => { s = i < n ? s + x : s - s / n + x; out.push(i >= n - 1 ? s : null); }); return out; };
    const atrS = wilder(tr), pS = wilder(pdm), nS = wilder(ndm);
    const pdi = [], ndi = [], dx = [];
    bars.forEach((_, i) => {
      if (atrS[i] == null || atrS[i] === 0) { pdi.push(null); ndi.push(null); dx.push(null); return; }
      const p = 100 * pS[i] / atrS[i], m = 100 * nS[i] / atrS[i];
      pdi.push(p); ndi.push(m); dx.push(p + m ? 100 * Math.abs(p - m) / (p + m) : 0);
    });
    const adxOut = []; let a = null, cnt = 0, sum = 0;
    dx.forEach(d => {
      if (d == null) { adxOut.push(null); return; }
      if (a == null) { sum += d; cnt++; if (cnt === n) a = sum / n; adxOut.push(a); return; }
      a = (a * (n - 1) + d) / n; adxOut.push(a);
    });
    return { adx: adxOut, pdi, ndi, atr: atrS.map(s => (s == null ? null : s / n)) };
  };

  // Rolling z-score (the neural-trader skill's anomaly score), window n.
  const zscore = (xs, n = 20) => xs.map((x, i) => {
    if (i < n) return null;
    const w = xs.slice(i - n, i), m = w.reduce((a, b) => a + b, 0) / n;
    const s = Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / n);
    return s ? (x - m) / s : 0;
  });

  // Everything the analysis page and the strategies read, in one pass.
  TD.indicators = (bars, opts = {}) => {
    const closes = bars.map(b => b[C]);
    const e9 = ema(closes, 9), e20 = ema(closes, 20);
    const m12 = ema(closes, 12), m26 = ema(closes, 26);
    const macd = m12.map((x, i) => x - m26[i]), signal = ema(macd, 9);
    const mid = sma(closes, 20), sd = stdev(closes, 20);
    const dmi = adx(bars, 14);
    const rets = closes.map((c, i) => (i ? Math.log(c / closes[i - 1]) : 0));
    return {
      ema9: e9, ema20: e20, rsi: rsi(closes, 14),
      macd, macdSignal: signal, macdHist: macd.map((x, i) => x - signal[i]),
      bbMid: mid, bbUp: mid.map((m, i) => (m == null ? null : m + 2 * sd[i])), bbLo: mid.map((m, i) => (m == null ? null : m - 2 * sd[i])),
      adx: dmi.adx, pdi: dmi.pdi, ndi: dmi.ndi, atr: dmi.atr,
      vwap: opts.rollingVwap ? TD.rollingVwap(bars, opts.rollingVwap) : TD.vwapSeries(bars),
      volZ: zscore(bars.map(b => b[V]), 20), retZ: zscore(rets, 20),
    };
  };

  // VWAP over the last n bars, for markets with no session open (crypto, 24h perps).
  TD.rollingVwap = (bars, n) => bars.map((_, i) => {
    const w = bars.slice(Math.max(0, i + 1 - n), i + 1);
    const vol = w.reduce((s, b) => s + b[V], 0);
    return vol ? w.reduce((s, b) => s + (b[H] + b[L] + b[C]) / 3 * b[V], 0) / vol : bars[i][C];
  });

  // Volume profile of a list of bars: each bar's volume spread evenly over its range, 100 bins; the value area holds 70%.
  // With no volume (some index feeds send 0) every bar counts 1, which is a time-at-price profile.
  function valueArea(list) {
    if (!list.length) return null;
    const lo = Math.min(...list.map(b => b[L])), hi = Math.max(...list.map(b => b[H])), n = 100, w = (hi - lo) / n || 1, vol = new Array(n).fill(0);
    for (const b of list) { const a = Math.min(n - 1, Math.floor((b[L] - lo) / w)), z = Math.min(n - 1, Math.floor((b[H] - lo) / w)), v = Math.max(1, b[V] || 1) / (z - a + 1); for (let k = a; k <= z; k++) vol[k] += v; }
    let poc = 0; for (let k = 1; k < n; k++) if (vol[k] > vol[poc]) poc = k;
    const total = vol.reduce((s, x) => s + x, 0); let a = poc, z = poc, inside = vol[poc];
    while (inside < 0.7 * total && (a > 0 || z < n - 1)) { const dn = a > 0 ? vol[a - 1] : -1, up = z < n - 1 ? vol[z + 1] : -1; if (up >= dn) inside += vol[++z]; else inside += vol[--a]; }
    return { poc: lo + (poc + 0.5) * w, val: lo + a * w, vah: lo + (z + 1) * w };
  }

  Object.assign(TD, { ema, sma, rsi, zscore, valueArea });
  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
