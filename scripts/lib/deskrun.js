// Shared wiring between the live desk and replays: the same feed, the same chain,
// the same paper book. Only the clock differs, so neither can drift from the other.
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..", "..");
for (const f of ["core", "quality", "indicators", "agents", "session", "coach", "strategies", "forward", "model", "desk", "paperbook"]) require(path.join(ROOT, "src", f + ".js"));
const TD = globalThis.TD;
const { tradeCost } = require("./costs");

const US = ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO", "JPM", "BAC", "XOM", "PLTR", "COIN", "UBER", "MU", "INTC", "SMCI", "MARA"];
const POLICIES = [
  { id: "mirror", requireGrade: false, label: "Account rules, delayed fills" },
  { id: "gradeA", requireGrade: true, label: "Grade A only, delayed fills" },
];
const read = f => JSON.parse(fs.readFileSync(f, "utf8"));
const worldFile = s => path.join(ROOT, "data", "world", `${s.replace(/[^A-Za-z0-9.-]/g, "_")}.json`);

// The four accounts, read from the official state so rules never fork.
function accounts(st) {
  return [
    { id: "crabel", name: "Crabel · main test", session: "us", variant: st.variant },
    { id: "tjr", name: "TJR · comparison", session: "us", variant: st.tjr.variant },
    ...st.world.map(a => ({ id: a.id, name: a.name, session: a.id, variant: a.variant })),
  ];
}

function loadEvidence() {
  try { return read(path.join(ROOT, "data", "evidence.json")); } catch { return {}; }
}

// Bars of one instrument-day ready for the book.
function feedFor({ symbol, days, date, tsOf, strat, variant, spyAbove, fromBars = null }) {
  const bars = fromBars || days[date] || [];
  const c = TD.dayContextFor({ ...days, [date]: bars }, date);
  const index = {}, ts = {}, memo = {};
  bars.forEach((b, i) => { index[b[0]] = i; ts[b[0]] = tsOf(b[0]); });
  return { symbol, bars, c, index, ts, scan: TD.atlasScan({ strat, variant, c, symbol, spyAbove }),
    quality: i => (memo[i] ||= TD.validateBars(bars.slice(0, i + 1))) };
}

// One feed for the practice book: every method's signals on each instrument.
// skip(symbol, strategy) -> true drops that method's signals on that instrument (Time Machine).
function practiceFeed({ list, date, tsFor, spyAbove, paused = [], variant = null, barsOf = x => x.days[date], skip = null }) {
  const P = TD.PRACTICE, feed = {}, active = P.strategies.filter(s => !paused.includes(s));
  const first = TD.STRATEGIES.find(s => s.id === P.strategies[0]);
  for (const x of list) {
    const bars = barsOf(x);
    if (!bars?.length) continue;
    const f = feedFor({ symbol: x.symbol, days: x.days, date, fromBars: bars, tsOf: tsFor(x.symbol), strat: first, variant: TD.practiceVariant(first.id), spyAbove });
    f.scan = (variant ? [variant.strategy] : active).filter(id => !skip?.(x.symbol, id)).flatMap(id => {
      const strat = TD.STRATEGIES.find(s => s.id === id);
      return TD.atlasScan({ strat, variant: variant ?? TD.practiceVariant(id), c: f.c, symbol: x.symbol, spyAbove }).map(s => ({ ...s, strategy: id, strategyName: strat.name }));
    });
    feed[x.symbol] = f;
  }
  return feed;
}
const practiceEnv = (date, session = "us") => ({ rules: { ...(session === "us" ? TD.sessionRules(TD.DEFAULT_RULES, date) : TD.DEFAULT_RULES), ...TD.PRACTICE.rules }, policy: { ...TD.DESK_POLICY, ...TD.PRACTICE.policy, ...(session === "us" || session.startsWith("hl-") ? { maxFillDelayMin: TD.PRACTICE.realtimeFillMin } : {}) }, strategyName: "Practice" });

// The closest stop, in % of the price, that keeps a stopped round trip's costs to costStopR of the risk.
// Cost in bps over 100 is cost in % of the price.
const costMinStop = (market, hl) => symbol => TD.r2(Math.round(tradeCost({ market, symbol, side: 1, exitReason: "stop", entryLimit: false, entrySec: 0, exitSec: 0 }, hl).total) / (100 * TD.PRACTICE.applied.costStopR));

// The user's decisions (TD.PRACTICE.applied) for one live book on one date, or null before
// they start. Only the live desk calls this: replays keep the rules their trials registered.
// shortcut: Hyperliquid fees and spreads are read once per desk start; reload them daily if a market's costs move.
// council: the agents' own decisions (data/live/council.json), added to the user's. Only the live desk passes it.
function applied(date, region, focus = false, hl, council = null) {
  const A = TD.PRACTICE.applied;
  if (date < A.from) return null;
  const stock = !region.startsWith("hl-"), market = stock ? region : "hl", suspended = [...(A.suspended[region] || []), ...(council?.suspended?.[region] || []).map(s => s.setup)], off = focus && A.focusOff;
  const book = focus ? `focus-${region}` : stock ? `practice-${region}` : region;
  const minStopPct = costMinStop(market, hl);
  return { off, lessons: A.lessons, agent: !!A.agent && !council?.agentOff?.[book], rules: stock ? A.rules : {}, policy: { ...(stock ? A.policy : {}), minStopPct },
    skip: (symbol, strategy) => off || suspended.includes(strategy) || A.taxed.some(sfx => symbol.endsWith(sfx)) };
}

// Share of a group's instruments closing above VWAP at bar minute m.
function breadthAt(list, m) {
  let up = 0, n = 0;
  for (const { bars, vwap, index } of list) {
    const i = index[m]; if (i == null) continue;
    n++; if (bars[i][4] > vwap[i]) up++;
  }
  return n ? up / n : null;
}

function confirmFor(session, { spyAbove, breadth }) {
  if (session === "us") return (side, m) => {
    const a = spyAbove?.[m];
    return a == null ? { ok: false, detail: "no SPY bar" } : { ok: a === side > 0, detail: `SPY ${a ? "above" : "below"} VWAP` };
  };
  return (side, m) => {
    const b = breadth(m);
    return b == null ? { ok: false, detail: "no group bars" } : { ok: side > 0 ? b > 0.5 : b < 0.5, detail: `${Math.round(b * 100)}% of the group above VWAP` };
  };
}

// The calendar as the News check reads it. Missing file means unknown, not clear.
function calendarFor(date, region) {
  const f = path.join(ROOT, "data", "catalysts", `${date}.json`);
  if (!fs.existsSync(f)) return { known: false };
  const j = read(f), events = (j.events || []).filter(e => e.ts && (!e.region || e.region === region));
  return { known: !!j.calendarChecked, events, earnings: j.earnings || {} };
}

module.exports = { TD, ROOT, US, POLICIES, read, worldFile, accounts, loadEvidence, feedFor, practiceFeed, practiceEnv, applied, costMinStop, breadthAt, confirmFor, calendarFor };
