// Experiment ax: regime-filtered trend following, from the user's Dec 9, 2026 spec ("look only for missing part and test
// strategy"). EMA 20/100 with a 200-day SMA regime filter, long only, 2 ATR initial and trailing stops, 0.5% risk a
// trade, 20% per symbol and 60% in total, a 1.5% daily-loss stop and a 6% drawdown kill switch, on SPY and QQQ daily
// bars with $10,000. The engine is scripts/lib/regimetrend.js. Nothing here trades: a pass earns a paper forward test.
// Data: Yahoo daily bars, dividend- and split-adjusted with Yahoo's adjclose (so buy-and-hold includes dividends); the
// cash benchmark is the 13-week T-bill yield (^IRX). Train 2000-2012, validation 2013-2019, unseen test 2020 on: each a
// fresh $10,000 account. The parameters are the spec's; the sensitivity grid runs on train and validation only.
//   node scripts/experiment-regime-trend.js [--config=file.json]   (overrides any of regimetrend.js's DEFAULTS)
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const R = require("./lib/regimetrend");
const svg = require("./lib/svgchart");

const ROOT = path.join(__dirname, ".."), OUT = path.join(ROOT, "data", "shadow"), CACHE = path.join(ROOT, "data", "daily");
const PERIODS = { train: ["2000-01-01", "2012-12-31"], validation: ["2013-01-01", "2019-12-31"], test: ["2020-01-01", "9999-12-31"] };
const arg = process.argv.find(a => a.startsWith("--config="));
const OVR = arg ? JSON.parse(fs.readFileSync(arg.slice(9), "utf8")) : {}, CFG = { ...R.DEFAULTS, ...OVR };
const SYMS = OVR.symbols || ["SPY", "QQQ"]; // a config may name other Yahoo tickers
// A config run is its own trial: " with stopAtr 3, trailAtr 3" on its ids and files; it skips the grid.
const TAG = Object.keys(OVR).length ? ` with ${Object.entries(OVR).map(([k, v]) => `${k} ${v}`).join(", ")}` : "", NAME = TAG ? `exp-ax-${Object.entries(OVR).map(([k, v]) => k + v).join("-")}` : "exp-ax";
const STRESS = { commission: CFG.commission * 3, minCommission: CFG.minCommission * 3, halfSpreadBps: CFG.halfSpreadBps * 3, slipBps: CFG.slipBps * 3 };
const NOKILL = { maxDdPct: Infinity };
const GRID = []; for (const fast of [10, 20, 50]) for (const slow of [50, 100, 200]) if (slow > fast) for (const stopAtr of [1.5, 2, 3]) GRID.push({ fast, slow, stopAtr, trailAtr: stopAtr });

const THRESHOLD = "Promising only if, in BOTH the validation and the unseen test period, the rule as specified has an excess Sharpe (over T-bills) of 0.5 or more, a higher Sharpe than 50/50 buy-and-hold of SPY and QQQ, a smaller maximum drawdown than it, and 30 or more closed trades; and the test period with three times the costs keeps an excess Sharpe above 0. Promising earns a paper forward test only.";
const TRIALS = [
  { id: "exp-ax|regime trend 20/100/200|as specified" + TAG, rule: (TAG ? `As specified but${TAG}. ` : "") + "Spec rules exactly (scripts/lib/regimetrend.js DEFAULTS): long when EMA20 > EMA100 and close > SMA200 at a daily close, in at the next open; out at the next open after either fails, or at the 2 ATR(14) stop, trailed to 2 ATR under each close and never loosened (a gap below it fills at the open). Size min(0.5% equity / 2 ATR, 20% equity / price), whole shares, 60% total cap, cash checked. 1.5% daily loss: out next open, no entries for a day. 6% drawdown from the peak: out and off for the rest of the period. Costs: $0.005 a share (min $1), 1 bp half spread, 2 bp slippage a side." },
  { id: "exp-ax|regime trend 20/100/200|no drawdown kill (diagnostic)" + TAG, rule: `As specified${TAG} but` + " without the 6% drawdown kill switch, to show the rule itself over whole periods. Reported, not judged." },
];
if (!TAG) for (const g of GRID) TRIALS.push({ id: `exp-ax|grid ${g.fast}/${g.slow} stop ${g.stopAtr} ATR`, rule: `Sensitivity grid, train and validation only, without the drawdown kill: EMA ${g.fast}/${g.slow}, SMA200 filter, stop and trail ${g.stopAtr} ATR, the rest as specified. Reported, not judged.` });

async function yahoo(sym) {
  const file = path.join(CACHE, `exp-ax-${sym.replace(/\W/g, "")}.json`), today = new Date().toISOString().slice(0, 10);
  try { const c = JSON.parse(fs.readFileSync(file, "utf8")); if (c.retrievedAt.slice(0, 10) === today) return c; } catch {}
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?period1=0&period2=${Math.floor(Date.now() / 1000)}&interval=1d&events=div,splits`;
  const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`Yahoo answered HTTP ${r.status} for ${sym}`);
  const j = (await r.json()).chart.result[0], q = j.indicators.quote[0], adj = j.indicators.adjclose?.[0]?.adjclose;
  const raw = j.timestamp.map((t, i) => { const f = adj && q.close[i] ? adj[i] / q.close[i] : 1, d = new Date((t + j.meta.gmtoffset) * 1000).toISOString().slice(0, 10);
    return [d, q.open[i] * f, q.high[i] * f, q.low[i] * f, q.close[i] * f, q.volume[i] ?? 0]; });
  const c = { symbol: sym, source: "Yahoo Finance chart API v8, daily", adjusted: adj ? "dividends and splits (adjclose / close applied to OHLC)" : "splits only", retrievedAt: new Date().toISOString(), raw };
  fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(file, JSON.stringify(c));
  return c;
}

const pct = x => (x == null ? "—" : `${(x * 100).toFixed(1)}%`), n2 = x => (x == null ? "—" : x.toFixed(2));
const brief = m => m && { cagr: m.cagr, sharpe: m.sharpe, sortino: m.sortino, maxDd: m.maxDd, calmar: m.calmar, trades: m.trades, winRate: m.winRate, profitFactor: m.profitFactor, exposure: m.exposure };

async function main() {
  const known = registry.read();
  for (const t of TRIALS) registry.register({ family: "experiment", hypothesis: "EMA 20/100 trend following with a 200-day SMA regime filter, 2 ATR stops and 0.5% risk sizing beats buy-and-hold on a risk-adjusted basis on SPY and QQQ after costs, out of sample.", metric: "Excess Sharpe over T-bills, max drawdown, CAGR, trades, against 50/50 buy-and-hold, by period (train 2000-12, validation 2013-19, test 2020-); test with 3x costs.", threshold: THRESHOLD, ...t }, undefined, known);
  const data = {}, issues = {}, meta = {};
  for (const s of SYMS) { const c = await yahoo(s), v = R.validate(c.raw, CFG); data[s] = v.bars; issues[s] = v.issues; meta[s] = { source: c.source, adjusted: c.adjusted, retrievedAt: c.retrievedAt, first: v.bars[0][0], last: v.bars.at(-1)[0], bars: v.bars.length }; }
  let cash = new Map(), cashNote = "13-week T-bill yield (^IRX), annual % / 252 a trading day";
  try { const c = await yahoo("^IRX"); for (const b of c.raw) if (b[4] > 0) cash.set(b[0], b[4] / 100 / 252); } catch (e) { cashNote = `T-bill data unavailable (${e.message}): the cash benchmark and excess returns use 0%`; }
  const cashRun = (from, to) => { let eq = CFG.capital; const curve = [...new Set(data.SPY.map(b => b[0]))].filter(d => d >= from && d <= to).map(d => ({ d, eq: (eq *= 1 + (cash.get(d) || 0)), invested: false })); return { curve, trades: [] }; };

  const periods = {};
  for (const [name, [from, to]] of Object.entries(PERIODS)) {
    const W = { from, to }, spec = R.backtest(data, CFG, W), diag = R.backtest(data, { ...CFG, ...NOKILL }, W);
    const ma = R.backtest(data, { ...CFG, regimeOn: false, stopsOn: false, sizing: "equal", dayLossPct: Infinity, maxDdPct: Infinity }, W);
    const bh = R.buyHold(data, CFG, W), bhEach = Object.fromEntries(SYMS.map(s => [s, R.metrics(R.buyHold({ [s]: data[s] }, CFG, W), cash, CFG.capital)]));
    periods[name] = { from: spec.curve[0].d, to: spec.curve.at(-1).d, spec: R.metrics(spec, cash, CFG.capital), diagnostic: R.metrics(diag, cash, CFG.capital), plainMa: R.metrics(ma, cash, CFG.capital),
      buyHold: R.metrics(bh, cash, CFG.capital), buyHoldEach: bhEach, cash: R.metrics(cashRun(from, to), cash, CFG.capital),
      stress3x: R.metrics(R.backtest(data, { ...CFG, ...STRESS }, W), cash, CFG.capital), stress3xDiagnostic: R.metrics(R.backtest(data, { ...CFG, ...STRESS, ...NOKILL }, W), cash, CFG.capital),
      halted: spec.halted, killLog: spec.log.filter(x => /kill|daily loss/.test(x.why)), rejected: spec.log.filter(x => /rejected/.test(x.why)).length, cancelled: spec.cancelled,
      monthly: R.monthly(diag.curve, CFG.capital), trades: spec.trades, tradesDiagnostic: diag.trades, open: spec.open, _curves: { spec: spec.curve, diag: diag.curve, bh: bh.curve } };
  }
  // Year by year: a fresh account each calendar year, as specified (the kill switch resets each year).
  const years = {};
  for (let y = 2000; y <= +new Date().toISOString().slice(0, 4); y++) { const W = { from: `${y}-01-01`, to: `${y}-12-31` }, m = R.metrics(R.backtest(data, CFG, W), cash, CFG.capital), b = R.metrics(R.buyHold(data, CFG, W), cash, CFG.capital); if (m) years[y] = { spec: m.totalReturn, maxDd: m.maxDd, trades: m.trades, buyHold: b.totalReturn }; }
  const grid = TAG ? [] : GRID.map(g => ({ ...g, ...Object.fromEntries(["train", "validation"].map(p => [p, brief(R.metrics(R.backtest(data, { ...CFG, ...g, ...NOKILL }, { from: PERIODS[p][0], to: PERIODS[p][1] }), cash, CFG.capital))])) }));

  const ok = p => { const P = periods[p]; return P.spec.sharpe >= 0.5 && P.spec.sharpe > P.buyHold.sharpe && P.spec.maxDd > P.buyHold.maxDd && P.spec.trades >= 30; };
  const promising = ok("validation") && ok("test") && periods.test.stress3x.sharpe > 0;
  registry.record(TRIALS[0].id, { promising, byPeriod: Object.fromEntries(Object.entries(periods).map(([k, P]) => [k, { spec: brief(P.spec), buyHold: brief(P.buyHold), stress3x: brief(P.stress3x), halted: P.halted }])) });
  registry.record(TRIALS[1].id, { promising: null, note: "diagnostic, not judged", byPeriod: Object.fromEntries(Object.entries(periods).map(([k, P]) => [k, brief(P.diagnostic)])) });
  for (const g of grid) registry.record(`exp-ax|grid ${g.fast}/${g.slow} stop ${g.stopAtr} ATR`, { promising: null, note: "sensitivity, not judged", train: g.train, validation: g.validation });

  fs.mkdirSync(OUT, { recursive: true });
  const curves = Object.fromEntries(Object.entries(periods).map(([k, P]) => { const c = P._curves; delete P._curves; return [k, c]; }));
  fs.writeFileSync(path.join(OUT, `${NAME}.json`), JSON.stringify({ at: new Date().toISOString(), config: CFG, stress: STRESS, symbols: SYMS, data: meta, dataIssues: issues, cash: cashNote, periods: PERIODS, threshold: THRESHOLD, promising, results: periods, years, grid }, (k, v) => (v === Infinity ? "none" : v), 1));
  const csv = ["period,symbol,entry_date,entry_px,exit_date,exit_px,qty,pnl,return,why", ...Object.entries(periods).flatMap(([k, P]) => P.trades.map(t => [k, t.sym, t.entryDate, t.entryPx.toFixed(2), t.exitDate, t.exitPx.toFixed(2), t.qty, t.pnl.toFixed(2), (t.ret * 100).toFixed(2) + "%", `"${t.why}"`].join(",")))];
  fs.writeFileSync(path.join(OUT, `${NAME}-trades.csv`), csv.join("\n") + "\n");
  // Charts: the three periods back to back (each a fresh $10,000), weekly points.
  const wk = c => c.filter((_, i) => i % 5 === 0 || i === c.length - 1), all = k => Object.values(curves).flatMap(c => wk(c[k])), yr = d => +d.slice(0, 4) + (+d.slice(5, 7) - 1) / 12;
  const dd = c => { let pk = 0; return c.map(x => { pk = Math.max(pk, x.eq); return [yr(x.d), (x.eq / pk - 1) * 100]; }); };
  fs.writeFileSync(path.join(OUT, `${NAME}-equity.svg`), svg.lines("Exp ax · equity, $10,000 at the start of each period (train · validation · test)", [{ name: "As specified", points: all("spec").map(x => [yr(x.d), x.eq]) }, { name: "No kill switch", points: all("diag").map(x => [yr(x.d), x.eq]) }, { name: "Buy and hold, equal weight", points: all("bh").map(x => [yr(x.d), x.eq]) }], { xLabel: x => String(Math.round(x)), unit: "$" }));
  fs.writeFileSync(path.join(OUT, `${NAME}-drawdown.svg`), svg.lines("Exp ax · drawdown from each period's peak", [{ name: "No kill switch", points: Object.values(curves).flatMap(c => dd(wk(c.diag))) }, { name: "Buy and hold, equal weight", points: Object.values(curves).flatMap(c => dd(wk(c.bh))) }], { xLabel: x => String(Math.round(x)), unit: "%", zeroLine: true }));

  // Console report
  console.log(`Experiment ax${TAG}: regime trend 20/100/200 on ${SYMS.join(", ")}, ${meta.SPY.adjusted}; cash = ${cashNote}.`);
  const row = (label, m) => console.log(`  ${label.padEnd(26)} CAGR ${pct(m.cagr).padStart(7)}  Sharpe ${n2(m.sharpe).padStart(5)}  Sortino ${n2(m.sortino).padStart(5)}  maxDD ${pct(m.maxDd).padStart(7)}  Calmar ${n2(m.calmar).padStart(5)}  trades ${String(m.trades).padStart(3)}  win ${pct(m.winRate).padStart(6)}  PF ${n2(m.profitFactor).padStart(5)}  exposure ${pct(m.exposure).padStart(6)}  fees+slip $${(m.fees + m.slippage).toFixed(0)}`);
  for (const [k, P] of Object.entries(periods)) {
    console.log(`\n${k} ${P.from} to ${P.to}${P.halted ? `  · kill switch fired ${P.killLog.find(x => /kill/.test(x.why))?.d}` : ""}`);
    row("As specified", P.spec); row("No kill switch (diag.)", P.diagnostic); row("3x costs", P.stress3x); row("3x costs, no kill (diag.)", P.stress3xDiagnostic);
    row("Plain EMA 20/100", P.plainMa); row(`Buy and hold, equal ${SYMS.length}`, P.buyHold); for (const s of SYMS) row(`Buy and hold ${s}`, P.buyHoldEach[s]); row("Cash (T-bills)", P.cash);
    console.log("  Rule's net P&L by symbol: " + SYMS.map(s => { const t = P.trades.filter(x => x.sym === s); return `${s} $${t.reduce((a, x) => a + x.pnl, 0).toFixed(0)} (${t.length} trades)`; }).join(" · "));
  }
  console.log(`\nVerdict: ${promising ? "PROMISING (earns a paper forward test only)" : "not promising"} · results in data/shadow/${NAME}.json, -trades.csv, -equity.svg, -drawdown.svg`);
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); }); // fails closed: no data, no result
module.exports = { PERIODS, GRID, THRESHOLD };
