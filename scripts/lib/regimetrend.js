// Regime-filtered trend following (experiment ax): EMA 20/100 with a 200-day SMA regime filter and 2 ATR stops, on
// daily bars, long only unless cfg.short (shorts pay borrowBps a year on their value). Pure functions: data checks, indicators, the portfolio replay with its risk manager, and the
// report's metrics. Nothing here trades.
// A day, in order: (1) at the open, fill yesterday's orders, exits first; the risk manager resizes or rejects each entry
// at its fill price; (2) through the day, a stop is hit: an open below it fills at that open (gap), else at the stop,
// both less spread and slippage; (3) at the close, mark equity, check the daily-loss and drawdown limits, trail the
// stops, and queue tomorrow's orders from today's closed bar. An order with no bar the next day is cancelled.
// Bars: [date "YYYY-MM-DD", open, high, low, close, volume].
const DEFAULTS = { fast: 20, slow: 100, regime: 200, atrN: 14, stopAtr: 2, trailAtr: 2, riskPct: 0.005, maxSymPct: 0.2, maxTotPct: 0.6,
  dayLossPct: 0.015, maxDdPct: 0.06, warmup: 200, capital: 10000, commission: 0.005, minCommission: 1, halfSpreadBps: 1, slipBps: 2,
  maxGapDays: 7, regimeOn: true, stopsOn: true, sizing: "risk", short: false, borrowBps: 50, bearPct: 0, bearN: 252 };
// bearPct > 0: a short only in a bear market, a close at least bearPct under the highest close of the last bearN bars. // 0.5% a year to borrow an ETF: an assumption // sizing "equal": 1/n of equity a symbol (the plain MA benchmark)

const DAY = 86400000, days = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;

// Drops bad rows and keeps a list of why. A bar after a gap of more than maxGapDays is stale: no entry from it.
function validate(raw, { maxGapDays = DEFAULTS.maxGapDays } = {}) {
  const bars = [], issues = [];
  for (const b of raw) {
    const [d, o, h, l, c, v] = b, prev = bars.at(-1);
    const why = !/^\d{4}-\d{2}-\d{2}$/.test(d) ? "bad date" : ![o, h, l, c].every(x => Number.isFinite(x) && x > 0) ? "missing or non-positive price"
      : h < Math.max(o, c, l) || l > Math.min(o, c) ? "high/low outside the bar" : !(v >= 0) ? "bad volume"
      : prev && d === prev[0] ? "duplicate date" : prev && d < prev[0] ? "out of order" : null;
    if (why) { issues.push({ date: d, why }); continue; }
    const row = [d, o, h, l, c, v];
    if (prev && days(prev[0], d) > maxGapDays) { row.stale = true; issues.push({ date: d, why: `gap of ${days(prev[0], d)} days before it` }); }
    bars.push(row);
  }
  return { bars, issues };
}

const ema = (xs, n) => { const k = 2 / (n + 1), out = []; xs.forEach((x, i) => out.push(i ? x * k + out[i - 1] * (1 - k) : x)); return out; };
const sma = (xs, n) => { const out = []; let s = 0; xs.forEach((x, i) => { s += x - (i >= n ? xs[i - n] : 0); out.push(i >= n - 1 ? s / n : null); }); return out; };
// Wilder's ATR, seeded with the mean of the first n true ranges.
function atr(bars, n) {
  const tr = bars.map((b, i) => (i ? Math.max(b[2] - b[3], Math.abs(b[2] - bars[i - 1][4]), Math.abs(b[3] - bars[i - 1][4])) : b[2] - b[3])), out = [];
  tr.forEach((t, i) => out.push(i < n - 1 ? null : i === n - 1 ? tr.slice(0, n).reduce((a, x) => a + x, 0) / n : (out[i - 1] * (n - 1) + t) / n));
  return out;
}
function indicators(bars, cfg) {
  const c = bars.map(b => b[4]);
  const hi = cfg.bearPct > 0 ? c.map((_, i) => Math.max(...c.slice(Math.max(0, i - cfg.bearN + 1), i + 1))) : null;
  return { ef: ema(c, cfg.fast), es: ema(c, cfg.slow), sma: sma(c, cfg.regime), atr: atr(bars, cfg.atrN), hi };
}
// The strategy only signals; the risk manager decides. Signals read bar i, which has closed.
function signal(ind, bars, i, cfg) {
  const c = bars[i][4], up = ind.ef[i] > ind.es[i], down = ind.ef[i] < ind.es[i];
  const above = !cfg.regimeOn || (ind.sma[i] != null && c > ind.sma[i]), below = !cfg.regimeOn || (ind.sma[i] != null && c < ind.sma[i]);
  const bear = !(cfg.bearPct > 0) || c <= (1 - cfg.bearPct) * ind.hi[i];
  return { enter: up && above, exit: !up || !above, enterShort: !!cfg.short && down && below && bear, exitShort: !down || !below, bear };
}

// The spec's signal contract (Dec 9): one decision from completed bars, as strict JSON. It never sizes or orders;
// the risk manager decides. input: { symbol, timestamp, bars: [[time, o, h, l, c], ...] completed only, oldest first,
// position: { side: "FLAT"|"LONG"|"SHORT", entry, stop }, config }. Indicators are computed here from the bars.
// The spec says both "invalid data: HOLD" and "invalid data with a position: exit"; this takes the safe one of each:
// flat -> HOLD DATA_INVALID, in a position -> EXIT DATA_INVALID.
function decide(input) {
  const cfg = { ...DEFAULTS, ...(input?.config || {}) }, pos = input?.position || { side: "FLAT" }, side = pos.side || "FLAT";
  const out = (signal, codes, extra = {}) => ({ symbol: String(input?.symbol ?? ""), timestamp: String(input?.timestamp ?? ""), signal, position_side: side,
    data_valid: !codes.includes("DATA_INVALID"), atr: null, initial_stop_distance: null, next_stop_price: null, reason_codes: codes, ...extra });
  const bars = Array.isArray(input?.bars) ? input.bars : [];
  const bad = !["FLAT", "LONG", "SHORT"].includes(side) || (side !== "FLAT" && !(pos.stop > 0 && Number.isFinite(pos.stop))) || !bars.length
    || bars.some((b, i) => !Array.isArray(b) || ![1, 2, 3, 4].every(k => Number.isFinite(b[k]) && b[k] > 0) || b[2] < Math.max(b[1], b[3], b[4]) || b[3] > Math.min(b[1], b[4])
      || (i && !(Date.parse(b[0]) > Date.parse(bars[i - 1][0]))) || !Number.isFinite(Date.parse(b[0])));
  if (bad) return side === "LONG" ? out("EXIT_LONG", ["DATA_INVALID"]) : side === "SHORT" ? out("EXIT_SHORT", ["DATA_INVALID"]) : out("HOLD", ["DATA_INVALID"]);
  if (bars.length < Math.max(cfg.warmup, cfg.regime)) return out("HOLD", ["INSUFFICIENT_HISTORY"]);
  const ind = indicators(bars, cfg), i = bars.length - 1, b = bars[i], a = ind.atr[i], g = signal(ind, bars, i, cfg), atrOk = a > 0 && Number.isFinite(a);
  const k = cfg.stopAtr, base = { atr: atrOk ? a : null };
  if (side === "LONG") {
    const codes = [...(ind.ef[i] <= ind.es[i] ? ["EMA_FAST_AT_OR_BELOW_SLOW"] : []), ...(b[4] <= ind.sma[i] ? ["CLOSE_AT_OR_BELOW_SMA200"] : []),
      ...(b[1] <= pos.stop ? ["LONG_STOP_GAP"] : b[3] <= pos.stop ? ["LONG_STOP"] : [])];
    if (codes.length) return out("EXIT_LONG", codes, base);
    return out("HOLD", ["TREND_INTACT"], { ...base, next_stop_price: atrOk ? Math.max(pos.stop, b[4] - k * a) : pos.stop });
  }
  if (side === "SHORT") {
    const codes = [...(ind.ef[i] >= ind.es[i] ? ["EMA_FAST_AT_OR_ABOVE_SLOW"] : []), ...(b[4] >= ind.sma[i] ? ["CLOSE_AT_OR_ABOVE_SMA200"] : []),
      ...(b[1] >= pos.stop ? ["SHORT_STOP_GAP"] : b[2] >= pos.stop ? ["SHORT_STOP"] : [])];
    if (codes.length) return out("EXIT_SHORT", codes, base);
    return out("HOLD", ["TREND_INTACT"], { ...base, next_stop_price: atrOk ? Math.min(pos.stop, b[4] + k * a) : pos.stop });
  }
  if (!atrOk) return out("HOLD", ["ATR_INVALID"]);
  if (g.enter) return out("ENTER_LONG", ["EMA_FAST_ABOVE_SLOW", "CLOSE_ABOVE_SMA200"], { ...base, initial_stop_distance: k * a });
  if (g.enterShort) return out("ENTER_SHORT", ["EMA_FAST_BELOW_SLOW", "CLOSE_BELOW_SMA200"], { ...base, initial_stop_distance: k * a });
  const downtrend = ind.ef[i] < ind.es[i] && b[4] < ind.sma[i];
  return out("HOLD", [!downtrend ? "NO_SETUP" : !cfg.short ? "SHORTS_DISABLED" : !g.bear ? "NOT_BEAR_MARKET" : "NO_SETUP"], base);
}

const fillPx = (open, side, cfg) => open * (1 + (side === "buy" ? 1 : -1) * (cfg.halfSpreadBps + cfg.slipBps) / 1e4);
const fee = (qty, cfg) => (qty > 0 ? Math.max(cfg.minCommission, qty * cfg.commission) : 0);

// The risk manager's final say on an entry: whole shares within the risk, per-symbol, total-exposure and cash limits.
function sizeEntry({ equity, cash, exposure, px, atrNow, nSyms }, cfg) {
  const stopDist = cfg.stopAtr * atrNow;
  const want = cfg.sizing === "equal" ? (equity / nSyms) / px : Math.min((equity * cfg.riskPct) / stopDist, (equity * cfg.maxSymPct) / px);
  let qty = Math.floor(want), why = cfg.sizing === "equal" ? "equal weight" : (equity * cfg.riskPct) / stopDist <= (equity * cfg.maxSymPct) / px ? "risk 0.5%" : "20% per symbol";
  const roomTot = Math.floor(Math.max(0, (cfg.sizing === "equal" ? equity : equity * cfg.maxTotPct) - exposure) / px);
  if (roomTot < qty) { qty = roomTot; why = "total exposure"; }
  const roomCash = Math.floor(Math.max(0, cash - fee(qty, cfg)) / px);
  if (roomCash < qty) { qty = roomCash; why = "cash"; }
  return { qty: Math.max(0, qty), stop: px - stopDist, why: qty >= 1 ? why : `rejected: ${why}` };
}

// series: { SYM: bars }. Trades only on dates in [from, to]; indicators use all earlier bars (causal).
function backtest(series, userCfg = {}, { from = "0000", to = "9999" } = {}) {
  const cfg = { ...DEFAULTS, ...userCfg }, syms = Object.keys(series);
  const S = Object.fromEntries(syms.map(s => [s, { bars: series[s], ind: indicators(series[s], cfg), at: new Map(series[s].map((b, i) => [b[0], i])) }]));
  const dates = [...new Set(syms.flatMap(s => series[s].map(b => b[0])))].filter(d => d >= from && d <= to).sort();
  let cash = cfg.capital, peak = cfg.capital, dayStart = cfg.capital, halted = null, pauseLeft = 0, fees = 0, slip = 0, traded = 0, cancelled = 0;
  const pos = {}, last = {}, curve = [], trades = [], log = [];
  let orders = {};
  const value = () => cash + Object.entries(pos).reduce((a, [s, p]) => a + p.dir * p.qty * last[s], 0); // a short is a debt of its shares
  const exposure = () => Object.entries(pos).reduce((a, [s, p]) => a + p.qty * last[s], 0);
  const close = (s, d, px, ref, why) => {
    const p = pos[s], f = fee(p.qty, cfg); cash += p.dir * p.qty * px - f; fees += f; slip += Math.abs(ref - px) * p.qty; traded += p.qty * px;
    trades.push({ sym: s, side: p.dir > 0 ? "long" : "short", entryDate: p.date, entryPx: p.px, exitDate: d, exitPx: px, qty: p.qty, pnl: p.dir * p.qty * (px - p.px) - p.fees - f, ret: p.dir * (px / p.px - 1), why });
    delete pos[s];
  };
  for (const d of dates) {
    const today = syms.filter(s => S[s].at.has(d));
    // (1) the open: exits, then entries. Sizing uses equity at yesterday's close.
    const mark = value();
    for (const s of Object.keys(orders)) if (!today.includes(s)) { cancelled++; log.push({ d, s, why: "order cancelled: no bar" }); delete orders[s]; }
    for (const [s, o] of Object.entries(orders)) if (o.act === "exit" && pos[s]) { const b = S[s].bars[S[s].at.get(d)]; close(s, d, fillPx(b[1], pos[s].dir > 0 ? "sell" : "buy", cfg), b[1], o.why); }
    for (const [s, o] of Object.entries(orders)) {
      if (o.act !== "enter" || pos[s] || halted) continue;
      const b = S[s].bars[S[s].at.get(d)], px = fillPx(b[1], o.dir > 0 ? "buy" : "sell", cfg);
      const z = sizeEntry({ equity: mark, cash, exposure: exposure(), px, atrNow: o.atr, nSyms: syms.length }, cfg);
      if (z.qty < 1) { log.push({ d, s, why: z.why }); continue; }
      const f = fee(z.qty, cfg); cash -= o.dir * z.qty * px + f; fees += f; slip += Math.abs(px - b[1]) * z.qty; traded += z.qty * px;
      const stop = !cfg.stopsOn ? o.dir * -Infinity : o.dir > 0 ? z.stop : px + cfg.stopAtr * o.atr; // the stop is set from the real fill
      pos[s] = { dir: o.dir, qty: z.qty, px, date: d, stop, fees: f, sized: z.why };
    }
    orders = {};
    // (2) the day: stops
    for (const s of today) {
      const p = pos[s], b = S[s].bars[S[s].at.get(d)];
      if (!p || (p.dir > 0 ? b[3] > p.stop : b[2] < p.stop)) continue;
      const gap = p.dir > 0 ? b[1] <= p.stop : b[1] >= p.stop, ref = gap ? b[1] : p.stop;
      close(s, d, fillPx(ref, p.dir > 0 ? "sell" : "buy", cfg), ref, gap ? "stop (gap: filled at the open)" : "stop");
    }
    // (3) the close
    for (const s of today) last[s] = S[s].bars[S[s].at.get(d)][4];
    for (const [s, p] of Object.entries(pos)) if (p.dir < 0) { const f = (p.qty * last[s] * cfg.borrowBps) / 1e4 / 252; cash -= f; fees += f; p.fees += f; }
    const eq = value(); curve.push({ d, eq, invested: exposure() > 0 });
    peak = Math.max(peak, eq);
    if (pauseLeft > 0) pauseLeft--;
    if (!halted && eq < peak * (1 - cfg.maxDdPct)) { halted = "drawdown"; log.push({ d, why: `kill switch: drawdown ${((1 - eq / peak) * 100).toFixed(1)}% from the peak; trading off until reset by hand` }); }
    if (!halted && eq < dayStart * (1 - cfg.dayLossPct)) { pauseLeft = 2; log.push({ d, why: `daily loss ${((1 - eq / dayStart) * 100).toFixed(1)}%: everything out at the next open, no entries for a day` }); }
    dayStart = eq;
    for (const s of today) {
      const i = S[s].at.get(d), b = S[s].bars[i], ind = S[s].ind, p = pos[s];
      if (p && cfg.stopsOn && ind.atr[i] != null) p.stop = p.dir > 0 ? Math.max(p.stop, b[4] - cfg.trailAtr * ind.atr[i]) : Math.min(p.stop, b[4] + cfg.trailAtr * ind.atr[i]); // only ever tightened
      if (p && (halted || pauseLeft > 0)) { orders[s] = { act: "exit", why: halted ? "kill switch" : "daily loss" }; continue; }
      if (i < Math.max(cfg.warmup, cfg.regime, cfg.slow) - 1 || ind.atr[i] == null) continue; // warm-up
      const g = signal(ind, S[s].bars, i, cfg);
      if (p && (p.dir > 0 ? g.exit : g.exitShort)) orders[s] = { act: "exit", why: "signal" };
      else if (!p && (g.enter || g.enterShort) && !halted && !pauseLeft && !b.stale) orders[s] = { act: "enter", dir: g.enter ? 1 : -1, atr: ind.atr[i] }; // flat first: never a direct reversal
    }
  }
  const open = Object.entries(pos).map(([s, p]) => ({ sym: s, side: p.dir > 0 ? "long" : "short", entryDate: p.date, entryPx: p.px, qty: p.qty, mark: last[s], open: true }));
  return { cfg, curve, trades, open, log, fees, slip, traded, cancelled, halted };
}

// Buy and hold: the capital split evenly, each share bought at its symbol's first open in range, whole shares, costs paid once.
function buyHold(series, cfg0 = {}, { from = "0000", to = "9999" } = {}) {
  const cfg = { ...DEFAULTS, ...cfg0 }, syms = Object.keys(series), part = cfg.capital / syms.length;
  const legs = syms.map(s => { const bars = series[s].filter(b => b[0] >= from && b[0] <= to);
    if (!bars.length) return { qty: 0, left: part, at: new Map(), last: 0 }; // no bars yet (a fund not launched): its share stays cash
    const px = fillPx(bars[0][1], "buy", cfg);
    const qty = Math.floor((part - cfg.minCommission) / px); return { qty, left: part - qty * px - fee(qty, cfg), at: new Map(bars.map(b => [b[0], b[4]])), last: px }; });
  const dates = [...new Set(legs.flatMap(l => [...l.at.keys()]))].sort();
  return { curve: dates.map(d => ({ d, eq: legs.reduce((a, l) => { if (l.at.has(d)) l.last = l.at.get(d); return a + l.left + l.qty * l.last; }, 0), invested: true })), trades: [], fees: legs.reduce((a, l) => a + fee(l.qty, cfg), 0) };
}

const mean = xs => xs.reduce((a, x) => a + x, 0) / (xs.length || 1);
const sd = xs => { const m = mean(xs); return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, xs.length - 1)); };
// cashRate: date -> the cash benchmark's daily return (T-bills); missing dates count 0.
function metrics(run, cashRate = new Map(), capital = DEFAULTS.capital) {
  const c = run.curve; if (!c.length) return null;
  const eq = [capital, ...c.map(x => x.eq)], r = c.map((x, i) => eq[i + 1] / eq[i] - 1), ex = r.map((x, i) => x - (cashRate.get(c[i].d) || 0));
  const years = Math.max(days(c[0].d, c.at(-1).d) / 365.25, 1 / 365.25), end = eq.at(-1);
  let pk = capital, mdd = 0; for (const v of eq) { pk = Math.max(pk, v); mdd = Math.min(mdd, v / pk - 1); }
  const t = run.trades, win = t.filter(x => x.pnl > 0), loss = t.filter(x => x.pnl <= 0), gw = win.reduce((a, x) => a + x.pnl, 0), gl = -loss.reduce((a, x) => a + x.pnl, 0);
  const cagr = (end / capital) ** (1 / years) - 1, down = Math.sqrt(mean(ex.map(x => Math.min(x, 0) ** 2)));
  const worstDay = c[r.indexOf(Math.min(...r))];
  return { from: c[0].d, to: c.at(-1).d, end, totalReturn: end / capital - 1, cagr, vol: sd(r) * Math.sqrt(252), sharpe: sd(ex) > 1e-9 ? (mean(ex) / sd(ex)) * Math.sqrt(252) : null, // cash against cash has no Sharpe
    sortino: down > 1e-9 ? (mean(ex) / down) * Math.sqrt(252) : null, maxDd: mdd, calmar: mdd ? cagr / -mdd : null, trades: t.length, winRate: t.length ? win.length / t.length : null,
    profitFactor: gl ? gw / gl : null, avgTrade: t.length ? (gw - gl) / t.length : null, avgTradePct: t.length ? mean(t.map(x => x.ret)) : null,
    exposure: mean(c.map(x => (x.invested ? 1 : 0))), turnover: run.traded != null ? run.traded / mean(eq) / years : null, fees: run.fees ?? 0, slippage: run.slip ?? 0,
    worstDay: { date: worstDay.d, ret: Math.min(...r) }, worstTrade: t.length ? t.reduce((a, x) => (x.pnl < a.pnl ? x : a)) : null };
}
function monthly(curve, capital = DEFAULTS.capital) {
  const out = {}; let prev = capital, cur = null, val = capital;
  for (const x of curve) { const m = x.d.slice(0, 7); if (cur && m !== cur) { out[cur] = val / prev - 1; prev = val; } cur = m; val = x.eq; }
  if (cur) out[cur] = val / prev - 1;
  return out;
}

module.exports = { DEFAULTS, validate, ema, sma, atr, indicators, signal, decide, sizeEntry, fillPx, fee, backtest, buyHold, metrics, monthly };
