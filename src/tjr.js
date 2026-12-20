// TJR's model, every step on its own timeframe (the user, Nov 30: "liquidity sweep, then break of
// structure, then fair value gap, then a confirmation"). Sources agree on the outline, not the details:
//   1. Liquidity, marked on the higher timeframe (1H/4H): previous New York day high/low (PDH/PDL),
//      Asia session high/low (20:00-24:00 New York), London high/low (02:00-05:00), and higher-timeframe
//      swing highs/lows that price has not traded through yet.
//   2. Sweep, on the execution timeframe (1m/5m/15m): a candle trades through a level and closes back
//      on the other side. Optionally only in the London/New York window (03:00-11:00 New York).
//   3. Break of structure: within `bosBars` candles, a strong candle (body at least half its range)
//      closes beyond the low (high) of the leg that ran into the sweep.
//   4. Fair value gap left by that move (three-candle imbalance between the sweep and the break).
//   5. Entry: "mid", a limit at the gap's middle; or "confirm", a candle that trades into the gap and
//      closes back out of it the trade's way, entering at the next open.
//   Stop beyond the sweep wick plus the spread; target the nearest untouched liquidity at least 1R
//   away, else 2R; flat at 16:00 New York or after `holdBars`.
// The clip version (WhatsApp clip "trading explained in 40 seconds", Dec 3; opts.clip or TJR_CLIP): liquidity also from
// 4-hour swings built from the hourly bars; the turn may be a break of structure, an inverse fair value gap (a gap
// of the leg into the sweep closed through) or a close past 79% of that leg (Fibonacci); the entry zone may be the
// gap, the 50% of the new leg (equilibrium), the order block (last opposite candle before the turn) or the breaker
// (last same-way candle before the leg into the sweep); a candle must trade into one and close back out.
// Bars: [UTC sec, open, high, low, close, volume, spread] (the spread column is optional). Nothing looks
// ahead: a level is used only once it is known, a swing only once confirmed.
(function (root) {
  const TD = root.TD || (root.TD = {});
  const T = 0, O = 1, H = 2, L = 3, C = 4, SP = 6, DAY = 86400;

  // New York time, with US daylight saving (second Sunday of March to first Sunday of November).
  const nth = (y, m, n) => { const d = new Date(Date.UTC(y, m, 1)).getUTCDay(); return Date.UTC(y, m, 1 + ((7 - d) % 7) + 7 * (n - 1)) / 1000; };
  TD.nyTime = sec => {
    const y = new Date(sec * 1000).getUTCFullYear(), dst = sec >= nth(y, 2, 2) + 7 * 3600 && sec < nth(y, 10, 1) + 6 * 3600;
    const s = sec + (dst ? -4 : -5) * 3600;
    return { day: Math.floor(s / DAY), min: Math.floor((s % DAY) / 60) };
  };

  TD.TJR_DEFAULTS = { killzone: true, entry: "confirm", lookback: 6, bosBars: 12, entryBars: 24, holdBars: 96, swingK: 2, swingDays: 5, minBody: 0.5 };
  // window: [from, to) New York minutes for the sweep, instead of killzone's 03:00-11:00. shift "any": BOS, IFVG or 79%.
  // zones "all": FVG, equilibrium, order block, breaker. h4: 4-hour swings from hourly bars too.
  TD.TJR_CLIP = { shift: "any", zones: "all", h4: true, fib: 0.79 };

  // Hourly bars into 4-hour bars on UTC 00/04/08... boundaries.
  const toH4 = htf => { const out = []; for (const b of htf) { const k = Math.floor(b[T] / 14400) * 14400, z = out.at(-1);
    if (z && z[T] === k) { z[H] = Math.max(z[H], b[H]); z[L] = Math.min(z[L], b[L]); z[C] = b[C]; } else out.push([k, b[O], b[H], b[L], b[C]]); } return out; };

  // When each liquidity level becomes known, and until when it counts. exec: execution bars; htf: higher
  // timeframe bars and their length in seconds. Day and session extremes come from the execution bars.
  function births(exec, htf, htfSec, o) {
    const out = [], days = {};
    for (const b of exec) {
      const n = TD.nyTime(b[T]), d = (days[n.day] ||= { hi: -Infinity, lo: Infinity, ahi: -Infinity, alo: Infinity, lhi: -Infinity, llo: Infinity });
      d.hi = Math.max(d.hi, b[H]); d.lo = Math.min(d.lo, b[L]);
      if (n.min >= 1200) { d.ahi = Math.max(d.ahi, b[H]); d.alo = Math.min(d.alo, b[L]); }    // Asia 20:00-24:00, used the next day
      if (n.min >= 120 && n.min < 300) { d.lhi = Math.max(d.lhi, b[H]); d.llo = Math.min(d.llo, b[L]); } // London 02:00-05:00
    }
    // A New York day number back to its UTC start: noon of that day in New York, minus the clock time.
    const start = day => { const noon = day * DAY + 17 * 3600; return noon - TD.nyTime(noon).min * 60; };
    for (const [k, d] of Object.entries(days)) {
      const day = +k, next = start(day + 1), nextEnd = start(day + 2);
      if (d.hi > -Infinity) out.push({ at: next, until: nextEnd, price: d.hi, side: 1, label: "PDH" }, { at: next, until: nextEnd, price: d.lo, side: -1, label: "PDL" });
      if (d.ahi > -Infinity) out.push({ at: next, until: nextEnd, price: d.ahi, side: 1, label: "Asia high" }, { at: next, until: nextEnd, price: d.alo, side: -1, label: "Asia low" });
      if (d.lhi > -Infinity) out.push({ at: start(day) + 300 * 60, until: next, price: d.lhi, side: 1, label: "London high" }, { at: start(day) + 300 * 60, until: next, price: d.llo, side: -1, label: "London low" });
    }
    swings(out, htf, htfSec, o);
    if (o.h4 && htfSec === 3600) swings(out, toH4(htf), 14400, o);
    return out.sort((a, b) => a.at - b.at);
  }
  function swings(out, htf, htfSec, o) {
    const k = o.swingK, tf = htfSec >= DAY ? "D" : `${htfSec / 3600}H`;
    for (let i = k; i < htf.length - k; i++) {
      const left = htf.slice(i - k, i), right = htf.slice(i + 1, i + k + 1), at = htf[i + k][T] + htfSec;
      if (left.every(x => x[H] < htf[i][H]) && right.every(x => x[H] <= htf[i][H])) out.push({ at, until: at + o.swingDays * DAY, price: htf[i][H], side: 1, label: `${tf} swing high` });
      if (left.every(x => x[L] > htf[i][L]) && right.every(x => x[L] >= htf[i][L])) out.push({ at, until: at + o.swingDays * DAY, price: htf[i][L], side: -1, label: `${tf} swing low` });
    }
  }

  // The clip's other entry zones once the turn is in, the trade's side s, all beyond the sweep's extreme:
  // equilibrium = 50% of the leg from the extreme to the best price since; order block = the last candle against the
  // trade before the turn; breaker = the last candle the trade's way before the leg into the sweep.
  function clipZones(exec, setup, i, o) {
    const s = setup.side, out = [], ext = setup.extreme, slice = exec.slice(setup.i, i + 1);
    const best = s > 0 ? Math.max(...slice.map(b => b[H])) : Math.min(...slice.map(b => b[L])), eq = ext + (best - ext) / 2;
    out.push({ lo: eq, hi: eq, label: "Equilibrium" });
    for (let j = setup.k - 1; j >= Math.max(0, setup.i - o.lookback); j--) { const b = exec[j]; if (s > 0 ? b[C] < b[O] : b[C] > b[O]) { out.push({ lo: b[L], hi: b[H], label: "Order block" }); break; } }
    for (let j = setup.refI; j >= Math.max(0, setup.refI - o.lookback); j--) { const b = exec[j]; if (s > 0 ? b[C] > b[O] : b[C] < b[O]) { out.push({ lo: b[L], hi: b[H], label: "Breaker" }); break; } }
    const px = exec[i][C];
    return out.filter(z => (s > 0 ? z.hi > ext && z.lo < px : z.lo < ext && z.hi > px)); // between the stop and the price now
  }

  // Runs the model over the execution bars. Returns the finished trades, every step it saw (for charts),
  // the setup still in progress, and the liquidity still untouched at the end.
  TD.tjr = (exec, htf, htfSec, opts = {}) => {
    const o = { ...TD.TJR_DEFAULTS, ...(opts.clip ? TD.TJR_CLIP : {}), ...opts }, win = o.window || (o.killzone ? [180, 660] : null), B = births(exec, htf, htfSec, o), trades = [], events = [];
    const step = exec.length > 1 ? exec[1][T] - exec[0][T] : 300;
    let live = [], next = 0, setup = null, pos = null;
    for (let i = 0; i < exec.length; i++) {
      const b = exec[i], t = b[T], n = TD.nyTime(t);
      // A level counts only on its own side of the price when it becomes known: a high above, a low below.
      while (next < B.length && B[next].at <= t) { const l = B[next++]; if ((l.price - b[O]) * l.side > 0) live.push({ ...l }); }
      live = live.filter(l => l.until > t);
      // An open trade: stop first when a bar touches both; flat at 16:00 New York or after holdBars.
      if (pos) {
        const s = pos.side, hitStop = s > 0 ? b[L] <= pos.stop : b[H] >= pos.stop, hitTgt = s > 0 ? b[H] >= pos.target : b[L] <= pos.target;
        const late = i - pos.i >= o.holdBars || (n.min >= 960 && TD.nyTime(pos.t).day === n.day && TD.nyTime(pos.t).min < 960);
        let exit = null, why = "";
        if (hitStop) { exit = s > 0 ? Math.min(b[O], pos.stop) : Math.max(b[O], pos.stop); why = "stop"; }
        else if (hitTgt && i > pos.i) { exit = pos.target; why = "target"; }
        else if (late) { exit = b[O]; why = "time"; }
        if (exit != null) { trades.push({ ...pos, exit, exitT: t, why, r: (exit - pos.entry) * s / pos.risk - pos.cost }); events.push({ t, kind: "exit", side: s, price: exit, label: why }); pos = null; }
      }
      // A setup in progress, step by step.
      if (setup && !pos) {
        const s = setup.side; // +1 long (after a low was swept), -1 short
        if ((s > 0 ? b[C] < setup.extreme : b[C] > setup.extreme)) { events.push({ t, kind: "cancel", side: s, label: "closed beyond the sweep" }); setup = null; }
        else if (setup.stage === "sweep") {
          const range = b[H] - b[L];
          if (i - setup.i > o.bosBars) setup = null;
          else {
            const strong = range > 0 && Math.abs(b[C] - b[O]) / range >= o.minBody, way = s > 0 ? b[C] > b[O] : b[C] < b[O], past = p => (s > 0 ? b[C] > p : b[C] < p);
            const why = past(setup.ref) && strong ? "BOS" : o.shift !== "any" || !way ? null
              : setup.ifvg && past(s > 0 ? setup.ifvg.hi : setup.ifvg.lo) ? "IFVG" : past(setup.extreme + o.fib * (setup.ref - setup.extreme)) ? "79% Fib" : null;
            if (why) { setup.stage = "bos"; setup.k = i; setup.shift = why; events.push({ t, kind: "bos", side: s, price: why === "BOS" ? setup.ref : b[C], from: exec[setup.refI][T], label: why }); }
          }
        } else if (setup.stage === "bos") {
          // The gap is looked for once the candle after the break has closed.
          let gap = null;
          for (let j = setup.i + 2; j <= i; j++) {
            const a = exec[j - 2], z = exec[j];
            if (s > 0 ? a[H] < z[L] : a[L] > z[H]) gap = s > 0 ? { lo: a[H], hi: z[L], j } : { lo: z[H], hi: a[L], j };
          }
          const zones = gap ? [{ ...gap, label: "FVG" }] : [];
          if (o.zones === "all") zones.push(...clipZones(exec, setup, i, o));
          if (!zones.length) { events.push({ t, kind: "cancel", side: s, label: "no fair value gap" }); setup = null; }
          else {
            setup.stage = "fvg"; setup.gap = zones[0]; setup.zones = zones;
            for (const z of zones) events.push({ t: z.j != null ? exec[z.j - 1][T] : t, kind: z.label === "FVG" ? "fvg" : "zone", side: s, lo: z.lo, hi: z.hi, label: z.label });
          }
        } else if (setup.stage === "fvg") {
          // The zone a candle traded into and closed back out of, the trade's way (the gap alone unless zones "all").
          const hit = setup.zones.find(z => (s > 0 ? b[L] <= z.hi && b[C] > z.hi : b[H] >= z.lo && b[C] < z.lo)) || setup.gap;
          const g = hit, mid = (g.lo + g.hi) / 2, into = s > 0 ? b[L] <= g.hi : b[H] >= g.lo;
          let entry = null, at = i;
          if (i - setup.k > o.entryBars) { events.push({ t, kind: "cancel", side: s, label: "no retrace in time" }); setup = null; }
          else if (o.entry === "mid" && (s > 0 ? b[L] <= mid : b[H] >= mid)) entry = mid;
          else if (o.entry === "confirm" && into && (s > 0 ? b[C] > g.hi && b[C] > b[O] : b[C] < g.lo && b[C] < b[O])) {
            if (exec[i + 1]) { entry = exec[i + 1][O]; at = i + 1; }
            else if (setup.stage !== "confirm") events.push({ t, kind: "confirm", side: s, price: b[C], label: "confirmation closed: entry at the next open" }); // the newest candle (live)
          }
          if (entry != null && setup) {
            const sp = exec[at][SP] || 0, stop = setup.extreme, risk = (entry - stop) * s; // the spread is paid once, as the cost
            if (risk > 0) {
              const pools = live.filter(l => l.side === s && (l.price - entry) * s >= risk).map(l => l.price);
              const target = pools.length ? (s > 0 ? Math.min(...pools) : Math.max(...pools)) : entry + s * 2 * risk;
              pos = { side: s, i: at, t: exec[at][T], entry, stop, target, risk, cost: sp / risk, level: setup.level, sweepT: setup.t, bosT: exec[setup.k][T], gap: g, zone: g.label || "FVG", shift: setup.shift || "BOS", entry_mode: o.entry };
              events.push({ t: exec[at][T], kind: "entry", side: s, price: entry, stop, target, label: `${s > 0 ? "long" : "short"} after ${setup.level}${o.zones === "all" ? ` (${setup.shift}, ${g.label})` : ""}` });
              if (at === i && (s > 0 ? b[L] <= stop : b[H] >= stop)) { trades.push({ ...pos, exit: stop, exitT: t, why: "stop", r: -1 - pos.cost }); pos = null; } // filled and stopped in one bar
            }
            setup = null;
          }
        }
      }
      // Liquidity taken this bar: a close back inside is a sweep, a close through it just takes it away.
      const took = live.filter(l => (l.side > 0 ? b[H] > l.price : b[L] < l.price));
      if (took.length) {
        live = live.filter(l => !took.includes(l));
        const swept = took.filter(l => (l.side > 0 ? b[C] < l.price : b[C] > l.price));
        const sides = new Set(swept.map(l => l.side));
        if (swept.length && sides.size === 1 && !pos && (!win || (n.min >= win[0] && n.min < win[1]))) {
          const l = swept.reduce((a, z) => ((z.price - a.price) * z.side > 0 ? z : a)), s = -l.side, from = Math.max(0, i - o.lookback); // the furthest level taken
          const leg = exec.slice(from, i);
          if (leg.length) {
            const refI = from + leg.reduce((m, x, k) => ((s > 0 ? x[H] > leg[m][H] : x[L] < leg[m][L]) ? k : m), 0);
            setup = { side: s, i, t, stage: "sweep", level: l.label, levelPrice: l.price, extreme: s > 0 ? b[L] : b[H], ref: s > 0 ? exec[refI][H] : exec[refI][L], refI, from };
            // The latest gap the leg into the sweep left (against the trade): closing through it is an inverse FVG.
            for (let j = Math.max(2, from - o.lookback); j <= i; j++) { const a = exec[j - 2], z = exec[j]; if (s > 0 ? a[L] > z[H] : a[H] < z[L]) setup.ifvg = s > 0 ? { lo: z[H], hi: a[L] } : { lo: a[H], hi: z[L] }; }
            events.push({ t, kind: "sweep", side: s, price: l.price, extreme: setup.extreme, label: `swept ${l.label}` });
          }
        }
      }
    }
    return { trades, events, setup, pos, levels: live, step };
  };

  if (typeof module !== "undefined") module.exports = TD;
})(typeof window !== "undefined" ? window : globalThis);
