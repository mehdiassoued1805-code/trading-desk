// Forward test of experiment j's 1-hour trend follower on the TenTrade demo (trial
// "exp-j|trend_h1 forward 9 markets|from 2026-11-23"), the 9 markets where it held up in the replay.
// Once an hour, right after a 1-hour candle closes: a market with no trend trade gets one when its last
// closed candle signals (1% risk, stop 3 ATR away, no target); one with a trade gets its stop trailed to
// 3 ATR behind the best close since the entry, never loosened. The rule is scripts/experiment-trend.js's;
// the broker holds the stop. Its trades carry their own magic, so they never mix with the 5-minute alerts.
// Risk a trade: 1% from 2026-11-23, 2% from 2026-12-01 17:30 UTC (the user asked for bigger lots; 2% is the
// bridge's cap). TREND_RISK_PCT in .env overrides. No take-profit, by the tested rule: the trailed stop is the exit.
const RISK_PCT = 2;
const { lines, signal, RULES } = require("../experiment-trend");
const registry = require("../registry");

const MARKETS = ["USTEC.c", "JP225.c", "DE40.c", "HK50.c", "XAUUSD", "BTCUSD", "Ethereum", "Chainlink", "USDJPY"];
const MAGIC = 20261124, STALE_SEC = 2 * 3600;
const TRIAL = {
  id: "exp-j|trend_h1 forward 9 markets|from 2026-11-23", family: "forward",
  hypothesis: "Experiment j's 1-hour trend follower, which failed on all 18 markets but was positive in the replay on these 9, earns more than its spread on new data.",
  rule: "Exactly exp-j|trend_h1 (100-bar close breakout with EMA 50 over EMA 200, 3 ATR(14) stop trailed behind the best close, no target), on USTEC.c JP225.c DE40.c HK50.c XAUUSD BTCUSD Ethereum Chainlink USDJPY, live on the TenTrade MT5 demo from 2026-11-23, 1% risk a trade, magic 20261124.",
  metric: "Mean R a closed trade after spread and swap (profit / risk money at entry), from the demo's own fills.",
  threshold: "After 100+ closed trades: promising if the mean is above 0 with t of 2 or more; the PASS gate (300+, t 3+, Deflated Sharpe 0.95+) for anything beyond the demo. The 9 markets were chosen from the replay, so only these forward trades count.",
};

// bars: 1-hour [UTC sec, o, h, l, c, v, spread], maybe with the forming candle last. pos: the open trade
// ({ side, price, sl, time }) or null. Returns { open: { side, stopPct } }, { trail: sl } or {}.
function step(bars, pos, nowSec) {
  const closed = bars.at(-1)[0] + 3600 > nowSec ? bars.slice(0, -1) : bars, n = closed.length - 1;
  if (n < RULES.slow || nowSec - (closed[n][0] + 3600) > STALE_SEC) return {}; // too little history, or the market is shut
  const L = lines(closed);
  if (!pos) { const side = signal(L, n); return side ? { open: { side, stopPct: RULES.mult * L.A[n] / closed[n][4] } } : {}; }
  const since = closed.filter(b => b[0] + 3600 > pos.time).map(b => b[4]); // candles that closed after the entry
  const best = pos.side > 0 ? Math.max(pos.price, ...since) : Math.min(pos.price, ...since), sl = best - pos.side * RULES.mult * L.A[n];
  return (sl - pos.sl) * pos.side > 0 ? { trail: sl } : {};
}

// One hourly pass. bridge: runs scripts/mt5_bridge.py; send: a Telegram message; S: the alert job's state.
async function run({ bridge, env, send, say, S, nowSec }) {
  const hour = Math.floor(nowSec / 3600);
  if (S.trendHour === hour) return;
  registry.register(TRIAL);
  const P = await bridge(env, ["positions", JSON.stringify({ magic: MAGIC })]);
  if (!P.ok) return say(`trend test: ${P.reason}`);
  const F = await bridge(env, ["bars", JSON.stringify({ syms: MARKETS, count: 1500, tf: "H1" })], 180000);
  if (!F.ok) return say(`trend test: ${F.reason}`);
  S.trendHour = hour; S.trendOpen ||= {};
  if (!S.trendAnnounced) {
    await send(`🧪 Forward test started: the 1-hour trend follower on ${MARKETS.join(", ")}. Each trade risks 1%, has a stop 3 ATR away that moves up every hour, and no target. It failed on all 18 markets in the replay; these 9 were where it held up, so only new trades can say if it works.`);
    S.trendAnnounced = true;
  }
  for (const t of Object.keys(S.trendOpen)) if (!P.open.some(p => String(p.ticket) === t)) {
    const c = P.closed.find(x => String(x.ticket) === t);
    await send(c ? `${c.profit >= 0 ? "✅" : "❌"} Trend test closed ${c.symbol} at ${c.price}: ${c.profit >= 0 ? "+" : ""}${c.profit} on the demo.` : `Trend test: the ${S.trendOpen[t]} trade is no longer open.`);
    delete S.trendOpen[t];
  }
  const open = Object.fromEntries(P.open.map(p => [p.symbol, p])), stops = {};
  for (const sym of MARKETS) {
    const bars = F.markets[sym]?.bars;
    if (!bars?.length) continue;
    const s = step(bars, open[sym] || null, nowSec);
    if (s.trail != null) stops[open[sym].ticket] = s.trail;
    if (!s.open) continue;
    const req = { sym, side: s.open.side, stopPct: s.open.stopPct, targetPct: 0, riskPct: +env.TREND_RISK_PCT || RISK_PCT, magic: MAGIC, comment: "desk trend_h1", maxOpen: MARKETS.length };
    const r = await bridge(env, ["order", JSON.stringify(req)]);
    say(`trend test ${sym}: ${r.ok ? `placed ${r.lots} lots at ${r.price}, stop ${r.sl}` : `not placed, ${r.reason}`}`);
    if (r.ok) S.trendOpen[r.ticket] = sym;
    await send(`${s.open.side > 0 ? "📈 TREND LONG" : "📉 TREND SHORT"} ${sym} · 1-hour trend follower (forward test)\nWhy: closed at a ${RULES.look}-hour ${s.open.side > 0 ? "high with EMA 50 above EMA 200" : "low with EMA 50 below EMA 200"}\n` +
      (r.ok ? `MT5 demo: placed ${r.lots} lots at ${r.price}, stop ${r.sl} (3 ATR, moves up every hour), no target (ticket ${r.ticket}).` : `MT5 demo: not placed. ${r.reason}`));
  }
  if (Object.keys(stops).length) {
    const r = await bridge(env, ["trail", JSON.stringify({ magic: MAGIC, stops })]);
    say(`trend test stops: ${JSON.stringify(r.results || r.reason)}`);
  }
}

module.exports = { step, run, MARKETS, MAGIC };
