// Forward test of Connors' RSI(2) on the TenTrade demo's index CFDs (experiment w, the one idea that passed its
// registered test on Nov 30: 360 trades, +0.37% a trade after spread and swap, both halves positive, t 3.88; and
// +0.43% before costs against +0.18% for any day above the 200-day average held as long).
// Checked every hour; acts once per daily candle: above SMA200 with RSI(2) < 10 buys at the market, a close above
// SMA5 sells at the market. The tested rule has no stop: a stop 10% away guards against a crash, sized so it
// would lose 1% of the balance (a position of about 10% of the account). Its own magic, 20261127.
const { rsiSeries } = require("../experiment-ideas");
const registry = require("../registry");

const MARKETS = ["US500.c", "USTEC.c", "DJ30.c", "DE40.c", "JP225.c", "HK50.c", "ES35.c"];
const MAGIC = 20261127, DAY = 86400;
const TRIAL = {
  id: "exp-w|rsi2 forward 7 indices|from 2026-11-30", family: "forward",
  hypothesis: "Connors' RSI(2) on index CFDs, which passed experiment w on past data, earns more than its costs on new data.",
  rule: "Exactly exp-w|rsi2|D1 on US500.c USTEC.c DJ30.c DE40.c JP225.c HK50.c ES35.c, live on the TenTrade MT5 demo from 2026-11-30 (magic 20261127): after a daily candle closes above its SMA200 with Wilder RSI(2) < 10, buy at the market; after a daily close above SMA5, sell at the market. Added for the live demo only: a 10% disaster stop, sized to lose 1% of the balance.",
  metric: "Mean return a closed trade in % of the entry price, after spread and swap, from the demo's fills.",
  threshold: "After 100+ closed trades: promising if the mean is above 0 with t of 2 or more; the PASS gate for anything beyond the demo.",
};
const sma = (c, n, i) => (i + 1 >= n ? c.slice(i + 1 - n, i + 1).reduce((s, x) => s + x, 0) / n : null);

// Daily bars [UTC sec, o, h, l, c, ...], maybe with today's forming candle last; pos: the open trade or null.
// Returns { buy: true }, { close: true } or {}, and the candle it was decided on.
function decide(raw, pos, nowSec) {
  const closed = raw.length && raw.at(-1)[0] + DAY > nowSec ? raw.slice(0, -1) : raw, i = closed.length - 1;
  if (i < 200) return {};
  const c = closed.map(b => b[4]), rsi = rsiSeries(c)[i], t = closed[i][0];
  if (pos) return c[i] > sma(c, 5, i) ? { close: true, t, rsi } : { t, rsi };
  return c[i] > sma(c, 200, i) && rsi < 10 ? { buy: true, t, rsi } : { t, rsi };
}

async function run({ bridge, env, say, send, S, nowSec }) {
  const hour = Math.floor(nowSec / 3600);
  if (S.rsi2Hour === hour) return;
  registry.register(TRIAL);
  const P = await bridge(env, ["positions", JSON.stringify({ magic: MAGIC })]);
  const D = await bridge(env, ["bars", JSON.stringify({ syms: MARKETS, count: 260, tf: "D1" })], 120000);
  if (!P.ok || !D.ok) return say(`RSI(2) test: ${P.reason || D.reason}`);
  S.rsi2Hour = hour; S.rsi2Done ||= {};
  for (const sym of MARKETS) {
    const raw = D.markets[sym]?.bars, pos = P.open.find(p => p.symbol === sym);
    if (!raw?.length) continue;
    const d = decide(raw, pos || null, nowSec), key = `${sym}|${d.t}`;
    if (!d.t || S.rsi2Done[key]) continue; // acted on this candle already
    if (d.buy) {
      const r = await bridge(env, ["order", JSON.stringify({ sym, side: 1, stopPct: 0.1, targetPct: 0, riskPct: +env.MT5_RISK_PCT || 1, magic: MAGIC, comment: "desk rsi2", maxOpen: MARKETS.length })]);
      say(`RSI(2) test ${sym}: ${r.ok ? `bought ${r.lots} lots at ${r.price}` : `not placed, ${r.reason}`}`);
      if (r.ok || !/no live price|market closed/i.test(r.reason || "")) S.rsi2Done[key] = nowSec; // a closed market is tried again next hour
      await send(`📊 RSI(2) test: BUY ${sym} - RSI(2) ${d.rsi.toFixed(1)} under 10, above its 200-day average. Out after a daily close above the 5-day average.\n` +
        (r.ok ? `MT5 demo: bought ${r.lots} lots at ${r.price}, disaster stop ${r.sl} (10%).` : `MT5 demo: not placed. ${r.reason}`));
    } else if (d.close) {
      const r = await bridge(env, ["close", JSON.stringify({ magic: MAGIC, tickets: [pos.ticket] })]), res = r.results?.[String(pos.ticket)] || r.reason;
      say(`RSI(2) test ${sym}: exit ${res}`);
      if (/^closed/.test(res)) { S.rsi2Done[key] = nowSec; await send(`📊 RSI(2) test: SOLD ${sym} - closed above its 5-day average. ${res}, open profit was ${pos.profit}.`); }
    }
  }
  for (const k in S.rsi2Done) if (nowSec - S.rsi2Done[k] > 30 * DAY) delete S.rsi2Done[k];
}

module.exports = { decide, run, MARKETS, MAGIC };
