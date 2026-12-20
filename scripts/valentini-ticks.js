// Experiment ay, the real order filter: the video's trigger is an aggressive order of 30+ contracts, which one-minute bars
// only approximate (`aggr` in scripts/experiment-valentini.js). This downloads the NQ trade ticks of the armed touch
// windows of his two playbook models, keeps one reduced row a minute, and runs the same cells on the real orders.
//   node scripts/valentini-ticks.js --download  newest window first into data/lse/ticks/nq-windows.jsonl, resumes, 90 minutes at most
//   node scripts/valentini-ticks.js --check     ticks against bars, and how often orders of 30+ occur; no result shown
//   node scripts/valentini-ticks.js             registers the tick cells, runs them, writes data/shadow/exp-ay-ticks.json
// London Strategic Edge ticks have no buy/sell side: it is inferred by the tick rule. Nothing here trades.
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const S = require("./lib/stats");
const lse = require("./lib/lse");
const { valentini, prepare, metrics, account, TRIAL } = require("./experiment-valentini");

const FILE = path.join(__dirname, "..", "data", "lse", "ticks", "nq-windows.jsonl"), OUT = path.join(__dirname, "..", "data", "shadow", "exp-ay-ticks.json");
const BIG = 30, GAP_US = 50000, LEAD = 5, SPREAD_US = 10e6; // contracts; microseconds between prints of one order; seconds before the window; the spread is read in a minute's first 10 s
const SPACING = 1200, LIMIT_MIN = 90, KEEP_ROWS = 1e6, MARGIN = 60000;
const MODELS = [["trend", "ny"], ["reversion", "london"]], ENTRIES = ["lvn+tick30", "lvn+aggr", "lvn+none"];
const LONDON20 = "exp-ay|reversion|london|lvn+tick20"; // the video says 30 contracts for New York and 20 for London; the frozen rules had 30 for both
const sleep = ms => new Promise(r => setTimeout(r, ms)), utc = t => new Date(t * 1000).toISOString().slice(0, 19);

// Ticks as [microseconds UTC, price, size]: whole microseconds, so that 50 ms is exact.
function parseTicks(csv) {
  const lines = csv.trim().split(/\r?\n/), head = lines.shift()?.replace(/"/g, "").split(",") || [], [t, p, s] = ["time", "price", "size"].map(n => head.indexOf(n));
  if ([t, p, s].includes(-1)) throw new Error("LSE export has no tick columns");
  return lines.map(l => l.replace(/"/g, "").split(",")).map(x => [Date.parse(`${x[t].slice(0, 19).replace(" ", "T")}Z`) * 1000 + +(x[t].slice(20) + "000000").slice(0, 6), +x[p], +x[s]]);
}

// One row a minute of t0..t1 (seconds). Side by the tick rule: up-tick buy, down-tick sell, unchanged = the side before;
// prints before the first price change have no side. An order = prints in a row with one side, each at most 50 ms after the
// last, sizes added; it is cut at the minute, because a bar's decision knows only the prints inside the bar.
function reduceTicks(ticks, t0, t1) {
  const rows = Array.from({ length: Math.round((t1 - t0) / 60) }, (_, k) => ({ t: t0 + k * 60, buy30: 0, sell30: 0, buyOrders: 0, sellOrders: 0, maxBuy: 0, maxSell: 0, vol: 0, prints: 0, big: 0, flips: [], p0: null, p1: null }));
  let side = 0, last = null, lastUs = 0, size = 0, row = null, move = 0;
  const close = () => {
    if (row && side && size) {
      const [sum, n, max] = side > 0 ? ["buy30", "buyOrders", "maxBuy"] : ["sell30", "sellOrders", "maxSell"];
      row[max] = Math.max(row[max], size); if (size >= BIG) { row[sum] += size; row[n]++; }
    }
    size = 0;
  };
  for (const [us, price, qty] of ticks) {
    const d = last == null ? 0 : price - last, now = d > 0 ? 1 : d < 0 ? -1 : side, to = rows[Math.floor((us / 1e6 - t0) / 60)] || null;
    if (to !== row || now !== side || us - lastUs > GAP_US) close();
    if (to !== row) { row = to; move = 0; }
    side = now; last = price; lastUs = us;
    if (!row) continue;
    size += qty; row.vol += qty; row.prints++; if (qty >= BIG) row.big++;
    row.p0 ??= price; if (us < (row.t + 1) * 1e6 || row.p1 == null) row.p1 = price; // the minute's first print, and its price a second in
    if (us < row.t * 1e6 + SPREAD_US && d && row.prints > 1) { if (move * d < 0) row.flips.push(Math.abs(d)); move = d; } // an up-tick answered by a down-tick, or back
  }
  close();
  return rows.map(({ flips, ...r }) => ({ ...r, flips: flips.length, bounce: flips.length ? median(flips) : null, bounceAvg: flips.length ? +S.mean(flips).toFixed(4) : null }));
}
const median = a => { const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

function readRows(file = FILE) {
  const out = new Map();
  if (fs.existsSync(file)) for (const line of fs.readFileSync(file, "utf8").split("\n")) if (line.trim()) try { for (const r of JSON.parse(line)) out.set(r.t, r); } catch { /* a torn last line: that window is downloaded again */ }
  return out;
}
const minutes = w => Array.from({ length: (w.t1 - w.t0) / 60 }, (_, k) => w.t0 + k * 60);

// Newest first, one call at a time. Stops at the time limit; at the day's row limit it waits for 00:00 UTC if that is in time.
async function download(windows, { limitMin = LIMIT_MIN } = {}) {
  const end = Date.now() + limitMin * 60000, have = readRows(); let calls = 0, failed = 0, rows = 0, lastCall = 0, used = 0, cap = 0, left = 0;
  const pace = async () => { await sleep(Math.max(0, lastCall + SPACING - Date.now())); lastCall = Date.now(); calls++; };
  const quota = async () => { await pace(); const { rows: q } = await lse.usage(); used = q.used_today; cap = q.per_day - KEEP_ROWS; left = q.resets_in_seconds; return q; };
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  if (fs.existsSync(FILE) && !fs.readFileSync(FILE, "utf8").endsWith("\n")) fs.appendFileSync(FILE, "\n"); // close a torn line
  console.log("quota", JSON.stringify(await quota()));
  for (const [k, w] of [...windows].sort((a, b) => b.t0 - a.t0).entries()) {
    if (minutes(w).every(t => have.has(t))) continue;
    if (Date.now() > end) { console.log("time limit"); break; }
    if (calls % 100 === 0) await quota().catch(() => {});
    if (used + MARGIN > cap) {
      await quota();
      if (used + MARGIN > cap) {
        if (Date.now() + left * 1000 > end) { console.log("the day's rows are used, and the reset is past the time limit"); break; }
        console.log(`row limit at ${w.date}: ${used} used, waiting ${left} s`); await sleep((left + 20) * 1000); await quota();
        if (used + MARGIN > cap) { console.log("the quota did not reset"); break; }
      }
    }
    let csv = null;
    for (let a = 0; a < 4 && csv == null; a++) try { await pace(); csv = await lse.get("/v3/export", { market: "futures", symbol: "NASDAQ100", timeframe: "tick", from: utc(w.t0 - LEAD), to: utc(w.t1), format: "csv" }, { raw: true }); } // `to` is exclusive
    catch (e) { console.log(`${w.date} ${utc(w.t0)}: ${e.message}`); await sleep(5000 * 2 ** a); }
    if (csv == null) { if (++failed >= 10) { console.log("ten windows failed: stopping"); break; } continue; }
    const ticks = parseTicks(csv), out = reduceTicks(ticks, w.t0, w.t1);
    fs.appendFileSync(FILE, JSON.stringify(out) + "\n"); for (const r of out) have.set(r.t, r);
    used += ticks.length; rows += ticks.length;
    if (k % 100 === 0) console.log(`${new Date().toISOString().slice(11, 19)}Z window ${k + 1} of ${windows.length}, ${w.date}, ${rows} ticks, ${used} used today`);
  }
  console.log(`done: ${calls} calls, ${rows} ticks, ${failed} windows failed`);
}

async function load() {
  const years = Array.from({ length: 9 }, (_, k) => [`${2017 + k}-01-01`, `${2017 + k}-12-31`]), out = [], fetchImpl = () => { throw new Error("NASDAQ100 1m bars are not all in data/lse"); };
  for (const [from, to] of [["2016-12-19", "2016-12-31"], ...years, ["2026-01-01", "2026-12-12"]]) for (const b of await lse.candles("futures", "NASDAQ100", "1m", from, to, { fetchImpl })) out.push(b);
  return out;
}

// The dates whose every window has ticks, from the oldest window downloaded on.
function coverage(windows, have) {
  const got = windows.filter(w => minutes(w).every(t => have.has(t))), missing = new Set(windows.filter(w => !got.includes(w)).map(w => w.date));
  const from = got.map(w => w.date).filter(d => !missing.has(d)).sort()[0] ?? "9999";
  return { from, downloaded: got.length, windows: windows.length, has: date => date >= from && !missing.has(date), gaps: [...missing].filter(d => d >= from) };
}

const pct = (a, b) => (b ? +(100 * a / b).toFixed(1) : null);
// Ticks against bars, and how often a 30+ order occurs. No profit or loss here.
function check(windows, have, bar) {
  const t = [...new Set(windows.flatMap(minutes))].filter(x => have.has(x)), rows = t.map(x => ({ ...have.get(x), bar: bar(x)?.[5] ?? 0 })), n = rows.length, sum = k => S.sum(rows.map(r => r[k]));
  return { minutes: n, exactPct: pct(rows.filter(r => r.vol === r.bar).length, n), within1Pct: pct(rows.filter(r => Math.abs(r.vol - r.bar) <= 0.01 * r.bar).length, n), tickVolume: sum("vol"), barVolume: sum("bar"),
    ordersPerMinute: +((sum("buyOrders") + sum("sellOrders")) / n).toFixed(3), minutesWithOrderPct: pct(rows.filter(r => r.buy30 || r.sell30).length, n), printsOf30PerMinute: +(sum("big") / n).toFixed(3), minutesWithPrintOf30Pct: pct(rows.filter(r => r.big).length, n),
    medianPrints: median(rows.map(r => r.prints)), medianBiggestOrder: median(rows.map(r => Math.max(r.maxBuy, r.maxSell))) };
}

// Every bar of every window, with what each trigger says: the engine's own conditions, written out again because it keeps them private.
function bars(P, windows, have) {
  const at = new Map(P.raw.map((b, i) => [b[0], i]));
  return windows.flatMap((w, k) => minutes(w).filter(t => at.has(t)).map(t => {
    const i = at.get(t), [, o, h, l, c, v] = P.raw[i], s = w.side, avg = (P.vol[i] - P.vol[Math.max(0, i - 20)]) / 20, r = have.get(t), up = s * c > s * o && s * c > (s > 0 ? w.bottom : -w.top);
    const [big, against] = s > 0 ? [r?.buy30, r?.sell30] : [r?.sell30, r?.buy30], [best, worst] = s > 0 ? [r?.maxBuy, r?.maxSell] : [r?.maxSell, r?.maxBuy];
    return { w: k, t, side: s, tick20: up && best >= 20 && best > worst, aggr: up && (s > 0 ? c - l : h - c) >= (h - l) / 2 && v >= 1.5 * avg, real: big >= BIG, tick30: up && big >= BIG && big > (against || 0) };
  }));
}
const firsts = (list, key) => { const seen = new Set(); return list.filter(x => x[key] && !seen.has(x.w) && seen.add(x.w)); }; // one trigger a window

// The spread, from how far prices bounce between an up-tick and a down-tick in the first 10 seconds of a minute; and the move in the first second.
function spread(rows, side = () => 1) {
  const r = rows.filter(x => x?.flips);
  return { minutes: r.length, bounceMedian: r.length ? median(r.map(x => x.bounce)) : null, bounceMean: r.length ? +S.mean(r.map(x => x.bounceAvg)).toFixed(3) : null, firstSecondMove: r.length ? +S.mean(r.map(x => side(x) * (x.p1 - x.p0))).toFixed(3) : null };
}

async function main(argv = process.argv) {
  const P = prepare(await load()), at = new Map(P.raw.map(b => [b[0], b])), runs = Object.fromEntries(MODELS.map(([model, session]) => [model, valentini(P, { model, session, entry: "lvn+aggr" })]));
  const all = Object.values(runs).flatMap(r => r.windows);
  if (argv.includes("--download")) return download(all);
  const have = readRows(), cov = coverage(all, have), inside = w => cov.has(w.date);
  for (const [model, r] of Object.entries(runs)) { const n = firsts(bars(P, r.windows, have), "aggr").length; if (n !== r.counts.triggers) throw new Error(`${model}: ${n} aggr triggers here, ${r.counts.triggers} in the engine`); }
  const sanity = Object.fromEntries([...MODELS.map(([m]) => [m, runs[m].windows]), ["both", all]].map(([m, w]) => [m, check(w.filter(inside), have, t => at.get(t))]));
  console.log(`${cov.downloaded} of ${cov.windows} windows, all of them from ${cov.from}${cov.gaps.length ? ` but for ${cov.gaps.length} dates` : ""}`); console.table(sanity);
  if (argv.includes("--check")) return;
  if (sanity.both.within1Pct < 95) throw new Error("tick volume does not match the bars: no result");

  const tickRule = " Tick cells: trigger 'tick30' = the bar closes up and above the bin's bottom, holds an aggressive order of 30+ contracts on the trade's side, and such orders outweigh the other side's. Order = consecutive trade prints of one side, each at most 50 ms after the last, sizes added, cut at the minute; side by the tick rule (up-tick buy, down-tick sell, unchanged = the side before). London Strategic Edge NQ ticks, on the armed windows that were downloaded; aggr and none on the same dates.";
  const cell = (m, e) => `exp-ay|${m[0]}|${m[1]}|${e}`;
  for (const m of MODELS) registry.register({ id: cell(m, "lvn+tick30"), ...TRIAL, rule: TRIAL.rule + tickRule });
  registry.register({ id: LONDON20, ...TRIAL, rule: TRIAL.rule + tickRule + " Trigger 'tick20' = the bar closes up and above the bin's bottom, and its largest aggressive order on the trade's side is 20+ contracts and larger than the largest on the other side. It looks at the largest order, not the sum of them, because only that was saved for each minute. This cell corrects a misreading of the video (30 contracts for New York, 20 for London; the frozen rules had 30 for both), found by the strategist before any tick result was seen." });
  const trials = registry.count(), dates = P.days.filter(d => d.n >= 600 && d.refs.length).map(d => new Date(d.D * 864e5).toISOString().slice(0, 10)).filter(cov.has);
  const out = { ran: new Date().toISOString(), data: `London Strategic Edge NASDAQ100 ticks, ${dates[0]} to ${dates.at(-1)}`, trials, coverage: { ...cov, days: dates.length }, sanity, cells: {}, agreement: {}, spread: {}, trades: {} };
  const line = (id, x) => console.log(`${id.padEnd(38)} ${String(x.trades).padStart(5)} trades  win ${x.winPct}%  gross ${x.grossR}R  net ${x.avgR}R  PF ${x.costs["1x"].profitFactor}  t ${x.t}  ci ${x.ci95}  DSR ${x.dsr}  return ${x.costs["1x"].totalPct}%  max DD ${x.costs["1x"].maxDdPct}%  Sharpe ${x.costs["1x"].sharpe}  older ${x.older.avg} newer ${x.newer.avg}  ${x.status}${x.promising ? " PROMISING" : ""}`);
  const record = (id, x) => registry.record(id, { trades: x.trades, avgR: x.avgR, t: x.t, dsr: x.dsr, status: x.status, older: x.older, newer: x.newer, promising: x.promising, from: dates[0], to: dates.at(-1) });
  for (const e of ENTRIES) {
    for (const m of MODELS) {
      const id = cell(m, e), { trades } = valentini(P, { model: m[0], session: m[1], entry: e, ticks: have }), kept = trades.filter(x => cov.has(x.date));
      out.trades[id] = kept; out.cells[id] = metrics(kept, dates, trials); line(id, out.cells[id]);
    }
    if (e === "lvn+tick30") { // the engine asks for 30, so 20 contracts times 1.5
      const ticks = new Map([...have].map(([t, x]) => [t, { buy30: x.maxBuy * 1.5, sell30: x.maxSell * 1.5 }])), kept = valentini(P, { model: "reversion", session: "london", entry: e, ticks }).trades.filter(x => cov.has(x.date));
      out.trades[LONDON20] = kept; const x = out.cells[LONDON20] = metrics(kept, dates, trials); line(LONDON20, x); record(LONDON20, x);
    }
    const id = `playbook|${e}`; out.cells[id] = metrics(MODELS.flatMap(m => out.trades[cell(m, e)]), dates, trials); line(id, out.cells[id]);
  }
  for (const m of MODELS) {
    const id = cell(m, "lvn+tick30"), x = out.cells[id];
    record(id, x);
    const list = bars(P, runs[m[0]].windows.filter(inside), have), aggr = firsts(list, "aggr"), tick = firsts(list, "tick30");
    out.agreement[m[0]] = { windowBars: list.length, aggrFired: aggr.length, aggrWithRealOrderPct: pct(aggr.filter(y => y.real).length, aggr.length), aggrAlsoTick30Pct: pct(aggr.filter(y => y.tick30).length, aggr.length), tick30Fired: tick.length, tick30AlsoAggrPct: pct(tick.filter(y => y.aggr).length, tick.length), tick20Fired: firsts(list, "tick20").length, aggrAlsoTick20Pct: pct(aggr.filter(y => y.tick20).length, aggr.length), allBarsWithRealOrderPct: pct(list.filter(y => y.real).length, list.length) };
    const next = y => { const r = have.get(y.t + 60); return r && { ...r, side: y.side }; };
    out.spread[m[0]] = { afterTick30: spread(tick.map(next), r => r.side), afterAggr: spread(aggr.map(next), r => r.side), allMinutes: spread(list.map(y => have.get(y.t))) };
  }
  console.table(out.agreement); for (const [m, x] of Object.entries(out.spread)) { console.log(m); console.table(x); }
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = { parseTicks, reduceTicks, coverage };
