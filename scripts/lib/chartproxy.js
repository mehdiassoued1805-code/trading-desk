// Chart bars for the Chart Analysis and Futures pages, any interval from 1 minute to 1 month, plus the latest price for
// the 5-second bars. CME futures come from London Strategic Edge (history plus its live trade stream) while the stream
// covers the session; everything else, and futures when it doesn't, from Yahoo, then Alpaca (stocks, full market,
// 15 minutes late), then LSE history up to yesterday. Separate from feed.js so a rate limit here never pauses the desk's
// own 5-minute feed. Read-only: public prices in, JSON out. Nothing here places orders.
const lse = require("./lse");
const stream = require("./lsestream");
const alpaca = require("./alpaca");
const { sessionKey } = require("./futuresmath");
const UA = "Mozilla/5.0 (trading-desk research)";
// interval -> [Yahoo interval, range]. 4h is built on the page from 1h bars.
const PLAN = { "1m": ["1m", "5d"], "5m": ["5m", "1mo"], "15m": ["15m", "1mo"], "1h": ["60m", "3mo"], "4h": ["60m", "6mo"], "1d": ["1d", "2y"], "1wk": ["1wk", "10y"], "1mo": ["1mo", "max"] };
const SYMBOL = /^[A-Z0-9.^=-]{1,12}$/;
const cache = new Map();
let pausedUntil = 0;

const RANGES = ["5d", "1mo", "3mo", "6mo", "1y", "2y", "5y", "10y", "max"];
// range (optional) overrides the plan's history, e.g. 10 years of daily bars for the Futures page's regime and baseline.
async function yahoo(symbol, interval, range) {
  if (!SYMBOL.test(symbol || "")) return { error: "bad symbol" };
  const plan = PLAN[interval]; if (!plan) return { error: "bad interval" };
  if (range != null && !RANGES.includes(range)) return { error: "bad range" };
  const span = range || plan[1], key = `${symbol}|${interval}|${span}`, hit = cache.get(key);
  if (hit && Date.now() - hit.at < 4000) return hit.data; // the page polls every 5 s; one Yahoo call per 4 s at most
  if (Date.now() < pausedUntil) return hit?.data ?? { error: "Yahoo rate limit: paused for a minute" };
  try {
    const res = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${span}&interval=${plan[0]}&includePrePost=false`,
      { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) });
    if (res.status === 429) { pausedUntil = Date.now() + 60000; return hit?.data ?? { error: "Yahoo rate limit: paused for a minute" }; }
    if (!res.ok) return hit?.data ?? { error: `Yahoo HTTP ${res.status}` };
    const r = (await res.json()).chart?.result?.[0];
    if (!r) return { error: "no data" };
    const q = r.indicators?.quote?.[0] || {}, out = [];
    (r.timestamp || []).forEach((t, i) => {
      if ([q.open?.[i], q.high?.[i], q.low?.[i], q.close?.[i]].some(x => x == null)) return; // Yahoo leaves gaps as nulls; never fill them
      out.push([t, q.open[i], q.high[i], q.low[i], q.close[i], q.volume?.[i] ?? 0]);
    });
    const m = r.meta || {};
    const data = { symbol, interval, bars: out, price: m.regularMarketPrice ?? null, volume: m.regularMarketVolume ?? null, priceTime: m.regularMarketTime ?? null,
      prevClose: m.chartPreviousClose ?? m.previousClose ?? null, period: m.currentTradingPeriod?.regular ?? null, fetchedAt: Date.now() };
    cache.set(key, { at: Date.now(), data });
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return data;
  } catch (e) { return hit?.data ?? { error: e.message }; }
}

// A CME future from LSE: its history files up to yesterday plus the stream's bars since, or null when the stream missed
// part of the sessions since (desk started mid-session, a disconnect) so the caller uses Yahoo instead.
const STEP = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 3600, "1d": "day" };
async function liveLse(symbol, interval, range) {
  if (!STEP[interval] || !stream.WANT.includes(symbol) || (range != null && !RANGES.includes(range))) return null;
  const after = new Date(Date.now() - 864e5).toISOString().slice(0, 10), live = stream.barsAfter(symbol, after, STEP[interval]);
  if (!live) return null;
  const h = await lse.chartBars(symbol, interval, range || PLAN[interval][1]); if (!h) return null;
  const first = live[0]?.[0] ?? Infinity, all = [...h.bars.filter(b => b[0] < first), ...live], now = sessionKey(Date.now());
  const L = stream.last(symbol), prev = all.findLast(b => sessionKey(b[0] * 1000) < now);
  return { ...h, bars: all, price: L?.price ?? all.at(-1)[4], priceTime: L?.t ?? null, prevClose: prev?.[4] ?? null, source: "lse-live", note: null };
}

// Stocks when Yahoo fails: Alpaca's full-market bars, which the free plan serves up to 15 minutes ago.
const ATF = { "1m": "1Min", "5m": "5Min", "15m": "15Min", "1h": "1Hour", "4h": "1Hour", "1d": "1Day", "1wk": "1Week", "1mo": "1Month" };
const ADAYS = { "5d": 7, "1mo": 31, "3mo": 92, "6mo": 183, "1y": 366, "2y": 731, "5y": 1827, "10y": 3653, max: 3653 };
async function viaAlpaca(symbol, interval, span) {
  if (!/^[A-Z]{1,5}$/.test(symbol) || !alpaca.hasKey()) return null;
  const iso = ms => new Date(ms).toISOString(), now = Date.now();
  const rows = await alpaca.bars(symbol, iso(now - ADAYS[span] * 864e5), iso(now - 16 * 6e4), { timeframe: ATF[interval], feed: "sip", adjustment: "all" });
  let out = rows.map(r => [r.ts, r.o, r.h, r.l, r.c, r.v]);
  if (/m$|h$/.test(interval)) out = lse.regular(out, { "1m": 1, "5m": 5, "15m": 15 }[interval] || 60);
  if (!out.length) return null;
  return { symbol, interval, bars: out, price: out.at(-1)[4], volume: null, priceTime: null, prevClose: null, period: null, fetchedAt: now, source: "alpaca",
    note: "Yahoo failed: Alpaca full-market bars, which the free plan serves up to 15 minutes ago" };
}

async function bars(symbol, interval, range) {
  try { const l = await liveLse(symbol, interval, range); if (l) return l; } catch { /* Yahoo below */ }
  const d = await yahoo(symbol, interval, range);
  if (!d.error || /^bad /.test(d.error)) return d;
  const errs = [d.error];
  try { const a = await viaAlpaca(symbol, interval, range || PLAN[interval][1]); if (a) return a; } catch (e) { errs.push(`Alpaca: ${e.message}`); }
  if (!lse.key()) return { error: errs.join("; ") };
  try { return (await lse.chartBars(symbol, interval, range || PLAN[interval][1])) || { error: errs.join("; ") }; } catch (e) { return { error: [...errs, `LSE: ${e.message}`].join("; ") }; }
}

module.exports = { bars, yahoo, PLAN };
