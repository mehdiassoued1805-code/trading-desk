// Strategy Lab: published day-trading methods coded as simple, testable
// rules; a bar-by-bar outcome simulator; and the Time Machine (Monte Carlo
// odds from the stock's own bars at the same time of day).
(function (root) {
  const TD = root.TD;
  const { O, H, L, C, V } = TD.BAR;
  const r2 = TD.r2;
  const maxOf = (a, f) => Math.max(...a.map(f)), minOf = (a, f) => Math.min(...a.map(f));

  // Market context for one ticker and day. Indicators warm up on the prior
  // session's bars; VWAP and opening levels use today's session only.
  TD.strategyContext = ({ bars, prior = [], session = true, profile = null, rollingVwap = 0 }) => {
    const warm = session && prior.length ? prior[prior.length - 1].bars : [];
    const ind = TD.indicators(warm.concat(bars), { rollingVwap: session ? 0 : rollingVwap });
    const off = warm.length;
    const at = k => i => ind[k][off + i];
    const vw = session ? TD.vwapSeries(bars) : ind.vwap.slice(off);
    const prev = prior.length ? prior[prior.length - 1] : null;
    const stretch = prior.length ? prior.slice(-10).reduce((s, d) => s + Math.min(d.high - d.open, d.open - d.low), 0) / Math.min(10, prior.length) : null;
    return { bars, session, prev, stretch, profile, vwap: vw,
      ema20: at("ema20"), ema9: at("ema9"), adx: at("adx"), pdi: at("pdi"), ndi: at("ndi"), atr: at("atr"), rsi: at("rsi") };
  };

  // TD.finePrices is switched on only by the Chart Analysis page, for markets like copper (6.27)
  // or EUR/USD (1.11): prices keep the decimals their size needs and the 1-cent tick becomes one
  // last-decimal step. Off everywhere else, so the desk, backtests and official accounts keep
  // the original 2-decimal, 1-cent rules (MARA trades below $10 and would otherwise change).
  TD.finePrices = false;
  const rp = x => (TD.finePrices ? +x.toFixed(TD.pxDigits(x)) : r2(x));
  const step = p => (TD.finePrices ? 10 ** -TD.pxDigits(p) : 0.01);
  const sig = (side, stop, target, note) => ({ side, stop: rp(stop), target: rp(target), note });
  const rTarget = (entry, stop, mult) => entry + (entry - stop) * mult;

  // TJR's sequence for a long, on bars up to i: a sweep of a liquidity level that
  // closes back above it, a strong break of structure, then the first pullback
  // into the fair value gap (FVG) the move left behind. Shorts run this on
  // mirrored prices, so both sides share one rule.
  function sweepBosFvg(bars, i, liqBelow, liqAbove) {
    const b = bars[i];
    for (let s = i - 2; s >= Math.max(3, i - 14); s--) {
      const w = bars[s];
      const before = bars.slice(Math.max(0, s - 12), s);
      const levels = [["prior-day low", liqBelow], ["opening-range low", minOf(bars.slice(0, 3), x => x[L])], ["recent swing low", before.length ? minOf(before, x => x[L]) : null]];
      const hit = levels.find(([, v]) => v != null && w[L] < v && w[C] > v);
      if (!hit) continue;
      const swing = maxOf(bars.slice(Math.max(0, s - 6), s + 1), x => x[H]);
      let k = -1;
      for (let j = s + 1; j < i; j++) {
        const x = bars[j], range = x[H] - x[L];
        if (x[C] > swing && range > 0 && Math.abs(x[C] - x[O]) / range >= 0.5) { k = j; break; }
      }
      if (k < 0) continue;
      // A close back beyond the swept level before the break means the level broke: no sweep.
      if (bars.slice(s + 1, k).some(x => x[C] < hit[1])) continue;
      let gap = null;
      for (let j = Math.max(s + 2, k); j <= Math.min(k + 1, i - 1); j++) if (bars[j - 2][H] < bars[j][L]) gap = { j, lo: bars[j - 2][H], hi: bars[j][L] };
      if (!gap || !bars.slice(gap.j + 1, i).every(x => x[L] > gap.hi)) continue; // only the first pullback
      if (!(b[L] <= gap.hi && b[C] > gap.lo && b[C] > b[O])) continue;
      const stop = minOf(bars.slice(s, i + 1), x => x[L]) - 0.01, risk = b[C] - stop;
      if (risk <= 0) continue;
      // Target the next liquidity above, if it pays at least 1.5R; otherwise 2R.
      const pools = [liqAbove, maxOf(bars.slice(0, i), x => x[H])].filter(v => v != null && v >= b[C] + 1.5 * risk);
      return { stop, target: pools.length ? Math.min(...pools) : rTarget(b[C], stop, 2), note: `swept ${hit[0]} ${r2(hit[1])}, broke ${r2(swing)}, pulled back into FVG ${r2(gap.lo)}-${r2(gap.hi)}` };
    }
    return null;
  }

  TD.STRATEGIES = [
    {
      id: "crabel_orb", name: "Opening Range Breakout with stretch", trader: "Toby Crabel",
      source: "Day Trading with Short Term Price Patterns and Opening Range Breakout (1990)",
      rules: ["Stretch = 10-day average of the smaller distance from the open to the day's high or low",
        "Long on the first 5-minute close above open + stretch, short below open - stretch",
        "Stop at the day's open, target 2R, flat by 15:55"],
      needsSession: true, minBar: 1,
      detect(i, c) {
        if (!c.stretch) return null;
        const o = c.bars[0][O], b = c.bars[i], before = c.bars.slice(1, i).map(x => x[C]);
        const up = o + c.stretch, dn = o - c.stretch;
        if (b[C] > up && before.every(x => x <= up)) return sig(1, o, rTarget(b[C], o, 2), `close ${b[C]} > open ${o} + stretch ${r2(c.stretch)}`);
        if (b[C] < dn && before.every(x => x >= dn)) return sig(-1, o, rTarget(b[C], o, 2), `close ${b[C]} < open ${o} - stretch ${r2(c.stretch)}`);
        return null;
      },
    },
    {
      id: "raschke_holy_grail", name: "Holy Grail (ADX pullback to the 20 EMA)", trader: "Linda Raschke & Laurence Connors",
      source: "Street Smarts: High Probability Short-Term Trading Strategies (1995)",
      rules: ["ADX(14) above 30 and rising: a strong trend", "Price pulls back to touch the 20 EMA",
        "Enter when a bar closes beyond the touch bar's high (long) or low (short)", "Stop beyond the pullback; target the prior 20-bar swing extreme, at least 1R"],
      minBar: 3,
      detect(i, c) {
        const a = c.adx(i), a3 = c.adx(i - 3), p = c.bars[i - 1], b = c.bars[i];
        if (a == null || a3 == null || a <= 30 || a <= a3) return null;
        const e = c.ema20(i - 1), swing = c.bars.slice(Math.max(0, i - 21), i - 1);
        if (!swing.length) return null;
        if (c.pdi(i) > c.ndi(i) && p[L] <= e && b[C] > p[H]) {
          const stop = Math.min(p[L], b[L]) - 0.01, t = maxOf(swing, x => x[H]);
          if (t - b[C] >= b[C] - stop) return sig(1, stop, t, `ADX ${r2(a)} rising, pulled back to EMA20 ${r2(e)}`);
        }
        if (c.ndi(i) > c.pdi(i) && p[H] >= e && b[C] < p[L]) {
          const stop = Math.max(p[H], b[H]) + 0.01, t = minOf(swing, x => x[L]);
          if (b[C] - t >= stop - b[C]) return sig(-1, stop, t, `ADX ${r2(a)} rising, rallied to EMA20 ${r2(e)}`);
        }
        return null;
      },
    },
    {
      id: "turtle_soup", name: "Turtle Soup (failed 20-bar breakout)", trader: "Linda Raschke & Laurence Connors",
      source: "Street Smarts (1995); a daily-chart method, run here on 5-minute bars",
      rules: ["Price makes a new 20-bar low (high)", "The previous 20-bar low (high) is at least 4 bars old",
        "The bar closes back above (below) that previous extreme: the breakout failed", "Stop beyond the new extreme, target 2R"],
      minBar: 21,
      detect(i, c) {
        const w = c.bars.slice(i - 20, i), b = c.bars[i];
        const lo = minOf(w, x => x[L]), hi = maxOf(w, x => x[H]);
        const loAge = 20 - w.findIndex(x => x[L] === lo), hiAge = 20 - w.findIndex(x => x[H] === hi);
        if (b[L] < lo && loAge >= 4 && b[C] > lo) return sig(1, b[L] - 0.01, rTarget(b[C], b[L] - 0.01, 2), `new low ${b[L]} failed, closed back above ${lo}`);
        if (b[H] > hi && hiAge >= 4 && b[C] < hi) return sig(-1, b[H] + 0.01, rTarget(b[C], b[H] + 0.01, 2), `new high ${b[H]} failed, closed back below ${hi}`);
        return null;
      },
    },
    {
      id: "aziz_abcd", name: "ABCD pattern", trader: "Andrew Aziz",
      source: "How to Day Trade for a Living (2016)",
      rules: ["A: a low, B: a strong push up of at least 2 ATR", "C: a pullback that holds above A (keeps at least 38% of AB)",
        "D: the first close above B. Long only", "Stop below C, target C + (B - A), the measured move"],
      minBar: 6,
      detect(i, c) {
        const atr = c.atr(i); if (!atr) return null;
        const start = Math.max(0, i - 15), w = c.bars.slice(start, i);
        if (w.length < 5) return null;
        const aIdx = w.reduce((k, x, j) => (x[L] < w[k][L] ? j : k), 0);
        const after = w.slice(aIdx + 1); if (after.length < 3) return null;
        const bRel = after.reduce((k, x, j) => (x[H] > after[k][H] ? j : k), 0);
        const A = w[aIdx][L], B = after[bRel][H], tail = after.slice(bRel + 1);
        if (B - A < 2 * atr || tail.length < 1) return null;
        const Cl = minOf(tail, x => x[L]);
        if (Cl < A + 0.38 * (B - A) || Cl > B - 0.2 * (B - A)) return null;
        const b = c.bars[i];
        if (b[C] > B && tail.every(x => x[C] <= B)) return sig(1, Cl - 0.01, Cl + (B - A), `A ${A}, B ${B}, C ${Cl}: broke B`);
        return null;
      },
    },
    {
      id: "shannon_vwap", name: "VWAP pullback in trend", trader: "Brian Shannon",
      source: "Maximum Trading Gains with Anchored VWAP (2023)",
      rules: ["VWAP is rising (falling) over the last 30 minutes and price held above (below) it for most of them",
        "Price pulls back to VWAP and the bar closes back on the trend side", "Stop beyond the pullback's last two bars, target 2R"],
      minBar: 6,
      detect(i, c) {
        const v = c.vwap, b = c.bars[i], p = c.bars[i - 1];
        const rising = v[i] > v[i - 6], above = c.bars.slice(i - 6, i).filter((x, k) => x[C] > v[i - 6 + k]).length;
        if (rising && above >= 4 && b[L] <= v[i] * 1.0005 && b[C] > v[i] && b[C] > b[O]) {
          const stop = Math.min(b[L], p[L]) - step(b[C]); return sig(1, stop, rTarget(b[C], stop, 2), `tagged rising VWAP ${r2(v[i])} and held`);
        }
        if (!rising && above <= 2 && b[H] >= v[i] * 0.9995 && b[C] < v[i] && b[C] < b[O]) {
          const stop = Math.max(b[H], p[H]) + step(b[C]); return sig(-1, stop, rTarget(b[C], stop, 2), `tagged falling VWAP ${r2(v[i])} and failed`);
        }
        return null;
      },
    },
    {
      id: "cameron_micro_pullback", name: "Momentum micro pullback", trader: "Ross Cameron",
      source: "Warrior Trading momentum method (gap-and-go / micro pullback)",
      rules: ["Stock up at least 3% on the day on at least 2x relative volume", "A 1-3 bar pullback right after a new high of day",
        "Long on the first bar that closes above the prior bar's high. Long only", "Stop under the pullback low, target 2R"],
      needsSession: true, minBar: 3,
      detect(i, c) {
        if (!c.prev || !c.profile) return null;
        const b = c.bars[i], p = c.bars[i - 1];
        const cum = c.bars.slice(0, i + 1).reduce((s, x) => s + x[V], 0), avg = c.profile.cum[b[0]];
        if (!avg || cum / avg < 2 || b[C] < c.prev.close * 1.03) return null;
        for (let k = 1; k <= 3; k++) {
          const pull = c.bars.slice(i - k, i), top = c.bars[i - k - 1]; if (!top) break;
          const hod = maxOf(c.bars.slice(0, i - k), x => x[H]);
          if (top[H] === hod && pull.every(x => x[H] <= top[H] && x[C] <= x[O] + 0.01) && b[C] > p[H]) {
            const stop = minOf(pull, x => x[L]) - 0.01;
            return sig(1, stop, rTarget(b[C], stop, 2), `up ${r2((b[C] / c.prev.close - 1) * 100)}% on ${r2(cum / avg)}x volume, ${k}-bar pullback`);
          }
        }
        return null;
      },
    },
    {
      id: "tjr_sweep_fvg", name: "Sweep, break of structure, fair value gap", trader: "TJR",
      source: "TJR Trades (YouTube), from third-party summaries of his videos; simplified to 5-minute bars",
      rules: ["Sweep: a bar trades through a liquidity level (prior-day, opening-range or recent swing extreme) and closes back inside",
        "Break of structure: a strong bar (body over half its range) closes beyond the swing before the sweep",
        "Entry: the first pullback into the fair value gap that move left",
        "Stop beyond the sweep; target the next liquidity if it pays 1.5R, else 2R"],
      needsSession: true, minBar: 6,
      detect(i, c) {
        if (!c.prev) return null;
        const long = sweepBosFvg(c.bars, i, c.prev.low, c.prev.high);
        if (long) return sig(1, long.stop, long.target, long.note);
        // Mirror prices: a high becomes a negative low, so the same rule finds shorts.
        const mirror = c.bars.slice(0, i + 1).map(x => [x[0], -x[O], -x[L], -x[H], -x[C], x[V]]);
        const short = sweepBosFvg(mirror, i, -c.prev.high, -c.prev.low);
        return short ? sig(-1, -short.stop, -short.target, short.note.replace(/-(\d)/g, "$1").replace("low", "high")) : null;
      },
    },
  ];

  // Follow one signal from the next bar's open: stop first when a bar
  // touches both, 1 tick slippage on entry and exit, flat by 15:55.
  // flatLast closes at the last bar's open, for shorter sessions (Tokyo, Hong Kong).
  TD.simulateSignal = (bars, i, s, { tick = 0.01, flatBy = 955, session = true, flatLast = false } = {}) => {
    const nb = bars[i + 1]; if (!nb) return { status: "pending" };
    tick = Math.min(tick, step(nb[O]));
    const entry = rp(nb[O] + s.side * tick), risk = (entry - s.stop) * s.side;
    if (risk <= 0) return { status: "skipped", reason: "opened beyond the stop" };
    for (let k = i + 1; k < bars.length; k++) {
      const b = bars[k];
      if (session && (b[0] >= flatBy || (flatLast && k === bars.length - 1))) return done(b[O], k, "flat by 15:55");
      const lo = s.side > 0 ? b[L] : b[H], hi = s.side > 0 ? b[H] : b[L];
      if ((lo - s.stop) * s.side <= 0) return done((b[O] - s.stop) * s.side < 0 ? b[O] : s.stop, k, "stop");
      if ((hi - s.target) * s.side >= 0) return done(s.target, k, "target");
    }
    return { status: "open", entry, entryMin: nb[0] };
    function done(px, k, why) {
      const exit = rp(px - s.side * tick);
      return { status: "closed", entry, entryMin: nb[0], exit, exitMin: bars[k][0], exitIdx: k, reason: why, r: r2((exit - entry) * s.side / risk) };
    }
  };

  // Every signal one strategy gives on one day: at most 2 (max), never overlapping.
  TD.strategySignals = (strat, c, { entryStart = 575, entryEnd = 900, max = 2 } = {}) => {
    const out = [];
    let busyUntil = -1;
    for (let i = strat.minBar; i < c.bars.length - 1 && out.length < max; i++) {
      const m = c.bars[i][0];
      if (c.session && (m < entryStart || m > entryEnd)) continue;
      if (i <= busyUntil) continue;
      const s = strat.detect(i, c);
      if (!s) continue;
      const res = TD.simulateSignal(c.bars, i, s, { session: c.session });
      if (res.status === "skipped") continue;
      out.push({ ...s, strategy: strat.id, i, time: m, side: s.side > 0 ? "long" : "short", ref: c.bars[i][C], result: res });
      busyUntil = res.status === "closed" ? res.exitIdx : c.bars.length;
    }
    return out;
  };

  TD.strategyStats = trades => {
    const closed = trades.filter(t => t.result.status === "closed"), rs = closed.map(t => t.result.r);
    const wins = rs.filter(r => r > 0), losses = rs.filter(r => r <= 0);
    const gross = s => s.reduce((a, b) => a + b, 0);
    return { signals: closed.length, wins: wins.length, win_rate: rs.length ? r2(wins.length / rs.length * 100) : null,
      avg_r: rs.length ? r2(gross(rs) / rs.length) : null, total_r: r2(gross(rs)),
      profit_factor: losses.length && gross(losses) ? r2(gross(wins) / -gross(losses)) : null };
  };

  // Seeded generator so anyone can repeat a Time Machine run.
  TD.rng = seed => () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  // Time Machine: rebuild the rest of the session n times, each 5-minute bar
  // drawn from the same time slot on a random prior session (as moves relative
  // to that day's previous close), and count which level is hit first.
  TD.timeMachine = ({ bars, i, signal, priorDays, n = 10000, seed = 19, flatBy = 955 }) => {
    const slots = {};
    for (const d of priorDays) d.forEach((b, k) => { if (k) (slots[b[0]] ||= []).push([b[O], b[H], b[L], b[C]].map(x => x / d[k - 1][C])); });
    const future = []; for (let m = bars[i][0] + 5; m < flatBy; m += 5) if (slots[m]?.length) future.push(slots[m]);
    const rand = TD.rng(seed), side = signal.side > 0 ? 1 : -1;
    const entry = bars[i][C], risk = (entry - signal.stop) * side;
    let tgt = 0, stp = 0, nei = 0, sumR = 0;
    for (let k = 0; k < n; k++) {
      let px = entry, out = null;
      for (const pool of future) {
        const [o, h, l, cl] = pool[Math.floor(rand() * pool.length)];
        const hi = px * (side > 0 ? h : l), lo = px * (side > 0 ? l : h);
        if ((lo - signal.stop) * side <= 0) { out = "stop"; break; }
        if ((hi - signal.target) * side >= 0) { out = "target"; break; }
        px *= cl;
      }
      if (out === "stop") { stp++; sumR -= 1; } else if (out === "target") { tgt++; sumR += (signal.target - entry) * side / risk; }
      else { nei++; sumR += (px - entry) * side / risk; }
    }
    return { n, seed, lookback_days: priorDays.length, bars_ahead: future.length,
      target_first: r2(tgt / n * 100), stop_first: r2(stp / n * 100), neither: r2(nei / n * 100), avg_r: r2(sumR / n) };
  };

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
