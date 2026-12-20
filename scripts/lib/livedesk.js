// The live side of the decision chain: paper books on disk, the radar, agent status,
// reconciliation and health. Every value sent to the page comes from here, and every
// one of them is computed from recorded bars and decisions.
const fs = require("node:fs");
const path = require("node:path");
const { TD, ROOT, POLICIES, read, accounts, loadEvidence, feedFor, practiceFeed, practiceEnv, applied, costMinStop, breadthAt, confirmFor, calendarFor } = require("./deskrun");
const { writeJson, readJson, appendLine } = require("./store");
const feedLib = require("./feed");
const { itemTrade, whereOf } = require("./tradelog");
const { net } = require("./costs");
const control = require("./control");

const DIR = path.join(ROOT, "data", "live");
const STATE = path.join(ROOT, "data", "forward", "state.json");
const LEDGER = path.join(DIR, "ledger.json");
const DAILY = path.join(DIR, "daily.json");
const REC = path.join(DIR, "reconcile.json");
const PRACTICE = path.join(DIR, "practice.json");
const bookFile = (date, sess) => path.join(DIR, "books", `${date}-${sess}.json`);
const decisionsFile = date => path.join(ROOT, "data", "decisions", `${date}.jsonl`);

const books = {};   // "<date>-<session>" -> { "<account>:<policy>": book }
const radar = {};   // session -> rows
const regimes = {}; // session -> { label, detail, date }
const activity = {}; // agent -> { at, detail }
const health = { lastTick: null, calendar: null, earnings: null, lastBookWrite: null };
const safety = { halted: false, reason: null, at: null };
// A pause asked for by the user. Unlike a safety halt it is lifted by Resume, and it
// survives a restart. Open positions are still managed either way.
let paused = control.state().paused;
const safetyView = () => (paused && !safety.halted ? { halted: true, paused: true, reason: "New entries paused from the desktop app", at: control.state().at ?? null } : safety);
let liveRef = null, ledger = {}, daily = {}, reconciled = [], practice = {};

const touch = (agent, detail) => { activity[agent] = { at: new Date().toISOString(), detail }; };
function halt(reason) {
  if (!safety.halted) console.log(`SAFETY HALT: ${reason}. New entries stopped; open positions are still managed.`);
  Object.assign(safety, { halted: true, reason, at: new Date().toISOString() });
}

function init(live) {
  liveRef = live;
  try {
    if (fs.existsSync(LEDGER)) ledger = readJson(LEDGER).value;
    if (fs.existsSync(DAILY)) daily = readJson(DAILY).value;
    if (fs.existsSync(REC)) reconciled = readJson(REC).value;
    if (fs.existsSync(PRACTICE)) practice = readJson(PRACTICE).value;
    const dir = path.dirname(bookFile("x", "x"));
    if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir).filter(x => x.endsWith(".json")).sort().slice(-40)) {
      const { value, recovered } = readJson(path.join(dir, f));
      books[f.slice(0, -5)] = value;
      if (recovered) console.log(`Recovered ${f} from its backup copy.`);
    }
  } catch (e) { halt(`Paper book on disk could not be read: ${e.message}`); }
}

function regimeUS(market, date) {
  const prior = s => {
    const days = market[s].days, ds = Object.keys(days).filter(d => d < date).sort().slice(-10);
    return ds.map(d => ({ date: d, bars: days[d], ...TD.daySummary(days[d]) }));
  };
  const r = TD.marketRegime({ prior: { SPY: prior("SPY"), QQQ: prior("QQQ") } }, TD.DEFAULT_RULES);
  return { label: r.regime.replace("_", " "), detail: r.reason, date };
}

// Every decision reaches the day's log once, when it is final.
function record(book, date) {
  // The money line: one point per pass, valued at the last bar seen.
  const t = Math.floor(Date.now() / 1000), eq = TD.bookEquity(book);
  if (book.tape?.at(-1)?.e !== eq || !book.tape?.length) book.tape = [...(book.tape || []), { t, e: eq }].slice(-400);
  for (const it of Object.values(book.items)) {
    if (it.logged || !["CLOSED", "EXPIRED", "CANCELLED", "REJECTED", "FILTERED"].includes(it.status)) continue;
    appendLine(decisionsFile(date), { id: it.id, status: it.status, grade: it.grade ?? null, head: it.head ?? null, reason: it.reason ?? null, entry: it.entry ?? null, exit: it.exit ?? null, pnlEur: it.pnlEur ?? null, trace: it.trace });
    it.logged = true;
  }
}

// One practice book per session. It started at $100,000 and each day carries on from
// the ledger's running total. It shares the market data and nothing else.
function runPractice(args) {
  const P = TD.PRACTICE, region = args.sess.id, focus = P.focus[region];
  runBook(args, { id: TD.practiceBookId(region), account: `practice-${region}`, name: `Practice ${P.sessions[region]}`, review: true, timeMachine: TD.TIME_MACHINE.regions[region], lessons: P.lessons[region] });
  if (focus) runBook(args, { id: `focus-${region}:all`, account: `focus-${region}`, name: `Focus ${P.sessions[region]}`, variant: focus, entryMode: "limit", lessons: true });
}
// Time Machine: replayed past trades from data/timemachine-history.json, refreshed after
// each official run. Missing file means no opinion, so nothing is skipped.
const TM_FILE = path.join(ROOT, "data", "timemachine-history.json");
const tm = { mtime: 0, regions: {}, skipped: {} };
function timeMachineSkip(region, date, mode) {
  try { const m = fs.statSync(TM_FILE).mtimeMs; if (m !== tm.mtime) { tm.regions = read(TM_FILE).regions || {}; tm.mtime = m; tm.skipped = {}; } } catch { return null; }
  const history = tm.regions[region] || [], memo = {};
  return (symbol, strategy) => {
    const k = `${symbol}|${strategy}`;
    if (!(k in memo)) {
      memo[k] = !TD.timeMachine(history, { date, symbol, strategy, mode }).ok;
      if (memo[k]) { const s = (tm.skipped[`${date}|${region}`] ||= new Set()); s.add(k); touch("timemachine", `${region} practice ${date}: ${s.size} method and market pairs skipped for a losing record`); }
    }
    return memo[k];
  };
}
// The Coach's lessons for one book: its own closed trades on earlier days, read once a day.
const lessonMemo = {};
function lessonFor(id, region, date) {
  const key = `${id}|${date}`;
  if (!lessonMemo[key]) {
    const history = [], dir = path.join(DIR, "books");
    for (const f of fs.readdirSync(dir).filter(f => f.slice(11) === `${region}.json` && f.slice(0, 10) < date && f.slice(0, 10) >= from)) {
      try { for (const x of Object.values(read(path.join(dir, f))[id]?.items || {})) if (x.status === "CLOSED") history.push({ date: f.slice(0, 10), strategy: x.cand.strategy, side: x.side, m: x.m, r: x.r }); } catch { /* an unreadable day teaches nothing */ }
    }
    const lessons = TD.lessons(history, date), active = Object.entries(lessons).filter(([, v]) => v.x !== 1);
    touch("coach", `${id.split(":")[0]} lessons from ${history.length} trades: ${active.map(([k, v]) => `${k} ${v.x}x`).join(", ") || "none yet"}`);
    lessonMemo[key] = t => TD.lessonFor(lessons, t);
  }
  return lessonMemo[key];
}
// The council's decisions (scripts/council.js), read again whenever the file changes: no restart.
const COUNCIL = path.join(DIR, "council.json"), councilMemo = { mtime: 0, value: null };
function council() {
  try { const m = fs.statSync(COUNCIL).mtimeMs; if (m !== councilMemo.mtime) { councilMemo.value = read(COUNCIL); councilMemo.mtime = m; } } catch { /* no meeting yet, or the file is being written: keep the last one read */ }
  return councilMemo.value;
}
// The learner agent's size for one book (TD.AGENT; the user's decision of Nov 15). One experience
// from every trade the book has closed, net of costs: earlier days are read once a day, today's
// closed trades are added at each decision, so a trade is sized from everything closed before it.
const agentMemo = {};
const experience = (b, x, where) => ({ at: `${b.date}|${String(x.exitSec ?? 0).padStart(12, "0")}`, state: TD.agentState(TD.lessonKeys({ strategy: x.cand.strategy, side: x.side, m: x.m })), r: net(itemTrade(b, x, where)).r });
const closedOf = (b, where) => Object.values(b?.items || {}).filter(x => x.status === "CLOSED").map(x => experience(b, x, where));
const learnAll = (Q, list) => list.sort((p, q) => (p.at < q.at ? -1 : p.at > q.at ? 1 : 0)).reduce((T, e) => TD.agentLearn(T, e.state, e.r), Q);
// from: learn only from days on or after it (the live desk passes TD.PRACTICE.applied.from, the user's decision of Nov 18).
function agentPast(id, region, date, dir = path.join(DIR, "books"), from = "") {
  const where = whereOf(id), past = [];
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.slice(11) === `${region}.json` && f.slice(0, 10) < date && f.slice(0, 10) >= from) : []) {
    try { past.push(...closedOf(read(path.join(dir, f))[id], where)); } catch { /* an unreadable day teaches nothing */ }
  }
  return { n: past.length, Q: learnAll({}, past) };
}
function agentFor(book, id, region, date, dir, from) {
  const key = `${id}|${date}`;
  if (!agentMemo[key]) {
    agentMemo[key] = agentPast(id, region, date, dir, from);
    const acts = Object.entries(agentMemo[key].Q).filter(([, s]) => TD.agentSize(s) !== 1);
    touch("coach", `${id.split(":")[0]} learner agent, ${agentMemo[key].n} past trades: ${acts.map(([k, s]) => `${k} ${TD.agentSize(s)}x`).join(", ") || "normal size everywhere"}`);
  }
  return t => {
    const Q = learnAll(structuredClone(agentMemo[key].Q), closedOf(book, whereOf(id))), s = Q[TD.agentState(TD.lessonKeys(t))], x = TD.agentSize(s);
    return { x, evidence: null, detail: !s ? "normal size: the agent has not seen this kind of trade yet" : `${x}x risk: this kind of trade is worth ${TD.r2(s.q)}R over ${s.n} closed trades${x === 1 ? (s.n < TD.AGENT.min ? `, needs ${TD.AGENT.min} to act` : ", no clear record") : ""}` };
  };
}
function runBook({ sess, have, list, date, sessionDate, open, finished, stamps, nowSec, spyAbove, cal }, cfg) {
  const P = TD.PRACTICE, id = cfg.id, region = sess.id, ap = applied(date, region, !!cfg.variant, undefined, council()); // the user's decisions and the council's, once they start
  if (!have[id]) {
    if (!open || date !== sessionDate || ap?.off) return;
    have[id] = TD.newBook({ date, account: cfg.account, name: cfg.name, policy: "all", requireGrade: false, startEur: ledger[id]?.equity ?? P.startUsd, strategy: "all", variantId: "all" });
    Object.assign(have[id], { currency: "USD", dataMode: "delayed", regime: regimes[region] });
  }
  const book = have[id], base = practiceEnv(date, region), env = { ...base, rules: { ...base.rules, ...ap?.rules }, policy: { ...base.policy, ...ap?.policy, entryMode: cfg.entryMode } };
  const symbols = list.filter(x => x.symbol !== "SPY" && x.symbol !== "QQQ");
  // A suspended setup or a taxed stock gives no new signal; its bars still flow, so an open position is managed.
  const tmSkip = cfg.timeMachine ? timeMachineSkip(region, date, cfg.timeMachine) : null, skip = ap ? (s, strategy) => ap.skip(s, strategy) || !!tmSkip?.(s, strategy) : tmSkip;
  const feed = practiceFeed({ list: symbols, date, spyAbove, variant: cfg.variant, skip, paused: Object.keys(practice[region]?.paused || {}), tsFor: s => m => stamps[s]?.[date]?.[m], barsOf: x => x.days[date]?.filter(b => stamps[x.symbol]?.[date]?.[b[0]]) });
  if (!Object.keys(feed).length) return;
  TD.bookStep(book, feed, { ...env, sessionOpen: open && !safety.halted && !paused, finished, recvAt: () => nowSec, evidence: null, lesson: ap?.agent ? agentFor(book, id, region, date, undefined, TD.PRACTICE.applied.from) : cfg.lessons && ap?.lessons !== false ? lessonFor(id, region, date) : undefined,
    confirm: confirmFor(region === "us" ? "us" : "world", { spyAbove, breadth: m => breadthAt(Object.values(feed).map(f => ({ bars: f.bars, vwap: f.c.vwap, index: f.index })), m) }),
    news: (sym, sec) => TD.newsCheck({ symbol: sym, signalSec: sec, cal, rules: env.rules }) });
  record(book, date);
  touch("coach", `${cfg.name}: ${TD.funnel(book).closed} closed today`);
  if (finished && TD.bookFinished(book) && !book.settled) {
    const day = TD.r2(TD.bookEquity(book) - book.startEur), trades = Object.values(book.items).filter(x => x.status === "CLOSED").length;
    const total = TD.r2((ledger[id]?.equity ?? P.startUsd) + day);
    ledger[id] = { equity: total, days: [...(ledger[id]?.days || []), { date, pnlUsd: day, trades }] };
    book.settled = true;
    writeJson(LEDGER, ledger, 1);
    writeJson(bookFile(date, region), have);
    if (cfg.review) reviewPractice(date, region, id);
  }
}

// Paper books on Hyperliquid's live bars, one per window. Same chain and limits as the
// practice books. They use only public candles: nothing is sent anywhere.
function stepHL({ win, name, date, list, stamps, open, finished, nowSec }) {
  const region = `hl-${win}`, key = `${date}-${region}`, have = books[key] || (books[key] = {});
  try {
    runBook({ sess: { id: region }, have, list, date, sessionDate: date, open, finished, stamps, nowSec, spyAbove: null, cal: calendarFor(date, win) },
      { id: `${region}:all`, account: region, name: `Hyperliquid ${name}`, review: true, lessons: true });
    if (Object.keys(have).length) writeJson(bookFile(date, region), have);
    touch("atlas", `${list.length} live markets, ${name} hours`);
  } catch (e) { console.log(`Hyperliquid book skipped: ${e.message}`); }
}

// After each practice day: the scoreboard, and at most one method paused by the gate.
// A pause applies from that region's next session, and only inside its practice book.
function reviewPractice(date, region, id) {
  const dir = path.dirname(bookFile("x", "x")), trades = [];
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith(`-${region}.json`)).sort()) {
    const b = read(path.join(dir, f))[id];
    if (b) trades.push(...Object.values(b.items).filter(x => x.status === "CLOSED").sort((p, q) => p.exitSec - q.exitSec).map(x => ({ strategy: x.cand.strategy, r: x.r, date: b.date })));
  }
  const review = TD.practiceGate(trades);
  const p = (practice[region] ||= { paused: {}, review: null });
  if (review.pause) p.paused[review.pause.strategy] = { date, evidence: review.pause.evidence };
  p.review = { ...review, date };
  writeJson(PRACTICE, practice, 1);
}

// One pass for a session: radar, then every account's paper book, then decisions to disk.
function step({ sess, date, sessionDate, open, finished, market, world, stamps, nowSec, failed, tsNewest }) {
  let st;
  try { st = read(STATE); } catch (e) { return halt(`Account state unreadable: ${e.message}`); }
  const list = sess.kind === "us" ? ["SPY", "QQQ", ...sess.symbols.filter(s => s !== "SPY" && s !== "QQQ")].map(s => ({ symbol: s, days: market[s].days }))
    : world[sess.group].map(x => ({ symbol: x.symbol, days: x.days }));
  const spyBars = market.SPY.days[date], spyAbove = sess.kind === "us" && spyBars ? TD.spyTrendMap(spyBars) : null;
  if (regimes[sess.id]?.date !== date) regimes[sess.id] = sess.kind === "us" ? regimeUS(market, date) : { label: "breadth", detail: "Regime here is the share of the group above VWAP at each bar", date };
  touch("regime", regimes[sess.id].label);

  const key = `${date}-${sess.id}`;
  const have = books[key] || (books[key] = {});
  const cal = calendarFor(date, sess.id);
  const evidence = loadEvidence();
  for (const a of accounts(st).filter(x => x.session === sess.id)) {
    const strat = TD.STRATEGIES.find(s => s.id === a.variant.strategy), feed = {};
    for (const x of list) {
      if (x.symbol === "SPY" || x.symbol === "QQQ") continue;
      const all = x.days[date], tsm = stamps[x.symbol]?.[date];
      const bars = all?.filter(b => tsm?.[b[0]]);
      if (bars?.length) feed[x.symbol] = feedFor({ symbol: x.symbol, days: x.days, date, fromBars: bars, tsOf: m => tsm[m], strat, variant: a.variant, spyAbove });
    }
    if (!Object.keys(feed).length) continue;
    const group = Object.values(feed).map(f => ({ bars: f.bars, vwap: f.c.vwap, index: f.index }));
    for (const p of POLICIES) {
      const id = `${a.id}:${p.id}`;
      // A book starts only while its session runs: decisions are never written after the fact.
      if (!have[id]) {
        if (!open || date !== sessionDate) continue;
        have[id] = TD.newBook({ date, account: a.id, name: a.name, policy: p.id, requireGrade: p.requireGrade, startEur: ledger[id]?.equity ?? 50, strategy: a.variant.strategy, variantId: TD.variantId(a.variant) });
        have[id].regime = regimes[sess.id];
      }
      const book = have[id], ev = evidence[book.variantId];
      // The user's decision of Dec 12: the cost-based minimum stop of the practice books here too.
      const deskPolicy = date >= TD.PRACTICE.applied.mirrorFrom ? { ...TD.DESK_POLICY, minStopPct: costMinStop(sess.id) } : TD.DESK_POLICY;
      TD.bookStep(book, feed, {
        rules: sess.kind === "us" ? TD.sessionRules(TD.DEFAULT_RULES, date) : TD.DEFAULT_RULES, policy: deskPolicy, strategyName: strat.name, sessionOpen: open && !safety.halted && !paused, finished, recvAt: () => nowSec,
        confirm: confirmFor(sess.id === "us" ? "us" : "world", { spyAbove, breadth: m => breadthAt(group, m) }),
        evidence: ev ? TD.evidenceFrom(ev.first, ev.second, TD.DESK_POLICY.evidenceMinTrades) : null,
        news: (sym, sec) => TD.newsCheck({ symbol: sym, signalSec: sec, cal, rules: TD.DEFAULT_RULES }),
      });
      record(book, date);
      if (finished && TD.bookFinished(book) && !book.settled) {
        const trades = Object.values(book.items).filter(x => x.status === "CLOSED").length, end = TD.bookEquity(book);
        ledger[id] = { equity: end, days: [...(ledger[id]?.days || []), { date, startEur: book.startEur, endEur: end, trades }] };
        book.settled = true;
        writeJson(LEDGER, ledger, 1);
      }
    }
  }
  runPractice({ sess, have, list, date, sessionDate, open, finished, stamps, nowSec, spyAbove, cal });
  try { if (Object.keys(have).length) { writeJson(bookFile(date, sess.id), have); health.lastBookWrite = new Date().toISOString(); } }
  catch (e) { halt(`Paper book could not be saved: ${e.message}`); }

  const fresh = TD.freshness(tsNewest, nowSec, TD.DESK_POLICY.maxDataDelayMin);
  const sig = sym => Object.values(have).flatMap(b => Object.values(b.items)).filter(x => x.symbol === sym && !["FILTERED", "REJECTED", "EXPIRED", "CANCELLED", "CLOSED"].includes(x.status)).at(-1);
  radar[sess.id] = list.filter(x => x.symbol !== "QQQ").map(x => {
    const bars = x.days[date], s = sig(x.symbol), last = stamps[x.symbol]?.[date];
    const ts = last ? Math.max(...Object.values(last)) : 0;
    return { session: sess.id, ...TD.atlasRow({ symbol: x.symbol, bars, profile: bars ? TD.dayContextFor(x.days, date).profile : null, open, fresh: ts ? TD.freshness(ts, nowSec, TD.DESK_POLICY.maxDataDelayMin) : fresh, quality: TD.validateBars(bars || []),
      signal: s ? { direction: s.side > 0 ? "long" : "short", grade: s.grade ?? null, status: s.status, head: s.head ?? null } : null }) };
  });
  touch("atlas", `${radar[sess.id].length} instruments on ${sess.name}${failed ? `, ${failed} failed` : ""}`);
  const f = Object.values(have).map(TD.funnel).reduce((s, x) => ({ a: s.a + x.gradeA, b: s.b + x.gradeB, v: s.v + x.vetoed, p: s.p + x.filled }), { a: 0, b: 0, v: 0, p: 0 });
  touch("lumen", `${f.a} A and ${f.b} B on ${sess.name}`);
  touch("hydra", `${f.v} vetoes on ${sess.name}`);
  touch("apollo", `${f.p} plans filled on ${sess.name}`);
  touch("head", `${Object.values(have).reduce((s, b) => s + Object.values(b.items).filter(x => x.head).length, 0)} decisions on ${sess.name}`);
  touch("news", cal.known ? `${cal.events.length} events on the calendar` : "calendar unknown for this date");
}

const latestByAccount = () => {
  const out = {};
  for (const key of Object.keys(books).sort()) for (const [id, b] of Object.entries(books[key])) out[id] = b;
  return out;
};
const briefItem = x => ({ id: x.id, symbol: x.symbol, direction: x.side > 0 ? "long" : "short", time: TD.fmtTime(x.m), status: x.status, grade: x.grade ?? null, score: x.score ?? null,
  head: x.head ?? null, reason: x.reason ?? x.trace.at(-1)?.detail ?? null, pnlEur: x.pnlEur ?? null, entry: x.entry ?? null, stop: x.plan?.stop ?? null, target: x.plan?.target ?? null,
  rr: x.plan?.rr ?? null, delayToFillMin: x.delayToFillMin ?? null, unrealized: x.unrealized ?? null });

function summary() {
  const latest = latestByAccount();
  const list = Object.entries(latest).map(([id, b]) => ({ id, account: b.account, policy: b.policy, label: POLICIES.find(p => p.id === b.policy)?.label ?? "Every method, delayed fills", currency: b.currency ?? "EUR", name: b.name, date: b.date, dataMode: b.dataMode,
    regime: b.regime?.label ?? null, startEur: b.startEur, equity: TD.bookEquity(b), dayPnl: TD.r2(TD.bookEquity(b) - b.startEur), streak: b.streak,
    exposure: TD.r2(Object.values(b.items).filter(x => x.status === "OPEN").reduce((s, x) => s + x.notional, 0)), funnel: TD.funnel(b), positions: Object.values(b.items).filter(x => x.status === "OPEN").map(briefItem) }));
  const feedList = Object.values(latest).flatMap(b => Object.values(b.items).filter(x => x.status !== "FILTERED").map(x => ({ ...briefItem(x), account: b.name, policy: b.policy })))
    .sort((p, q) => (p.id < q.id ? 1 : -1)).slice(0, 80);
  return { modes: TD.DATA_MODES, policy: TD.DESK_POLICY, rules: pick(TD.DEFAULT_RULES, ["riskPerTradePct", "dailyLossLimitPct", "maxOpenPositions", "maxConsecutiveLosses", "buyingPowerX"]),
    books: list, decisions: feedList, radar, agents: agents(), safety: safetyView(), reconcile: reconciled.slice(-8), practice: Object.fromEntries([...Object.keys(TD.PRACTICE.sessions).map(r => [r, TD.PRACTICE.sessions[r], TD.practiceBookId(r)]), ["hl-asia", "Hyperliquid Asia", "hl-asia:all"], ["hl-europe", "Hyperliquid Europe", "hl-europe:all"], ["hl-us", "Hyperliquid US", "hl-us:all"]].map(([r, name, id]) => [r, { name, ...practice[r], total: ledger[id] ?? null }])), coach: TD.coachPatterns(Object.values(latest).filter(b => b.policy === "mirror").flatMap(b => Object.values(b.items))), official: officialSummary(), study: studySummary() };
}
const pick = (o, ks) => Object.fromEntries(ks.map(k => [k, o[k]]));

function agents() {
  const row = (id, name, role, detail) => ({ id, name, role, last: activity[detail]?.at ?? null, detail: activity[detail]?.detail ?? "waiting for a session" });
  return [row("head", "Head Trader", "CLAUDE · decision table", "head"), row("regime", "Market Regime", "Regime", "regime"), row("scanner", "Chart Scanner", "ATLAS", "atlas"),
    row("news", "News and Catalysts", "News check · Forex Factory calendar", "news"), row("wire", "News Monitor", "Wire · headlines and market moves, display only", "wire"), row("capitol", "Capitol Watch", "Politicians' disclosed trades · House filings, display only", "capitol"), row("timemachine", "Time Machine", "Skips a practice setup whose past record on that market is losing · Europe only", "timemachine"), row("timer", "Entry Timer", "APOLLO entry", "apollo"), row("exit", "Exit Planner", "APOLLO exit", "apollo"),
    row("risk", "Risk Manager", "HYDRA · veto", "hydra"), { id: "coach", name: "Coach", role: "Daily review", last: daily.at ?? null, detail: daily.at ? coachLine() : "runs after the session" }];
}
// One plain line from the saved test state, instead of the tail of the run's console table.
function coachLine() {
  const o = officialSummary(), err = daily.ok === false ? "Last run had errors · " : "";
  if (!o) return `${err}${daily.last ?? ""}`;
  const accts = Object.entries(o).filter(([, v]) => v && v.equity != null).map(([, v]) => `${v.name} ${v.equity.toFixed(2)} €`);
  return `${err}${o.crabel.days}/${o.plannedDays} days · ${accts.join(" · ")}`;
}

function officialSummary() {
  try {
    const s = read(STATE);
    return { crabel: { equity: s.equityEur, days: s.days.length, name: "Crabel" }, tjr: { equity: s.tjr.equityEur, days: s.tjr.days.length, name: "TJR" },
      ...Object.fromEntries(s.world.map(a => [a.id, { equity: a.equityEur, days: a.days.length, name: a.name.split(" · ")[0] }])),
      costs: s.costReport ?? null, plannedDays: s.plannedDays, curves: curves(s) };
  } catch { return null; }
}
const curves = s => ({ crabel: s.days.map(d => [d.date, d.endEur]), tjr: s.tjr.days.map(d => [d.date, d.endEur]), ...Object.fromEntries(s.world.map(a => [a.id, a.days.map(d => [d.date, d.endEur])])) });

function studySummary() {
  try {
    const j = read(path.join(ROOT, "data", "replay-study.json"));
    return { generated: j.generated, accounts: Object.fromEntries(Object.entries(j.accounts).map(([id, a]) => [id, { name: a.name, sessions: a.sessions,
      gate: a.gate, rows: ["mirror_0", "gradeA_0", "mirror_20", "gradeA_20"].map(k => ({ k, first: { avgR: a[k].first.avgR, trades: a[k].first.trades }, second: { avgR: a[k].second.avgR, trades: a[k].second.trades } })) }])) };
  } catch { return null; }
}

function plansFor(symbol, date) {
  const out = [];
  for (const b of Object.values(latestByAccount())) {
    if (b.date !== date) continue;
    for (const x of Object.values(b.items)) if (x.symbol === symbol && x.plan) out.push({ ...briefItem(x), account: b.name, policy: b.policy, zone: x.plan.entryZone, expires: TD.fmtTime(x.plan.expiresMin), invalidation: x.plan.invalidation, risks: x.plan.risks ?? [], condition: x.plan.entryCondition, strategy: x.plan.strategy, timeframe: x.plan.timeframe, riskStatus: x.plan.riskStatus, signalMin: x.m, entryMin: x.entryMin ?? null, exitMin: x.exitMin ?? null });
  }
  return out;
}

function decision(id) {
  if (!id) return null;
  for (const set of Object.values(books)) for (const b of Object.values(set)) if (Object.hasOwn(b.items, id)) {
    const { cand, ...it } = b.items[id];
    return { ...it, account: b.name, policy: b.policy, dataMode: b.dataMode };
  }
  return null;
}

// Official replay against the book run on the same account's rules.
function reconcile() {
  let st; try { st = read(STATE); } catch { return; }
  const rows = [];
  const add = (account, name, session, days) => {
    for (const d of days) {
      const b = books[`${d.date}-${session}`]?.[`${account}:mirror`];
      if (!b) continue;
      const closed = Object.values(b.items).filter(x => x.status === "CLOSED"), book = TD.r2(closed.reduce((s, x) => s + x.pnlEur, 0));
      rows.push({ date: d.date, account: name, official: d.pnlEur ?? TD.r2(d.endEur - d.startEur), officialTrades: Array.isArray(d.trades) ? d.trades.length : d.trades, book, bookTrades: closed.length, diff: TD.r2(book - (d.pnlEur ?? d.endEur - d.startEur)),
        note: "Official fills at the next bar's open after the session. The book fills after each bar was received, adds HYDRA's extra checks, and uses its own running balance." });
    }
  };
  add("crabel", "Crabel", "us", st.days); add("tjr", "TJR", "us", st.tjr.days);
  for (const a of st.world) add(a.id, a.name, a.id, a.days);
  reconciled = rows;
  writeJson(REC, rows, 1);
}

function noteLines(date) {
  const list = Object.values(latestByAccount()).filter(b => b.date === date);
  if (!list.length) return [];
  const L = ["## Decision funnel", "", "Delayed paper books. Separate from the accounts above and from the official record. Grades are check counts, not probabilities.", "",
    "| Book | Policy | Signals | Matched | A | B | C | Vetoed | Filled | Equity |", "|---|---|---|---|---|---|---|---|---|---|"];
  for (const b of list) { const f = TD.funnel(b); L.push(`| ${b.name} | ${b.policy} | ${f.signals} | ${f.matched} | ${f.gradeA} | ${f.gradeB} | ${f.gradeC} | ${f.vetoed} | ${f.filled} | ${TD.bookEquity(b).toFixed(2)} ${b.currency === "USD" ? "$" : "€"} |`); }
  return [...L, ""];
}

// The paper mirror copies the practice book only, whose sizes are already in dollars.
function usItems() {
  const latest = latestByAccount();
  const b = latest[TD.practiceBookId("us")];
  return Object.values(b?.items || {}).filter(x => x.entry != null).map(x => ({ ...x, usd: x.notional, account: x.cand.strategy }));
}

// One book for the page: its money line and every filled trade, newest first.
function bookDetail(id) {
  const b = latestByAccount()[id];
  if (!b) return null;
  const trades = Object.values(b.items).filter(x => x.entry != null).sort((p, q) => q.entrySec - p.entrySec).map(x => ({ id: x.id, symbol: x.symbol, side: x.side > 0 ? "BUY" : "SELL", at: x.entrySec * 1000, entry: x.entry, exit: x.exit ?? null, value: x.notional,
    pnl: x.status === "CLOSED" ? x.pnlEur : x.unrealized ?? 0, open: x.status === "OPEN", r: x.r ?? null, grade: x.grade ?? null, strategy: x.cand?.strategy ?? b.strategy, reason: x.status === "OPEN" ? "open" : x.exitReason }));
  const tape = [...(b.tape || [])], now = Math.floor(Date.now() / 1000);
  if (tape.length < 2) { // an older book with no saved line: rebuild it from its closed trades
    tape.length = 0;
    let e = b.startEur;
    const closed = Object.values(b.items).filter(x => x.status === "CLOSED").sort((p, q) => p.exitSec - q.exitSec);
    tape.push({ t: (closed[0]?.entrySec ?? now) - 60, e });
    for (const x of closed) { e = TD.r2(e + x.pnlEur); tape.push({ t: Math.max(x.exitSec, tape.at(-1).t + 1), e }); }
  }
  tape.push({ t: Math.max(now, tape.at(-1).t + 1), e: TD.bookEquity(b) });
  const closed = trades.filter(t => !t.open), peak = tape.reduce((p, x) => ({ max: Math.max(p.max, x.e), dd: Math.max(p.dd, (Math.max(p.max, x.e) - x.e) / Math.max(p.max, x.e) * 100) }), { max: -Infinity, dd: 0 });
  return { id, name: b.name, date: b.date, currency: b.currency ?? "EUR", start: b.startEur, equity: TD.bookEquity(b), tape, trades, wins: closed.filter(t => t.pnl > 0).length, closed: closed.length, maxDrawdownPct: TD.r2(peak.dd) };
}

// Buy and sell marks for one instrument across every current book.
function marksFor(symbol, tfMin) {
  const out = [];
  for (const b of Object.values(latestByAccount())) for (const x of Object.values(b.items)) {
    if (x.symbol !== symbol || x.entry == null) continue;
    const buy = x.side > 0;
    out.push({ time: TD.barTime(b.date, x.entryMin, tfMin), buy, text: buy ? "BUY" : "SELL" });
    if (x.status === "CLOSED") out.push({ time: TD.barTime(b.date, x.exitMin, tfMin), buy: !buy, text: buy ? "SELL" : "BUY" });
  }
  const seen = new Set();
  return out.sort((p, q) => p.time - q.time).filter(m => { const k = `${m.time}${m.text}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

// Every paper trade on one symbol across all saved books, for the chart's stop/target boxes.
// World books store prices divided into a common scale; `scale` turns them back into real prices.
function tradesFor(symbol, scale = 1) {
  const out = [], px = v => (v == null ? null : +(v / scale).toFixed(TD.pxDigits(v / scale)));
  for (const set of Object.values(books)) for (const b of Object.values(set)) for (const x of Object.values(b.items || {})) {
    if (x.symbol !== symbol || x.entry == null || x.entrySec == null) continue;
    out.push({ id: x.id, account: b.name, policy: b.policy, side: x.side > 0 ? "long" : "short", strategy: x.plan?.strategy ?? null,
      entry: px(x.entry), stop: px(x.plan?.stop), target: px(x.plan?.target), exit: px(x.exit), entrySec: x.entrySec, exitSec: x.exitSec ?? null,
      status: x.status, r: x.r ?? null, pnlEur: x.pnlEur ?? null, reason: x.exitReason ?? null, grade: x.grade ?? null, score: x.score ?? null,
      // The scanner's own words carry stored prices, which are rescaled for world books: only send them when real.
      trigger: scale === 1 ? (x.trace || []).find(t => t.stage === "atlas")?.detail ?? null : null,
      failed: (x.lumen || []).filter(c => !c.pass).map(c => c.label) });
  }
  return out.sort((p, q) => p.entrySec - q.entrySec);
}

// Every paper record on one list for the hub.
function hubMoney() {
  const out = [], latest = latestByAccount();
  try {
    const st = read(STATE), row = (name, a, n) => out.push({ name: `${name} (official)`, now: a.equityEur, start: a.startEur, currency: "EUR", trades: null, open: null, date: `${n} of ${st.plannedDays} days` });
    row("Crabel", st, st.days.length); row("TJR", st.tjr, st.tjr.days.length);
    for (const a of st.world) row(a.name.split(" · ")[0], a, a.days.length);
  } catch { /* the rows simply don't show */ }
  for (const b of Object.values(latest)) {
    if (b.policy !== "all") continue;
    const f = TD.funnel(b);
    // Running total since $100k: the ledger, plus today's book if it hasn't settled yet.
    const total = ledger[`${b.account}:all`]?.equity ?? TD.PRACTICE.startUsd, today = b.settled ? 0 : TD.bookEquity(b) - b.startEur;
    out.push({ name: b.name.replace(" · $100k", ""), now: TD.r2(total + today), start: TD.PRACTICE.startUsd, today: b.settled ? null : TD.r2(today), currency: "USD", trades: f.filled, open: f.open, date: b.date });
  }
  return out;
}
const hubCounts = () => ({ fills: Object.values(latestByAccount()).reduce((n, b) => n + TD.funnel(b).filled, 0) });

function saveEarnings(date, earnings) {
  const f = path.join(ROOT, "data", "catalysts", `${date}.json`);
  const j = fs.existsSync(f) ? read(f) : { date, events: [], tickers: {}, ticker_note: "Earnings from Nasdaq's public calendar; headlines are shown but not scored" };
  writeJson(f, { ...j, earnings }, 2);
}

function healthReport(live) {
  const m = process.memoryUsage();
  return { paperOnly: true, realOrdersPossible: false, root: ROOT, started: live.started, uptimeMin: Math.round(process.uptime() / 60), memoryMb: Math.round(m.rss / 1048576), pid: process.pid, safety: safetyView(), paused,
    sessions: live.sessions, provider: { ...feedLib.health, pausedUntil: feedLib.health.pausedUntil > Date.now() ? new Date(feedLib.health.pausedUntil).toISOString() : null }, tick: health.lastTick, gaps: health.gaps ?? [], delay: Object.fromEntries(Object.entries(health.delay ?? {}).map(([k, v]) => [k, { last: v.last, median: v.median, min: v.min, max: v.max, n: v.samples.length }])), calendar: health.calendar, earnings: health.earnings, lastBookWrite: health.lastBookWrite, daily };
}

module.exports = { agentPast, agentFor, init, step, stepHL, usItems, hubMoney, hubCounts, bookDetail, marksFor, tradesFor, summary, plansFor, decision, reconcile, noteLines, saveEarnings, healthReport, health, safety, touch,
  setPaused(on) { paused = !!on; return control.set({ paused }, paused ? "pause new entries" : "resume entries"); },
  dailyKey: () => daily.key ?? null,
  recordDaily(d) { daily = { ...d, at: new Date().toISOString() }; writeJson(DAILY, daily, 1); } };
