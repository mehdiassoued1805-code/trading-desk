// Daily-bar swing trades for experiment f: wider stops, longer holds. Replay only: it
// reads saved daily bars and returns simulated trades. Long only (the cost model has no
// borrow fee for shorts). Every setup shares one trade template, so only the entry differs:
//   Signal   read at a day's close; the stock must have 200 earlier sessions and close above $5.
//   Entry    the next session's open, plus a tick.
//   Stop     2 x the 14-day ATR below the entry. A session that opens below it exits at that open.
//   Exit     the stop, the setup's own exit at a close, or the close of the 5th session held.
// Setups, with the parameters their authors published (nothing here was tuned):
//   breakout20     the close is above every close of the 20 sessions before it
//   rsi2_pullback  close above the 200-day average and 2-day RSI below 10; out on the first
//                  close above the 5-day average (Connors)
//   any_day        no filter: every stock, every day. The yardstick for the other two.
// bars: [{ date, o, h, l, c }], oldest first.
const ATR_N = 14, STOP_ATR = 2, MAX_HOLD = 5, WARMUP = 200, MIN_PRICE = 5, TICK = 0.01;
const r2 = x => Math.round(x * 100) / 100;

// Everything a signal may read at each day's close. Nothing looks ahead.
function indicators(bars) {
  const n = bars.length, c = bars.map(b => b.c), pre = [0];
  for (const v of c) pre.push(pre.at(-1) + v);
  const sma = (k, i) => (i + 1 >= k ? (pre[i + 1] - pre[i + 1 - k]) / k : null);
  const tr = bars.map((b, i) => (i ? Math.max(b.h - b.l, Math.abs(b.h - c[i - 1]), Math.abs(b.l - c[i - 1])) : b.h - b.l)), atr = Array(n).fill(null), rsi2 = Array(n).fill(null);
  let s = 0, up = 0, down = 0;
  for (let i = 0; i < n; i++) {
    s += tr[i]; if (i >= ATR_N) s -= tr[i - ATR_N];
    if (i >= ATR_N) atr[i] = s / ATR_N; // the first bar's range has no earlier close, so it is left out
    if (!i) continue;
    const d = c[i] - c[i - 1]; // Wilder's 2-day RSI
    up = (up + Math.max(d, 0)) / 2; down = (down + Math.max(-d, 0)) / 2;
    if (i >= 2) rsi2[i] = up + down === 0 ? 50 : 100 * up / (up + down);
  }
  return { c, atr, rsi2, sma };
}

const SETUPS = {
  breakout20: { signal: (k, i) => { for (let j = i - 20; j < i; j++) if (k.c[j] >= k.c[i]) return false; return true; } },
  rsi2_pullback: { signal: (k, i) => k.c[i] > k.sma(200, i) && k.rsi2[i] < 10, exit: (k, i) => k.c[i] > k.sma(5, i) },
  any_day: { signal: () => true, overlap: true }, // a yardstick, not a book: every day is its own trade
};

// The trade entered at the open after signal day i, or null when it cannot be planned or finished.
function trade(bars, k, i, exitRule) {
  const first = bars[i + 1];
  if (!first || k.atr[i] == null) return null;
  const entry = r2(first.o + TICK), stop = r2(entry - STOP_ATR * k.atr[i]), risk = entry - stop;
  if (!(risk >= 2 * TICK) || stop <= 0) return null;
  const done = (px, j, exitReason) => { const exit = r2(px - TICK); return { side: 1, entry, stop, exit, exitReason, date: first.date, exitDate: bars[j].date, held: j - i, last: j, r: r2((exit - entry) / risk) }; };
  for (let j = i + 1; j <= i + MAX_HOLD; j++) {
    const b = bars[j];
    if (!b) return null; // the record ends before the trade does
    if (j > i + 1 && b.o <= stop) return done(b.o, j, "stop"); // gapped through the stop overnight
    if (b.l <= stop) return done(stop, j, "stop");
    if (j === i + MAX_HOLD || exitRule?.(k, j)) return done(b.c, j, "eos");
  }
  return null;
}

// Every trade of one setup on one stock. A book holds one position in a stock at a time.
function run(bars, setup) {
  const S = SETUPS[setup], k = indicators(bars), out = [];
  let busyUntil = -1;
  for (let i = WARMUP; i < bars.length - 1; i++) {
    if ((!S.overlap && i < busyUntil) || !(k.c[i] > MIN_PRICE) || !S.signal(k, i)) continue;
    const t = trade(bars, k, i, S.exit);
    if (!t) continue;
    busyUntil = t.last; // the next signal may come on the exit day's close
    out.push(t);
  }
  return out;
}

// The Monday of a date's week: trades entered in one week overlap, so the week is the independent unit.
const weekOf = date => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7); return d.toISOString().slice(0, 10); };
const barsOf = days => Object.keys(days).sort().map(date => { const [o, h, l, c] = days[date]; return { date, o, h, l, c }; });

module.exports = { SETUPS, indicators, trade, run, weekOf, barsOf, MAX_HOLD, STOP_ATR };
