// Market structure for the analysis chart: swing points (HH/HL/LH/LL),
// breaks of structure (BOS, CHoCH), liquidity sweeps, supply and demand zones, fair value gaps,
// and Heikin-Ashi candles. Bars are [mins, open, high, low, close, volume].
// A swing at bar i is known only once k bars after it have closed, and every
// mark is placed where it became known, so nothing here peeks ahead.
(function (root) {
  const TD = root.TD;
  const { O, H, L, C } = TD.BAR;

  TD.heikinAshi = bars => {
    const out = [];
    bars.forEach((b, i) => {
      const c = (b[O] + b[H] + b[L] + b[C]) / 4, o = i ? (out[i - 1][O] + out[i - 1][C]) / 2 : (b[O] + b[C]) / 2;
      out.push([b[0], o, Math.max(b[H], o, c), Math.min(b[L], o, c), c, b[5]]);
    });
    return out;
  };

  TD.structure = (bars, { k = 3, maxZones = 4, maxGaps = 3, maxFilled = 40 } = {}) => {
    const n = bars.length, swings = [], breaks = [], zones = [], gaps = [], sweeps = [];
    let lastHi = null, lastLo = null, trend = 0, prevHi = null, prevLo = null;
    for (let i = 0; i < n; i++) {
      // Confirm the swing k bars back, now that k bars after it have closed.
      const s = i - k;
      if (s >= k) {
        // Strictly beyond the k bars before, at least level with the k bars after (equal highs count once).
        const left = bars.slice(s - k, s), right = bars.slice(s + 1, s + k + 1);
        if (left.every(b => b[H] < bars[s][H]) && right.every(b => b[H] <= bars[s][H])) {
          const label = prevHi == null ? "H" : bars[s][H] > prevHi.price ? "HH" : "LH";
          lastHi = prevHi = { i: s, at: i, price: bars[s][H], type: "high", label, used: false }; swings.push(lastHi);
        }
        if (left.every(b => b[L] > bars[s][L]) && right.every(b => b[L] >= bars[s][L])) {
          const label = prevLo == null ? "L" : bars[s][L] > prevLo.price ? "HL" : "LL";
          lastLo = prevLo = { i: s, at: i, price: bars[s][L], type: "low", label, used: false }; swings.push(lastLo);
        }
      }
      const b = bars[i];
      // Liquidity sweep: a wick through the last unbroken swing that closes back inside it (stops taken, no break).
      for (const [sw, dir] of [[lastHi, -1], [lastLo, 1]]) {
        if (!sw || sw.used || sw.swept || i <= sw.at - 1) continue;
        if (dir < 0 ? b[H] > sw.price && b[C] < sw.price : b[L] < sw.price && b[C] > sw.price) { sw.swept = true; sweeps.push({ i, from: sw.i, price: sw.price, dir }); }
      }
      // A close beyond the last unbroken swing breaks structure: BOS with the trend, CHoCH against it.
      for (const [sw, dir] of [[lastHi, 1], [lastLo, -1]]) {
        if (!sw || sw.used || (dir > 0 ? b[C] <= sw.price : b[C] >= sw.price)) continue;
        sw.used = true;
        breaks.push({ i, from: sw.i, price: sw.price, dir, kind: trend === -dir ? "CHoCH" : "BOS" });
        trend = dir;
        // The zone the move left: where the breaking move started (its lowest low for a break up),
        // from that extreme to the body of the last opposite candle at or just before it.
        let o = sw.i;
        for (let j = sw.i; j < i; j++) if (dir > 0 ? bars[j][L] < bars[o][L] : bars[j][H] > bars[o][H]) o = j;
        let c = o;
        for (let j = o; j >= Math.max(0, o - k); j--) if (dir > 0 ? bars[j][C] < bars[j][O] : bars[j][C] > bars[j][O]) { c = j; break; }
        const x = bars[c];
        zones.push(dir > 0 ? { kind: "demand", from: c, lo: bars[o][L], hi: Math.max(x[O], x[C]), end: null } : { kind: "supply", from: c, lo: Math.min(x[O], x[C]), hi: bars[o][H], end: null });
      }
      // Zones end when a bar closes through them.
      for (const z of zones) if (z.end == null && z.from < i && (z.kind === "demand" ? b[C] < z.lo : b[C] > z.hi)) z.end = i;
      // Fair value gap: bar i-2 and bar i leave a price range bar i-1 jumped over.
      // The overnight jump between sessions is a session gap, not a fair value gap.
      if (i >= 2 && !(bars[i - 1][0] < bars[i - 2][0] || b[0] < bars[i - 1][0])) {
        const a = bars[i - 2];
        if (a[H] < b[L]) gaps.push({ dir: 1, from: i - 1, lo: a[H], hi: b[L], end: null });
        if (a[L] > b[H]) gaps.push({ dir: -1, from: i - 1, lo: b[H], hi: a[L], end: null });
      }
      for (const g of gaps) if (g.end == null && g.from + 1 < i && (g.dir > 0 ? b[L] <= g.lo : b[H] >= g.hi)) g.end = i;
    }
    // Only zones price hasn't closed through; of two live zones of one kind that overlap, the newer one.
    const live = zones.filter(z => z.end == null), clear = live.filter((z, n) => !live.slice(n + 1).some(y => y.kind === z.kind && y.lo <= z.hi && y.hi >= z.lo));
    // A swing still forming in the last k bars: beyond its k bars before and not yet beaten by the bars after it.
    // Shown as a guess ("LL?") and never used for breaks or zones, since the next bars can still undo it.
    const forming = [];
    for (const [type, P, beyond, prev] of [["high", H, (a, b) => a > b, prevHi], ["low", L, (a, b) => a < b, prevLo]])
      for (let s = Math.max(k, n - k); s < n; s++) {
        const p = bars[s][P];
        if (!bars.slice(s - k, s).every(b => beyond(p, b[P])) || !bars.slice(s + 1).every(b => !beyond(b[P], p))) continue;
        forming.push({ i: s, price: p, type, forming: true, label: prev == null ? type[0].toUpperCase() : (type === "high" ? (p > prev.price ? "HH" : "LH") : (p > prev.price ? "HL" : "LL")) });
        break;
      }
    return {
      swings, forming, breaks, trend, sweeps: sweeps.slice(-6), // dir +1: lows swept (bullish), -1: highs swept (bearish)
      zones: clear.slice(-maxZones),
      gaps: gaps.filter(g => g.end == null).slice(-maxGaps),
      filled: gaps.filter(g => g.end != null).slice(-maxFilled), // past gaps: from the bar that left them to the bar that filled them
    };
  };

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
