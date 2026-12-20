// Free news sources, no keys. Each one can fail without stopping anything: a
// failure means "unknown", which the desk shows as unknown rather than as all clear.
//   Economic calendar: Forex Factory's weekly JSON.   Earnings: Nasdaq's public calendar.
//   Headlines: Yahoo's search endpoint.
const fs = require("node:fs");
const path = require("node:path");
const { writeJson } = require("./store");
const { UA } = require("./feed");

const ROOT = path.join(__dirname, "..", "..");
const CAT = path.join(ROOT, "data", "catalysts");
const REGION = { USD: "us", EUR: "europe", GBP: "europe", CHF: "europe", JPY: "asia", CNY: "asia", HKD: "asia", KRW: "asia" };
const ny = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const parts = ms => {
  const p = Object.fromEntries(ny.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
};
const getJson = async (url, headers = {}) => {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json", ...headers }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

// The News and Catalysts agent's source for forex and macro news (the user's choice, Dec 3, 2026): Forex Factory's
// own weekly calendar export. forexfactory.com's pages sit behind a bot check, so they are not scraped.
// Every event of the week (all impacts and currencies, forecast and previous) goes to data/live/forexfactory.json
// for the terminal; the high-impact ones are written per New York date in the format the News agent already
// reads. Existing files keep their hand-gathered events.
async function refreshCalendar() {
  const rows = await getJson("https://nfs.faireconomy.media/ff_calendar_thisweek.json");
  writeJson(path.join(ROOT, "data", "live", "forexfactory.json"), { at: new Date().toISOString(), events: rows.flatMap(e => {
    const ms = Date.parse(e.date);
    return Number.isFinite(ms) ? [{ ts: Math.floor(ms / 1000), country: e.country, title: e.title, impact: e.impact, forecast: e.forecast || null, previous: e.previous || null }] : [];
  }) });
  const byDate = {};
  for (const e of rows) {
    const ms = Date.parse(e.date); if (!Number.isFinite(ms)) continue;
    const { date, time } = parts(ms);
    byDate[date] ||= []; // the day was checked, even if nothing on it is high impact
    if (e.impact !== "High" || !REGION[e.country]) continue;
    byDate[date].push({ time, name: `${e.country}: ${e.title}`, region: REGION[e.country], ts: Math.floor(ms / 1000), status: "scheduled", source: "Forex Factory weekly calendar" });
  }
  for (const [date, events] of Object.entries(byDate)) {
    const f = path.join(CAT, `${date}.json`);
    const old = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : { date, tickers: {}, ticker_note: "Earnings from Nasdaq's public calendar; headlines are shown but not scored" };
    const kept = (old.events || []).filter(x => x.source !== "Forex Factory weekly calendar");
    writeJson(f, { ...old, calendarChecked: true, gathered_at: new Date().toISOString(), events: [...kept, ...events] }, 2);
  }
  updateIndex();
  return Object.values(byDate).flat().length;
}

function updateIndex() {
  const dates = fs.readdirSync(CAT).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).map(f => f.slice(0, 10)).sort();
  writeJson(path.join(CAT, "index.json"), { dates });
}

// Which watchlist tickers report on a date. Returns { TICKER: "pre-market" | ... }.
async function earningsOn(date, tickers) {
  const j = await getJson(`https://api.nasdaq.com/api/calendar/earnings?date=${date}`);
  const out = {};
  for (const r of j.data?.rows || []) if (tickers.includes(r.symbol)) out[r.symbol] = String(r.time || "").replace("time-", "");
  return out;
}

// Latest headlines for one ticker. Shown to the user; never scored.
async function headlines(ticker, n = 3) {
  const j = await getJson(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(ticker)}&quotesCount=0&newsCount=${n}`);
  return (j.news || []).map(x => ({ title: x.title, publisher: x.publisher, link: x.link, at: x.providerPublishTime }));
}

module.exports = { refreshCalendar, earningsOn, headlines };
