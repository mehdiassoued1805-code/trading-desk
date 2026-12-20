// Live paper desk: during every session (Asia, Europe, US) pull each new 5-minute
// bar, run the same engine on the bars so far, and serve the result on
// http://localhost:8124. Paper only: it reads public prices and places no orders.
// The daily test (forward-day.js) stays the official record.
//   node scripts/live.js
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { TD, ROOT, US, read, worldFile } = require("./lib/deskrun");
const { execFile, fork } = require("node:child_process");
const feed = require("./lib/feed");
const news = require("./lib/news");
const desk = require("./lib/livedesk");
const mirror = require("./lib/papermirror");
const hl = require("./lib/hyperliquid");
const wire = require("./lib/wire");
const chartproxy = require("./lib/chartproxy");
require("./lib/lsestream").start(); // live CME futures from London Strategic Edge for the charts (no-op without LSE_KEY)
const { writeJson } = require("./lib/store");
const control = require("./lib/control");
const bots = require("./lib/bots");
const capitol = require("./capitol");
const journal = require("./lib/journal");
const chat = require("./lib/chat");
const cryptoPage = require("./lib/cryptoviews"); // not "crypto": that is Node's global
const futuresPage = require("./lib/futuresviews");

const PORT = Number(process.env.LIVE_PORT || 8124);
const stateFile = path.join(ROOT, "data", "forward", "state.json");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const yourTime = sec => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" }).format(new Date(sec * 1000));
const tzParts = (tz, sec) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(sec * 1000)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, mins: Number(p.hour) * 60 + Number(p.minute) };
};

const market = Object.fromEntries(["SPY", "QQQ", ...US].map(s => [s, read(path.join(ROOT, "data", "bars", s + ".json"))]));
const index = read(path.join(ROOT, "data", "world", "index.json"));
const world = Object.fromEntries(["Europe stocks", "Asia stocks"].map(g => [g, index[g].map(s => read(worldFile(s)))]));
const clocks = {}; // symbol -> { date: { barMinute: "15:40" your time } }
const stamps = {}; // symbol -> { date: { barMinute: bar start in epoch seconds } }
// Several exchanges per session: Tokyo's lunch or close must not freeze Hong Kong.
const SESSIONS = [
  { id: "asia", name: "Asia", reps: ["7203.T", "0700.HK", "005930.KS"], symbols: world["Asia stocks"].map(x => x.symbol), kind: "world", group: "Asia stocks" },
  { id: "europe", name: "Europe", reps: ["ENI.MI", "SHEL.L"], symbols: world["Europe stocks"].map(x => x.symbol), kind: "world", group: "Europe stocks" },
  { id: "us", name: "US", reps: ["SPY"], symbols: ["SPY", "QQQ", ...US], kind: "us" },
];
const live = { started: new Date().toISOString(), updated: null, sessions: {}, accounts: {}, charts: {} };
const pull = sym => feed.chart(sym, TD);

function storeUS(sym, { rows, tz }) {
  if (!rows.length) return null;
  const date = tzParts(tz, rows.at(-1).ts).date, clock = ((clocks[sym] ||= {})[date] = {}), stamp = ((stamps[sym] ||= {})[date] = {});
  const bars = rows.map(b => {
    const m = tzParts(tz, b.ts).mins; clock[m] = yourTime(b.ts); stamp[m] = b.ts;
    return [m, TD.r2(b.o), TD.r2(b.h), TD.r2(b.l), TD.r2(b.c), b.v];
  }).filter(b => b[0] >= 570 && b[0] <= 955);
  if (bars.length) market[sym].days[date] = bars;
  return date;
}
function storeWorld(inst, { rows, tz }) {
  if (!rows.length) return null;
  const date = tzParts(tz, rows.at(-1).ts).date, clock = ((clocks[inst.symbol] ||= {})[date] = {}), stamp = ((stamps[inst.symbol] ||= {})[date] = {});
  const k = inst.scale;
  inst.days[date] = rows.filter(b => tzParts(tz, b.ts).date === date).slice(0, 78).map((b, n) => {
    clock[570 + 5 * n] = yourTime(b.ts); stamp[570 + 5 * n] = b.ts;
    return [570 + 5 * n, TD.r2(b.o * k), TD.r2(b.h * k), TD.r2(b.l * k), TD.r2(b.c * k), b.v];
  });
  return date;
}

// Obsidian: one live note per date in "Trading Desk/Live", rewritten as bars arrive.
// The official daily notes (Days/) still come from forward-day.js.
const LIVE_DIR = path.join(ROOT, "vault", "Trading Desk", "Live");
const eurTxt = v => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(2)} €`;
const money = v => `<span class="${v >= 0 ? "td-up" : "td-down"}">${eurTxt(v)}</span>`;
const badge = w => `<span class="${w === "BUY" ? "td-buy" : "td-sell"}">${w}</span>`;
function writeLiveNotes() {
  if (!fs.existsSync(path.join(ROOT, "vault", ".obsidian"))) return;
  const byDate = {};
  for (const a of Object.values(live.accounts)) (byDate[a.date] ||= []).push(a);
  fs.mkdirSync(LIVE_DIR, { recursive: true });
  for (const [date, list] of Object.entries(byDate)) {
    const L = ["---", `date: ${date}`, "type: trading-live", "tags: [trading-desk, td/live]", "---", "", `# Live trading · ${date}`, "",
      `[[Trading Desk]] · [[Trading Desk/Days/${date}|Day note]] · unofficial live view, paper only. The official result comes from the daily run and is in the Days notes.`, ""];
    for (const a of list) {
      const open = a.trades.filter(t => t.open).length;
      L.push(`## ${a.name}`, "", `${money(a.realized + a.unrealized)} · equity ${a.equity.toFixed(2)} € · ${a.trades.length} trade${a.trades.length === 1 ? "" : "s"}, ${open} open${a.note ? " · " + a.note : ""}`, "");
      if (a.trades.length) {
        L.push("| Ticker | Opened (your time) | Price | Closed (your time) | Price | € | Why |", "|---|---|---|---|---|---|---|");
        for (const t of a.trades) {
          const long = t.side === "long";
          L.push(`| ${t.ticker} | ${badge(long ? "BUY" : "SELL")} ${t.entryAt} | ${t.entry} | ${t.open ? "still open" : `${badge(long ? "SELL" : "BUY")} ${t.exitAt}`} | ${t.open ? t.last : t.exit} | ${money(t.eur)} | ${t.open ? "open" : t.reason} |`);
        }
        L.push("");
      }
    }
    L.push(...desk.noteLines(date));
    fs.writeFileSync(path.join(LIVE_DIR, `${date}.md`), L.join("\n"));
  }
}

// One account's view: closed trades, open positions marked to the last close.
function view(id, name, session, date, startEur, day, lastClose, sym2label, note) {
  const when = (t, m) => clocks[t]?.[date]?.[m] || TD.fmtTime(m);
  const trades = day.trades.map(t => {
    const open = t.exit == null, side = t.side === "long" ? 1 : -1, last = lastClose(t.ticker) ?? t.entry;
    const eur = open ? (t.notional != null ? (last / t.entry - 1) * side * t.notional : t.valueEur(last)) : t.pnlEur;
    return { ticker: t.ticker, side: t.side, shares: t.shares ?? null, entry: t.entry, exit: t.exit, stop: t.stop, target: t.target, open, eur: TD.r2(eur), r: t.r,
      entryMin: t.entryMin, exitMin: t.exitMin, entryAt: when(t.ticker, t.entryMin), exitAt: open ? null : when(t.ticker, t.exitMin), reason: t.exitReason, why: t.why, last };
  });
  const realized = TD.r2(trades.filter(t => !t.open).reduce((s, t) => s + t.eur, 0)), unrealized = TD.r2(trades.filter(t => t.open).reduce((s, t) => s + t.eur, 0));
  return { id, name, session, date, note, startEur, realized, unrealized, equity: TD.r2(startEur + realized + unrealized), trades, vetoes: day.vetoes ?? day.decisions.filter(d => d.decision !== "TRADE").length };
}

function computeUS(date) {
  const st = read(stateFile), fx = read(path.join(ROOT, "data", "bars", "EURUSD=X.json")).days;
  const rate = Object.keys(fx).filter(d => d <= date).sort().at(-1) ?? Object.keys(fx).sort().at(-1); // same rule as forward-day.js
  const eurusd = fx[rate].at(-1)[4];
  const last = t => market[t].days[date]?.at(-1)?.[4];
  const inProgress = (market.SPY.days[date]?.at(-1)?.[0] ?? 0) < 955;
  const run = (variant, startEur) => {
    const tieBreak = st.tieBreak && date >= st.tieBreak.from ? st.tieBreak.mode : "alpha"; // same as forward-day.js
    const day = TD.championDay({ market, date, watchlist: US, variant, equityEur: startEur, eurusd, tieBreak });
    day.trades.forEach(t => (t.valueEur = px => (px - t.entry) * (t.side === "long" ? 1 : -1) * t.shares / eurusd));
    return day;
  };
  const before = (list, eq) => list.find(d => d.date === date)?.startEur ?? eq;
  const crabelStart = before(st.days, st.equityEur);
  live.accounts.crabel = view("crabel", "Crabel · main test", "us", date, crabelStart, run(st.variant, crabelStart), last, null, inProgress ? "" : "session finished");
  const T = st.tjr, tjrStart = before(T.days, T.equityEur);
  live.accounts.tjr = view("tjr", "TJR · comparison", "us", date, tjrStart, run(T.variant, tjrStart), last, null, date < T.startDate ? "warm-up, not counted" : inProgress ? "" : "session finished");
  chart("us", date, US.map(t => ({ symbol: t, bars: market[t].days[date] })), ["crabel", "tjr"]);
}
function computeWorld(sess, date, finished) {
  const st = read(stateFile), a = st.world.find(x => x.id === sess.id), inst = world[sess.group];
  const startEur = a.days.find(d => d.date === date)?.startEur ?? a.equityEur;
  const day = TD.regionDay({ instruments: inst, date, variant: a.variant, equityEur: startEur, inProgress: !finished });
  const last = t => inst.find(x => x.symbol === t)?.days[date]?.at(-1)?.[4];
  live.accounts[sess.id] = view(sess.id, a.name, sess.id, date, startEur, day, last, null, date < a.startDate ? "warm-up, not counted" : finished ? "session finished" : "");
  chart(sess.id, date, inst.map(x => ({ symbol: x.symbol, bars: x.days[date] })), [sess.id]);
}
// Chart data for the page: today's bars, VWAP and that instrument's trades.
function chart(id, date, list, accounts) {
  const tr = accounts.flatMap(a => live.accounts[a].trades.map(t => ({ ...t, account: live.accounts[a].name })));
  for (const { symbol, bars } of list) {
    if (!bars?.length) continue;
    live.charts[symbol] = { symbol, session: id, date, bars, vwap: TD.vwapSeries(bars), indexed: id !== "us", trades: tr.filter(t => t.ticker === symbol) };
  }
}

// Asks only each exchange's representative until a new bar shows up, and only every
// 5 minutes while the whole region is closed.
async function refresh(sess) {
  const t0 = Date.now() / 1000;
  if (sess.nextCheck && t0 < sess.nextCheck) return false;
  const reps = [];
  for (const r of sess.reps) { try { reps.push(await pull(r)); } catch (e) { console.log(`  ${e.message}`); } }
  if (!reps.length) throw new Error("no exchange answered");
  const now = Date.now() / 1000, ps = reps.map(r => r.period).filter(Boolean);
  // A published NYSE closure wins over whatever the feed says about hours.
  const day = sess.kind === "us" ? TD.usDay(tzParts("America/New_York", now).date) : {};
  const open = !day.holiday && ps.some(p => now >= p.start && now < p.end);
  const newest = Math.max(0, ...reps.map(r => r.rows.at(-1)?.ts ?? 0));
  // Real delay per exchange, kept for the page: how long after each bar closed it reached us.
  if (open) sess.reps.forEach((sym, k) => {
    const ts = reps[k]?.rows.at(-1)?.ts, p = reps[k]?.period;
    if (!ts || !p || now < p.start || now >= p.end) return;
    const m = Math.max(0, Math.round((now - ts - 300) / 60)), L = (desk.health.delay ||= {})[sym] ||= { first: null, samples: [] };
    L.samples = [...L.samples, m].slice(-200);
    const sorted = [...L.samples].sort((a, b) => a - b);
    Object.assign(L, { last: m, median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], max: sorted.at(-1), at: new Date().toISOString() });
  });
  const start = ps.length ? Math.min(...ps.map(p => p.start)) : null, end = ps.length ? Math.max(...ps.map(p => p.end)) : null;
  const fresh = TD.freshness(newest, now, TD.DESK_POLICY.maxDataDelayMin);
  live.sessions[sess.id] = { id: sess.id, name: sess.name, open, opens: start ? yourTime(start) : "", closes: end ? yourTime(end) : "",
    today: start ? tzParts(reps[0].tz, start).date : null, lastBar: newest ? yourTime(newest + 300) : null, delayMin: open && newest ? fresh.delayMin : null,
    freshness: open ? fresh.status : "closed", tz: reps[0].tz, holiday: day.holiday ?? null, earlyClose: !!day.early };
  sess.nextCheck = open ? 0 : now + 300;
  sess.periods = { ...sess.periods, ...Object.fromEntries(sess.reps.map((r, k) => [r, reps[k]?.period])) };
  const key = reps.map(r => r.rows.at(-1)?.ts ?? 0).join("|");
  if (sess.key === key) return false;
  let date = null, failed = 0;
  for (const sym of sess.symbols) {
    try {
      const d = await pull(sym);
      const got = sess.kind === "us" ? storeUS(sym, d) : storeWorld(world[sess.group].find(x => x.symbol === sym), d);
      date = date && got && got < date ? date : got || date;
    } catch (e) { failed++; console.log(`  ${e.message}`); }
    await sleep(120);
  }
  if (!date) return false;
  live.sessions[sess.id].failed = failed;
  if (sess.kind === "us") computeUS(date); else computeWorld(sess, date, !open);
  desk.step({ sess, date, sessionDate: live.sessions[sess.id].today, open, finished: !open && now >= (end ?? 0), market, world, stamps, nowSec: now, failed, tsNewest: newest });
  sess.key = key;
  live.updated = new Date().toISOString();
  try { writeLiveNotes(); } catch (e) { console.log(`Live notes skipped: ${e.message}`); }
  const acc = Object.values(live.accounts).filter(a => a.session === sess.id);
  console.log(`${new Date().toLocaleTimeString()} ${sess.name} bar ${live.sessions[sess.id].lastBar}: ` + acc.map(a => `${a.name} ${a.equity} € (${a.trades.filter(t => t.open).length} open, ${a.trades.length} trades)`).join(" | "));
  return true;
}

// The official daily run needs no Claude and no open dashboard: after each US close,
// and again after midnight for the finished Europe and Asia days. It catches up
// after the PC was off. Afterwards today's bars are pulled again, because the
// reloaded files only hold finished sessions.
const runScript = args => new Promise(done => execFile(process.execPath, args, { cwd: ROOT, timeout: 600000 }, (e, out) => {
  if (e) console.log(`Run incomplete (${args.join(" ")}): ${e.message}`);
  done({ ok: !e, out: out || "" });
}));
async function officialRun(key) {
  const steps = [["scripts/fetch-bars.mjs"], ["scripts/fetch-bars.mjs", "EURUSD=X"], ["scripts/fetch-world.mjs"], ["scripts/forward-day.js"]];  let ok = true, out = "";
  for (const a of steps) { const r = await runScript(a); ok &&= r.ok; out = r.out; }
  for (const s of ["SPY", "QQQ", ...US]) market[s] = read(path.join(ROOT, "data", "bars", s + ".json"));
  for (const g of Object.keys(world)) for (const inst of world[g]) Object.assign(inst, read(worldFile(inst.symbol)));
  for (const s of SESSIONS) { s.key = null; s.nextCheck = 0; }
  if (out.includes("Another official run")) return; // try again on the next tick
  // Yahoo's 60-day view can lag its 1-day view after the close. Try again rather
  // than record a run that could not see today's finished session.
  const today = live.sessions.us?.today;
  if (today && !market.SPY.days[today] && (officialRun.tries = (officialRun.tries || 0) + 1) < 6) {
    officialRun.retryAt = Date.now() + 1800000;
    console.log(`Official run: ${today} is not final at Yahoo yet, trying again in 30 minutes.`);
    return;
  }
  officialRun.tries = 0;
  desk.recordDaily({ key, ok, last: out.trim().split("\n").slice(-3).join(" | ") });
  desk.reconcile();
  try { require("./lib/vault-trades").writeAll(); } catch (e) { console.log(`Trade notes skipped: ${e.message}`); } // also on days with no official run
  runScript(["scripts/replay-book.js", "--timemachine"]); // the Time Machine's past; never part of the official result
  console.log(`${new Date().toLocaleTimeString()} Official run ${ok ? "finished" : "had errors"}: ${out.trim().split("\n").at(-1) || ""}`);
}
async function maybeOfficial() {
  const us = live.sessions.us;
  if (!us || us.open || officialRun.busy) return;
  const rome = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date());
  const closed = SESSIONS.at(-1).periods?.SPY?.end;
  if (closed && Date.now() / 1000 < closed + 1500) return; // Yahoo needs a few minutes to settle
  const key = `${rome}|${us.today}`;
  if (desk.dailyKey() === key || Date.now() < (officialRun.retryAt || 0)) return;
  officialRun.busy = true;
  try { await officialRun(key); } finally { officialRun.busy = false; }
}

async function refreshNews() {
  try {
    console.log(`Calendar: ${await news.refreshCalendar()} high-impact events this week.`);
    desk.health.calendar = { ok: true, at: new Date().toISOString() };
    const next = ffEvents().filter(e => e.impact === "High" && e.ts > Date.now() / 1000).sort((a, b) => a.ts - b.ts)[0];
    desk.touch("news", `Forex Factory: ${ffEvents().length} events this week${next ? `, next high-impact ${next.country} ${next.title} at ${new Date(next.ts * 1000).toISOString().slice(11, 16)} UTC` : ""}`);
  } catch (e) { desk.health.calendar = { ok: false, at: new Date().toISOString(), error: e.message }; console.log(`Calendar unavailable: ${e.message}`); }
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  try {
    const e = await news.earningsOn(date, US);
    desk.saveEarnings(date, e);
    desk.health.earnings = { ok: true, at: new Date().toISOString(), date, tickers: Object.keys(e) };
  } catch (e) { desk.health.earnings = { ok: false, at: new Date().toISOString(), error: e.message }; console.log(`Earnings unavailable: ${e.message}`); }
}

async function tick() {
  if (tick.busy) return;
  tick.busy = true;
  const t0 = Date.now();
  // A long pause between checks means the PC slept: the desk saw nothing in that time.
  if (tick.last && t0 - tick.last > 180000) {
    const gap = { from: new Date(tick.last).toISOString(), to: new Date(t0).toISOString(), min: Math.round((t0 - tick.last) / 60000) };
    desk.health.gaps = [...(desk.health.gaps || []), gap].slice(-20);
    console.log(`Desk was paused for ${gap.min} min, probably PC sleep.`);
  }
  tick.last = t0;
  for (const s of SESSIONS) { try { await refresh(s); } catch (e) { console.log(`${s.name}: ${e.message}`); } }
  desk.health.lastTick = { at: new Date().toISOString(), ms: Date.now() - t0 };
  try {
    const ny = tzParts("America/New_York", Date.now() / 1000);
    await mirror.sync({ items: desk.usItems(), nyDate: ny.date, nyMins: ny.mins });
  } catch (e) { console.log(`Paper mirror skipped: ${e.message}`); } // never stops the desk
  try { await hl.tick(desk); } catch (e) { console.log(`Hyperliquid skipped: ${e.message}`); }
  tick.busy = false;
  maybeOfficial().catch(e => console.log(`Official run failed: ${e.message}`));
}
// Wire, the News Monitor: headlines and market moves every 10 minutes. Display only.
const WIRE_FILE = path.join(ROOT, "data", "live", "wire.json");
let wireState = null, wireSeen = {};
try { const w = JSON.parse(fs.readFileSync(WIRE_FILE, "utf8")); wireState = w.last ?? null; wireSeen = w.seen ?? {}; } catch { /* first run */ }
async function refreshWire() {
  if (refreshWire.busy) return;
  refreshWire.busy = true;
  try {
    const w = await wire.check(US, wireSeen);
    for (const x of w.items) wireSeen[x.link] = x.at;
    const old = Date.now() / 1000 - 30 * 86400;
    for (const [k, at] of Object.entries(wireSeen)) if (at < old) delete wireSeen[k];
    wireState = w;
    writeJson(WIRE_FILE, { last: w, seen: wireSeen });
    desk.touch("wire", wire.line(w));
    desk.health.wire = { ok: w.errors.length < US.length, at: w.at, errors: w.errors.length };
  } catch (e) { desk.health.wire = { ok: false, at: new Date().toISOString(), error: e.message }; console.log(`Wire skipped: ${e.message}`); }
  finally { refreshWire.busy = false; }
}
// The bots' memory (scripts/bot-memory.js: the agents review every bot, vault notes Bots and Lessons) every
// hour, the Bot League's live column (scripts/league.js live), London Strategic Edge's new days and the backtest on them (scripts/lse-bars.js --nightly, once a UTC day), experiment av's open-interest store (twice a day, Binance keeps 30 days), and the Researcher's arXiv inbox (once a day; the script skips a day it already fetched). Own
// processes, so a slow MetaTrader read never holds the desk.
const memory = { at: 0, busy: false };
function review() {
  if (memory.busy) return false;
  memory.busy = true; memory.at = Date.now();
  runScript(["scripts/research-inbox.js"]).then(() => runScript(["scripts/capitol.js"])).then(touchCapitol).then(() => runScript(["scripts/month-bots.js"])).then(() => runScript(["scripts/bot-memory.js"])).then(() => runScript(["scripts/league.js", "live"])).then(() => runScript(["scripts/desk-work.js"])).then(() => runScript(["scripts/experiment-liqsweep.js"])).then(() => runScript(["scripts/lse-bars.js", "--nightly"])).finally(() => { memory.busy = false; botCache.p = null; });
  return true;
}
// Forex Factory's week (scripts/lib/news.js): the High and Medium events from 12 hours ago to 6 hours ahead, for the Activity feed.
const ffEvents = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "data", "live", "forexfactory.json"), "utf8")).events || []; } catch { return []; } };
function ffView(now = Date.now() / 1000) { return ffEvents().filter(e => /High|Medium/.test(e.impact) && e.ts > now - 43200 && e.ts < now + 21600); }
// Capitol Watch (scripts/capitol.js): the newest disclosed House trades with a ticker, at most 3 a filing so one
// member's 50-stock filing does not fill the feed.
const capitolFile = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "data", "capitol", "trades.json"), "utf8")); } catch { return null; } };
function capitolView() { const c = capitolFile(); return c ? { at: c.at, trades: c.filings.flatMap(f => capitol.trades([{ seen: c.at, ...f }]).filter(t => t.ticker).slice(0, 3)).slice(0, 12) } : null; }
function touchCapitol() {
  const c = capitolFile(); if (!c?.filings.length) return;
  const T = capitol.trades(c.filings), f = c.filings[0];
  desk.touch("capitol", `${c.filings.length} House filings, ${T.filter(t => t.side === "purchase").length} buys and ${T.filter(t => /sale/.test(t.side)).length} sells; newest ${f.name} (${f.district}) filed ${f.filed}`);
}
// The last 40 calls to the free AI models (scripts/lib/llm.js logs each one), for the terminal's Activity feed.
function aiCalls() {
  try { return fs.readFileSync(path.join(ROOT, "data", "llm", "usage.jsonl"), "utf8").trim().split("\n").slice(-40).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } })
    .map(r => ({ at: r.at, provider: r.provider, agent: r.agent, route: r.route, model: r.model, ok: r.ok, ms: r.ms, inTok: r.inTok, outTok: r.outTok, why: r.error || r.invalid || (r.refusal ? "declined" : undefined), said: r.text })); } catch { return []; }
}
// The agents' work queue (scripts/desk-work.js) as the terminal shows it.
function workView() {
  let S; try { S = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "memory", "work.json"), "utf8")); } catch { return null; }
  const pick = t => ({ id: t.id, model: t.result?.model || null, owner: t.owner, kind: t.kind, title: t.title, priority: t.priority, status: t.status, summary: t.result?.summary || t.why, findings: (t.result?.findings || []).slice(0, 4), at: t.doneAt || t.createdAt, followUp: !!t.parent });
  let models = null; try { models = require("./lib/llm").create({ root: ROOT }).stats(); } catch (e) { models = { on: false, why: e.message }; }
  return { models, metrics: S.metrics, byAgent: S.byAgent, last: S.cycles.at(-1) || null, cycles: S.cycles.slice(-24), proposals: S.proposals, validated: S.validated,
    open: S.tasks.filter(t => t.status === "open").sort((a, b) => b.priority - a.priority).map(pick), done: S.tasks.filter(t => t.status !== "open").sort((a, b) => b.doneAt - a.doneAt).slice(0, 16).map(pick) };
}
// The raw desk the "Talk to AIs" page may share (scripts/lib/chat.js turns it into the AIs' brief): no keys or tokens.
async function deskBrief() {
  const D = desk.summary(), st = await botStatus(), J = journal.read(); let sb = null; try { sb = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "scoreboard.json"), "utf8")); } catch { /* none yet */ }
  if (J) for (const x of Object.values(J.summary)) x.line = journal.line(x);
  return { sessions: Object.values(live.sessions), safety: D.safety, risk: riskNow?.level ?? null, scoreboard: sb, money: desk.hubMoney(), agents: D.agents, decisions: D.decisions, bots: st.bots || [], journal: J };
}
let botCache = { at: 0, p: null };
const botStatus = () => { if (!botCache.p || Date.now() - botCache.at > 60000) botCache = { at: Date.now(), p: bots.status({ desk: { status: desk.summary().safety?.halted ? "safety halt" : "running in this app" } }).catch(e => ({ error: e.message, bots: [] })) }; return botCache.p; };
// The Risk Manager across every bot and both demos (scripts/lib/deskrisk.js), every 30 s on the ledgers
// read at most once a minute. data/risk/risk.json is its view (the terminal, the alerts job's phone alarms);
// data/risk/halt.json, while a halt is in force, makes the order bridge refuse every new desk order.
const RISK_DIR = path.join(ROOT, "data", "risk");
let riskNow = null;
async function riskPass() {
  if (riskPass.busy) return;
  riskPass.busy = true;
  try {
    const st = await botStatus();
    if (!st?.risk) return;
    riskNow = st.risk;
    writeJson(path.join(RISK_DIR, "risk.json"), st.risk);
    const hf = path.join(RISK_DIR, "halt.json"), was = (() => { try { return JSON.parse(fs.readFileSync(hf, "utf8")); } catch { return null; } })();
    if (st.risk.halt.on && !(was?.on && was.until > new Date().toISOString())) { writeJson(hf, st.risk.halt); console.log(`RISK HALT: ${st.risk.halt.why}`); }
    desk.health.risk = { ok: st.risk.level !== "halt", at: st.risk.at, level: st.risk.level, checks: st.risk.checks.length };
  } catch (e) { console.log(`Risk pass skipped: ${e.message}`); }
  finally { riskPass.busy = false; }
}
function loop() {
  tick();
  riskPass(); setInterval(riskPass, 30000);
  setInterval(tick, 30000);
  setTimeout(review, 60000); setInterval(review, 3600 * 1000);
  if (wireState) desk.touch("wire", wire.line(wireState));
  refreshWire();
  setInterval(refreshWire, 10 * 60 * 1000);
  refreshNews();
  setInterval(refreshNews, 3600 * 1000);
  touchCapitol();
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".css": "text/css" };
const safe = (o, k) => (k && Object.hasOwn(o, k) ? o[k] : null);
const newsCache = {};
async function tickerNews(sym) {
  const c = newsCache[sym];
  if (c && Date.now() - c.at < 900000) return c;
  try { return (newsCache[sym] = { at: Date.now(), items: await news.headlines(sym) }); }
  catch (e) { return { at: Date.now(), items: [], error: e.message }; }
}
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://localhost");
  const json = o => { res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(o)); };
  // Desktop app controls. Token required; see scripts/lib/control.js.
  if (u.pathname === "/control") {
    if (!control.authorized(req)) { res.writeHead(403); return res.end("forbidden"); }
    const action = u.searchParams.get("action");
    if (action === "pause" || action === "resume") {
      const s = desk.setPaused(action === "pause");
      return json(s);
    }
    // Stop exits with 0 (stay down). Restart exits with 1, so the launcher (engine.js)
    // starts the desk again 30 seconds later on the code now on disk.
    if (action === "stop" || action === "restart") {
      const stop = action === "stop";
      json(control.set(stop ? { stopped: true } : {}, stop ? "stop engine" : "restart engine"));
      const t0 = Date.now(), done = () => (tick.busy && Date.now() - t0 < 20000 ? setTimeout(done, 200) : process.exit(stop ? 0 : 1)); // let the pass in hand save its books
      return void setTimeout(done, 200);
    }
    res.writeHead(400); return res.end("unknown action");
  }
  // The Desk Terminal (live/terminal.html): every bot, agent, lesson and idea in one view. Read-only.
  if (u.pathname === "/terminal.json") {
    const J = f => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "data", ...f), "utf8")); } catch { return null; } };
    const D = desk.summary(), council = J(["live", "council.json"]), mem = J(["memory", "bots.json"]), res = J(["memory", "research.json"]), sb = J(["scoreboard.json"]);
    return json({ now: Date.now(), sessions: Object.values(live.sessions), safety: desk.healthReport(live).safety, agents: D.agents, decisions: D.decisions.slice(0, 30), bots: await botStatus(),
      memory: mem?.bots ?? null, memoryAt: mem?.at ?? null, reviewing: memory.busy, council: council ? { inForce: council.suspended, last: council.meetings?.at(-1) ?? null } : null,
      research: res ? { fresh: res.fresh ?? 0, inbox: (res.inbox || []).slice(0, 14), ideas: res.ideas || [] } : null,
      risk: riskNow, work: workView(), ai: aiCalls(), ff: ffView(), capitol: capitolView(),
      evidence: sb ? { trials: sb.trials, rows: sb.rows.length, pass: sb.rows.filter(r => r.status === "PASS").length, fail: sb.rows.filter(r => r.status === "FAIL").length } : null });
  }
  if (u.pathname === "/terminal/review" && req.method === "POST") {
    if (Date.now() - memory.at < 120000) return json({ started: false, reason: memory.busy ? "A review is already running." : "Reviewed less than two minutes ago." });
    return json({ started: review() });
  }
  // "Talk to AIs" (live/chat.html, scripts/lib/chat.js). Only a JSON body from this desk's own pages: another site cannot
  // send one without a CORS preflight this server never answers, and a foreign Origin is refused.
  if (u.pathname === "/chat.json") return json({ ais: chat.list(ROOT) });
  if (u.pathname === "/chat" && req.method === "POST") {
    if (!/^application\/json/.test(req.headers["content-type"] || "") || (req.headers.origin && ![`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`].includes(req.headers.origin))) { res.writeHead(403); return res.end("refused"); }
    let body = ""; for await (const c of req) { body += c; if (body.length > 100000) { res.writeHead(413); return res.end("too long"); } }
    let q; try { q = JSON.parse(body); } catch { res.writeHead(400); return res.end("bad json"); }
    return json(await chat.reply({ root: ROOT, id: q.id, messages: q.messages, desk: q.context ? await deskBrief() : null }));
  }
  // My Practice's AI coach: the page's own numbers in, 1-3 short notes out (scripts/lib/practicecoach.js). Advice only.
  if (u.pathname === "/practice/coach" && req.method === "POST") {
    if (!/^application\/json/.test(req.headers["content-type"] || "") || (req.headers.origin && ![`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`].includes(req.headers.origin))) { res.writeHead(403); return res.end("refused"); }
    let body = ""; for await (const c of req) { body += c; if (body.length > 30000) { res.writeHead(413); return res.end("too long"); } }
    let q; try { q = JSON.parse(body); } catch { res.writeHead(400); return res.end("bad json"); }
    return json(await require("./lib/practicecoach").coach({ root: ROOT, snap: q.snap }));
  }
  // The Crypto page (live/crypto.html): one module per request, free public feeds, read-only (scripts/lib/cryptoviews.js).
  if (u.pathname === "/crypto/alerts" && req.method === "POST") { // price alerts on the chart: tell only, never order
    if (!/^application\/json/.test(req.headers["content-type"] || "") || (req.headers.origin && ![`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`].includes(req.headers.origin))) { res.writeHead(403); return res.end("refused"); }
    let body = ""; for await (const c of req) { body += c; if (body.length > 2000) { res.writeHead(413); return res.end("too long"); } }
    let q; try { q = JSON.parse(body); } catch { res.writeHead(400); return res.end("bad json"); }
    return json(require("./lib/cryptoalerts").change(q));
  }
  if (u.pathname === "/futures.json") return json(await futuresPage.view(String(u.searchParams.get("m") || "STATUS").toUpperCase(), Object.fromEntries(u.searchParams)));
  if (u.pathname === "/crypto.json") return json(await cryptoPage.view(String(u.searchParams.get("m") || "STATUS").toUpperCase(), Object.fromEntries(u.searchParams)));
  if (u.pathname === "/state.json") return json({ ...live, charts: [...Object.keys(live.charts), ...hl.symbolsAll()], desk: desk.summary(), now: new Date().toISOString() });
  if (u.pathname === "/chart.json") { const c = safe(live.charts, u.searchParams.get("symbol")); const sym = u.searchParams.get("symbol"), d = new Date().toISOString().slice(0, 10); return json(c ? { ...c, plans: desk.plansFor(c.symbol, c.date) } : hl.symbolsAll().includes(sym) ? { symbol: sym, date: d, indexed: true, trades: [], plans: desk.plansFor(sym, d) } : null); }
  if (u.pathname === "/hub.json") {
    const money = desk.hubMoney();
    const rep = desk.healthReport(live);
    return json({ now: Date.now(), money, mirror: mirror.status().enabled ? mirror.status() : { enabled: false }, safety: rep.safety, counts: desk.hubCounts(),
      sessions: Object.values(live.sessions).map(x => ({ name: x.name, open: x.open, opens: x.opens, closes: x.closes, holiday: x.holiday })) });
  }
  if (u.pathname === "/book.json") return json(desk.bookDetail(u.searchParams.get("id")));
  if (u.pathname === "/candles.json") {
    const sym = u.searchParams.get("symbol"), tfMin = { "5m": 5, "15m": 15, "1h": 60, "4h": 240, "1d": 0 }[u.searchParams.get("tf")] ?? 5;
    const inst = Object.hasOwn(market, sym) ? market[sym] : Object.values(world).flat().find(x => x.symbol === sym);
    const hlInst = !inst && hl.symbolsAll().includes(sym) ? hl.load(sym) : null;
    const days = inst ? inst.days : hlInst ? hlInst.days[hl.currentWindow()] : null;
    return json({ bars: TD.aggregateBars(days, tfMin), marks: desk.marksFor(sym, tfMin) });
  }
  if (u.pathname === "/yahoo-bars.json") return json(await chartproxy.bars(u.searchParams.get("symbol"), u.searchParams.get("interval")));
  if (u.pathname === "/hl-bars.json") return json(await hl.chartBars(u.searchParams.get("symbol"), u.searchParams.get("interval")));
  // Books keep world and Hyperliquid prices indexed to 100; scale turns them back into real prices.
  if (u.pathname === "/trades.json") { const sym = u.searchParams.get("symbol"), w = Object.values(world).flat().find(x => x.symbol === sym); return json(desk.tradesFor(sym, w?.scale ?? (hl.symbolsAll().includes(sym) ? hl.load(sym).scale : null) ?? 1)); }
  if (u.pathname === "/decision.json") return json(desk.decision(u.searchParams.get("id")));
  if (u.pathname === "/health.json") return json({ ...desk.healthReport(live), mirror: mirror.status(), hl: hl.health });
  // The trade journal (scripts/lib/journal.js, rebuilt hourly by scripts/bot-memory.js) for the Trades page.
  if (u.pathname === "/journal.json") { const J = journal.read(); if (J) for (const s of Object.values(J.summary)) s.line = journal.line(s); return json(J ?? { note: "no journal yet" }); }
  if (u.pathname === "/wire.json") return json(wireState ?? { items: [], moves: [], gauges: [], stress: { on: false, why: [] }, note: "first check pending" });
  if (u.pathname === "/news.json") { const sym = u.searchParams.get("symbol"); return json(US.includes(sym) ? await tickerNews(sym) : { items: [], note: "Headlines are available for US tickers only" }); }
  // The Desk tab, served locally so it can read today's bars.
  if (u.pathname.startsWith("/app/bars/")) { const sym = u.pathname.slice(10).replace(/\.json$/, ""); const m = safe(market, sym); if (m) return json(m); }
  let file = { "/": path.join(ROOT, "live", "space.html"), "/details": path.join(ROOT, "live", "details.html"), "/session": path.join(ROOT, "live", "session.html"), "/space.js": path.join(ROOT, "live", "space.js"), "/charts.js": path.join(ROOT, "app", "charts.js"), "/desk.js": path.join(ROOT, "live", "desk.js"), "/hub": path.join(ROOT, "live", "hub.html"),
    ...Object.fromEntries(["terminal.js", "cosmos.js", "settings.js", "orbit.js", "crypto.js", "cryptopanels.js", "cryptochart.js", "cryptodraw.js", "cryptoviz.js", "crypto.css", "futurespanels.js"].map(f => [`/${f}`, path.join(ROOT, "live", f)])), "/terminal": path.join(ROOT, "live", "terminal.html"), "/chat": path.join(ROOT, "live", "chat.html"), "/crypto": path.join(ROOT, "live", "crypto.html"), "/crypto/guide": path.join(ROOT, "live", "crypto-guide.html"), "/futures": path.join(ROOT, "live", "futures.html"), "/futures/guide": path.join(ROOT, "live", "futures-guide.html"), "/cryptomath.js": path.join(__dirname, "lib", "cryptomath.js"), "/trades": path.join(ROOT, "live", "trades.html") }[u.pathname];
  if (!file && u.pathname.startsWith("/app")) {
    const dist = path.join(ROOT, "dist"), p = path.normalize(path.join(dist, u.pathname.slice(4) || "index.html"));
    if (p.startsWith(dist + path.sep) && fs.existsSync(p) && fs.statSync(p).isFile()) file = p;
    else if (u.pathname === "/app/" || u.pathname === "/app") file = path.join(dist, "index.html");
  }
  if (!file) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
  fs.createReadStream(file).pipe(res);
});
process.on("uncaughtException", e => { console.log(`Crash: ${e.stack}`); process.exit(1); }); // the start script restarts it
process.on("unhandledRejection", e => { console.log(`Crash: ${e?.stack || e}`); process.exit(1); });
server.on("error", e => {
  console.log(e.code === "EADDRINUSE" ? `Live desk is already running on port ${PORT}.` : `Live desk stopped: ${e.message}`);
  process.exit(e.code === "EADDRINUSE" ? 0 : 1);
});
server.listen(PORT, "127.0.0.1", () => { console.log(`${new Date().toLocaleString()} Live desk: http://localhost:${PORT}  (paper only, no orders). Leave this running.`); control.token(); desk.init(live); loop(); require("./lib/cryptostream").start(); require("./lib/cryptoalerts").start(); /* crypto trades, book and liquidations, kept in memory for the Crypto page */ fork(path.join(__dirname, "alerts.js"), ["charts"], { windowsHide: true }).on("error", e => console.log(`chart drawings: ${e.message}`)); });
