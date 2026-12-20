// Experiment av (Dec 5, the user said "Yes, set it up" after the AXON liquidation map was built): when a 15-minute bar takes out
// an unusually large block of the MODEL's estimated liquidations (scripts/lib/cryptomath.js liqEstimate), fade it for an hour.
// The "liquidity grab" story: forced orders overshoot, then price snaps back. Binance keeps only 30 days of 15-minute open
// interest, so every run also stores what it downloads (data/liqsweep/<sym>.json) and the sample grows a day at a time.
// Before the decision date the result is shown as "collecting data" and never recorded as a verdict.
//   node scripts/experiment-liqsweep.js [--force]   (skips if it ran in the last 12 h; live.js calls it with the hourly jobs)
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { verdict } = require("./experiment-2y");
const M = require("./lib/cryptomath");
const SYMS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"], DIR = path.join(__dirname, "..", "data", "liqsweep"), OUT = path.join(__dirname, "..", "data", "shadow", "exp-av.json");
const BAR = 9e5, WINDOW = 672, Q = 0.95, HOLD = 4, FEE = 0.05, DECIDE = Date.UTC(2027, 1, 1); // verdict on data up to 2027-01-31
const TRIAL = {
  family: "experiment",
  hypothesis: "After a 15-minute bar on a Binance USD-M perpetual sweeps an unusually large share of the model's estimated liquidation levels on one side, price reverses over the next hour by more than the taker fees.",
  rule: "scripts/experiment-liqsweep.js: liqEstimate (default leverage mix 10/25/50/100x at 35/30/20/15%, mmr 0.4%, half long half short) on 15m bars and 15m open interest. Swept share = estimated liquidations the bar took out / open interest. Signal when one side's share is above 0 and above the 95th percentile of that side's previous 672 bars (7 days, known at the time); both sides at once = no trade. Long after a long-side sweep, short after a short-side sweep, enter at the next bar's open, exit 4 bars later at that bar's open; one trade at a time per coin; 0.05% taker fee a side; funding ignored (at most one print in an hour). BTCUSDT, ETHUSDT, SOLUSDT from the first stored open interest (about 2026-11-05, the endpoint's 30 days) to 2027-01-31.",
  metric: "Net % a trade, older and newer half by entry time, with t.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more (experiment-2y verdict), judged once on data up to 2027-01-31; earlier runs are interim only. Three cells. The follow-through (cascade) direction is NOT this trial: if the fade loses clearly before costs, that idea must be registered on its own.",
};

// bars: [{ t, o, h, l, c }] 15m in time order; oi: [[t, usd]]. Trades from index WINDOW on, using only data known at each bar's close.
// Swept share of open interest per bar, each side: L (estimated long liquidations taken out), S (shorts).
function shares(bars, oi, est = {}) { const E = M.liqEstimate(bars, oi, { ...est, cells: false }).cols, f = k => E.map(c => (c.oi > 0 ? c[k] / c.oi : 0)); return { E, L: f("hitL"), S: f("hitS") }; }
// The rule at bar i: 1 (fade a long sweep: buy), -1 (fade a short sweep: sell) or 0. Uses bars up to i only.
function sideAt({ E, L, S }, i, window = WINDOW, q = Q) {
  if (i < window || !(E[i]?.oi > 0)) return 0;
  const up = L[i] > 0 && L[i] > M.pastQuantile(L, i, window, q), dn = S[i] > 0 && S[i] > M.pastQuantile(S, i, window, q);
  return up === dn ? 0 : up ? 1 : -1; // none, or both sides at once
}
function trades(bars, oi, { window = WINDOW, q = Q, hold = HOLD, fee = FEE, est = {} } = {}) {
  const X = shares(bars, oi, est), out = [];
  for (let i = window, busy = -1; i + 1 + hold < bars.length; i++) {
    if (i <= busy) continue;
    const side = sideAt(X, i, window, q); if (!side) continue;
    const a = bars[i + 1].o, b = bars[i + 1 + hold].o, gross = side * (b / a - 1) * 100;
    out.push({ t: bars[i + 1].t / 1000, out: bars[i + 1 + hold].t / 1000, side: side > 0 ? "long" : "short", share: side > 0 ? X.L[i] : X.S[i], gross, r: gross - 2 * fee });
    busy = i + hold;
  }
  return out;
}

async function getJson(url) { const r = await fetch(url, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`Binance answered ${r.status} for ${url.split("?")[0]}`); return r.json(); }
const merge = (old, rows) => { const m = new Map(old.map(x => [x[0], x])); for (const x of rows) m.set(x[0], x); return [...m.values()].sort((a, b) => a[0] - b[0]); };
// Open interest pages go backwards from now (the endpoint keeps ~30 days); klines go forward from the first stored point.
async function load(sym) {
  const f = path.join(DIR, `${sym}.json`);
  // A missing file starts fresh; an unreadable one stops, so 30 days of stored history is never overwritten by a fresh download.
  let d = { oi: [], bars: [] }; try { d = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { if (e.code !== "ENOENT") throw new Error(`${f} is unreadable (${e.message}): fix or move it first`); }
  const have = d.oi.at(-1)?.[0] ?? 0, got = [];
  for (let end = Date.now(); ;) {
    let rows; try { rows = await getJson(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${sym}&period=15m&limit=500&endTime=${end}`); } catch (e) { if (got.length) break; throw e; }
    if (!Array.isArray(rows) || !rows.length) break;
    got.push(...rows.map(x => [x.timestamp, +x.sumOpenInterestValue]));
    if (rows[0].timestamp <= have || rows.length < 500) break;
    end = rows[0].timestamp - 1; await new Promise(z => setTimeout(z, 200));
  }
  d.oi = merge(d.oi, got);
  for (let s = d.bars.length ? d.bars.at(-1)[0] + BAR : d.oi[0][0] - BAR; ;) {
    const rows = (await getJson(`https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=15m&limit=1500&startTime=${s}`)).filter(k => k[6] < Date.now());
    d.bars = merge(d.bars, rows.map(k => [k[0], +k[1], +k[2], +k[3], +k[4]]));
    if (rows.length < 1500) break; s = rows.at(-1)[0] + BAR;
  }
  fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(`${f}.${process.pid}.tmp`, JSON.stringify(d)); fs.renameSync(`${f}.${process.pid}.tmp`, f); // whole file or nothing: the live robot reads it too
  return { bars: d.bars.map(([t, o, h, l, c]) => ({ t, o, h, l, c })), oi: d.oi };
}

async function main() {
  try { if (!process.argv.includes("--force") && Date.now() - Date.parse(JSON.parse(fs.readFileSync(OUT, "utf8")).ran) < 12 * 36e5) return; } catch {}
  for (const s of SYMS) registry.register({ id: `exp-av|${s}`, ...TRIAL });
  const final = Date.now() >= DECIDE, out = { ran: new Date().toISOString(), interim: !final, decideOn: "2027-01-31", cells: {} };
  for (const s of SYMS) {
    const { bars, oi } = await load(s), use = bars.filter(b => b.t < DECIDE), tr = trades(use, oi), v = verdict(tr);
    const avg = k => (tr.length ? +(tr.reduce((a, x) => a + x[k], 0) / tr.length).toFixed(3) : null);
    out.cells[`exp-av|${s}`] = { ...v, gross: avg("gross"), longs: tr.filter(x => x.side === "long").length, shorts: tr.filter(x => x.side === "short").length, from: new Date(oi[0][0]).toISOString().slice(0, 10), to: new Date(use.at(-1).t).toISOString().slice(0, 16), bars: use.length };
    console.log(s, final ? "VERDICT" : "interim", JSON.stringify(out.cells[`exp-av|${s}`].all), "gross", avg("gross"));
  }
  if (final) { const prev = (() => { try { return JSON.parse(fs.readFileSync(OUT, "utf8")); } catch { return {}; } })();
    if (prev.interim !== false) for (const [id, c] of Object.entries(out.cells)) registry.record(id, { n: c.all.n, avg: c.all.avg, t: c.all.t, promising: c.promising }); }
  fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
}
module.exports = { trades, shares, sideAt, load, SYMS, WINDOW, DECIDE, TRIAL };
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
