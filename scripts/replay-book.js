// Replays past sessions through the same chain and paper book the live desk uses.
// Results go to data/replay-study.json and are labelled historical replay: they are
// never added to any account.
//   node scripts/replay-book.js                 study all sessions, 0 and 20 minute delay
//   node scripts/replay-book.js --evidence      rebuild data/evidence.json from research
// Grade rules were fixed before this study ran. Evidence is the same for every
// signal of an account, so it cannot favour one signal over another within it.
const fs = require("node:fs");
const path = require("node:path");
const { TD, ROOT, US, POLICIES, read, worldFile, accounts, loadEvidence, feedFor, practiceFeed, practiceEnv, breadthAt, confirmFor, calendarFor } = require("./lib/deskrun");
const { writeJson } = require("./lib/store");

const st = read(path.join(ROOT, "data", "forward", "state.json"));
const index = read(path.join(ROOT, "data", "world", "index.json"));
const market = Object.fromEntries(["SPY", ...US].map(s => [s, read(path.join(ROOT, "data", "bars", s + ".json"))]));
const world = Object.fromEntries(["Europe stocks", "Asia stocks"].map(g => [g, index[g].map(s => read(worldFile(s)))]));
const groupOf = { europe: "Europe stocks", asia: "Asia stocks" };
const tsClock = date => m => Date.parse(`${date}T00:00:00Z`) / 1000 + m * 60;

function replayDay(acct, date, policy, delayMin) {
  const strat = TD.STRATEGIES.find(s => s.id === acct.variant.strategy), rules = TD.DEFAULT_RULES, tsOf = tsClock(date);
  const spyBars = market.SPY.days[date], spyAbove = acct.session === "us" && spyBars ? TD.spyTrendMap(spyBars) : null;
  const list = acct.session === "us" ? US.map(s => ({ symbol: s, days: market[s].days })) : world[groupOf[acct.session]].map(x => ({ symbol: x.symbol, days: x.days }));
  const feed = {};
  for (const x of list) if (x.days[date]) feed[x.symbol] = feedFor({ ...x, date, tsOf, strat, variant: acct.variant, spyAbove });
  if (!Object.keys(feed).length) return null;
  const group = Object.values(feed).map(f => ({ bars: f.bars, vwap: f.c.vwap, index: f.index }));
  const book = TD.newBook({ date, account: acct.id, name: acct.name, policy: policy.id, requireGrade: policy.requireGrade, startEur: 50, strategy: acct.variant.strategy, variantId: TD.variantId(acct.variant) });
  const cal = calendarFor(date, acct.session), ev = loadEvidence()[TD.variantId(acct.variant)];
  TD.bookStep(book, feed, { rules, policy: TD.DESK_POLICY, strategyName: strat.name, sessionOpen: true, finished: true, recvAt: s => s + 300 + delayMin * 60,
    confirm: confirmFor(acct.session, { spyAbove, breadth: m => breadthAt(group, m) }),
    evidence: ev ? TD.evidenceFrom(ev.first, ev.second, TD.DESK_POLICY.evidenceMinTrades) : null,
    news: (sym, sec) => TD.newsCheck({ symbol: sym, signalSec: sec, cal, rules }) });
  return book;
}

function stats(trades) {
  const n = trades.length, sum = trades.reduce((s, t) => s + t.r, 0);
  return { trades: n, avgR: n ? TD.r2(sum / n) : null, wins: trades.filter(t => t.r > 0).length };
}

function study(acct, dates, policy, delayMin) {
  const half = Math.floor(dates.length / 2), run = ds => ds.map(d => replayDay(acct, d, policy, delayMin)).filter(Boolean);
  const pack = books => {
    const closed = books.flatMap(b => Object.values(b.items).filter(x => x.status === "CLOSED"));
    const f = books.map(TD.funnel).reduce((a, b) => { for (const k in b) a[k] = (a[k] || 0) + b[k]; return a; }, {});
    return { ...stats(closed), byGrade: Object.fromEntries(["A", "B", "C"].map(g => [g, stats(closed.filter(x => x.grade === g))])), funnel: f };
  };
  return { first: pack(run(dates.slice(0, half))), second: pack(run(dates.slice(half))) };
}

// How a practice book would have run on past sessions at that region's usual data delay.
const PRACTICE_DELAY = { us: 5, europe: 20, asia: 20 };
function practiceDay(date, region, skip = null, over = {}) {
  const tsOf = tsClock(date), us = region === "us", spyAbove = us ? TD.spyTrendMap(market.SPY.days[date]) : null, base = practiceEnv(date, region), P = TD.PRACTICE;
  const env = { ...base, rules: { ...base.rules, ...over.rules }, policy: { ...base.policy, ...over.policy }, lesson: over.lesson };
  const list = us ? US.map(s => ({ symbol: s, days: market[s].days })) : world[groupOf[region]].map(x => ({ symbol: x.symbol, days: x.days }));
  const feed = practiceFeed({ list, date, spyAbove, tsFor: () => tsOf, skip });
  const group = Object.values(feed).map(f => ({ bars: f.bars, vwap: f.c.vwap, index: f.index }));
  const book = TD.newBook({ date, account: P.id, name: "Practice", policy: "all", requireGrade: false, startEur: P.startUsd, strategy: "all", variantId: "all" });
  TD.bookStep(book, feed, { ...env, sessionOpen: true, finished: true, recvAt: s => s + 300 + PRACTICE_DELAY[region] * 60, evidence: null, confirm: confirmFor(us ? "us" : "world", { spyAbove, breadth: m => breadthAt(group, m) }), news: () => ({ status: "UNKNOWN", detail: "" }) });
  return book;
}

const practiceDates = region => region === "us" ? TD.replayableDates(market).filter(d => market.SPY.days[d]) : [...new Set(world[groupOf[region]].flatMap(x => Object.keys(x.days)))].sort().slice(10);

if (require.main === module) { // a study runs only when this file is the script, never when it is required
if (process.argv.includes("--lessons")) {
  // Walk forward: does more risk, the spread-stop rule or the Coach's lessons change the
  // dollars? Each variant's lessons read only its own earlier days. Halves split the dates.
  const OLD = { rules: { riskPerTradePct: 0.25, maxOpenPositions: 8, maxConsecutiveLosses: 8, dailyLossLimitPct: 3 }, policy: { maxPerGroup: 3, minStopPct: 0 } };
  const NEW = { rules: { riskPerTradePct: 0.5, maxOpenPositions: 12, maxConsecutiveLosses: 12, dailyLossLimitPct: 6 }, policy: { maxPerGroup: 4, minStopPct: 0 } };
  const variants = { "old limits": { ...OLD }, "more risk": { ...NEW }, "old + lessons": { ...OLD, lessons: true }, "old + min stop": { rules: OLD.rules, policy: { ...OLD.policy, minStopPct: 0.05 } },
    "more risk + lessons": { ...NEW, lessons: true }, "all three": { rules: NEW.rules, policy: { ...NEW.policy, minStopPct: 0.05 }, lessons: true } };
  const out = { generated: new Date().toISOString(), mode: "replay", rules: TD.LESSONS, regions: {} }, sum = l => l.reduce((s, x) => s + x, 0);
  for (const region of Object.keys(TD.PRACTICE.sessions)) {
    const dates = practiceDates(region), half = Math.floor(dates.length / 2);
    out.regions[region] = {};
    for (const [name, v] of Object.entries(variants)) {
      const history = [], days = [];
      for (const date of dates) {
        const lessons = v.lessons ? TD.lessons(history, date) : null;
        const b = practiceDay(date, region, null, { rules: v.rules, policy: v.policy, lesson: lessons ? t => TD.lessonFor(lessons, t) : undefined });
        const closed = Object.values(b.items).filter(x => x.status === "CLOSED");
        days.push({ usd: TD.bookEquity(b) - b.startEur, n: closed.length });
        for (const x of closed) history.push({ date, strategy: x.cand.strategy, side: x.side, m: x.m, r: x.r });
      }
      const pack = l => ({ trades: sum(l.map(d => d.n)), usd: TD.r2(sum(l.map(d => d.usd))), worstDay: TD.r2(Math.min(...l.map(d => d.usd))) });
      const r = out.regions[region][name] = { first: pack(days.slice(0, half)), second: pack(days.slice(half)) };
      console.log(region.padEnd(7), name.padEnd(20), `half1 ${String(r.first.trades).padStart(4)} trades ${r.first.usd} (worst day ${r.first.worstDay})`, `| half2 ${String(r.second.trades).padStart(4)} trades ${r.second.usd} (worst day ${r.second.worstDay})`);
    }
  }
  writeJson(path.join(ROOT, "data", "lessons-study.json"), out, 1);
} else if (process.argv.includes("--timemachine")) {
  // Walk forward, day by day. The plain book's closed trades become history; each
  // filtered day may only read history from earlier days. Halves split the dates.
  const out = { generated: new Date().toISOString(), mode: "replay", rules: TD.TIME_MACHINE, regions: {} };
  const sum = l => l.reduce((s, x) => s + x, 0), hist = {};
  for (const region of Object.keys(TD.PRACTICE.sessions)) {
    const dates = practiceDates(region), half = Math.floor(dates.length / 2), history = [], res = { plain: [], symbol: [], method: [] };
    for (const date of dates) {
      for (const mode of ["symbol", "method"]) {
        const b = practiceDay(date, region, (symbol, strategy) => !TD.timeMachine(history, { date, symbol, strategy, mode }).ok);
        res[mode].push({ date, usd: TD.bookEquity(b) - b.startEur, rs: Object.values(b.items).filter(x => x.status === "CLOSED").map(x => x.r) });
      }
      const p = practiceDay(date, region), closed = Object.values(p.items).filter(x => x.status === "CLOSED");
      res.plain.push({ date, usd: TD.bookEquity(p) - p.startEur, rs: closed.map(x => x.r) });
      for (const x of closed) history.push({ date, symbol: x.symbol, strategy: x.cand.strategy, r: x.r });
    }
    const pack = l => { const rs = l.flatMap(d => d.rs); return { trades: rs.length, avgR: rs.length ? TD.r2(sum(rs) / rs.length) : null, usd: TD.r2(sum(l.map(d => d.usd))) }; };
    out.regions[region] = Object.fromEntries(Object.entries(res).map(([k, l]) => [k, { first: pack(l.slice(0, half)), second: pack(l.slice(half)) }]));
    for (const [k, v] of Object.entries(out.regions[region])) console.log(region.padEnd(7), k.padEnd(7), `half1 ${v.first.trades} trades ${v.first.avgR}R $${v.first.usd}`, `| half2 ${v.second.trades} trades ${v.second.avgR}R $${v.second.usd}`);
    hist[region] = history;
  }
  writeJson(path.join(ROOT, "data", "timemachine-study.json"), out, 1);
  // The plain books' closed trades, which the live Time Machine reads as its past.
  writeJson(path.join(ROOT, "data", "timemachine-history.json"), { generated: out.generated, regions: hist }, 0);
} else if (process.argv.includes("--practice")) {
  const out = { generated: new Date().toISOString(), mode: "replay", regions: {} };
  for (const region of Object.keys(TD.PRACTICE.sessions)) {
  const dates = region === "us" ? TD.replayableDates(market).filter(d => market.SPY.days[d]) : [...new Set(world[groupOf[region]].flatMap(x => Object.keys(x.days)))].sort().slice(10);
  const books = dates.map(d => practiceDay(d, region));
  const all = books.flatMap(b => Object.values(b.items).filter(x => x.status === "CLOSED").sort((p, q) => p.exitSec - q.exitSec).map(x => ({ strategy: x.cand.strategy, r: x.r, usd: x.pnlEur, notional: x.notional, date: b.date })));
  const perDay = books.map(b => Object.values(b.items).filter(x => x.status === "CLOSED").length), days = books.length;
  const pnl = books.map(b => TD.bookEquity(b) - b.startEur), gate = TD.practiceGate(all);
  const cost = all.reduce((s, t) => s + t.notional * 2e-4, 0), sum = pnl.reduce((a, b) => a + b, 0);
  out.regions[region] = { delayMin: PRACTICE_DELAY[region], sessions: days, trades: all.length, perDayAvg: TD.r2(all.length / days), perDayMax: Math.max(...perDay), perDayMin: Math.min(...perDay), avgR: gate.avgR, grossUsd: TD.r2(sum), spreadCostUsd: TD.r2(cost), worstDayUsd: TD.r2(Math.min(...pnl)), bestDayUsd: TD.r2(Math.max(...pnl)), table: gate.table, wouldPause: gate.pause };
  }
  writeJson(path.join(ROOT, "data", "practice-study.json"), out, 1);
  for (const [r, x] of Object.entries(out.regions)) console.log(r, `${x.sessions} sessions, ${x.perDayAvg}/day (${x.perDayMin}-${x.perDayMax}), ${x.avgR}R, gross $${x.grossUsd}, spread $${x.spreadCostUsd}, pause ${x.wouldPause?.strategy ?? "none"}`, x.table.map(t => `${t.strategy} ${t.avgR}R/${t.trades}`).join(" "));
} else if (process.argv.includes("--evidence")) {
  const dates = TD.replayableDates(market).filter(d => d < st.startDate), half = Math.floor(dates.length / 2), cache = {}, out = {};
  for (const a of accounts(st).filter(x => x.session === "us")) {
    const s = ds => TD.variantStats(market, US, ds, a.variant, cache);
    out[TD.variantId(a.variant)] = { first: s(dates.slice(0, half)), second: s(dates.slice(half)), asOf: dates.at(-1) };
  }
  for (const g of read(path.join(ROOT, "data", "world-results.json")).groups) for (const v of g.consistent || []) out[`${g.group}|${v.id}`] = { first: v.first, second: v.second };
  for (const a of st.world) { const v = out[`${a.group}|${TD.variantId(a.variant)}`]; if (v) out[TD.variantId(a.variant)] = v; }
  for (const k of Object.keys(out)) if (k.includes(" stocks|") || k.includes("|") && /^[A-Z]/.test(k)) delete out[k];
  writeJson(path.join(ROOT, "data", "evidence.json"), out, 1);
  console.log(Object.entries(out).map(([k, v]) => `${k}: ${v.first.avg_r}R (${v.first.signals}) / ${v.second.avg_r}R (${v.second.signals})`).join("\n"));
} else {
  const started = Date.now(), out = { generated: new Date().toISOString(), mode: "replay", note: "Past sessions replayed through the live chain. Not added to any account. Grades are not probabilities.", accounts: {} };
  for (const a of accounts(st)) {
    const dates = a.session === "us" ? TD.replayableDates(market).filter(d => d < st.startDate)
      : [...new Set(world[groupOf[a.session]].flatMap(x => Object.keys(x.days)))].sort().slice(10).filter(d => d < "2026-11-05");
    out.accounts[a.id] = { name: a.name, sessions: dates.length, gate: {} };
    for (const p of POLICIES) for (const delay of [0, 20]) {
      out.accounts[a.id][`${p.id}_${delay}`] = study(a, dates, p, delay);
      const r = out.accounts[a.id][`${p.id}_${delay}`];
      console.log(`${a.id.padEnd(7)} ${p.id.padEnd(7)} delay ${String(delay).padStart(2)}m  first ${r.first.avgR}R (${r.first.trades})  second ${r.second.avgR}R (${r.second.trades})`);
    }
  }
  // Eight comparisons on the same history: a lone pass can be luck, so a pass is only a proposal.
  out.comparisons = 0;
  for (const a of Object.values(out.accounts)) for (const delay of [0, 20]) {
    const m = a[`mirror_${delay}`], g = a[`gradeA_${delay}`];
    a.gate[delay] = TD.gradeGate(m.first, m.second, g.first, g.second); out.comparisons++;
    console.log(`gate ${a.name} delay ${delay}m: ${a.gate[delay].pass ? "PASS" : "fail"}  ${a.gate[delay].detail}`);
  }
  writeJson(path.join(ROOT, "data", "replay-study.json"), out, 1);
  console.log(`done in ${Math.round((Date.now() - started) / 1000)}s`);
}
}
module.exports = { replayDay, practiceDay, practiceDates, market }; // scripts/experiments.js replays with these
