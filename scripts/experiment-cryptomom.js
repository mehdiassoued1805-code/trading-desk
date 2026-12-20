// Experiment af: weekly cross-sectional crypto momentum (Borri, Liu, Tsyvinski & Wu 2025, from the Dec 1
// research), on Binance USD-M perpetuals' public daily candles. Every Monday 00:00 UTC rank the coins by their
// 14-day return, go long the top fifth and short the bottom fifth with equal weights, hold a week.
// Cost: 0.05% taker fee on the traded side of every position change (Binance's base tier).
// shortcuts: funding is left out (it moves a weekly result by about ±0.1%); the coins are today's 30 most traded
// perpetuals, so coins that died or were delisted are missing (survivorship flatters momentum's short side
// least, its long side most); upgrade with a point-in-time universe before trusting any positive number.
//   node scripts/experiment-cryptomom.js            (downloads to data/cryptomom/, cached a day)
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { verdict } = require("./experiment-tjr");
const ROOT = path.join(__dirname, ".."), DIR = path.join(ROOT, "data", "cryptomom"), API = "https://fapi.binance.com";
const N = 30, LOOK = 14, FEE = 0.05, DAY = 86400;
const STABLE = /^(USDC|FDUSD|TUSD|BUSD|USDP|DAI|EUR|USDE)USDT$/;
const TRIAL = { id: "exp-af|crypto weekly momentum|top30 coin perps", family: "experiment",
  hypothesis: "Weekly cross-sectional momentum (Borri et al. 2025) earns more than taker fees on Binance's most traded perpetuals.",
  rule: "Today's 30 most traded USDT-M coin perpetuals (underlyingType COIN, no stablecoins, no tokenized stocks or commodities), daily closes; every Monday 00:00 UTC long the top fifth and short the bottom fifth by 14-day return, equal weights, held one week; 0.05% fee on each position change; funding left out.",
  metric: "Weekly long-short return in %, older and newer half by week, with t.",
  threshold: "Promising only if both halves have 100+ weeks and a mean above 0 and the newer half's t is 2 or more. One cell; promising earns a paper forward test only." };

const get = async url => { const r = await fetch(url, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`Binance ${r.status} for ${url}`); return r.json(); };
async function load() {
  const file = path.join(DIR, "daily.json"), today = new Date().toISOString().slice(0, 10);
  try { const c = JSON.parse(fs.readFileSync(file, "utf8")); if (c.day === today) return c; } catch { /* not cached */ }
  // Coins only: by late 2026 many of Binance's busiest perpetuals are stocks and commodities (TRADIFI_PERPETUAL).
  const info = await get(`${API}/fapi/v1/exchangeInfo`), coin = new Set(info.symbols.filter(s => s.contractType === "PERPETUAL" && s.underlyingType === "COIN" && s.status === "TRADING").map(s => s.symbol));
  const tick = await get(`${API}/fapi/v1/ticker/24hr`);
  const syms = tick.filter(t => coin.has(t.symbol) && t.symbol.endsWith("USDT") && !STABLE.test(t.symbol)).sort((a, b) => +b.quoteVolume - +a.quoteVolume).slice(0, N).map(t => t.symbol);
  const closes = {};
  for (const s of syms) { closes[s] = (await get(`${API}/fapi/v1/klines?symbol=${s}&interval=1d&limit=1500`)).map(k => [Math.floor(k[0] / 1000), +k[4]]); await new Promise(r => setTimeout(r, 150)); }
  const c = { day: today, syms, closes };
  fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(file, JSON.stringify(c));
  return c;
}

// Weekly results { t: Monday, r: %, cost, longs, shorts } from { sym: [[daySec, close]] }. from: first Monday kept.
function weeks(closes, from = 0) {
  const px = {}; for (const [s, rows] of Object.entries(closes)) px[s] = new Map(rows.map(([t, c]) => [t, c]));
  const days = [...new Set(Object.values(closes).flatMap(r => r.map(x => x[0])))].sort((a, b) => a - b);
  const mondays = days.filter(t => new Date(t * 1000).getUTCDay() === 1 && t >= from);
  const out = []; let prev = { long: new Set(), short: new Set() };
  for (const m of mondays) {
    // the candle opening on Monday is not closed yet: rank on Sunday's close against 14 days before it
    const now = m - DAY, then = now - LOOK * DAY, next = m + 7 * DAY - DAY;
    const ranked = Object.keys(px).filter(s => px[s].has(now) && px[s].has(then) && px[s].has(next)).map(s => [s, px[s].get(now) / px[s].get(then) - 1]).sort((a, b) => b[1] - a[1]);
    if (ranked.length < 10) continue;
    const k = Math.floor(ranked.length / 5), long = ranked.slice(0, k).map(x => x[0]), short = ranked.slice(-k).map(x => x[0]);
    const ret = s => (px[s].get(next) / px[s].get(now) - 1) * 100;
    const gross = (long.reduce((a, s) => a + ret(s), 0) / k - short.reduce((a, s) => a + ret(s), 0) / k) / 2; // half the money each side
    const changed = long.filter(s => !prev.long.has(s)).length + short.filter(s => !prev.short.has(s)).length, cost = changed / (2 * k) * FEE * 2; // out of the old, into the new
    out.push({ t: m, r: gross - cost, cost, longs: long, shorts: short });
    prev = { long: new Set(long), short: new Set(short) };
  }
  return out;
}

async function main() {
  registry.register(TRIAL);
  const c = await load(), W = weeks(c.closes), v = verdict(W);
  registry.record(TRIAL.id, { trades: v.all.n, avg: v.all.avg, unit: "% a week", older: v.older, newer: v.newer, promising: v.promising, coins: c.syms.length });
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-af.json"), JSON.stringify({ ran: new Date().toISOString(), syms: c.syms, ...v, weeks: W.map(w => ({ t: w.t, r: +w.r.toFixed(3) })) }, null, 1));
  console.log(`${c.syms.length} coins, ${v.all.n} weeks from ${new Date(W[0].t * 1000).toISOString().slice(0, 10)}: avg ${v.all.avg}% a week after fees (${v.all.cost}%), win ${v.all.win}%, older ${v.older.avg}% newer ${v.newer.avg}% t ${v.newer.t} ${v.promising ? "PROMISING" : "not promising"}`);
}

if (require.main === module) main().catch(e => { console.log(e.message); process.exitCode = 1; });
module.exports = { weeks, load };
