// Experiment ae: two research ideas from the Dec 1 research (research_notes/.../new_bot_ideas.md) that trade
// several times a day, on the TenTrade demo's own 5-minute FX prices and spreads since mid-2020.
//   fix reversal  Krohn, Mueller & Whelan, "Foreign Exchange Fixings and Returns Around the Clock", J. Finance
//                 2024: the dollar rises before the Tokyo (9:55 JST), ECB (14:15 CET) and London (16:00) fixes
//                 and falls after. The paper's exact windows could not be read, so the windows here are fixed by
//                 us before running: W minutes before the fix long USD, W minutes after it short USD (W 60, 120).
//   gotobi        Bessho, Sugimoto & Suzuki, arXiv 2301.13204: on Gotobi days (5th, 10th, ... and month end,
//                 moved to the business day before a weekend) buy USDJPY 03:00-09:55 JST; the reversal leg
//                 sells 09:55-12:00 JST only when the first leg made money.
// Each leg is one trade, in % of price, after the entry candle's spread (the demo's real one).
//   node scripts/experiment-fix.js            (reads the bars through scripts/mt5_bridge.py; cached daily)
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { bars, verdict } = require("./experiment-tjr");
const ROOT = path.join(__dirname, "..");
const PAIRS = ["EURUSD", "GBPUSD", "AUDUSD", "USDJPY", "USDCHF", "USDCAD"];
const FIXES = { tokyo: { tz: "Asia/Tokyo", h: 9, m: 55 }, ecb: { tz: "Europe/Berlin", h: 14, m: 15 }, london: { tz: "Europe/London", h: 16, m: 0 } };
const WINDOWS = [60, 120];
const TRIAL = {
  family: "experiment",
  hypothesis: "Intraday FX patterns around the daily fixes (Krohn et al. 2024; Bessho et al. 2023) earn more than the TenTrade demo's spread.",
  rule: "Fix reversal: EURUSD GBPUSD AUDUSD USDJPY USDCHF USDCAD, M5, weekdays from 2020-07-01; long USD from W min before the fix to the fix, short USD from the fix to W min after (Tokyo 9:55 JST, ECB 14:15 Frankfurt, London 16:00 London; W = 60 or 120; prices = the opens of the candles starting at those times). Gotobi: USDJPY, buy 03:00-09:55 JST on Gotobi days; reversal sells 09:55-12:00 JST when the first leg was up. Cost = the entry candle's spread.",
  metric: "Mean % of price a leg after the spread, pooled, older and newer half by time, with t.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more. Eight cells; promising earns a forward demo test only.",
};
const FROM = Date.UTC(2020, 6, 1) / 1000;

// UTC seconds of a wall-clock time in a time zone (two passes settle the daylight-saving offset).
function zoned(y, mo, d, h, mi, tz) {
  const want = Date.UTC(y, mo, d, h, mi) / 1000; let t = want;
  for (let k = 0; k < 2; k++) {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(t * 1000)).map(x => [x.type, x.value]));
    t += want - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) / 1000;
  }
  return t;
}
const usdBase = sym => sym.startsWith("USD");
const leg = (sym, a, z, usd) => { const side = usdBase(sym) ? usd : -usd, cost = (a[6] || 0) / a[1] * 100; return { t: a[0], sym, side, r: side * (z[1] - a[1]) / a[1] * 100 - cost, cost, out: z[0] }; };

// Every fix leg of one pair: { pre: [...], post: [...] } per fix and window.
function fixLegs(sym, raw, fix, W) {
  const at = new Map(raw.map(b => [b[0], b])), out = [];
  const days = new Set(raw.filter(b => b[0] >= FROM).map(b => new Date(b[0] * 1000).toISOString().slice(0, 10)));
  for (const day of days) {
    const [y, mo, d] = day.split("-").map(Number), wd = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const F = FIXES[fix], ft = zoned(y, mo - 1, d, F.h, F.m, F.tz), a = at.get(ft - W * 60), f = at.get(ft), z = at.get(ft + W * 60);
    if (a && f) out.push({ ...leg(sym, a, f, 1), leg: "pre" });
    if (f && z) out.push({ ...leg(sym, f, z, -1), leg: "post" });
  }
  return out;
}
// Gotobi days in Tokyo: the 5th, 10th, 15th, 20th, 25th and the month's last day, moved back to Friday from a weekend.
function gotobiDays(fromY, toY) {
  const out = new Set();
  for (let y = fromY; y <= toY; y++) for (let mo = 0; mo < 12; mo++) {
    const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
    for (const d of [5, 10, 15, 20, 25, last === 31 ? 30 : last]) {
      let t = Date.UTC(y, mo, d); while ([0, 6].includes(new Date(t).getUTCDay())) t -= 86400000;
      out.add(new Date(t).toISOString().slice(0, 10));
    }
  }
  return out;
}
function gotobi(raw, withReversal) {
  const at = new Map(raw.map(b => [b[0], b])), out = [], years = [new Date(FROM * 1000).getUTCFullYear(), new Date().getUTCFullYear()];
  for (const day of gotobiDays(...years)) {
    const [y, mo, d] = day.split("-").map(Number), a = at.get(zoned(y, mo - 1, d, 3, 0, "Asia/Tokyo")), f = at.get(zoned(y, mo - 1, d, 9, 55, "Asia/Tokyo")), z = at.get(zoned(y, mo - 1, d, 12, 0, "Asia/Tokyo"));
    if (!a || !f || a[0] < FROM) continue;
    const L = leg("USDJPY", a, f, 1); out.push({ ...L, leg: "long" });
    if (withReversal && z && f[1] > a[1]) out.push({ ...leg("USDJPY", f, z, -1), leg: "reversal" });
  }
  return out;
}

function main() {
  const cells = {}, spreads = {};
  for (const fix of Object.keys(FIXES)) for (const W of WINDOWS) cells[`fix reversal|${fix}|${W}m`] = [];
  cells["gotobi|long"] = []; cells["gotobi|long+reversal"] = [];
  for (const id of Object.keys(cells)) registry.register({ id: `exp-ae|${id}`, ...TRIAL });
  for (const sym of PAIRS) {
    let raw; try { raw = bars(sym, "M5", 1000000); } catch (e) { console.log(sym, e.message); continue; }
    if (!raw.length) { console.log(`${sym}: no bars on this demo, left out`); continue; }
    console.log(`${sym}: ${raw.length} bars from ${new Date(raw[0][0] * 1000).toISOString().slice(0, 10)}`);
    for (const fix of Object.keys(FIXES)) for (const W of WINDOWS) {
      const legs = fixLegs(sym, raw, fix, W); cells[`fix reversal|${fix}|${W}m`].push(...legs);
      if (W === 60) { const c = legs.map(x => x.cost).sort((p, q) => p - q); (spreads[sym] ||= {})[fix] = +(c[Math.floor(c.length / 2)] * 100).toFixed(2); } // median spread in bp
    }
    if (sym === "USDJPY") { cells["gotobi|long"].push(...gotobi(raw, false)); cells["gotobi|long+reversal"].push(...gotobi(raw, true)); }
  }
  const out = { ran: new Date().toISOString(), spreadsBp: spreads, cells: {} };
  for (const [id, trades] of Object.entries(cells)) {
    const v = verdict(trades), legs = {}, pairs = {};
    for (const x of trades) { (legs[x.leg] ||= []).push(x); (pairs[x.sym] ||= []).push(x); }
    const gross = trades.length ? trades.reduce((s, x) => s + x.r + x.cost, 0) / trades.length : 0;
    out.cells[id] = { ...v, grossPct: +gross.toFixed(4), legs: Object.fromEntries(Object.entries(legs).map(([k, a]) => [k, verdict(a).all])), pairs: Object.fromEntries(Object.entries(pairs).map(([k, a]) => [k, verdict(a).all])) };
    registry.record(`exp-ae|${id}`, { trades: v.all.n, avg: v.all.avg, unit: "%", older: v.older, newer: v.newer, promising: v.promising, grossPct: +gross.toFixed(4) });
    console.log(`${id.padEnd(30)} ${String(v.all.n).padStart(6)} legs  avg ${v.all.avg}% (gross ${gross.toFixed(4)}%, spread ${v.all.cost}%)  older ${v.older.avg}% newer ${v.newer.avg}% t ${v.newer.t}  ${v.promising ? "PROMISING" : "not promising"}`);
  }
  console.log("median spread at the fix, bp:", JSON.stringify(spreads));
  fs.writeFileSync(path.join(ROOT, "data", "shadow", "exp-ae.json"), JSON.stringify(out, null, 1));
}

if (require.main === module) main();
module.exports = { zoned, fixLegs, gotobi, gotobiDays, FIXES };
