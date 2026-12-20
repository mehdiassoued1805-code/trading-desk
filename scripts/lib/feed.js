// Yahoo's 5-minute chart endpoint with timeouts, a shared pause after rate limits,
// row validation and health counters. Yahoo is unofficial and carries no stated
// delay, so its bars are only ever used for delayed paper simulation. When Yahoo fails, US stocks come from
// Alpaca's full-market bars instead (consolidated volume, as the desk's volume checks need, but 15 minutes late on
// the free plan, so the desk's freshness check marks them late). Alpaca's live feed is IEX alone: 1-12% of a bar's
// volume, too uneven to scale, so it is not used here.
const alpaca = require("./alpaca");
const lse = require("./lse");
const UA = "Mozilla/5.0 (trading-desk research)";
const health = { provider: "Yahoo chart (unofficial)", requests: 0, failures: 0, rateLimited: 0, droppedRows: 0, lastError: null, lastOk: null, pausedUntil: 0, fallbacks: 0, lastFallback: null };

async function chart(sym, TD, o = {}) {
  try { return await yahoo(sym, TD, o); } catch (e) {
    if (!/^[A-Z]{1,5}$/.test(sym) || !alpaca.hasKey()) throw e;
    const d = await fromAlpaca(sym, TD, o.now).catch(() => null); if (!d) throw e;
    health.fallbacks++; health.lastFallback = new Date().toISOString();
    return d;
  }
}

// The latest New York session's regular 5-minute bars from Alpaca (Yahoo's range=1d), with that day's hours as the period.
const nyDate = t => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(t * 1000));
const nyUnix = (date, mins) => { const noon = Date.parse(`${date}T12:00:00Z`) / 1000; return noon - lse.nyMins(noon) * 60 + mins * 60; };
async function fromAlpaca(sym, TD, now = () => Date.now() / 1000) {
  const t = now(), iso = s => new Date(s * 1000).toISOString();
  const all = lse.regular((await alpaca.bars(sym, iso(t - 5 * 86400), iso(t - 16 * 60), { feed: "sip" })).map(r => [r.ts, r.o, r.h, r.l, r.c, r.v]), 5);
  if (!all.length) return null;
  const day = nyDate(all.at(-1)[0]), raw = all.filter(r => nyDate(r[0]) === day && r[0] + 300 <= t).map(([ts, o, h, l, c, v]) => ({ ts, o, h, l, c, v }));
  const today = nyDate(t), wd = new Date(`${today}T12:00:00Z`).getUTCDay(), date = wd === 0 || wd === 6 ? day : today;
  const { rows, dropped } = TD.cleanRows(raw);
  health.droppedRows += dropped;
  return { rows, tz: "America/New_York", period: { start: nyUnix(date, 570), end: nyUnix(date, TD.usDay?.(date).early ? 780 : 960) }, dropped, source: "alpaca" };
}

async function yahoo(sym, TD, { range = "1d", now = () => Date.now() / 1000 } = {}) {
  if (Date.now() < health.pausedUntil) throw new Error(`${sym}: provider paused after a rate limit`);
  health.requests++;
  let res;
  try {
    res = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=${range}&interval=5m&includePrePost=false`,
      { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
  } catch (e) { fail(`${sym}: ${e.message}`); }
  if (res.status === 429) {
    health.rateLimited++;
    health.pausedUntil = Date.now() + 5 * 60 * 1000;
    fail(`${sym}: rate limited, pausing requests for 5 minutes`);
  }
  if (!res.ok) fail(`${sym}: HTTP ${res.status}`);
  const r = (await res.json()).chart?.result?.[0];
  if (!r) fail(`${sym}: no data`);
  const q = r.indicators?.quote?.[0] || {}, t = now(), raw = [];
  const periods = (r.meta.tradingPeriods || []).flat().filter(p => p && typeof p.start === "number");
  (r.timestamp || []).forEach((ts, i) => {
    // Only closed bars on the 5-minute grid inside trading hours.
    if (ts % 300 !== 0 || ts + 300 > t) return;
    if (periods.length && !periods.some(p => ts >= p.start && ts < p.end)) return;
    if ([q.open?.[i], q.high?.[i], q.low?.[i], q.close?.[i]].some(x => x == null)) return; // Yahoo leaves gaps as nulls; never fill them
    raw.push({ ts, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i], v: q.volume?.[i] ?? 0 });
  });
  const { rows, dropped } = TD.cleanRows(raw);
  health.droppedRows += dropped;
  health.lastOk = new Date().toISOString();
  return { rows, tz: r.meta.exchangeTimezoneName, period: r.meta.currentTradingPeriod?.regular, dropped };
}

function fail(message) {
  health.failures++;
  health.lastError = { at: new Date().toISOString(), message };
  throw new Error(message);
}

module.exports = { chart, health, UA };
