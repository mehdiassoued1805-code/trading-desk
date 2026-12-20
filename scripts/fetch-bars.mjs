// Fetch real 5-minute OHLCV bars from Yahoo Finance's public chart endpoint
// (unofficial, no key) and write one compact file per ticker to data/bars/.
// Only completed regular sessions (last bar at 15:55 ET) are kept.
import { writeFileSync, mkdirSync, readFileSync, existsSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// --out=<folder under data/> writes somewhere else (the experiments' stock pool), goes
// slower and stops at the first rate limit, so a big pull cannot starve the live desk.
// --daily fetches ten years of daily bars instead (the swing experiment): days[date] = [open, high, low, close, volume].
const ARGS = process.argv.slice(2).filter(a => !a.startsWith("--")), POOL = process.argv.find(a => a.startsWith("--out="))?.slice(6), DAILY = process.argv.includes("--daily");
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "data", POOL || "bars");
const TICKERS = ARGS.length ? ARGS : [
  "SPY", "QQQ",
  "AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO",
  "JPM", "BAC", "XOM", "PLTR", "COIN", "UBER", "MU", "INTC", "SMCI", "MARA",
];

const nyParts = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function nyTime(epochSec) {
  const p = Object.fromEntries(nyParts.formatToParts(new Date(epochSec * 1000)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, mins: Number(p.hour) * 60 + Number(p.minute) };
}

const r2 = x => Math.round(x * 100) / 100;

// Yahoo serves 60 days. Sessions already on disk are kept, so history grows instead
// of rolling, and a bad response can never shrink it.
const fileOf = sym => join(OUT, `${sym}.json`);
const oldDays = sym => { try { return existsSync(fileOf(sym)) ? JSON.parse(readFileSync(fileOf(sym), "utf8")).days || {} : {}; } catch { return {}; } };

async function fetchTicker(sym) {
  const url = `https://query2.finance.yahoo.com/v8/finance/chart/${sym}?range=60d&interval=5m&includePrePost=false`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (trading-desk research)" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${sym}: HTTP ${res.status}`);
  const j = await res.json();
  const r = j.chart?.result?.[0];
  if (!r) throw new Error(`${sym}: ${JSON.stringify(j.chart?.error)}`);
  const q = r.indicators.quote[0];
  const days = {};
  r.timestamp.forEach((ts, i) => {
    const { date, mins } = nyTime(ts);
    if (mins < 570 || mins > 955) return; // regular session bars 09:30..15:55
    const o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i], v = q.volume[i];
    if ([o, h, l, c].some(x => x == null)) return; // Yahoo leaves gaps as nulls; never fill them
    (days[date] ||= []).push([mins, r2(o), r2(h), r2(l), r2(c), v ?? 0]);
  });
  const complete = {};
  for (const [d, bars] of Object.entries(days)) {
    bars.sort((a, b) => a[0] - b[0]);
    if (bars.at(-1)[0] === 955 && bars.length >= 70) complete[d] = bars;
  }
  return {
    symbol: sym,
    source: "Yahoo Finance chart API (query2.finance.yahoo.com/v8/finance/chart), 5-minute bars, regular hours, unofficial and unadjusted",
    fetchedAt: new Date().toISOString(),
    timezone: "America/New_York",
    barFormat: ["minutesSinceMidnightET", "open", "high", "low", "close", "volume"],
    days: { ...oldDays(sym), ...complete },
  };
}

// Split-adjusted, not dividend-adjusted. Today's bar may be unfinished, so it is left out.
async function fetchDaily(sym) {
  const res = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${sym}?range=10y&interval=1d`, { headers: { "User-Agent": "Mozilla/5.0 (trading-desk research)" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${sym}: HTTP ${res.status}`);
  const j = await res.json(), r = j.chart?.result?.[0];
  if (!r) throw new Error(`${sym}: ${JSON.stringify(j.chart?.error)}`);
  const q = r.indicators.quote[0], today = nyTime(Date.now() / 1000).date, days = {};
  r.timestamp.forEach((ts, i) => {
    const { date } = nyTime(ts), bar = [q.open[i], q.high[i], q.low[i], q.close[i]];
    if (date < today && bar.every(x => x != null && x > 0)) days[date] = [...bar.map(r2), q.volume[i] ?? 0];
  });
  return { symbol: sym, source: "Yahoo Finance chart API, daily bars, split-adjusted, dividends not added, unofficial", fetchedAt: new Date().toISOString(), barFormat: ["open", "high", "low", "close", "volume"], days: { ...oldDays(sym), ...days } };
}

mkdirSync(OUT, { recursive: true });
const summary = [];
for (const sym of TICKERS) {
  try {
    const data = await (DAILY ? fetchDaily : fetchTicker)(sym);
    writeFileSync(fileOf(sym) + ".tmp", JSON.stringify(data));
    renameSync(fileOf(sym) + ".tmp", fileOf(sym));
    const ds = Object.keys(data.days).sort();
    summary.push(`${sym.padEnd(5)} ${ds.length} days  ${ds[0]} .. ${ds.at(-1)}`);
  } catch (e) {
    summary.push(`${sym.padEnd(5)} FAILED ${e.message}`);
    if (POOL && e.message.includes("HTTP 429")) { summary.push("rate limited: stopped"); break; }
  }
  await new Promise(r => setTimeout(r, POOL ? 1200 : 400)); // be polite to the endpoint
}
console.log(summary.join("\n"));
