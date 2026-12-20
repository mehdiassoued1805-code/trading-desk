// Experiment al: published daily rules, after the user's Dec 2 request to research daily strategies to test. Each one
// has evidence outside this desk; all are long only, on daily bars, on the 7 index CFDs' real indices and on gold,
// from 2000, with the TenTrade CFD's spread and today's long swap as a share of the price (as experiment ak did).
//   ibs       Pagonidis (2013), Pandey & Joshi (arXiv 2306.12434): a close in the bottom 20% of the day's range is
//             bought at the close and sold at the next close.
//   tom       McConnell & Xu (FAJ 2008), the turn of the month: bought at the close two days before the month's last
//             trading day, sold at the close of the third trading day of the new month.
//   double7   Connors & Alvarez (2009): above the 200-day average, a close at a 7-day closing low is bought at the
//             close, sold at the close of a 7-day closing high.
//   sma200    Faber (2007), on daily bars: held while a month ends above the 200-day average, out when one ends below.
//             Few trades: reported, not judged.
// Entries "at the close" need a robot that acts a few minutes before it; the result after costs is % of the price.
//   node scripts/experiment-daily.js
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { verdict } = require("./experiment-2y");
const { bars } = require("./experiment-tjr");
const { yahoo, median, SWAP, YAHOO } = require("./experiment-5y");
const ROOT = path.join(__dirname, "..");
const MARKETS = { ...YAHOO, XAUUSD: "GC=F" }; // gold: the continuous futures, so a roll can show as a small jump

const sma = (c, n, i) => { if (i + 1 < n) return null; let s = 0; for (let k = i + 1 - n; k <= i; k++) s += c[k]; return s / n; };
const month = t => new Date(t * 1000).toISOString().slice(0, 7);
// One long trade from the close of bar a to the close of bar z, after the spread once and the swap each night.
function trade(raw, a, z, cost) {
  const nights = Math.round((raw[z][0] - raw[a][0]) / 86400), px = raw[a][4], c = cost.spread * 100 + nights * cost.night * 100;
  return { t: raw[a][0], out: raw[z][0], r: (raw[z][4] / px - 1) * 100 - c, cost: c };
}

const RULES = {
  ibs(raw, cost) {
    const out = [];
    for (let i = 1; i < raw.length - 1; i++) { const [, , h, l, c] = raw[i]; if (h > l && (c - l) / (h - l) < 0.2) out.push(trade(raw, i, i + 1, cost)); }
    return out;
  },
  tom(raw, cost) {
    const out = [], last = [];
    for (let i = 0; i < raw.length - 1; i++) if (month(raw[i][0]) !== month(raw[i + 1][0])) last.push(i); // the month's last trading day
    for (const L of last) if (L >= 1 && L + 3 < raw.length) out.push(trade(raw, L - 1, L + 3, cost));
    return out;
  },
  double7(raw, cost) {
    const c = raw.map(b => b[4]), out = [];
    for (let i = 200; i < raw.length - 1; i++) {
      if (!(c[i] > sma(c, 200, i) && c[i] <= Math.min(...c.slice(i - 6, i + 1)))) continue;
      let j = i + 1; while (j < raw.length - 1 && c[j] < Math.max(...c.slice(j - 6, j + 1))) j++;
      out.push(trade(raw, i, j, cost)); i = j;
    }
    return out;
  },
  sma200(raw, cost) {
    const c = raw.map(b => b[4]), out = []; let inAt = -1;
    for (let i = 200; i < raw.length - 1; i++) {
      if (month(raw[i][0]) === month(raw[i + 1][0])) continue; // only month ends decide
      const up = c[i] > sma(c, 200, i);
      if (up && inAt < 0) inAt = i; else if (!up && inAt >= 0) { out.push(trade(raw, inAt, i, cost)); inAt = -1; }
    }
    return out;
  },
};
const JUDGED = ["ibs", "tom", "double7"];

const TRIAL = {
  family: "experiment",
  hypothesis: "A published daily rule (IBS, turn of the month, Connors' Double 7s, Faber's 200-day filter) earns more than the TenTrade CFD's spread and swap on the real indices and gold since 2000.",
  rule: "scripts/experiment-daily.js as written on Dec 2, 2026: long only, entries and exits at the daily close, Yahoo daily bars of ^GSPC ^NDX ^DJI ^GDAXI ^N225 ^HSI ^IBEX GC=F from 2000-01-01; the CFD's median spread over its last year and today's long swap a night, both as a share of the price.",
  metric: "Mean % a trade after costs, per market and pooled over the 8, older and newer half by entry time, with t.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more, pooled. 3 rules judged (sma200 reported only): one may pass by luck, so promising earns a forward demo test only.",
};
const year = t => new Date(t * 1000).getUTCFullYear();

async function main() {
  for (const r of Object.keys(RULES)) for (const k of [...Object.keys(MARKETS), "pooled"]) registry.register({ id: `exp-al|${r}|${k}`, ...TRIAL });
  const data = {};
  for (const [sym, ticker] of Object.entries(MARKETS)) {
    const d1 = bars(sym, "D1", 5000).slice(-260), [mode, long, , point, now] = SWAP[sym];
    const cost = { spread: median(d1.map(b => (b[6] || 0) / b[1])), night: mode === 1 ? -long * point / now : 0 };
    try { data[sym] = { raw: await yahoo(ticker, 0), cost }; } catch (e) { console.log(sym, e.message); }
  }
  const out = { ran: new Date().toISOString(), rules: {} };
  for (const [rule, fn] of Object.entries(RULES)) {
    console.log(`\n${rule}${JUDGED.includes(rule) ? "" : " (reported only)"}: % a trade after costs`);
    const pool = [], per = {};
    for (const [sym, { raw, cost }] of Object.entries(data)) {
      const t = fn(raw, cost), v = verdict(t); pool.push(...t); per[sym] = { ...v.all, older: v.older.avg, newer: v.newer.avg };
      registry.record(`exp-al|${rule}|${sym}`, { trades: v.all.n, avg: v.all.avg, older: v.older, newer: v.newer, promising: v.promising });
      console.log(`  ${sym.padEnd(9)} ${String(v.all.n).padStart(5)} trades  win ${String(v.all.win).padStart(2)}%  avg ${v.all.avg >= 0 ? "+" : ""}${v.all.avg} (cost ${v.all.cost})  older ${v.older.avg}  newer ${v.newer.avg} t ${v.newer.t}`);
    }
    const v = verdict(pool), years = {};
    for (const x of pool) (years[year(x.t)] ||= []).push(x.r);
    const pos = Object.values(years).filter(a => a.reduce((s, x) => s + x, 0) > 0).length;
    registry.record(`exp-al|${rule}|pooled`, { trades: v.all.n, avg: v.all.avg, older: v.older, newer: v.newer, promising: JUDGED.includes(rule) && v.promising });
    out.rules[rule] = { pooled: v, positiveYears: `${pos}/${Object.keys(years).length}`, markets: per };
    console.log(`  POOLED    ${String(v.all.n).padStart(5)} trades  win ${v.all.win}%  avg ${v.all.avg >= 0 ? "+" : ""}${v.all.avg}  older ${v.older.avg}  newer ${v.newer.avg} t ${v.newer.t}  years up ${pos}/${Object.keys(years).length}  ${JUDGED.includes(rule) && v.promising ? "PROMISING" : ""}`);
  }
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-daily.json"), JSON.stringify(out, null, 1));
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { RULES, trade };
