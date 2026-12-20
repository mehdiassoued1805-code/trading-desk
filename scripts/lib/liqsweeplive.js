// Forward test of experiment av (scripts/experiment-liqsweep.js) on the TenTrade MT5 DEMO: the user's choice on Dec 5, 2026
// ("add the strategy ... in metatrader to test in live", demo account). The signal comes from Binance (15-minute candles and
// open interest, which MetaTrader does not have); the trade goes on the demo's BTCUSD / ETHUSD, or the "Bitcoin" / "Ethereum"
// weekend contracts when those are shut. This broker has no Solana. scripts/alerts.js calls run() every 5 minutes.
// The backtest's interim result was negative after fees: a forward test of a rule that has NOT passed, with fake money only.
const registry = require("../registry"), X = require("../experiment-liqsweep");

const MAGIC = 20261205, BAR = 900, HOLD = 3600, STOP = 0.03, LATE = 600; // seconds; LATE: give up on a bar 10 min after it closed
const MARKETS = { BTCUSDT: ["BTCUSD", "Bitcoin"], ETHUSDT: ["ETHUSD", "Ethereum"] };
const TRIAL = {
  id: "exp-av|liqsweep forward BTC ETH|from 2026-12-05", family: "forward",
  hypothesis: "Experiment av's rule (fade an estimated liquidation sweep for 1 h) earns more than its costs on new data, traded on a broker's CFD.",
  rule: "Every closed 15-minute Binance candle of BTCUSDT and ETHUSDT, once its open interest is published (within 10 min): experiment av's sideAt (95th percentile of the past 672 bars, liqEstimate defaults). Long after a long sweep, short after a short sweep, at the market on the TenTrade MT5 demo (BTCUSD/ETHUSD, else the weekend contracts Bitcoin/Ethereum), closed after 1 h (checked every 5 min); one trade per coin at a time. Magic 20261205. Added for the demo only: a 3% disaster stop sized to lose 1% of the balance.",
  metric: "Mean return a closed trade in % of the entry price, after the demo's spread, from its fills.",
  threshold: "After 100+ closed trades: promising if the mean is above 0 with t of 2 or more. Nothing beyond the demo without the user's yes, and not before exp-av's own verdict (data to 2027-01-31).",
};

// bars [{ t (ms), o, h, l, c }] closed 15-minute candles, oi [[ms, usd]], nowSec: what to do about the last closed bar.
// { bar, side: 1 | -1 | 0 } once its candle and open interest are in; { bar, wait } before that; { bar, skip } when too late.
function decide(bars, oi, nowSec) {
  const bar = Math.floor(nowSec / BAR) * BAR - BAR, ready = bars.at(-1)?.t === bar * 1000 && oi.at(-1)?.[0] >= (bar + BAR) * 1000;
  if (!ready) return nowSec - bar - BAR > LATE ? { bar, skip: "Binance had not published that candle's open interest 10 minutes after it closed" } : { bar, wait: true };
  return { bar, side: X.sideAt(X.shares(bars, oi), bars.length - 1) };
}
const hhmm = sec => new Date(sec * 1000).toISOString().slice(11, 16);

async function run({ bridge, env, say, send, S, nowSec }) {
  // Everything that matters goes to Telegram (the user asked, Dec 5); a failed message is logged and never stops the robot.
  const tell = async t => { try { await send(t); } catch (e) { say(`Liquidation sweep test, Telegram: ${e.message}`); } };
  const warn = async (key, t) => { S.liqWarn ||= {}; say(t); if (nowSec - (S.liqWarn[key] || 0) >= 6 * 3600) { S.liqWarn[key] = nowSec; await tell(`⚠️ ${t}`); } }; // the same problem at most every 6 h
  if (!S.liqHello) { S.liqHello = nowSec; await tell("🌊 Liquidation sweep test (exp-av) is running on the MT5 demo: BTC and ETH, checked after every 15-minute candle, out after 1 h. Its backtest has NOT passed; fake money only. You get a message for every trade, exit and problem; quiet bars send nothing."); }
  const P = await bridge(env, ["positions", JSON.stringify({ magic: MAGIC })]);
  if (!P.ok) return warn("bridge", `Liquidation sweep test: MetaTrader did not answer: ${P.reason}`);
  const due = P.open.filter(p => nowSec - p.time >= HOLD - 120); // the pass nearest the hour (passes are 5 minutes apart)
  if (due.length) {
    const r = await bridge(env, ["close", JSON.stringify({ magic: MAGIC, tickets: due.map(p => p.ticket) })]);
    const res = due.map(p => `${p.symbol} ${r.results?.[String(p.ticket)] || r.reason} (open profit ${p.profit})`).join(", ");
    say(`Liquidation sweep test: closed after 1 h: ${res}`); await tell(`🌊 Liquidation sweep test: CLOSED after 1 h. ${res}.`);
  }
  S.liqDone ||= {};
  for (const [sym, names] of Object.entries(MARKETS)) {
    const bar = Math.floor(nowSec / BAR) * BAR - BAR;
    if (S.liqDone[sym] >= bar) continue;
    registry.register(TRIAL);
    let d; try { const { bars, oi } = await X.load(sym); d = decide(bars, oi, nowSec); } catch (e) { const t = `Liquidation sweep test ${sym}: no Binance data for the ${hhmm(bar)} UTC candle (${e.message})`; if (nowSec - bar - BAR > LATE) { S.liqDone[sym] = bar; await warn(`data|${sym}`, `${t}; that candle is skipped`); } else say(`${t}; retrying in 5 minutes`); continue; } // a one-off blip is retried quietly
    if (d.wait) continue;
    S.liqDone[sym] = bar;
    if (d.skip) { await warn(`late|${sym}`, `Liquidation sweep test ${sym}: the ${hhmm(bar)} UTC candle was skipped: ${d.skip}`); continue; }
    if (!d.side) continue;
    if (P.open.some(p => names.includes(p.symbol) && !due.includes(p))) { const t = `🌊 Liquidation sweep test: ${d.side > 0 ? "buy" : "sell"} signal on ${sym.replace("USDT", "")} after the ${hhmm(bar)} UTC candle, not taken: the last trade is still open (one at a time, as in the backtest).`; say(t); await tell(t); continue; }
    let r;
    for (const name of names) { // the weekday contract first; the weekend one when it is shut
      r = await bridge(env, ["order", JSON.stringify({ sym: name, side: d.side, stopPct: STOP, targetPct: 0, riskPct: +env.LIQ_RISK_PCT || 1, magic: MAGIC, comment: "desk liqsweep", maxOpen: 2 })]);
      if (r.ok || !/no live price|cannot be traded/i.test(r.reason || "")) break;
    }
    const what = d.side > 0 ? "BUY (fading a sweep of estimated long liquidations)" : "SELL (fading a sweep of estimated short liquidations)";
    say(`Liquidation sweep test ${sym} ${hhmm(bar)}: ${what}: ${r.ok ? `${r.symbol} ${r.lots} lots at ${r.price}` : `not placed, ${r.reason}`}`);
    await tell(`🌊 Liquidation sweep test (exp-av, not passed, demo only): ${what} ${sym.replace("USDT", "")} after the ${hhmm(bar)} UTC candle. Out in 1 h.\n` +
      (r.ok ? `MT5 demo: ${r.symbol} ${r.lots} lots at ${r.price}, disaster stop ${r.sl} (3%).` : `MT5 demo: not placed. ${r.reason}`));
  }
}

module.exports = { decide, run, MAGIC, MARKETS, TRIAL };
