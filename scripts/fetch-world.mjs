// Fetch 60 days of real 5-minute bars for markets outside the US watchlist and
// put them on one common footing, so every market can run the same engine:
//  - time: bar k of a session gets the minute 09:30 + 5k, whatever the exchange's hours
//    (first 78 bars at most, the US session's length). Exchanges use their own
//    local session; 24-hour markets use the 09:30-16:00 New York window.
//  - price: scaled so the first close is 100. A 0.01 tick then means 0.01% everywhere.
import { writeFileSync, mkdirSync, readFileSync, existsSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "world");
const GROUPS = {
  "Europe stocks": { session: "local", symbols: ["ENI.MI", "ISP.MI", "UCG.MI", "RACE.MI", "STLAM.MI", "SAP.DE", "SIE.DE", "ALV.DE", "MC.PA", "TTE.PA", "AIR.PA", "SHEL.L", "AZN.L", "HSBA.L", "ASML.AS", "NESN.SW"] },
  "Asia stocks": { session: "local", symbols: ["7203.T", "6758.T", "9984.T", "8306.T", "0700.HK", "9988.HK", "0005.HK", "005930.KS"] },
  "Index futures": { session: "ny", symbols: ["ES=F", "NQ=F", "YM=F", "RTY=F"] },
  "Commodities": { session: "ny", symbols: ["GC=F", "SI=F", "CL=F", "NG=F", "HG=F"] },
  "Forex": { session: "ny", symbols: ["EURUSD=X", "GBPUSD=X", "USDJPY=X", "AUDUSD=X", "USDCHF=X"] },
  "Crypto": { session: "ny", symbols: ["BTC-USD", "ETH-USD", "SOL-USD", "BNB-USD", "XRP-USD"] },
};

const parts = tz => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const local = (fmt, sec) => {
  const p = Object.fromEntries(fmt.formatToParts(new Date(sec * 1000)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, mins: Number(p.hour) * 60 + Number(p.minute) };
};
const r2 = x => Math.round(x * 100) / 100;

const fileOf = sym => join(OUT, `${sym.replace(/[^A-Za-z0-9.-]/g, "_")}.json`);

async function fetchSymbol(sym, session) {
  const url = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=60d&interval=5m&includePrePost=false`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (trading-desk research)" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const r = (await res.json()).chart?.result?.[0];
  if (!r?.timestamp) throw new Error("no data");
  const q = r.indicators.quote[0];
  const fmt = parts(session === "ny" ? "America/New_York" : r.meta.exchangeTimezoneName);
  const raw = {};
  r.timestamp.forEach((ts, i) => {
    const { date, mins } = local(fmt, ts), o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i];
    if ([o, h, l, c].some(x => x == null)) return; // never fill gaps
    if (session === "ny" && (mins < 570 || mins > 955)) return;
    (raw[date] ||= []).push([mins, o, h, l, c, q.volume[i] ?? 0]);
  });
  // Skip half days, and today while its session is still running.
  const now = Date.now() / 1000, period = r.meta.currentTradingPeriod?.regular;
  const running = session === "local" && period && now >= period.start && now < period.end ? local(fmt, now).date : null;
  const dates = Object.keys(raw).sort().filter(d => raw[d].length >= 55 && d !== running);
  if (!dates.length) throw new Error("no full sessions");
  // Keep the stored scale and sessions: history grows and prices stay comparable.
  const file = fileOf(sym);
  const old = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  const scale = old?.scale ?? 100 / raw[dates[0]][0][4], days = { ...(old?.days || {}) };
  for (const d of dates) days[d] = raw[d].sort((a, b) => a[0] - b[0]).slice(0, 78)
    .map((b, k) => [570 + 5 * k, r2(b[1] * scale), r2(b[2] * scale), r2(b[3] * scale), r2(b[4] * scale), b[5]]);
  return { symbol: sym, timezone: r.meta.exchangeTimezoneName, currency: r.meta.currency, scale, days };
}

mkdirSync(OUT, { recursive: true });
const index = {};
for (const [group, { session, symbols }] of Object.entries(GROUPS)) {
  index[group] = [];
  for (const sym of symbols) {
    try {
      const d = await fetchSymbol(sym, session);
      writeFileSync(fileOf(sym) + ".tmp", JSON.stringify({ ...d, group }));
      renameSync(fileOf(sym) + ".tmp", fileOf(sym));
      const ds = Object.keys(d.days);
      index[group].push(sym);
      console.log(`${group.padEnd(14)} ${sym.padEnd(10)} ${String(ds.length).padStart(3)} sessions  ${String(Object.values(d.days)[0].length).padStart(2)} bars  ${d.timezone}`);
    } catch (e) { console.log(`${group.padEnd(14)} ${sym.padEnd(10)} FAILED ${e.message}`); }
    await new Promise(r => setTimeout(r, 350));
  }
}
// A failed instrument stays listed if an earlier run saved it.
const prev = existsSync(join(OUT, "index.json")) ? JSON.parse(readFileSync(join(OUT, "index.json"), "utf8")) : {};
for (const [g, list] of Object.entries(prev)) index[g] = [...new Set([...list, ...(index[g] || [])])];
writeFileSync(join(OUT, "index.json"), JSON.stringify(index));
