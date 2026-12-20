// What the desk learns from its own setups. Each setup's confirmations on its chart (the same
// checklist as My Practice: structure, trend, chasing, RSI, stop, reward, a level in the way),
// and rules that skip setups whose missing confirmation, or whose method on one market, kept
// losing. A rule needs the losses in BOTH halves of the history, so one lucky or unlucky
// stretch cannot make one. Rules only skip setups; they never add risk.
(function (root) {
  const TD = root.TD;
  const r2 = v => Math.round(v * 100) / 100;
  TD.LEARN_FLAGS = { structure: "against or without the structure", trend: "on the wrong side of EMA 20 or VWAP", location: "chasing the move",
    momentum: "with a stretched RSI", stop: "with a stop too tight or too wide", rr: "with a low reward for the risk", room: "with a level in the way" };

  // The confirmations a signal fired at bar i was missing, from bars up to i only. ctx: TD.strategyContext.
  // shortcut: structure is read from the last 500 bars only (about 40 hours of 5-minute bars), plenty for the last swings and breaks.
  TD.confirmations = (bars, ctx, sig) => {
    const i = sig.i, b = bars.slice(Math.max(0, i - 499), i + 1);
    const p = TD.tradePlan({ bars: b, side: sig.side === "long" ? 1 : -1, entry: sig.ref, S: TD.structure(b, { k: 5 }), ema20: ctx.ema20(i), vwap: ctx.vwap[i], rsi: ctx.rsi(i), stop: sig.stop, target: sig.target });
    return p.checks.filter(c => c.tone !== "ok" && TD.LEARN_FLAGS[c.id]).map(c => c.id);
  };

  // trades: [{ t, r, flags, method, sym }]. A key is "flag:<id>" or "method:<id>@<market>".
  // Rule: min+ trades with the key and without it, at least min/3 with it in each half (time order), and in
  // each half those trades averaged below zero and below the others.
  const keyOf = t => `method:${t.method}@${t.sym}`, has = (t, k) => (k.startsWith("flag:") ? t.flags.includes(k.slice(5)) : keyOf(t) === k);
  const avg = a => a.reduce((s, t) => s + t.r, 0) / a.length;
  TD.learnRules = (trades, { min = 30 } = {}) => {
    const all = [...trades].sort((a, b) => a.t - b.t), half = Math.floor(all.length / 2), halves = [all.slice(0, half), all.slice(half)];
    const keys = new Set(all.flatMap(t => [...t.flags.map(f => `flag:${f}`), keyOf(t)]));
    const out = [];
    for (const key of keys) {
      const w = all.filter(t => has(t, key)), o = all.filter(t => !has(t, key));
      if (w.length < min || o.length < min) continue;
      const parts = halves.map(h => [h.filter(t => has(t, key)), h.filter(t => !has(t, key))]);
      if (parts.some(([a, b]) => a.length < min / 3 || !b.length || !(avg(a) < 0 && avg(a) < avg(b)))) continue;
      out.push({ key, n: w.length, avg: r2(avg(w)), others: o.length, othersAvg: r2(avg(o)), halves: parts.map(([a]) => r2(avg(a))) });
    }
    return out.sort((a, b) => a.avg - b.avg);
  };
  TD.ruleBlocks = (rules, s) => rules.filter(r => has(s, r.key));
  TD.ruleText = r => `${r.key.startsWith("flag:") ? `Setups ${TD.LEARN_FLAGS[r.key.slice(5)] || r.key.slice(5)}` : r.key.slice(7).replace("@", " on ")}: ${r.n} trades averaged ${r.avg}R (${r.halves.join("R, then ")}R by half), the other ${r.others} ${r.othersAvg}R.`;

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
