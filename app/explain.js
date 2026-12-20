// A trade's entry in trading terms, read from the chart as it was at the entry bar:
// the setup, market structure, the zone or fair value gap it entered from, the level it
// broke, VWAP and EMA 20, and what stood in the way. Only bars up to the entry bar are
// used, so nothing here knows what happened after. Bars are [min, open, high, low, close, volume].
(function (root) {
  const SETUP = {
    "VWAP pullback in trend": "VWAP pullback in trend",
    "Opening Range Breakout with stretch": "Opening-range breakout",
    "ABCD pattern": "ABCD continuation",
    "Turtle Soup (failed 20-bar breakout)": "Liquidity grab (failed 20-bar breakout)",
    "Sweep, break of structure, fair value gap": "Liquidity sweep, BOS, then FVG retest",
    "Holy Grail (ADX pullback to the 20 EMA)": "Pullback to EMA 20 in a strong trend",
  };
  const r = v => (Math.abs(v) >= 1000 ? Math.round(v) : Math.round(v * 100) / 100);

  // o: { bars, ind, levels, sameDay }, i: entry bar index, t: { side, entry, target, strategy }
  root.TDExplain = (o, i, t) => {
    const { bars, ind: I } = o, long = t.side === "long", px = bars[i][4], dir = long ? 1 : -1;
    const s = root.TD.structure(bars.slice(0, i + 1)), parts = [], warn = [];
    const b = s.breaks.at(-1);
    if (!b) parts.push("no clear structure yet");
    else if (b.dir === dir) parts.push(`structure ${long ? "bullish" : "bearish"} (last ${b.kind} ${long ? "up" : "down"} at ${r(b.price)})`);
    else warn.push(`counter-trend: structure was still ${long ? "bearish" : "bullish"} (last ${b.kind} at ${r(b.price)})`);
    // A sweep in the last 6 bars: stops taken on the other side fuel the trade; on the same side they argue against it.
    const sw = (s.sweeps || []).filter(x => i - x.i <= 6).at(-1);
    if (sw && sw.dir === dir) parts.push(`after a liquidity sweep of the ${long ? "lows" : "highs"} at ${r(sw.price)}`);
    else if (sw) warn.push(`the ${long ? "highs" : "lows"} at ${r(sw.price)} had just been swept`);
    // Zones and gaps the entry came from: inside, or within half a bar's range of one.
    const pad = Math.max(bars[i][2] - bars[i][3], px * 0.0005) * 0.5, near = z => t.entry >= z.lo - pad && t.entry <= z.hi + pad;
    const zone = s.zones.find(z => z.kind === (long ? "demand" : "supply") && near(z));
    if (zone) parts.push(`entered from a ${zone.kind} zone (${r(zone.lo)}-${r(zone.hi)})`);
    const gap = s.gaps.find(g => g.dir === dir && near(g));
    if (gap) parts.push(`retest of a ${long ? "bullish" : "bearish"} FVG (${r(gap.lo)}-${r(gap.hi)})`);
    const against = s.zones.find(z => z.kind === (long ? "supply" : "demand") && near(z));
    if (against) warn.push(`it entered right at a ${against.kind} zone (${r(against.lo)}-${r(against.hi)})`);
    // Levels only count on the chart's latest session (they are that day's levels); day high/low would look ahead.
    const lv = o.sameDay ? (o.levels || []).filter(l => !/^Day /.test(l.label)) : [];
    const before = bars[Math.max(0, i - 3)][4];
    const broke = lv.find(l => (long ? px > l.price && before <= l.price : px < l.price && before >= l.price));
    if (broke) parts.push(`broke ${long ? "above" : "below"} the ${broke.label} (${r(broke.price)})`);
    const wall = lv.filter(l => (long ? l.price > t.entry && l.price < t.target : l.price < t.entry && l.price > t.target))
      .sort((a, c) => Math.abs(a.price - t.entry) - Math.abs(c.price - t.entry))[0];
    if (wall) warn.push(`the ${wall.label} (${r(wall.price)}) sat between entry and target`);
    const vw = I.vwap?.[i], e20 = I.ema20?.[i];
    if (vw != null && e20 != null) {
      const above = px >= vw && px >= e20, below = px <= vw && px <= e20;
      if ((long && below) || (!long && above)) warn.push(`price was on the wrong side of VWAP and EMA 20 for a ${long ? "buy" : "sell"}`);
      else parts.push(above ? "price above VWAP and EMA 20" : below ? "price below VWAP and EMA 20" : `price between VWAP (${r(vw)}) and EMA 20 (${r(e20)})`);
    }
    const setup = SETUP[t.strategy] || t.strategy || "The desk's rules";
    const cap = x => x.charAt(0).toUpperCase() + x.slice(1);
    return `${setup}: ${parts.length ? parts.join(", ") : "no supporting structure on this chart"}.${warn.length ? ` Against it: ${warn.join("; ")}.` : ""}`.replace(/^./, c => cap(c));
  };
})(typeof window !== "undefined" ? window : globalThis);
