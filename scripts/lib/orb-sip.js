// The 5-minute opening range breakout on "Stocks in Play", after Zarattini, Barbon and
// Aziz (2024). Replay only: it reads saved 5-minute bars and returns simulated trades.
//   Stocks in Play, each day: opening price above $5, 14-day average volume of 1M shares
//   or more, 14-day ATR above $0.50, and the first 5-minute bar's volume at least 100% of
//   its own 14-day average. Rank by that relative volume and keep the top 20.
//   Trade: the direction of the first 5-minute candle (none if it closed flat). Enter on a
//   stop order at that candle's high (long) or low (short). Stop 10% of the ATR from the
//   entry. Otherwise hold to the close.
// Bars are [minute, open, high, low, close, volume]; the first bar of a session is minute 570.
const O = 1, H = 2, L = 3, C = 4, V = 5, TICK = 0.01, N = 14;
const r2 = x => Math.round(x * 100) / 100;
const avg = a => a.reduce((s, x) => s + x, 0) / a.length;

// What is known about one stock before the open of `date`, from the 14 sessions before it.
function before(days, date) {
  const ds = Object.keys(days).filter(d => d < date).sort().slice(-(N + 1));
  if (ds.length < N + 1) return null;
  const daily = ds.map(d => { const b = days[d]; return { first: b[0][0] === 570 ? b[0][V] : null, vol: b.reduce((s, x) => s + x[V], 0), high: Math.max(...b.map(x => x[H])), low: Math.min(...b.map(x => x[L])), close: b.at(-1)[C] }; });
  const last = daily.slice(1), firsts = last.map(d => d.first).filter(v => v != null);
  const tr = last.map((d, i) => Math.max(d.high - d.low, Math.abs(d.high - daily[i].close), Math.abs(d.low - daily[i].close)));
  return { atr: avg(tr), avgVol: avg(last.map(d => d.vol)), avgFirst: firsts.length ? avg(firsts) : null };
}

// pool: [{ symbol, days }]. Returns the day's Stocks in Play, most active first.
function stocksInPlay(pool, date, top = 20) {
  const out = [];
  for (const x of pool) {
    const bars = x.days[date], k = bars?.[0]?.[0] === 570 ? before(x.days, date) : null;
    if (!k || !k.avgFirst) continue;
    const rvol = bars[0][V] / k.avgFirst;
    if (bars[0][O] > 5 && k.avgVol >= 1e6 && k.atr > 0.5 && rvol >= 1) out.push({ symbol: x.symbol, rvol, atr: k.atr });
  }
  return out.sort((a, b) => b.rvol - a.rvol).slice(0, top);
}

// One stock, one day. Returns null when there is no trade.
// Five-minute bars cannot show whether a stop touched on the entry bar came before or
// after the entry, so there are two readings:
//   cautious  it counts if the bar opened beyond the entry level (the whole bar is after
//             the entry) or closed back below the entry price
//   lenient   it counts only if the bar closed at or beyond the stop
function orbTrade(bars, atr, { cautious = true } = {}) {
  const first = bars[0], side = Math.sign(first[C] - first[O]);
  if (first[0] !== 570 || !side || !(atr > 0)) return null;
  const level = side > 0 ? first[H] : first[L], beyond = (px, ref) => (px - ref) * side <= 0; // px is at or through ref, against the trade
  for (let i = 1; i < bars.length - 1; i++) {
    const b = bars[i];
    if ((side > 0 ? b[H] : b[L]) * side < level * side) continue;
    const gapped = (b[O] - level) * side >= 0, entry = r2((gapped ? b[O] : level) + side * TICK), stop = r2(entry - side * 0.1 * atr);
    if (Math.abs(entry - stop) < 2 * TICK) return null; // a stop inside two ticks is not a tradable plan
    const done = (px, k, reason) => { const exit = r2(px - side * TICK); return { side, entry, stop, exit, entryMin: b[0], exitMin: bars[k][0], exitReason: reason, r: r2((exit - entry) * side / Math.abs(entry - stop)) }; };
    const low = side > 0 ? b[L] : b[H];
    if (cautious ? beyond(low, stop) && (gapped || beyond(b[C], entry)) : beyond(b[C], stop)) return done(stop, i, "stop");
    for (let k = i + 1; k < bars.length; k++) {
      const x = bars[k];
      if (beyond(side > 0 ? x[L] : x[H], stop)) return done(beyond(x[O], stop) ? x[O] : stop, k, "stop"); // a gap through the stop exits at the open
    }
    return done(bars.at(-1)[C], bars.length - 1, "eos");
  }
  return null;
}

// Every trade of one universe over the dates. pick(date) -> [{ symbol, atr }] chooses the day's stocks.
function run(pool, dates, pick, opts) {
  const bySym = Object.fromEntries(pool.map(x => [x.symbol, x])), out = [];
  for (const date of dates) for (const s of pick(date)) {
    const t = orbTrade(bySym[s.symbol].days[date], s.atr, opts);
    if (t) out.push({ ...t, date, symbol: s.symbol, rvol: s.rvol ?? null });
  }
  return out;
}
// The fixed list traded every day, with the same ATR rule and no relative-volume filter.
const fixedList = (pool, symbols) => date => pool.filter(x => symbols.includes(x.symbol) && x.days[date]?.[0]?.[0] === 570)
  .map(x => ({ symbol: x.symbol, atr: before(x.days, date)?.atr })).filter(s => s.atr > 0);

module.exports = { before, stocksInPlay, orbTrade, run, fixedList };
