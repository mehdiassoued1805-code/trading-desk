// Years of 5-minute bars from London Strategic Edge for the backtest, in data/bars' own format
// ({ days: { date: [[minutesSinceMidnightET, o, h, l, c, v], ...] } }, regular session 9:30-16:00 New York) under data/lse/bars.
//   node scripts/lse-bars.js [--years 5] [SYMBOL ...]    node scripts/lse-bars.js --nightly   (what the desk runs, see nightly() below)
// A year a request. LSE charges every 1-minute row even for 5-minute candles (about 250,000 a ticker-year) and the free plan
// allows 12,500,000 a day, so the 22 tickers' 5 years take about two days: run it again after 00:00 UTC and it goes on where
// it stopped (a ticker whose file already covers the years only gets its new days).
// Read-only market data; the files stay on this PC (data/lse is gitignored: licensed data).
const fs = require("node:fs");
const path = require("node:path");
const lse = require("./lib/lse");

const ROOT = path.join(__dirname, "..");
const OUT = process.env.LSE_BARS_DIR || path.join(ROOT, "data", "lse", "bars"); // tests point it elsewhere
const TICKERS = ["SPY", "QQQ", "AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO", "JPM", "BAC", "XOM", "PLTR", "COIN", "UBER", "MU", "INTC", "SMCI", "MARA"];

const nyParts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
// UTC unix seconds -> { date: "YYYY-MM-DD" in New York, mins: minutes since midnight New York }
function ny(t) {
  const p = Object.fromEntries(nyParts.formatToParts(new Date(t * 1000)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, mins: +p.hour * 60 + +p.minute };
}

// Candle rows -> days of regular-session bars; a day missing more than a tenth of its 78 bars is left out (half days, gaps).
function toDays(rows) {
  const days = {};
  for (const r of rows) { const { date, mins } = ny(r[0]); if (mins >= 570 && mins < 960) (days[date] ||= []).push([mins, r[1], r[2], r[3], r[4], r[5]]); }
  for (const d of Object.keys(days)) if (days[d].length < 70) delete days[d];
  return days;
}

const day = (t, d) => new Date(t - d * 864e5).toISOString().slice(0, 10);

// The run stops for the UTC day before LSE's daily row limit, keeping RESERVE rows for the charts' LSE history
// (chartproxy/lse.chartBars) and research scripts. LSE's free /v3/estimate gives the rows a request will charge.
const RESERVE = 1_000_000;
const fits = (rows, cost, reserve = RESERVE) => rows.used_today + cost <= rows.per_day - reserve;
async function bars5m(sym, from, to) {
  const q = { market: "us_stocks", symbol: sym, timeframe: "5m", from, to, format: "csv" };
  const [est, u] = await Promise.all([lse.get("/v3/estimate", q), lse.usage()]), cost = est.measured_rows ?? est.rows ?? 0;
  if (!fits(u.rows, cost)) throw new Error(`stopped to keep ${RESERVE.toLocaleString("en-US")} LSE rows for the charts (used ${u.rows.used_today.toLocaleString("en-US")} of ${u.rows.per_day.toLocaleString("en-US")} today, this needs ${cost.toLocaleString("en-US")})`);
  return lse.candles("us_stocks", sym, "5m", from, to, { cache: false });
}
const outOfRows = e => /HTTP 429|LSE rows for the charts/.test(e.message);
const save = (file, sym, days) => fs.writeFileSync(file, JSON.stringify({ symbol: sym, source: "London Strategic Edge /v3/export, 5-minute candles, split-adjusted, regular hours", fetchedAt: new Date().toISOString(),
  timezone: "America/New_York", barFormat: ["minutesSinceMidnightET", "open", "high", "low", "close", "volume"], days }));

// -> { complete: every ticker covers the years up to yesterday, changed: some file got new days }
async function run(list = TICKERS, years = 5) {
  const today = Date.now(); let complete = true, changed = false;
  fs.mkdirSync(OUT, { recursive: true });
  for (const sym of list) {
    const file = path.join(OUT, `${sym}.json`);
    let old = null; try { old = JSON.parse(fs.readFileSync(file, "utf8")).days; } catch { /* no file yet */ }
    const ds = old ? Object.keys(old).sort() : [];
    // A file that already covers the years only gets the days since its last one. Its last day is asked for again: if LSE's
    // price for it moved (a split re-adjusted the history), the whole span is downloaded again.
    if (ds.length && ds[0] <= day(today, years * 365 - 7)) {
      if (ds.at(-1) >= day(today, 1)) { console.log(`${sym}: up to date, ${ds.length} days`); continue; }
      try {
        const add = toDays(await bars5m(sym, ds.at(-1), day(today, 1))), last = ds.at(-1);
        const same = add[last] && Math.abs(add[last].at(-1)[4] / old[last].at(-1)[4] - 1) < 0.01;
        if (same || !add[last]) {
          const n = Object.keys(add).filter(d => d > last).length; Object.assign(old, add); save(file, sym, old); changed ||= n > 0;
          console.log(`${sym}: +${n} days, ${Object.keys(old).length} in all`); continue;
        }
        console.log(`${sym}: prices re-adjusted since the last download (a split?), fetching all ${years} years again`);
      } catch (e) { console.log(`${sym} top-up: ${e.message}`); complete = false; if (outOfRows(e)) return { complete, changed }; continue; }
    }
    let rows = [], failed = false;
    for (let y = years; y >= 1; y--) {
      const from = day(today, y * 365), to = day(today, (y - 1) * 365 + 1);
      try { rows = rows.concat(await bars5m(sym, from, to)); } catch (e) { console.log(`${sym} ${from}..${to}: ${e.message}`); complete = false; if (outOfRows(e)) return { complete, changed }; failed = true; }
    }
    if (failed) continue; // a year is missing: leave the file as it was, a later run fetches the whole span again
    const days = toDays(rows), nd = Object.keys(days).sort(); save(file, sym, days); changed = true;
    console.log(`${sym}: ${nd.length} days ${nd[0] || "-"} .. ${nd.at(-1) || "-"}`);
  }
  return { complete, changed };
}

// --nightly (the desk's hourly review calls it): once a UTC day, after LSE's daily rows reset at 00:00 UTC, top up every
// ticker, then rerun the backtest (scripts/backtest.js) when new days came in. A day stopped by the row limit tries again
// next hour, and the day after. Without LSE_KEY it does nothing.
const STATE = path.join(ROOT, "data", "lse", "nightly.json");
async function nightly() {
  if (!lse.key()) return console.log("No LSE_KEY: nothing to do");
  let st = {}; try { st = JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { /* first night */ }
  const today = new Date().toISOString().slice(0, 10);
  if (st.done === today) return console.log(`Already done today (${today})`);
  const r = await run();
  if (r.changed || (r.complete && st.backtest !== today)) {
    const { execFileSync } = require("node:child_process");
    try { execFileSync(process.execPath, [path.join(__dirname, "backtest.js")], { cwd: ROOT, stdio: "inherit", timeout: 540000 }); st.backtest = today; } catch (e) { console.log(`Backtest failed: ${e.message}`); }
  }
  if (r.complete) st.done = today;
  st.at = new Date().toISOString(); st.complete = r.complete;
  fs.mkdirSync(path.dirname(STATE), { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(st));
}

async function main() {
  const a = process.argv.slice(2);
  if (a.includes("--nightly")) return nightly();
  const yi = a.indexOf("--years"), years = yi >= 0 ? Math.min(10, Math.max(1, +a[yi + 1] || 5)) : 5;
  const syms = a.filter((x, i) => !(yi >= 0 && i === yi + 1) && /^[A-Z.]{1,6}$/.test(x));
  await run(syms.length ? syms : TICKERS, years);
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { toDays, ny, run, fits, RESERVE };
