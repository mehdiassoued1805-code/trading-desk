// Session zones: price bands drawn once at a session's open, from earlier sessions only, so
// they never repaint during the session. A reconstruction of an indicator sold on TikTok
// (@w_notfound1, "calls NQ reversals with 89% accuracy"); its formula is not published, so
// this is the plainest reading of what its screenshots show:
//   sigma    open +/- 1, 2, 3 sigma, sigma = 20-session standard deviation of close-to-close moves
//   hod/lod  where the session's high and low most often end up, measured from the open in ATRs:
//            the most prominent hump of that history (topographic prominence), else its median
//   pivot    the floor pivot (high + low + close) / 3 of the session before
// Whether price "respects" them is tested in scripts/experiment-zones.js. Paper only.
(function (root) {
  const TD = root.TD;
  const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
  const median = a => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)];

  // Half-widths are in sigmas, read off the screenshots: thick sigma bands, thin HOD/LOD and pivot bands.
  TD.ZONES = { vol: 20, atr: 14, history: 250, sigmas: [1, 2, 3], half: { sigma: 0.2, hod: 0.08, lod: 0.08, pivot: 0.08 }, minProminence: 0.25 };

  // Every interior peak of y with its topographic prominence: its height above the lowest
  // point you must descend to before reaching higher ground. Most prominent first.
  TD.prominentPeaks = y => {
    const out = [];
    for (let i = 1; i < y.length - 1; i++) {
      if (!(y[i] > y[i - 1] && y[i] >= y[i + 1])) continue;
      let l = y[i], r = y[i];
      for (let j = i - 1; j >= 0 && y[j] <= y[i]; j--) l = Math.min(l, y[j]);
      for (let j = i + 1; j < y.length && y[j] <= y[i]; j++) r = Math.min(r, y[j]);
      out.push({ i, height: y[i], prominence: y[i] - Math.max(l, r) });
    }
    return out.sort((a, b) => b.prominence - a.prominence);
  };

  // Where an excursion (in ATRs) most often ends. The histogram is mirrored at 0 before
  // smoothing, so the pile of sessions that open at their high or low makes no false hump.
  function typical(xs) {
    const W = 0.1, N = 30, h = Array(N).fill(0), at = i => h[i < 0 ? -1 - i : i] ?? 0;
    for (const x of xs) if (x >= 0 && x < N * W) h[Math.floor(x / W)]++;
    const s = h.map((_, i) => at(i - 2) + 2 * at(i - 1) + 3 * at(i) + 2 * at(i + 1) + at(i + 2));
    const p = xs.length >= 40 ? TD.prominentPeaks(s)[0] : null;
    return p && p.prominence >= TD.ZONES.minProminence * Math.max(...s) ? { at: (p.i + 0.5) * W, how: "peak" } : { at: median(xs), how: "median" };
  }

  // prior: earlier sessions, oldest first, each { open, high, low, close }. open: this session's open.
  // Null until there are 21 earlier sessions. Everything is measured as a share of price.
  TD.sessionZones = (prior, open) => {
    const Z = TD.ZONES, n = prior.length;
    if (n < Z.vol + 1 || !(open > 0)) return null;
    const rets = []; for (let i = n - Z.vol; i < n; i++) rets.push(Math.log(prior[i].close / prior[i - 1].close));
    const m = mean(rets), sigma = open * Math.sqrt(rets.reduce((s, x) => s + (x - m) ** 2, 0) / (rets.length - 1));
    if (!(sigma > 0)) return null;
    const tr = i => Math.max(prior[i].high - prior[i].low, Math.abs(prior[i].high - prior[i - 1].close), Math.abs(prior[i].low - prior[i - 1].close)) / prior[i - 1].close;
    const atrAt = i => { let s = 0; for (let k = i - Z.atr + 1; k <= i; k++) s += tr(k); return s / Z.atr; }; // needs i >= Z.atr
    const ups = [], downs = [];
    for (let i = Math.max(Z.atr + 1, n - Z.history); i < n; i++) {
      const a = atrAt(i - 1) * prior[i].open; if (!(a > 0)) continue; // the ATR known before that session opened
      ups.push((prior[i].high - prior[i].open) / a); downs.push((prior[i].open - prior[i].low) / a);
    }
    const atr = atrAt(n - 1) * open, up = typical(ups), down = typical(downs), p = prior[n - 1];
    const band = (kind, label, c) => ({ kind, label, lo: c - Z.half[kind] * sigma, hi: c + Z.half[kind] * sigma });
    const zones = [band("hod", "HOD zone", open + up.at * atr), band("lod", "LOD zone", open - down.at * atr), band("pivot", "Pivot", (p.high + p.low + p.close) / 3)];
    for (const k of Z.sigmas) zones.push(band("sigma", `+${k}σ`, open + k * sigma), band("sigma", `−${k}σ`, open - k * sigma));
    return { open, sigma, atr, zones, how: { hod: up.how, lod: down.how } };
  };

  // Bars [t, open, high, low, close, ...] in time order, grouped into sessions by key(bar, index).
  TD.zoneSessions = (bars, key) => {
    const out = [];
    bars.forEach((b, i) => {
      const k = key(b, i), s = out.at(-1);
      if (s?.key === k) { s.i1 = i; s.high = Math.max(s.high, b[2]); s.low = Math.min(s.low, b[3]); s.close = b[4]; }
      else out.push({ key: k, i0: i, i1: i, open: b[1], high: b[2], low: b[3], close: b[4] });
    });
    return out;
  };

  // The corrected way to trade a zone (experiment h): wait for the first visit to finish, then
  // trade what it showed, entering at that bar's close. bars: one session, [t, open, high, low, close].
  //   reject  a bar closed back out on the side price came from: trade away from the zone, stop
  //           beyond the visit's extreme (at least the zone's far edge), target targetR risks away
  //   break   a bar closed beyond the far side: trade with the break, stop at the edge price came
  //           from, no target
  // Both are out at the session's last close. A bar that touches stop and target is a stop.
  // Null if the first visit never finished, or finished on the last bar.
  TD.zoneTrade = (bars, z, targetR = 2) => {
    let from = 0, ext = 0;
    for (let i = 0; i < bars.length - 1; i++) {
      const b = bars[i], pc = i ? bars[i - 1][4] : b[1];
      if (!from) {
        const side = pc < z.lo ? -1 : pc > z.hi ? 1 : 0; // -1: price came from below
        if (!side || (side < 0 ? b[2] < z.lo : b[3] > z.hi)) continue;
        from = side; ext = side < 0 ? b[2] : b[3];
      } else ext = from < 0 ? Math.max(ext, b[2]) : Math.min(ext, b[3]);
      const c = b[4], back = from < 0 ? c < z.lo : c > z.hi;
      if (!back && !(from < 0 ? c > z.hi : c < z.lo)) continue; // still inside
      const side = back ? from : -from, stop = back ? (from < 0 ? Math.max(ext, z.hi) : Math.min(ext, z.lo)) : from < 0 ? z.lo : z.hi;
      const risk = Math.abs(c - stop), target = back ? c + side * targetR * risk : null;
      const done = (k, px, why) => ({ rule: back ? "reject" : "break", i, exitIdx: k, side, entry: c, stop, target, exit: px, exitReason: why, r: side * (px - c) / risk });
      for (let k = i + 1; k < bars.length; k++) {
        const x = bars[k];
        if (side < 0 ? x[1] >= stop : x[1] <= stop) return done(k, x[1], "stop"); // gapped through: out at the open
        if (side < 0 ? x[2] >= stop : x[3] <= stop) return done(k, stop, "stop");
        if (target != null && (side < 0 ? x[3] <= target : x[2] >= target)) return done(k, target, "target");
      }
      return done(bars.length - 1, bars.at(-1)[4], "eos");
    }
    return null;
  };

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
