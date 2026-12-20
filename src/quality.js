// Data quality, data-mode labels and transaction-cost estimates.
// Nothing here changes a price. Bad data is reported or dropped, never repaired.
(function (root) {
  const TD = root.TD;
  const { O, H, L, C, V } = TD.BAR;

  // What kind of simulation a number came from. Every report carries one of these.
  // "verified" stays unused until a feed with a documented delay is connected:
  // Yahoo's chart endpoint is unofficial, so it can never earn that label.
  TD.DATA_MODES = {
    replay: "Historical replay: decided after the session, fills at the next bar's open.",
    delayed: "Delayed paper simulation: decided as bars arrive, fills only at prices that came after the signal was received.",
    verified: "Verified live-data simulation: needs a feed with a documented delay. Not connected.",
  };

  // Check one instrument's bars. Returns every problem found, in bar order.
  TD.validateBars = (bars, { step = 5 } = {}) => {
    const issues = [];
    const add = (code, i, detail) => issues.push({ code, bar: i, detail });
    (bars || []).forEach((b, i) => {
      if (!Array.isArray(b) || b.length < 6 || b.slice(0, 5).some(x => !Number.isFinite(x))) return add("malformed", i, "bar has a missing or non-numeric field");
      if (b[O] <= 0 || b[H] <= 0 || b[L] <= 0 || b[C] <= 0) add("non_positive", i, "price at or below zero");
      if (b[H] < Math.max(b[O], b[C], b[L]) || b[L] > Math.min(b[O], b[C], b[H])) add("bad_ohlc", i, "high or low does not contain the open and close");
      if (i) {
        const gap = b[0] - bars[i - 1][0];
        if (gap === 0) add("duplicate", i, `two bars at minute ${b[0]}`);
        else if (gap < 0) add("out_of_order", i, `minute ${b[0]} after ${bars[i - 1][0]}`);
        else if (gap > step) add("gap", i, `${gap / step - 1} bar(s) missing before minute ${b[0]}`);
      }
    });
    const hard = issues.filter(x => x.code !== "gap");
    return { ok: !hard.length && issues.length === 0, usable: !hard.length, bars: bars?.length || 0, issues };
  };

  // Keep only structurally valid bars from a provider's rows. A row is
  // { ts, o, h, l, c, v }. Later duplicates of a timestamp are dropped, not merged.
  TD.cleanRows = rows => {
    const out = [], seen = new Set(); let dropped = 0;
    for (const r of [...rows].sort((a, b) => a.ts - b.ts)) {
      const ok = [r.o, r.h, r.l, r.c].every(x => Number.isFinite(x) && x > 0) && r.h >= Math.max(r.o, r.c, r.l) && r.l <= Math.min(r.o, r.c, r.h);
      if (!ok || seen.has(r.ts)) { dropped++; continue; }
      seen.add(r.ts); out.push({ ...r, v: Number.isFinite(r.v) ? r.v : 0 });
    }
    return { rows: out, dropped };
  };

  // How old the newest closed bar is. The bar closed at barStart + 5 minutes.
  TD.freshness = (lastBarStartSec, nowSec, maxDelayMin) => {
    if (!lastBarStartSec) return { status: "none", delayMin: null };
    const delayMin = Math.max(0, Math.round((nowSec - lastBarStartSec - 300) / 60));
    return { status: delayMin > maxDelayMin ? "stale" : delayMin > 6 ? "delayed" : "fresh", delayMin };
  };

  // How two feeds' bars for one session differ. a is the reference feed.
  TD.compareFeeds = (a, b) => {
    const mapB = new Map(b.map(x => [x[0], x])), diffs = [];
    let matched = 0, va = 0, vb = 0;
    for (const x of a) {
      const y = mapB.get(x[0]); if (!y) continue;
      matched++; va += x[V]; vb += y[V];
      diffs.push(Math.abs(y[C] / x[C] - 1) * 1e4);
    }
    diffs.sort((p, q) => p - q);
    return { barsA: a.length, barsB: b.length, matched, missingB: a.length - matched, medianCloseDiffBps: diffs.length ? TD.r2(diffs[Math.floor(diffs.length / 2)]) : null, volumeShare: va ? TD.r2(vb / va) : null };
  };

  // 5-minute session bars into longer candles. Times count on each session's own bar
  // clock, so one session sits on one continuous axis whatever the market. tfMin 0 is
  // one candle per session.
  TD.barTime = (date, m, tfMin) => {
    const day = Date.parse(`${date}T00:00:00Z`) / 1000;
    if (!tfMin) return day;
    return day + (570 + Math.floor((m - 570) / tfMin) * tfMin) * 60;
  };
  TD.aggregateBars = (days, tfMin, limit = 500) => {
    const out = [];
    for (const date of Object.keys(days || {}).sort()) for (const b of days[date]) {
      const time = TD.barTime(date, b[0], tfMin), c = out.at(-1);
      if (c?.time === time) { c.high = Math.max(c.high, b[H]); c.low = Math.min(c.low, b[L]); c.close = b[C]; c.volume += b[5] || 0; }
      else out.push({ time, open: b[O], high: b[H], low: b[L], close: b[C], volume: b[5] || 0 });
    }
    return out.slice(-limit);
  };

  // ---- NYSE calendar ---------------------------------------------------------
  // Published full closures and 13:00 ET early closes. Extend each year. Europe and
  // Asia have no list here: their sessions come from each exchange's own trading hours.
  TD.NYSE = {
    closed: { "2026-11-26": "Thanksgiving", "2026-12-25": "Christmas", "2027-01-01": "New Year's Day", "2027-01-18": "Martin Luther King Jr. Day", "2027-02-15": "Presidents' Day",
      "2027-03-26": "Good Friday", "2027-05-31": "Memorial Day", "2027-06-18": "Juneteenth", "2027-07-05": "Independence Day", "2027-09-06": "Labor Day", "2027-11-25": "Thanksgiving", "2027-12-24": "Christmas" },
    early: ["2026-11-27", "2026-12-24", "2027-11-26"],
  };
  TD.usDay = date => ({ holiday: TD.NYSE.closed[date] ?? null, early: TD.NYSE.early.includes(date) });
  // On an early close the last entry and the flat time move with the 13:00 close.
  TD.sessionRules = (rules, date) => (TD.usDay(date).early ? { ...rules, entryEnd: 720, flatBy: 775 } : rules);

  // ---- Estimated transaction costs ------------------------------------------
  // Assumptions, not broker quotes. Both models pay the spread; slippage of one
  // tick is already inside every fill. Change them here: reports show which applied.
  //  commissionFree: a zero-commission app with fractional shares.
  //  perOrder: the commission already assumed by the replay Desk ($0.005 a share,
  //  $1 minimum per order). On a €50 account the minimum dominates everything.
  TD.COST_MODELS = {
    commissionFree: { label: "zero-commission app", spreadBps: 2, perOrderEur: 0 },
    perOrder: { label: "$1 minimum per order", spreadBps: 2, perOrderEur: 0.9 },
  };
  // Round-trip cost in euros of one trade of this size.
  TD.tradeCost = (notionalEur, model) => TD.r2(notionalEur * model.spreadBps / 1e4 + 2 * model.perOrderEur);
  TD.netPnl = (trades, sizeOf, model) => {
    const gross = trades.reduce((s, t) => s + (t.pnlEur || 0), 0);
    const cost = trades.reduce((s, t) => s + TD.tradeCost(sizeOf(t), model), 0);
    return { gross: TD.r2(gross), cost: TD.r2(cost), net: TD.r2(gross - cost), model: model.label };
  };

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
