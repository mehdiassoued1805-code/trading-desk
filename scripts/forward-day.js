// The 7-day paper forward test of the champion on a €50 account.
//   node scripts/forward-day.js            run every completed session not yet in the test
//   node scripts/forward-day.js --practice run the 5 sessions before the test (labelled practice)
// Run scripts/fetch-bars.mjs first so today's bars and EURUSD=X are on disk.
// Writes data/forward/state.json and data/forward/<date>.json (the docs the page reads).
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
for (const f of ["core", "quality", "indicators", "agents", "session", "coach", "strategies", "forward", "model"]) require(path.join(ROOT, "src", f + ".js"));
const TD = globalThis.TD;
const { writeJson, withLock } = require("./lib/store");

const TICKERS = ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO", "JPM", "BAC", "XOM", "PLTR", "COIN", "UBER", "MU", "INTC", "SMCI", "MARA"];
const START_DATE = "2026-11-03", DAYS = 7, START_EUR = 50;
const OUT = path.join(ROOT, "data", "forward");
fs.mkdirSync(OUT, { recursive: true });
const read = f => JSON.parse(fs.readFileSync(f, "utf8"));
// The live desk and Claude's daily task can both start this script: only one runs.
const lock = withLock(path.join(OUT, "run.lock"), main);
if (lock.skipped) console.log("Another official run is in progress: nothing done.");

function main() {
const market = Object.fromEntries(["SPY", ...TICKERS].map(s => [s, read(path.join(ROOT, "data", "bars", s + ".json"))]));
const fx = read(path.join(ROOT, "data", "bars", "EURUSD=X.json")).days;
const champion = read(path.join(ROOT, "data", "champion.json"));
const statePath = path.join(OUT, "state.json");
const state = fs.existsSync(statePath) ? read(statePath) : {
  startEur: START_EUR, equityEur: START_EUR, startDate: START_DATE, plannedDays: DAYS, champion: champion.id, label: champion.label,
  why: champion.rule, backtest: { train: champion.train, test: champion.test }, days: [], practice: [],
  assumptions: "Paper only. Fractional shares, €0 commission, 1 tick slippage each way, 4x intraday buying power, P&L converted at that day's EUR/USD close from Yahoo.",
};
// Learning: the rules the desk trades with now, and every change the Coach made.
state.variant ||= champion.variant;
state.autoLearn ??= true;
state.ruleHistory ||= [];
const cache = {};
// A second €50 paper account on TJR's method, for a side-by-side comparison.
// Fixed rules, same risk limits and tie-break; it never touches the main test.
state.tjr ||= {
  startEur: START_EUR, equityEur: START_EUR, startDate: "2026-11-04", endDate: "2026-11-11", days: [],
  variant: { strategy: "tjr_sweep_fvg", targetR: null, longOnly: false, window: "day", trend: false },
  label: "TJR: sweep, break of structure, fair value gap · long and short · 09:35-15:00 · fixed rules",
};

// EUR/USD for a session: the last 5-minute close that day (falls back to the nearest earlier day).
const rateFor = date => {
  const d = Object.keys(fx).filter(x => x <= date).sort().at(-1);
  if (!d) throw new Error(`No EUR/USD rate on or before ${date}`);
  return fx[d].at(-1)[4];
};
const all = TD.replayableDates(market);
// Retrain the signal filter on every session BEFORE the day it will judge.
const rowCache = {};
const trainFor = date => {
  const m = TD.trainSignalModel(market, TICKERS, all.filter(d => d < date), { cache: rowCache });
  const { model, ...summary } = m;
  state.model = { ...summary, forDate: date, trained: new Date().toISOString() };
  console.log(`model for ${date}: unseen AUC ${m.oos.auc}, ${m.active ? `ACTIVE, filters below ${m.threshold}R` : "not trusted yet (gate failed), not filtering"}`);
  return m;
};
// Simultaneous signals: A-Z until the switch date, then by relative volume.
const tieFor = date => (state.tieBreak && date >= state.tieBreak.from ? state.tieBreak.mode : "alpha");
const runDay = (date, equityEur, variant, model = null) => {
  const res = TD.championDay({ market, date, watchlist: TICKERS, variant, equityEur, eurusd: rateFor(date), model, tieBreak: tieFor(date) });
  res.tieBreak = tieFor(date);
  res.model = model ? { active: model.active, threshold: model.threshold, auc: model.oos.auc } : null;
  const traded = [...new Set(res.trades.map(t => t.ticker))];
  res.bars = Object.fromEntries(traded.map(t => [t, market[t].days[date]])); // for the trade chart
  res.coach = TD.forwardCoach({ market, tickers: TICKERS, day: res, variant, dates: all.filter(d => d <= date), cache });
  return res;
};
const newDates = [];
const summary = r => ({ date: r.date, startEur: r.startEur, endEur: r.endEur, pnlEur: r.pnlEur, trades: r.trades.length, wins: r.trades.filter(t => t.pnlEur > 0).length, rules: r.variant });

if (process.argv.includes("--practice")) {
  let eq = START_EUR;
  state.practice = [];
  for (const d of all.filter(d => d < START_DATE).slice(-5)) {
    const r = runDay(d, eq, champion.variant); r.practice = true; eq = r.endEur; // practice never changes the rules
    fs.writeFileSync(path.join(OUT, `${d}.json`), JSON.stringify(r));
    state.practice.push(summary(r));
    console.log(`practice ${d}: ${r.trades.length} trades, ${r.pnlEur} €`);
  }
  trainFor(START_DATE); // the model the first test day will use
} else {
  const done = new Set(state.days.map(d => d.date));
  const todo = all.filter(d => d >= START_DATE && !done.has(d)).slice(0, DAYS - state.days.length);
  if (!todo.length) console.log(state.days.length >= DAYS ? `Test complete: ${DAYS} sessions done.` : "No new completed session yet.");
  for (const d of todo) {
    const r = runDay(d, state.equityEur, state.variant, trainFor(d));
    const p = r.coach.proposal;
    if (p && state.autoLearn) { // applies from the next session, never to the day it was learned on
      state.ruleHistory.push({ date: d, from: p.from, to: p.to, label: p.label, evidence: p.evidence });
      state.variant = p.variant; state.label = p.label;
      r.coach.applied = true;
    }
    const T = state.tjr;
    if (d >= T.startDate && d <= T.endDate && !T.days.some(x => x.date === d)) {
      const t = TD.championDay({ market, date: d, watchlist: TICKERS, variant: T.variant, equityEur: T.equityEur, eurusd: rateFor(d), tieBreak: tieFor(d) });
      t.trades.forEach(x => (x.lesson = TD.tradeLesson(x, market[x.ticker].days[d])));
      t.bars = Object.fromEntries([...new Set(t.trades.map(x => x.ticker))].map(k => [k, market[k].days[d]]));
      r.tjr = t; T.days.push(summary(t)); T.equityEur = t.endEur;
      console.log(`  TJR account ${d}: ${t.trades.length} trades, ${t.pnlEur} €, equity ${t.endEur} €`);
    }
    writeJson(path.join(OUT, `${d}.json`), r);
    newDates.push(d);
    state.days.push(summary(r)); state.equityEur = r.endEur;
    console.log(`day ${state.days.length}/${DAYS} ${d}: ${r.trades.length} trades, ${r.pnlEur} €, equity ${r.endEur} € | Coach: ${r.coach.summary}`);
  }
}
// World accounts: the two best research leads, on sessions after they were chosen.
// Run scripts/fetch-world.mjs first. Only finished calendar days count, so a session
// still open at run time can never be read as a whole day.
const WORLD = path.join(ROOT, "data", "world");
state.world ||= [
  { id: "europe", name: "Europe · ABCD, mornings", group: "Europe stocks", variant: { strategy: "aziz_abcd", targetR: 2, longOnly: true, window: "am", trend: false } },
  { id: "asia", name: "Asia · VWAP pullback, mornings", group: "Asia stocks", variant: { strategy: "shannon_vwap", targetR: 3, longOnly: true, window: "am", trend: false } },
].map(a => ({ ...a, startEur: START_EUR, equityEur: START_EUR, startDate: "2026-11-05", endDate: "2026-11-11", days: [] }));
if (!process.argv.includes("--practice") && fs.existsSync(path.join(WORLD, "index.json"))) {
  const index = read(path.join(WORLD, "index.json"));
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date());
  for (const a of state.world) {
    const inst = (index[a.group] || []).map(s => read(path.join(WORLD, `${s.replace(/[^A-Za-z0-9.-]/g, "_")}.json`)));
    const dates = [...new Set(inst.flatMap(x => Object.keys(x.days)))].sort()
      .filter(d => d >= a.startDate && d <= a.endDate && d < today && !a.days.some(x => x.date === d));
    for (const d of dates) {
      const r = TD.regionDay({ instruments: inst, date: d, variant: a.variant, equityEur: a.equityEur });
      a.days.push(r); a.equityEur = r.endEur;
      console.log(`  ${a.name} ${d}: ${r.trades.length} trades, ${r.pnlEur} €, equity ${r.endEur} €`);
    }
  }
}
state.dataMode = "replay"; // the official record is decided after the session
state.costReport = costReport(state);
state.updated = new Date().toISOString();
writeJson(statePath, state, 1);
// What Claude's daily task still has to copy to the page's database.
const syncFile = path.join(OUT, "pending-sync.json");
const pending = fs.existsSync(syncFile) ? read(syncFile) : { dates: [] };
writeJson(syncFile, { dates: [...new Set([...pending.dates, ...newDates])], state: true });
console.log(`state: ${state.days.length}/${DAYS} days, equity ${state.equityEur} €`);
try { require("./vault-notes").writeNotes(); } catch (e) { console.log(`vault notes skipped: ${e.message}`); } // never block the test
}

// Gross result against estimated costs. Reported only: official equity is the
// rule set the test started with (no commission), so it stays comparable.
function costReport(state) {
  const size = t => t.notional ?? (t.shares * t.entry) / (t.eurusd || 1.15);
  const load = d => { try { return read(path.join(OUT, `${d}.json`)); } catch { return null; } };
  const us = key => state.days.flatMap(x => { const r = load(x.date), day = key ? r?.[key] : r; return (day?.trades || []).map(t => ({ ...t, eurusd: day.eurusd })); });
  const accounts = { crabel: us(null), tjr: us("tjr"), ...Object.fromEntries((state.world || []).map(a => [a.id, a.days.flatMap(d => d.trades)])) };
  return Object.fromEntries(Object.entries(accounts).map(([id, tr]) => [id, { trades: tr.length,
    commissionFree: TD.netPnl(tr, size, TD.COST_MODELS.commissionFree), perOrder: TD.netPnl(tr, size, TD.COST_MODELS.perOrder) }]));
}
