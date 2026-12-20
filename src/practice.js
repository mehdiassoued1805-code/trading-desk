// My Practice: the user's own paper trades on the chart. A plan from the chart's
// structure (a suggested stop, target and size, and a checklist), how a trade
// settles on later bars, and the journal's sums. These are risk rules, not a
// tested edge: no setup on this desk has passed its evidence gate.
(function (root) {
  const TD = root.TD;
  const { O, H, L } = TD.BAR;
  const r2 = v => Math.round(v * 100) / 100, px = v => +v.toFixed(TD.pxDigits(v));

  // side: 1 long, -1 short. S: TD.structure(bars). levels: [{ price, label }] (key levels and zone edges).
  // stop, target: the user's own prices, or null to take the suggested ones.
  // costFrac: what a stopped round trip costs, as a fraction of the price. risk and account: money.
  TD.tradePlan = ({ bars, side, entry, S, levels = [], ema20, vwap, rsi, stop, target, risk = 0, account = 0, costFrac = 0 }) => {
    const atr = TD.atr(bars) || entry * 0.005, f = TD.fmtPx, long = side > 0, dir = long ? "up" : "down";
    // Stop: just beyond the last confirmed swing behind the price, and never inside one ATR of normal noise.
    const sw = S.swings.filter(w => w.type === (long ? "low" : "high") && (entry - w.price) * side > 0).at(-1), swName = `swing ${long ? "low" : "high"}`;
    let sStop, stopWhy;
    if (!sw) { sStop = entry - side * 1.5 * atr; stopWhy = `No ${swName} ${long ? "below" : "above"} the price on this chart yet, so 1.5 ATR away: outside the normal noise of a bar.`; }
    else if (Math.abs(entry - sw.price) + 0.2 * atr < atr) { sStop = entry - side * atr; stopWhy = `The last ${swName} (${f(sw.price)}) is closer than 1 ATR, where normal noise would hit it, so 1 ATR away instead.`; }
    else { sStop = sw.price - side * 0.2 * atr; stopWhy = `Just beyond the last ${swName} at ${f(sw.price)} (${sw.label}), with 0.2 ATR of room. If price gets there, the reason for the trade is gone.`; }
    sStop = px(sStop);
    const useStop = stop ?? sStop, riskPx = Math.abs(entry - useStop);
    // Target: the first level at least 1.5 risks ahead (unbroken swings, key levels, zone edges), or 2 risks.
    const ahead = [...S.swings.filter(w => !w.used && w.type === (long ? "high" : "low")).map(w => ({ price: w.price, label: `the swing ${w.type} (${w.label})` })), ...levels]
      .filter(x => (x.price - entry) * side > 0.1 * atr).sort((a, b) => (a.price - b.price) * side);
    const first = ahead[0], far = ahead.find(x => Math.abs(x.price - entry) >= 1.5 * riskPx);
    const sTarget = px(far ? far.price : entry + side * 2 * riskPx);
    const targetWhy = far ? `At ${far.label}, ${f(far.price)}: the first level at least 1.5 risks away. Price often pauses at a level, so the profit is taken there.` : "No level in the way on this chart, so 2 risks from the entry.";
    const useTarget = target ?? sTarget, valid = (entry - useStop) * side > 0 && (useTarget - entry) * side > 0;
    const rr = riskPx ? Math.abs(useTarget - entry) / riskPx : 0, stopAtr = riskPx / atr, costR = riskPx ? costFrac * entry / riskPx : 0;
    const units = riskPx ? risk / riskPx : 0, notional = units * entry, lev = account ? notional / account : 0;

    const checks = [], add = (id, label, tone, text) => checks.push({ id, label, tone, text });
    if (!valid) add("levels", "Levels", "bad", `For a ${long ? "long" : "short"}, the stop must be ${long ? "below" : "above"} the entry and the target ${long ? "above" : "below"} it.`);
    add("structure", "Structure", S.trend === side ? "ok" : S.trend === -side ? "bad" : "warn",
      S.trend === side ? `With the structure: the last break on this chart was ${dir}.` : S.trend === -side ? `Against the structure: the last break on this chart was ${long ? "down" : "up"}. Wait for a break ${dir} (a CHoCH) first.` : "No break of structure on this chart yet, so no trend to trade with.");
    const sides = [["EMA 20", ema20], ["VWAP", vwap]].filter(x => x[1] != null), good = sides.filter(x => (entry - x[1]) * side > 0).length;
    if (sides.length) add("trend", "Trend", good === sides.length ? "ok" : good ? "warn" : "bad", `Price is ${sides.map(([k, v]) => `${entry > v ? "above" : "below"} ${k}`).join(" and ")}. A ${long ? "long" : "short"} wants it ${long ? "above" : "below"} both.`);
    const last = bars.slice(-50), hi = Math.max(...last.map(b => b[H])), lo = Math.min(...last.map(b => b[L])), pos = hi > lo ? (entry - lo) / (hi - lo) : 0.5, edge = long ? pos : 1 - pos;
    add("location", "Location", edge > 0.8 ? "warn" : "ok", edge > 0.8 ? `Chasing: ${long ? "buying in the top" : "selling in the bottom"} fifth of the last ${last.length} bars' range. A pullback gives a closer stop and more room.` : `The entry is ${Math.round(pos * 100)}% of the way up the last ${last.length} bars' range, not at the ${long ? "top" : "bottom"}.`);
    if (rsi != null && (long ? rsi > 70 : rsi < 30)) add("momentum", "Momentum", "warn", `RSI ${Math.round(rsi)}: already ${long ? "overbought" : "oversold"}. The move may be late.`);
    add("stop", "Stop", stopAtr < 0.5 ? "bad" : stopAtr > 3 ? "warn" : "ok", stopAtr < 0.5 ? `The stop is ${r2(stopAtr)} ATR away: inside normal noise, so it is likely hit by chance.` : stopAtr > 3 ? `The stop is ${r2(stopAtr)} ATR away: wide. The size is cut to keep the same risk, and the target is far.` : `The stop is ${r2(stopAtr)} ATR away: outside normal noise.`);
    add("rr", "Reward", rr < 1 ? "bad" : rr < 1.5 ? "warn" : "ok", `Reward ${r2(rr)} to 1 risk: you must win more than ${Math.round(100 / (1 + rr))}% of trades like this to break even, before costs.`);
    if (first && Math.abs(first.price - entry) < riskPx) add("room", "Room", "warn", `${first.label[0].toUpperCase()}${first.label.slice(1)} at ${f(first.price)} is only ${r2(Math.abs(first.price - entry) / riskPx)} risks away. Price often stalls at a level.`);
    add("cost", "Costs", costR >= 0.25 ? "bad" : costR >= 0.1 ? "warn" : "ok", `Spread, slippage and fees take about ${r2(costR)}R from every trade with this stop${costR >= 0.1 ? ": a wider stop on this market makes them smaller" : ""}.`);
    if (lev > 5) add("size", "Size", "warn", `The position is ${r2(lev)} times the account: only possible with leverage, and a gap past the stop loses more than planned.`);
    return { entry, atr, suggest: { stop: sStop, stopWhy, target: sTarget, targetWhy }, stop: useStop, target: useTarget, valid, rr: r2(rr), stopAtr: r2(stopAtr), costR: r2(costR), units, notional,
      checks, flags: checks.filter(c => c.tone !== "ok").map(c => c.id) };
  };

  // Which method fits this chart now. For each strategy: its record on this chart's own bars (every signal,
  // followed to its stop or target), and its setup on the newest bars if it fired in the last `fresh`
  // closed bars and is still open. Ranked: a setup now first, then the average R, shrunk toward 0 on few trades.
  TD.strategyPicks = (strategies, ctx, { fresh = 3 } = {}) => {
    const n = ctx.bars.length;
    return strategies.map(s => {
      if (s.needsSession && !ctx.session) return { s, off: true, score: -Infinity };
      const all = TD.strategySignals(s, ctx, { entryStart: -1, entryEnd: 9999, max: Infinity }), stats = TD.strategyStats(all), last = all.at(-1);
      const now = last && last.i >= n - 2 - fresh && last.result.status !== "closed" ? last : null;
      // Under 5 trades the record is noise (one lucky +12R would top the list), so it adds nothing.
      return { s, stats, now, score: (now ? 10 : 0) + (stats.signals >= 5 ? stats.avg_r * stats.signals / (stats.signals + 20) : 0) };
    }).sort((a, b) => b.score - a.score);
  };

  // r is after costs. The cost is the one planned at the entry (a stopped round trip), whatever the exit.
  TD.closeTrade = (t, exit, exitSec, reason) => ({ ...t, exit, exitSec, reason, r: r2((exit - t.entry) * t.side / Math.abs(t.entry - t.stop) - (t.costR || 0)) });
  // The first bar after the entry that touches the stop or the target. A bar touching both counts as the stop,
  // and a bar that opens beyond the stop fills at its open (a gap). ts: each bar's time in seconds.
  TD.settleTrade = (t, bars, ts) => {
    for (let i = 0; i < bars.length; i++) {
      if (ts[i] <= t.fromSec) continue;
      const b = bars[i], s = t.side;
      if ((b[s > 0 ? L : H] - t.stop) * s <= 0) return TD.closeTrade(t, (b[O] - t.stop) * s < 0 ? b[O] : t.stop, ts[i], "stop");
      if ((b[s > 0 ? H : L] - t.target) * s >= 0) return TD.closeTrade(t, t.target, ts[i], "target");
    }
    return null;
  };
  // The journal's sums, and each warning the trades were entered against: those trades beside the others.
  TD.journal = trades => {
    const done = trades.filter(t => t.r != null), avg = a => (a.length ? r2(a.reduce((s, t) => s + t.r, 0) / a.length) : null);
    return { n: done.length, wins: done.filter(t => t.r > 0).length, avgR: avg(done), totalR: r2(done.reduce((s, t) => s + t.r, 0)), pnl: r2(done.reduce((s, t) => s + t.r * t.risk, 0)),
      lessons: [...new Set(done.flatMap(t => t.flags || []))].map(id => { const w = done.filter(t => t.flags?.includes(id)), o = done.filter(t => !t.flags?.includes(id)); return { id, n: w.length, avgR: avg(w), others: o.length, othersAvgR: avg(o) }; })
        .filter(x => x.n >= 3 && x.others >= 3) };
  };

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
