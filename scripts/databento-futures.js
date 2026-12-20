// Back-adjusted continuous CME futures from Databento (GLBX.MDP3), daily bars, for backtests.
//   node scripts/databento-futures.js [--max-usd 5] [--from 2010-06-07] [ES NQ ...]    (default: the desk's live futures)
// London Strategic Edge's continuous futures are not roll-adjusted (each roll is a price step). Databento's are not either,
// but it says which contract was the front month each day: ROOT.v.0 is the contract with the most volume the day before.
// So: the front contract's dates come from symbology.resolve, the daily bars of every contract from the parent ROOT.FUT, and
// at each roll the gap is measured on the last day both contracts have a bar. Method: ratio (each older bar is scaled by
// close(new) / close(old) of every later roll), so daily returns are the true front-contract returns and prices never go
// negative. A bar's raw price is its adjusted price divided by its factor.
// Bars are Databento's ohlcv-1d, which (shortcut: assumed, not checked against the docs) are UTC days, not CME sessions.
// Every request is priced first with metadata.get_cost; the run stops before downloading if the total is over --max-usd.
// Key: DATABENTO_API_KEY in trading-desk/.env, sent only to hist.databento.com and never logged.
// Output: data/databento/futures_<ROOT>_1d.json (gitignored: licensed data, kept on this PC).
const fs = require("node:fs");
const path = require("node:path");
const { parseEnv } = require("./lib/alpaca");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "data", "databento");
const HOST = "https://hist.databento.com/v0/";
const DATASET = "GLBX.MDP3";
const ROOTS = ["ES", "NQ", "YM", "RTY", "GC", "SI", "PL", "HG", "CL", "BZ", "NG", "6E", "6J", "6B", "ZN"]; // lsestream.js WANT

function key() {
  if (process.env.DATABENTO_API_KEY) return process.env.DATABENTO_API_KEY;
  try { return parseEnv(fs.readFileSync(path.join(ROOT, ".env"), "utf8")).DATABENTO_API_KEY || null; } catch { return null; }
}

// POST, form-encoded, HTTP Basic with the key as user name (as Databento's own Python client does).
// Errors carry the status and Databento's message only, so the key never reaches a log.
async function call(route, form, { fetchImpl = fetch, raw = false } = {}) {
  const k = key(); if (!k) throw new Error("No DATABENTO_API_KEY in trading-desk/.env");
  const res = await fetchImpl(HOST + route, { method: "POST", body: new URLSearchParams(form),
    headers: { Authorization: `Basic ${Buffer.from(`${k}:`).toString("base64")}` }, signal: AbortSignal.timeout(120000) });
  if (!res.ok) { let m = ""; try { const j = await res.json(); m = j.detail || j.message || ""; m = typeof m === "string" ? m : JSON.stringify(m); } catch { /* not JSON */ } throw new Error(`Databento answered HTTP ${res.status}${m ? `: ${m.slice(0, 200)}` : ""}`); }
  return raw ? res.text() : res.json();
}

// symbology.resolve result for "ES.v.0" -> [{ d0, d1, id }], d1 exclusive, oldest first.
const segments = list => list.map(x => ({ d0: x.d0, d1: x.d1, id: String(x.s) })).sort((a, b) => a.d0 < b.d0 ? -1 : 1);

// Databento CSV (pretty_px, pretty_ts, map_symbols) -> [{ date, id, symbol, o, h, l, c, v }]
function parseCsv(csv) {
  const lines = csv.trim().split(/\r?\n/), head = (lines.shift() || "").split(","), at = n => head.indexOf(n);
  const ix = ["ts_event", "instrument_id", "open", "high", "low", "close", "volume"].map(at);
  if (ix.includes(-1)) throw new Error(`Databento CSV has no ohlcv columns: ${head.join(",").slice(0, 120)}`);
  const sy = at("symbol");
  return lines.map(l => l.split(",")).map(x => ({ date: x[ix[0]].slice(0, 10), id: x[ix[1]], symbol: sy < 0 ? "" : x[sy],
    o: +x[ix[2]], h: +x[ix[3]], l: +x[ix[4]], c: +x[ix[5]], v: +x[ix[6]] })).filter(r => [r.o, r.h, r.l, r.c].every(Number.isFinite) && r.c > 0);
}

// Front-contract segments + every contract's daily bars -> { rolls, bars: [[date, o, h, l, c, v, factor]] } (ratio back-adjusted).
// A roll with no common day for both contracts is kept as a raw step and listed with gap null.
function backAdjust(segs, rows) {
  const by = new Map(); for (const r of rows) by.set(`${r.id}|${r.date}`, r);
  const front = segs.map(s => rows.filter(r => r.id === s.id && r.date >= s.d0 && r.date < s.d1).sort((a, b) => a.date < b.date ? -1 : 1));
  const rolls = [];
  for (let k = 1; k < segs.length; k++) {
    const prev = segs[k - 1], next = segs[k];
    // the last day before the switch that both contracts traded (instrument ids are reused over the years: stay close)
    const both = rows.filter(r => r.id === prev.id && r.date < next.d0 && r.date >= prev.d0 && by.has(`${next.id}|${r.date}`)).map(r => r.date).sort().at(-1);
    const a = both && by.get(`${prev.id}|${both}`), b = both && by.get(`${next.id}|${both}`);
    rolls.push({ date: next.d0, measured: both || null, from: a?.symbol || prev.id, to: b?.symbol || next.id, ratio: a ? b.c / a.c : 1, gap: a ? +(b.c - a.c).toFixed(6) : null });
  }
  const bars = []; let f = 1;
  for (let k = segs.length - 1; k >= 0; k--) {
    if (k < segs.length - 1) f *= rolls[k].ratio;
    for (let i = front[k].length - 1; i >= 0; i--) { const r = front[k][i]; bars.push([r.date, r.o * f, r.h * f, r.l * f, r.c * f, r.v, f]); }
  }
  return { rolls, bars: bars.reverse() };
}

async function run(roots, { from, maxUsd, o = {} }) {
  const to = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const daily = r => ({ dataset: DATASET, symbols: `${r}.FUT`, stype_in: "parent", schema: "ohlcv-1d", start: from, end: to });
  let usd = 0;
  for (const r of roots) usd += +(await call("metadata.get_cost", daily(r), o));
  console.log(`Databento price for ${roots.length} roots' daily bars ${from}..${to}: $${usd.toFixed(2)} (limit $${maxUsd})`);
  if (usd > maxUsd) throw new Error(`Over --max-usd ${maxUsd}: nothing downloaded`);
  fs.mkdirSync(OUT, { recursive: true });
  for (const r of roots) {
    const res = await call("symbology.resolve", { dataset: DATASET, symbols: `${r}.v.0`, stype_in: "continuous", stype_out: "instrument_id", start_date: from, end_date: to }, o);
    const segs = segments(res.result?.[`${r}.v.0`] || []);
    if (!segs.length) { console.log(`${r}: no front-month contracts found`); continue; }
    const rows = parseCsv(await call("timeseries.get_range", { ...daily(r), encoding: "csv", compression: "none", pretty_px: "true", pretty_ts: "true", map_symbols: "true" }, { ...o, raw: true }));
    const { rolls, bars } = backAdjust(segs, rows);
    fs.writeFileSync(path.join(OUT, `futures_${r}_1d.json`), JSON.stringify({ root: r, source: `Databento ${DATASET} ohlcv-1d, front contract ${r}.v.0 (volume roll), ratio back-adjusted`,
      fetchedAt: new Date().toISOString(), barFormat: ["dateUTC", "open", "high", "low", "close", "volume", "factor (raw = adjusted / factor)"], rolls, bars }));
    console.log(`${r}: ${bars.length} days ${bars[0]?.[0]}..${bars.at(-1)?.[0]}, ${rolls.length} rolls${rolls.some(x => x.gap === null) ? ` (${rolls.filter(x => x.gap === null).length} not measurable)` : ""}`);
  }
}

async function main() {
  const a = process.argv.slice(2), opt = n => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
  const roots = a.filter((x, i) => /^[0-9A-Z]{1,4}$/.test(x) && !["--max-usd", "--from"].includes(a[i - 1]));
  await run(roots.length ? roots : ROOTS, { from: opt("--from") || "2010-06-07", maxUsd: +(opt("--max-usd") ?? 5) });
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { segments, parseCsv, backAdjust, call, ROOTS };
