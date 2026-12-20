// Experiment g: the TikTok "session zones" (src/zones.js). Two questions, each against
// random bands of the same width in the same session:
//   1. Is "price respects our zones 89% of the time" information, or what any band scores?
//   2. Does fading a zone make money after costs?
//   node scripts/experiment-zones.js --fetch    futures history from Yahoo into data/futures/
//   node scripts/experiments.js g               register, run, write data/shadow/exp-g.json
// It adds itself to the experiment list like experiment f. Paper only: nothing here trades.
const fs = require("node:fs");
const path = require("node:path");
const E = require("./experiments");
const S = require("./lib/stats");
const { TD, ROOT, read } = require("./lib/deskrun");
const { gapOver } = require("./experiment-swing");
const { writeJson } = require("./lib/store");
require(path.join(ROOT, "src", "zones.js"));

const DIR = path.join(ROOT, "data", "futures"), POOL = path.join(ROOT, "data", "pool"), DAILY = path.join(ROOT, "data", "daily");
const FUTURES = ["NQ=F", "ES=F", "YM=F", "RTY=F", "GC=F", "SI=F", "HG=F", "CL=F", "NG=F", "ZS=F", "6E=F", "ZN=F"];
const DATASETS = ["futures-5m", "futures-1h", "stocks-5m"], KINDS = ["hodlod", "sigma", "pivot"], TARGETS = [1, 2];
const SETUPS = [...KINDS, "control"].flatMap(k => TARGETS.map(r => `${k}|${r}R`));
const kindOf = z => (z.kind === "hod" || z.kind === "lod" ? "hodlod" : z.kind);
const HISTORY = TD.ZONES.history + TD.ZONES.atr + 2;
const O = 1, H = 2, L = 3, C = 4;
const r2 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);

// ---- the two measurements -------------------------------------------------------------
// Each time a bar trades into the zone after the price before it was outside. Respected: a
// bar then closes back out on the side it came from before any bar closes beyond the far side.
function touches(bars, z) {
  const out = []; let from = 0, start = -1;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i], pc = i ? bars[i - 1][C] : b[O];
    if (!from) {
      const side = pc < z.lo ? -1 : pc > z.hi ? 1 : 0; // -1: price came from below
      if (!side || (side < 0 ? b[H] < z.lo : b[L] > z.hi)) continue;
      from = side; start = i;
    }
    const through = from < 0 ? b[C] > z.hi : b[C] < z.lo, back = from < 0 ? b[C] < z.lo : b[C] > z.hi;
    if (through || back) { out.push({ i: start, from, respected: back }); from = 0; }
  }
  if (from) out.push({ i: start, from, respected: null }); // the session ended inside the zone
  return out;
}

// Fade the first touch: a resting limit order at the zone's near edge, stop half a zone-width
// beyond the far edge, target targetR risks away, out at the session's last close. A stop
// touched on the entry bar is a loss and a target on it is not credited: a bar cannot show
// which came first. Never enters on the last bar. pen: how far price must trade through the
// limit before it counts as filled (0 in experiment g: filled on the touch; the forward lab asks for more).
function fade(bars, z, targetR, pen = 0) {
  const w = z.hi - z.lo;
  for (let i = 0; i < bars.length - 1; i++) {
    const b = bars[i], pc = i ? bars[i - 1][C] : b[O], from = pc < z.lo ? -1 : pc > z.hi ? 1 : 0;
    if (!from || (from < 0 ? b[H] < z.lo + (b[O] >= z.lo ? 0 : pen) : b[L] > z.hi - (b[O] <= z.hi ? 0 : pen))) continue; // a bar that opens past the edge fills at its open
    if (from < 0 ? b[O] > z.hi : b[O] < z.lo) return null; // opened beyond the whole zone: nothing to fade
    const side = from, entry = from < 0 ? Math.max(z.lo, b[O]) : Math.min(z.hi, b[O]), stop = from < 0 ? z.hi + w / 2 : z.lo - w / 2;
    const risk = Math.abs(stop - entry), target = entry + side * targetR * risk;
    const done = (k, px, why) => ({ i, exitIdx: k, side, entry, stop, target, exit: px, exitReason: why, r: side * (px - entry) / risk });
    if (side < 0 ? b[H] >= stop : b[L] <= stop) return done(i, stop, "stop");
    for (let k = i + 1; k < bars.length; k++) {
      const x = bars[k];
      if (side < 0 ? x[O] >= stop : x[O] <= stop) return done(k, x[O], "stop"); // gapped through: out at the open
      if (side < 0 ? x[H] >= stop : x[L] <= stop) return done(k, stop, "stop");
      if (side < 0 ? x[L] <= target : x[H] >= target) return done(k, target, "target");
    }
    return done(bars.length - 1, bars.at(-1)[C], "eos");
  }
  return null;
}

// ---- one data set ----------------------------------------------------------------------
// units: [{ symbol, date, bars, prior, market }], each symbol's sessions in date order.
// Every real zone gets a control: the same width, centred at a random spot within 3.2 sigma
// of the open, the span the real zones cover. Yesterday's zones are the session before's.
function study(units, trials, { seed = 19 } = {}) {
  const rand = TD.rng(seed), last = {}, tally = {}, perDay = {}, lists = Object.fromEntries(SETUPS.map(s => [s, []])), how = { peak: 0, median: 0 };
  const count = (set, kind, date, t) => {
    if (t.respected == null) return;
    for (const k of [kind, "all"]) { const x = ((tally[set] ||= {})[k] ||= { n: 0, respected: 0 }); x.n++; if (t.respected) x.respected++; }
    const d = ((perDay[date] ||= {})[set] ||= {}); for (const k of [kind, "all"]) { const x = (d[k] ||= [0, 0]); x[1]++; if (t.respected) x[0]++; }
  };
  let used = 0;
  for (const u of units) {
    const Z = TD.sessionZones(u.prior, u.bars[0][O]);
    if (!Z) { delete last[u.symbol]; continue; }
    used++; how[Z.how.hod]++; how[Z.how.lod]++;
    const control = Z.zones.map(z => { const c = Z.open + (rand() * 2 - 1) * 3.2 * Z.sigma, h = (z.hi - z.lo) / 2; return { ...z, lo: c - h, hi: c + h }; });
    for (const [set, zones] of [["today", Z.zones], ["control", control], ["yesterday", last[u.symbol] || []]]) for (const z of zones) {
      for (const t of touches(u.bars, z)) count(set, kindOf(z), u.date, t);
      if (set === "yesterday") continue;
      for (const R of TARGETS) {
        const f = fade(u.bars, z, R); if (!f) continue;
        const fut = u.market === "futures";
        lists[`${set === "control" ? "control" : kindOf(z)}|${R}R`].push({ symbol: u.symbol, date: u.date, kind: "shadow", book: "exp-g", market: u.market, session: "us", setup: `${z.label} fade ${R}R`, unit: "R", cur: "USD",
          side: f.side, entry: f.entry, stop: f.stop, r: f.r, exitReason: f.exitReason, entryLimit: true, notional: 1000 * f.entry / Math.abs(f.entry - f.stop), pnl: 1000 * f.r, // sized to risk $1,000
          // Futures costs, assumed: 2 bp spread, 1 bp slippage on a stop, 1 bp of fees a round trip.
          ...(fut ? { builtIn: { spread: f.exitReason === "target" ? 0 : 1, slip: f.exitReason === "stop" ? 1 : 0, fees: 1, funding: 0 } } : {}) });
      }
    }
    last[u.symbol] = Z.zones;
  }
  const pct = x => (x?.n ? { n: x.n, respected: r2(x.respected / x.n * 100) } : { n: 0, respected: null });
  const days = Object.values(perDay), tot = (ds, set, kind, k) => ds.reduce((s, d) => s + (d[set]?.[kind]?.[k] ?? 0), 0);
  // Width for width: each kind against the control bands that copy its width. "all" mixes widths, and thin bands near the open are touched most.
  const gap = (set, kind = "all") => { const g = S.bootstrapDays(days, ds => (tot(ds, set, kind, 0) / tot(ds, set, kind, 1) - tot(ds, "control", kind, 0) / tot(ds, "control", kind, 1)) * 100); return { value: r2(g.value), ci: g.ci?.map(r2) ?? null }; };
  const respect = { ...Object.fromEntries(["today", "yesterday", "control"].map(set => [set, Object.fromEntries(["all", ...KINDS].map(k => [k, pct(tally[set]?.[k])]))])), gap: gap("today"), gapYesterday: gap("yesterday"), gapByKind: Object.fromEntries(KINDS.map(k => [k, gap("today", k)])) };
  const scored = Object.fromEntries(SETUPS.map(s => [s, E.score(lists[s].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)), trials)])), rows = {};
  for (const s of SETUPS) {
    const { net, ...row } = scored[s], l = net;
    row.costR = l.length ? Math.round(S.mean(l.map(t => t.costR)) * 1000) / 1000 : null;
    row.exits = Object.fromEntries(["target", "stop", "eos"].map(k => [k, l.filter(t => t.exitReason === k).length]));
    if (!s.startsWith("control")) { row.gap = gapOver(l, scored[`control|${s.split("|")[1]}`].net); row.pass = row.status === "PASS" && row.gap.ci?.[0] > 0; }
    rows[s] = row;
  }
  const dates = [...new Set(units.map(u => u.date))].sort();
  return { sessions: used, days: days.length, from: dates[0], to: dates.at(-1), symbols: new Set(units.map(u => u.symbol)).size, placedBy: how, respect, rows, net: scored };
}

// ---- data ------------------------------------------------------------------------------
const nyDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const tradeDate = t => nyDay.format((t + 21600) * 1000); // 18:00 in New York opens the next day's session
const sane = b => b[L] > 0 && b[H] >= b[L] && b[H] / b[L] < 1.25; // drop Yahoo's bad prints
// Sessions cut at 18:00 New York. The last one may be unfinished and is dropped; so are short (holiday) ones.
function futSessions(rows, minBars) {
  const ok = rows.filter(sane);
  return TD.zoneSessions(ok, b => tradeDate(b[0])).slice(0, -1).filter(s => s.i1 - s.i0 + 1 >= minBars).map(s => ({ date: s.key, open: s.open, high: s.high, low: s.low, close: s.close, bars: ok.slice(s.i0, s.i1 + 1) }));
}
// Statistics always come from the hourly sessions (two years); the test bars are 5-minute or hourly.
function futuresUnits(test) {
  const out = [];
  for (const f of fs.readdirSync(DIR).filter(f => f.endsWith(".json")).sort()) {
    const x = read(path.join(DIR, f)), hs = futSessions(x.h1, 12), ss = test === "h1" ? hs : futSessions(x.m5, 138);
    let k = 0;
    for (const s of ss) { while (k < hs.length && hs[k].date < s.date) k++; out.push({ symbol: x.symbol, date: s.date, bars: s.bars, prior: hs.slice(Math.max(0, k - HISTORY), k), market: "futures" }); }
  }
  return out;
}
// US stocks: 5-minute regular sessions from the pool, statistics from ten years of daily bars.
function stockUnits() {
  const out = []; let mismatched = 0;
  for (const f of fs.readdirSync(POOL).filter(f => f.endsWith(".json") && fs.existsSync(path.join(DAILY, f))).sort()) {
    const five = read(path.join(POOL, f)), day = read(path.join(DAILY, f)).days, dates = Object.keys(day).sort(), all = dates.map(d => ({ date: d, open: day[d][0], high: day[d][1], low: day[d][2], close: day[d][3] }));
    let k = 0;
    for (const d of Object.keys(five.days).sort()) {
      const bars = five.days[d]; while (k < dates.length && dates[k] < d) k++;
      if (day[d] && Math.abs(day[d][0] / bars[0][O] - 1) > 0.01) { mismatched++; continue; } // the two files disagree (a split between fetches)
      out.push({ symbol: five.symbol, date: d, bars, prior: all.slice(Math.max(0, k - HISTORY), k), market: "us" });
    }
  }
  return { units: out, mismatched };
}

async function fetchFutures() {
  fs.mkdirSync(DIR, { recursive: true });
  for (const sym of FUTURES) {
    const file = path.join(DIR, `${sym.replace("=", "_")}.json`), old = fs.existsSync(file) ? read(file) : {}, out = { symbol: sym, fetched: new Date().toISOString() };
    for (const [k, q] of [["h1", "range=730d&interval=60m"], ["m5", "range=60d&interval=5m"]]) {
      const res = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?${q}&includePrePost=false`, { headers: { "User-Agent": "Mozilla/5.0 (trading-desk research)" }, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`${sym} ${k}: HTTP ${res.status}`);
      const r = (await res.json()).chart?.result?.[0], q0 = r?.indicators?.quote?.[0] || {}, rows = new Map((old[k] || []).map(b => [b[0], b])); // bars on disk are kept, so history grows
      (r?.timestamp || []).forEach((t, i) => { if ([q0.open?.[i], q0.high?.[i], q0.low?.[i], q0.close?.[i]].every(v => v != null)) rows.set(t, [t, q0.open[i], q0.high[i], q0.low[i], q0.close[i], q0.volume?.[i] ?? 0]); });
      out[k] = [...rows.values()].sort((a, b) => a[0] - b[0]);
      await new Promise(done => setTimeout(done, 1500)); // slow enough not to starve the live desk's feed
    }
    writeJson(file, out);
    console.log(`${sym}: ${out.h1.length} hourly bars, ${out.m5.length} five-minute bars`);
  }
}

E.EXPERIMENTS.g = {
  name: "TikTok session zones: are they respected more than random bands, and does fading them pay",
  hypothesis: "Zones drawn at the session open (sigma bands from the open, typical high and low of day, the floor pivot) are respected by price more often than random bands of the same width, and fading the first touch of a zone has a positive net mean R that is also higher than fading a random band.",
  rule: "Zones from earlier sessions only (src/zones.js): open +/- 1, 2, 3 sigma (20-session), the usual high and low of day from the open in ATRs (most prominent hump of up to 250 sessions, else the median), the prior session's pivot. Each zone has a control band of the same width at a random spot within 3.2 sigma of the open (seed 19). Respect: after a bar trades into a zone from outside, a bar closes back out on the entry side before one closes beyond the far side. Fade: limit order at the near edge on the first touch, stop half a zone-width beyond the far edge, target 1R or 2R, out at the session close; a stop touched on the entry bar is a loss. Three data sets: 12 futures on 5-minute bars (sessions from 18:00 New York), the same futures on hourly bars over two years, and the US stock pool on 5-minute regular sessions. Nothing is tuned.",
  metric: "Respect rate of today's zones minus the control bands', in percentage points, with a day-bootstrap 95% interval. Net mean R of each fade and its day-bootstrap interval over the control fade.",
  threshold: "Passes only if the respect gap on 5-minute futures has an interval above 0 and at least one real-zone fade meets the PASS gate (300+ trades, net mean above 0, t of 3 or more, Deflated Sharpe 0.95 or more) with an interval over its control above 0.",
  trials: () => DATASETS.flatMap(d => [`${d}|respect`, ...SETUPS.map(s => `${d}|${s}`)]),
  run(trials) {
    if (!fs.existsSync(DIR) || fs.readdirSync(DIR).filter(f => f.endsWith(".json")).length < 6) return { skipped: "no futures history: run node scripts/experiment-zones.js --fetch first" };
    if (!fs.existsSync(POOL) || !fs.existsSync(DAILY)) return { skipped: "the stock pool needs data/pool and data/daily (scripts/fetch-bars.mjs)" };
    const stocks = stockUnits(), byTrial = {}, summary = { mismatched: stocks.mismatched, sets: {} }; let pass = false, shadow = [];
    for (const [d, units] of [["futures-5m", futuresUnits("m5")], ["futures-1h", futuresUnits("h1")], ["stocks-5m", stocks.units]]) {
      const { net, ...res } = study(units, trials);
      byTrial[`${d}|respect`] = res.respect;
      for (const s of SETUPS) byTrial[`${d}|${s}`] = res.rows[s];
      summary.sets[d] = res;
      if (d === "futures-5m") shadow = KINDS.flatMap(k => net[`${k}|1R`].net);
      pass ||= KINDS.some(k => TARGETS.some(R => res.rows[`${k}|${R}R`].pass));
    }
    pass &&= summary.sets["futures-5m"].respect.gap.ci?.[0] > 0;
    return { byTrial, summary, pass, trades: shadow.sort((a, b) => (a.date < b.date ? -1 : 1)).map(t => [t.date, t.symbol, t.setup, t.side, r2(t.grossR), r2(t.r), t.exitReason]) };
  },
};

// Experiment g-lse: experiment g's stock test unchanged, on years of London Strategic Edge 5-minute bars (data/lse/bars,
// scripts/lse-bars.js) instead of 59 Yahoo days. Each session's daily figures come from the same LSE bars, so a split never mismatches.
const LSE_BARS = path.join(ROOT, "data", "lse", "bars");
function lseUnits() {
  const out = [];
  for (const f of fs.readdirSync(LSE_BARS).filter(f => f.endsWith(".json") && !/^(SPY|QQQ)\.json$/.test(f)).sort()) {
    const x = read(path.join(LSE_BARS, f)), dates = Object.keys(x.days).sort();
    const all = dates.map(d => { const b = x.days[d]; return { date: d, open: b[0][O], high: Math.max(...b.map(r => r[H])), low: Math.min(...b.map(r => r[L])), close: b.at(-1)[C] }; });
    dates.forEach((d, k) => { if (k >= HISTORY) out.push({ symbol: x.symbol, date: d, bars: x.days[d], prior: all.slice(k - HISTORY, k), market: "us" }); });
  }
  return out;
}
E.EXPERIMENTS["g-lse"] = {
  name: "Session zones on years of US stock bars (experiment g's stock test, London Strategic Edge data)",
  hypothesis: E.EXPERIMENTS.g.hypothesis,
  rule: `${E.EXPERIMENTS.g.rule} This run: the stock data set only, on every LSE 5-minute file in data/lse/bars except SPY and QQQ, the daily statistics built from those same bars.`,
  metric: E.EXPERIMENTS.g.metric,
  threshold: "At least one real-zone fade meets the PASS gate (300+ trades, net mean above 0, t of 3 or more, Deflated Sharpe 0.95 or more) with an interval over its control above 0.",
  trials: () => ["stocks-5m|respect", ...SETUPS.map(s => `stocks-5m|${s}`)],
  run(trials) {
    if (!fs.existsSync(LSE_BARS)) return { skipped: "no LSE bars: run node scripts/lse-bars.js first" };
    const { net, ...res } = study(lseUnits(), trials), byTrial = { "stocks-5m|respect": res.respect };
    for (const s of SETUPS) byTrial[`stocks-5m|${s}`] = res.rows[s];
    const pass = KINDS.some(k => TARGETS.some(R => res.rows[`${k}|${R}R`].pass));
    return { byTrial, summary: { sets: { "stocks-5m": res } }, pass, trades: KINDS.flatMap(k => net[`${k}|1R`].net).sort((a, b) => (a.date < b.date ? -1 : 1)).map(t => [t.date, t.symbol, t.setup, t.side, r2(t.grossR), r2(t.r), t.exitReason]) };
  },
};

module.exports = { touches, fade, study, futSessions, tradeDate, FUTURES, SETUPS, KINDS, DATASETS, kindOf, futuresUnits, stockUnits, lseUnits, DIR, POOL, DAILY };
if (require.main === module) {
  if (process.argv.includes("--fetch")) fetchFutures().catch(e => { console.error(e.message); process.exit(1); });
  else console.log("usage: node scripts/experiment-zones.js --fetch   then   node scripts/experiments.js g");
}
