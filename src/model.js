// The trained signal filter: a logistic regression that estimates, from what is
// known at the signal's bar, the chance a signal hits its target before its stop.
// Trained on every Strategy Lab signal; trusted only after a walk-forward test.
(function (root) {
  const TD = root.TD;
  const { O, C, V } = TD.BAR;

  TD.FEATURES = [
    ...TD.STRATEGIES.map(s => `method: ${s.trader.split(" ")[0]} ${s.id.split("_").slice(-1)[0]}`),
    "side (long +1)", "relative volume (log)", "gap from prior close %", "move so far %", "ATR % of price",
    "RSI vs 50", "distance from VWAP (ATR)", "EMA9 - EMA20 (ATR)", "ADX", "time of day", "SPY on the same side",
    "SPY move so far %", "stop distance (ATR)", "reward : risk",
  ];

  // Features at the signal's bar, signed so "in the trade's favour" is positive.
  TD.signalFeatures = (c, i, s, method, spy) => {
    const b = c.bars[i], side = s.side, close = b[C], atr = c.atr(i) || Math.max(1e-6, close * 0.002);
    let cum = 0; for (let k = 0; k <= i; k++) cum += c.bars[k][V];
    const avg = c.profile?.cum?.[b[0]], relVol = avg ? cum / avg : 1;
    const prevC = c.prev?.close ?? c.bars[0][O];
    const k = spy.bars.findIndex(x => x[0] === b[0]), sc = k >= 0 ? spy.bars[k][C] : spy.prevClose, sv = k >= 0 ? spy.vwap[k] : sc;
    const risk = Math.max(1e-6, Math.abs(close - s.stop));
    return [
      ...TD.STRATEGIES.map(x => (x.id === method ? 1 : 0)),
      side, Math.log(Math.max(relVol, 0.05)), side * (c.bars[0][O] / prevC - 1) * 100, side * (close / prevC - 1) * 100, atr / close * 100,
      side * ((c.rsi(i) ?? 50) - 50) / 50, side * (close - c.vwap[i]) / atr, side * (c.ema9(i) - c.ema20(i)) / atr, (c.adx(i) ?? 20) / 100,
      (b[0] - 570) / 390, (sc > sv) === (side > 0) ? 1 : 0, side * (sc / spy.prevClose - 1) * 100, risk / atr, Math.abs(s.target - close) / risk,
    ];
  };

  TD.spyContext = (market, date) => {
    const days = market.SPY.days, prev = Object.keys(days).filter(d => d < date).sort().at(-1);
    const bars = days[date];
    return { bars, vwap: TD.vwapSeries(bars), prevClose: prev ? days[prev].at(-1)[C] : bars[0][O] };
  };

  // One labelled row per closed signal, every method, every ticker, per date (cached).
  TD.signalRows = (market, tickers, date, cache = {}) => {
    if (cache[date]) return cache[date];
    const spy = TD.spyContext(market, date), rows = [];
    for (const t of tickers) {
      if (!market[t]?.days?.[date]) continue;
      const c = TD.dayContextFor(market[t].days, date);
      for (const strat of TD.STRATEGIES) {
        const v = { strategy: strat.id, targetR: null, longOnly: false, window: "day", trend: false };
        for (const x of TD.variantTrades(TD.rawDetections(strat, c), c.bars, v, null)) {
          if (x.result.status !== "closed") continue;
          rows.push({ date, ticker: t, method: strat.id, x: TD.signalFeatures(c, x.i, x, strat.id, spy), y: x.result.r > 0 ? 1 : 0, r: x.result.r });
        }
      }
    }
    return (cache[date] = rows);
  };

  // L2-regularised logistic regression on standardised features.
  TD.fitLogistic = (X, y, { l2 = 0.01, iters = 500, lr = 0.2 } = {}) => {
    const n = X.length, d = X[0].length;
    const mean = Array(d).fill(0), sd = Array(d).fill(0);
    for (const x of X) x.forEach((v, j) => (mean[j] += v / n));
    for (const x of X) x.forEach((v, j) => (sd[j] += (v - mean[j]) ** 2 / n));
    for (let j = 0; j < d; j++) sd[j] = Math.sqrt(sd[j]) || 1;
    const Z = X.map(x => x.map((v, j) => (v - mean[j]) / sd[j]));
    const w = Array(d).fill(0); let b = 0;
    for (let it = 0; it < iters; it++) {
      const gw = Array(d).fill(0); let gb = 0;
      for (let k = 0; k < n; k++) {
        const p = 1 / (1 + Math.exp(-(b + Z[k].reduce((s, v, j) => s + v * w[j], 0)))), e = p - y[k];
        gb += e / n; Z[k].forEach((v, j) => (gw[j] += e * v / n));
      }
      b -= lr * gb; for (let j = 0; j < d; j++) w[j] -= lr * (gw[j] + l2 * w[j]);
    }
    return { w, b, mean, sd };
  };
  TD.predictLogistic = (m, x) => 1 / (1 + Math.exp(-(m.b + x.reduce((s, v, j) => s + (v - m.mean[j]) / m.sd[j] * m.w[j], 0))));

  const auc = (ps, ys) => {
    const pos = ps.filter((_, k) => ys[k]), neg = ps.filter((_, k) => !ys[k]);
    if (!pos.length || !neg.length) return null;
    let s = 0; for (const p of pos) for (const q of neg) s += p > q ? 1 : p === q ? 0.5 : 0;
    return TD.r2(s / (pos.length * neg.length));
  };
  const avgR = rows => (rows.length ? TD.r2(rows.reduce((s, r) => s + r.r, 0) / rows.length) : null);

  // Expected R of a signal: chance of the target x its reward, minus chance of the stop.
  TD.expectedR = (p, x) => p * x[x.length - 1] - (1 - p);

  // Walk-forward: train on every session before a block, score the block, move on.
  // The threshold is picked on the first half of those unseen scores and judged on
  // the second half. The model is trusted only if filtering helps there too.
  TD.trainSignalModel = (market, tickers, dates, { start = 20, step = 5, cache = {} } = {}) => {
    const oos = [];
    for (let k = start; k < dates.length; k += step) {
      const train = dates.slice(0, k).flatMap(d => TD.signalRows(market, tickers, d, cache));
      const m = TD.fitLogistic(train.map(r => r.x), train.map(r => r.y));
      for (const d of dates.slice(k, k + step)) for (const r of TD.signalRows(market, tickers, d, cache)) {
        const p = TD.predictLogistic(m, r.x); oos.push({ ...r, p, ev: TD.expectedR(p, r.x) });
      }
    }
    const oosDates = [...new Set(oos.map(r => r.date))].sort(), mid = oosDates[Math.floor(oosDates.length / 2)];
    const H1 = oos.filter(r => r.date < mid), H2 = oos.filter(r => r.date >= mid);
    let best = null; // threshold on expected R, chosen on the first unseen half only
    for (let t = -0.4; t <= 0.601; t += 0.05) {
      const kept = H1.filter(r => r.ev >= t);
      if (kept.length >= Math.max(50, H1.length * 0.1) && (!best || avgR(kept) > best.r)) best = { t: TD.r2(t), r: avgR(kept) };
    }
    const keptH2 = best ? H2.filter(r => r.ev >= best.t) : [];
    const gate = { threshold: best?.t ?? null,
      first: { all: avgR(H1), kept: best?.r ?? null, trades: H1.length, keptTrades: best ? H1.filter(r => r.ev >= best.t).length : 0 },
      second: { all: avgR(H2), kept: avgR(keptH2), trades: H2.length, keptTrades: keptH2.length } };
    const active = !!best && keptH2.length >= 30 && gate.second.kept > gate.second.all + 0.03 && gate.first.kept > gate.first.all + 0.03;
    const all = dates.flatMap(d => TD.signalRows(market, tickers, d, cache));
    const final = TD.fitLogistic(all.map(r => r.x), all.map(r => r.y));
    const weights = TD.FEATURES.map((f, j) => ({ feature: f, weight: TD.r2(final.w[j]) })).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
    return {
      trainedOn: { from: dates[0], to: dates.at(-1), sessions: dates.length, examples: all.length, winRate: TD.r2(all.filter(r => r.y).length / all.length * 100) },
      oos: { from: oosDates[0], to: oosDates.at(-1), examples: oos.length, auc: auc(oos.map(r => r.p), oos.map(r => r.y)),
        aucFirst: auc(H1.map(r => r.p), H1.map(r => r.y)), aucSecond: auc(H2.map(r => r.p), H2.map(r => r.y)) },
      gate, active, threshold: gate.threshold, weights: weights.slice(0, 6), model: final,
    };
  };

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
