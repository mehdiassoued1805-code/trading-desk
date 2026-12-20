// Which setups survive Yahoo's delay in Europe and Asia? Replays each method, target,
// window and entry type at 20 minutes of delay, with estimated spread taken off.
// Results go to data/delay-study.json. Past sessions only: never added to any account.
//   node scripts/delay-study.js
// Many combinations are tried on the same 50 or so sessions, so some will pass by luck.
// A pass means "worth forward testing in the practice books", not "this has an edge".
const path = require("node:path");
const { TD, ROOT, read, worldFile, feedFor, breadthAt, confirmFor, practiceEnv } = require("./lib/deskrun");
const { writeJson } = require("./lib/store");

const DELAY_MIN = 20, SPREAD = 2e-4, MIN_HALF = 40;
const index = read(path.join(ROOT, "data", "world", "index.json"));
const GROUPS = { europe: "Europe stocks", asia: "Asia stocks" };
const tsClock = date => m => Date.parse(`${date}T00:00:00Z`) / 1000 + m * 60;

// One pass of detection per method and day; variants then only filter it.
function baseDay(list, date) {
  const first = TD.STRATEGIES[0], feed = {};
  for (const x of list) {
    if (!x.days[date]) continue;
    feed[x.symbol] = feedFor({ symbol: x.symbol, days: x.days, date, tsOf: tsClock(date), strat: first, variant: TD.practiceVariant(first.id), spyAbove: null });
    feed[x.symbol].raw = Object.fromEntries(TD.PRACTICE.strategies.map(id => {
      const strat = TD.STRATEGIES.find(s => s.id === id);
      return [id, TD.atlasScan({ strat, variant: TD.practiceVariant(id), c: feed[x.symbol].c, symbol: x.symbol, spyAbove: null })];
    }));
  }
  return feed;
}

function runItems(feed, date, region, v, entryMode, delayMin = DELAY_MIN) {
  const env = practiceEnv(date, region), f2 = {};
  for (const [sym, f] of Object.entries(feed)) {
    f2[sym] = { ...f, scan: f.raw[v.strategy].map(s => {
      const x = TD.variantSignal(s, s.ref, v);
      return { ...s, target: x.target, blocked: TD.variantBlock(v, s.side, s.m, null) };
    }) };
  }
  const group = Object.values(feed).map(f => ({ bars: f.bars, vwap: f.c.vwap, index: f.index }));
  const book = TD.newBook({ date, account: "study", name: "Study", policy: "x", requireGrade: false, startEur: 100000, strategy: v.strategy, variantId: "x" });
  TD.bookStep(book, f2, { ...env, policy: { ...env.policy, entryMode }, sessionOpen: true, finished: true, recvAt: s => s + 300 + delayMin * 60, evidence: null,
    confirm: confirmFor("world", { breadth: m => breadthAt(group, m) }), news: () => ({ status: "UNKNOWN", detail: "" }) });
  return Object.values(book.items).filter(x => x.status === "CLOSED");
}
const runDay = (...a) => runItems(...a).map(x => ({ net: x.r - SPREAD * x.entry / Math.abs(x.entry - x.plan.stop) }));

module.exports = { baseDay, runItems, GROUPS, index }; // scripts/experiments.js replays with these
if (require.main === module) {
const avg =l => (l.length ? TD.r2(l.reduce((s, x) => s + x.net, 0) / l.length) : null);
const out = { generated: new Date().toISOString(), mode: "replay", delayMin: DELAY_MIN, spreadBps: 2, minHalf: MIN_HALF, regions: {} };
for (const [region, group] of Object.entries(GROUPS)) {
  const list = index[group].map(s => read(worldFile(s))).map(x => ({ symbol: x.symbol, days: x.days }));
  const dates = [...new Set(list.flatMap(x => Object.keys(x.days)))].sort().slice(10).filter(d => d < "2026-11-05");
  const days = dates.map(d => [d, baseDay(list, d)]), half = Math.floor(days.length / 2), rows = [];
  for (const strategy of TD.PRACTICE.strategies) for (const targetR of [null, 1, 2, 3]) for (const window of ["day", "am"]) for (const entryMode of ["market", "limit"]) {
    const v = { ...TD.practiceVariant(strategy), targetR, window };
    const run = part => part.flatMap(([d, f]) => runDay(f, d, region, v, entryMode));
    const a = run(days.slice(0, half)), b = run(days.slice(half));
    rows.push({ strategy, targetR, window, entryMode, first: { avgR: avg(a), trades: a.length }, second: { avgR: avg(b), trades: b.length }, pass: a.length >= MIN_HALF && b.length >= MIN_HALF && avg(a) > 0 && avg(b) > 0 });
  }
  const passed = rows.filter(r => r.pass).sort((p, q) => Math.min(q.first.avgR, q.second.avgR) - Math.min(p.first.avgR, p.second.avgR));
  const byEntry = m => { const l = rows.filter(r => r.entryMode === m && r.first.trades + r.second.trades >= 2 * MIN_HALF); return { combos: l.length, positiveBoth: l.filter(r => r.first.avgR > 0 && r.second.avgR > 0).length }; };
  out.regions[region] = { sessions: days.length, tested: rows.length, passed, market: byEntry("market"), limit: byEntry("limit"), rows };
  console.log(`${region}: ${days.length} sessions, ${rows.length} tested, ${passed.length} passed. market ${JSON.stringify(byEntry("market"))} limit ${JSON.stringify(byEntry("limit"))}`);
  for (const r of passed.slice(0, 8)) console.log(`  ${r.strategy} target ${r.targetR ?? "own"} ${r.window} ${r.entryMode}: ${r.first.avgR}R (${r.first.trades}) / ${r.second.avgR}R (${r.second.trades})`);
}
writeJson(path.join(ROOT, "data", "delay-study.json"), out, 1);
}
