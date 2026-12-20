// Trading Desk core: rule defaults, market-data helpers and simulated fills.
// Loads as a plain script (browser global TD) or under Node (globalThis.TD).
(function (root) {
  const TD = root.TD || (root.TD = {});

  // Every rule the agents follow. The Coach may propose changes to these;
  // only an approved change is written back.
  TD.DEFAULT_RULES = {
    startEquity: 100000,        // simulated paper account (assumption)
    riskPerTradePct: 1,         // Risk Manager: 1% of equity per trade
    dailyLossLimitPct: 3,       // Risk Manager: stop trading at -3% on the day
    maxOpenPositions: 3,
    maxConsecutiveLosses: 3,
    buyingPowerX: 4,            // assumption: standard 4x intraday buying power on a margin account
    tick: 0.01,                 // slippage: 1 tick against us on every fill
    commissionPerShare: 0.005,  // assumption, min below per fill
    commissionMin: 1.0,
    openingRangeBars: 3,        // 15-minute opening range on 5-minute bars
    entryStart: 585,            // 09:45 ET, minutes since midnight
    entryEnd: 900,              // 15:00 ET, no new entries after
    flatBy: 955,                // 15:55 ET, everything flat
    minConfidence: 60,          // Head Trader skips setups below this
    minBarVolRatio: 1.2,        // Entry Timer: trigger bar volume vs 10-day slot average
    maxExtensionAtr: 0.5,       // Entry Timer: reject if close is this many ATRs past the level
    orbStop: "or_mid",          // Exit Planner: "or_mid" or "or_far"
    vwapStopBars: 3,            // Exit Planner: VWAP setups stop beyond the last N bars' extreme
    minRewardRisk: 1.5,         // Exit Planner: target 1 must be at least 1.5R
    target1R: 1.5,
    target2R: 3.0,
    trailAtr: 1.0,              // after target 1: stop to breakeven, trail 1 ATR behind best close
    timeStopBars: 12,           // exit if not +0.5R within 60 minutes
    eventBlackoutBefore: 5,     // News: no new entries 5 min before an event
    eventBlackoutAfter: 10,     //       and 10 min after it
    disabledSetups: [],
  };

  TD.SETUPS = ["ORB_LONG", "ORB_SHORT", "VWAP_RECLAIM", "VWAP_REJECT", "BULL_FLAG", "BEAR_FLAG"];
  TD.SETUP_SIDE = { ORB_LONG: 1, VWAP_RECLAIM: 1, BULL_FLAG: 1, ORB_SHORT: -1, VWAP_REJECT: -1, BEAR_FLAG: -1 };

  TD.fmtTime = m => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  TD.r2 = x => Math.round(x * 100) / 100;
  // Decimals a price needs: 2 from 10 up (stocks, gold), 4 from 1 (EUR/USD 1.1104, copper),
  // and 4 significant figures below 1 (yen futures 0.006276). Rounding 1.1104 to 1.11 erased
  // every candle on the euro chart.
  TD.pxDigits = p => { const a = Math.abs(p); return !(a > 0) || a >= 10 ? 2 : a >= 1 ? 4 : Math.min(8, 3 - Math.floor(Math.log10(a))); };
  TD.fmtPx = p => (p == null || !Number.isFinite(+p) ? "—" : (+p).toFixed(TD.pxDigits(p)));
  TD.clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

  // Bars are [mins, open, high, low, close, volume].
  const H = 2, L = 3, C = 4, V = 5;
  TD.BAR = { M: 0, O: 1, H, L, C, V };

  // Daily summary of one session's bars.
  TD.daySummary = bars => ({
    open: bars[0][1],
    high: Math.max(...bars.map(b => b[H])),
    low: Math.min(...bars.map(b => b[L])),
    close: bars.at(-1)[C],
    volume: bars.reduce((s, b) => s + b[V], 0),
  });

  // Running session VWAP for each bar index (typical price weighted by volume).
  TD.vwapSeries = bars => {
    let pv = 0, vol = 0;
    return bars.map(b => {
      const tp = (b[H] + b[L] + b[C]) / 3;
      pv += tp * b[V]; vol += b[V];
      return vol > 0 ? pv / vol : tp;
    });
  };

  // Average true range over the last n bars of a series (prior-day tail allowed as warm-up).
  TD.atr = (bars, n = 14) => {
    const tail = bars.slice(-(n + 1));
    if (tail.length < 2) return tail.length ? tail[0][H] - tail[0][L] : 0;
    let s = 0;
    for (let i = 1; i < tail.length; i++) {
      const pc = tail[i - 1][C];
      s += Math.max(tail[i][H] - tail[i][L], Math.abs(tail[i][H] - pc), Math.abs(tail[i][L] - pc));
    }
    return s / (tail.length - 1);
  };

  // Per-slot average volume and average cumulative volume over prior sessions.
  TD.slotProfile = priorDays => {
    const slot = {}, cum = {}, n = {};
    for (const bars of priorDays) {
      let run = 0;
      for (const b of bars) {
        run += b[V];
        slot[b[0]] = (slot[b[0]] || 0) + b[V];
        cum[b[0]] = (cum[b[0]] || 0) + run;
        n[b[0]] = (n[b[0]] || 0) + 1;
      }
    }
    for (const k in slot) { slot[k] /= n[k]; cum[k] /= n[k]; }
    return { slot, cum };
  };

  // Simulated fills. Every fill moves 1 tick against us and pays commission.
  TD.fillPrice = (price, side, rules) => TD.r2(price + side * rules.tick);
  TD.commission = (shares, rules) => Math.max(rules.commissionMin, shares * rules.commissionPerShare);

  // Market view for one session date: prior sessions only (no look-ahead).
  TD.sessionContext = (market, date, symbols, lookback = 10) => {
    const ctx = { date, symbols, today: {}, prior: {}, profile: {}, prevDay: {}, warmup: {} };
    for (const s of symbols) {
      const days = market[s]?.days;
      if (!days || !days[date]) throw new Error(`No ${s} bars for ${date}`);
      const prior = Object.keys(days).filter(d => d < date).sort().slice(-lookback);
      ctx.today[s] = days[date];
      ctx.prior[s] = prior.map(d => ({ date: d, bars: days[d], ...TD.daySummary(days[d]) }));
      ctx.profile[s] = TD.slotProfile(prior.map(d => days[d]));
      ctx.prevDay[s] = ctx.prior[s].at(-1) || null;
      ctx.warmup[s] = prior.length ? days[prior.at(-1)].slice(-14) : [];
    }
    return ctx;
  };

  // Dates that can be replayed: completed sessions with at least `minPrior` earlier sessions.
  TD.replayableDates = (market, minPrior = 10) => {
    const ds = Object.keys(market.SPY?.days || {}).sort();
    return ds.slice(minPrior);
  };

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
