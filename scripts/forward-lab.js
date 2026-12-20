// The forward lab: the experiments kept running on days they have never seen, and a learner
// that reads every closed trade. Run once a day by scoreboard.daily(); also by hand:
//   node scripts/forward-lab.js                 record new trades, learn, write the note
//   node scripts/forward-lab.js --refresh-pool  refresh the stock pool first (slow; the daily run starts it by itself)
// Books:
//   zones   the session zones on 12 futures, 5-minute bars: the fade (g), the rejection and the break (h).
//           The fade's limit order counts as filled only when price trades 0.01% through it, not on a touch.
//   orb     the opening range breakout on Stocks in Play (a)
//   swing   the two daily-bar swing setups (f)
//   and every live practice, focus and Hyperliquid book, read from its own saved trades
// Only sessions after the start date count, and a recorded trade is never changed: data/lab/trades.jsonl
// is append only. Learning is the Coach's rule (TD.lessons) on each book's own record: a trait
// that lost on both halves of the earlier days is traded at half size, one that won on both at
// 1.5x. Each day's sizes come from earlier days only. The fixed-size book and the learned one
// are scored side by side, so whether the learning helps is itself measured.
// Beside the Coach runs the learner agent: tabular Q-learning with one experience a trade
// (TD.AGENT in src/desk.js). It is scored the same way; the live books size by it once
// TD.PRACTICE.applied.agent is on and the desk has restarted.
// Paper only: nothing here places an order or touches a live book.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");
const { TD, ROOT, read } = require("./lib/deskrun");
const S = require("./lib/stats");
const { net } = require("./lib/costs");
const registry = require("./registry");
const { writeJson } = require("./lib/store");
const { loadTrades, judged } = require("./lib/tradelog");
const G = require("./experiment-zones");
const orb = require("./lib/orb-sip");
const swing = require("./lib/swing");

const DIR = path.join(ROOT, "data", "lab"), VAULT = path.join(ROOT, "vault", "Trading Desk");
const r2 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const BOOKS = {
  zones: { name: "Session zones on 12 futures", setups: ["zone fade", "zone rejection", "zone break"] },
  orb: { name: "Opening range breakout, Stocks in Play", setups: ["orb stocks in play"] },
  swing: { name: "Daily-bar swing setups", setups: ["breakout20", "rsi2_pullback"] },
};
const LIVE = ["practice", "focus", "hl"];

// ---- collectors: finished trades from the bars on disk ---------------------------------
// How far a trade went its own way before it ended, in risks: the question behind every loss.
function mfe(bars, t) {
  let best = 0;
  for (let k = t.i + 1; k <= t.exitIdx; k++) best = Math.max(best, t.side > 0 ? bars[k][2] - t.entry : t.entry - bars[k][3]);
  return r2(best / Math.abs(t.entry - t.stop));
}
function zoneTrades(units) {
  const out = [];
  for (const u of units) {
    const Z = TD.sessionZones(u.prior, u.bars[0][1]); if (!Z) continue;
    for (const z of Z.zones) {
      const c = TD.zoneTrade(u.bars, z);
      for (const [setup, t, limit] of [["zone fade", G.fade(u.bars, z, 2, u.bars[0][1] * 1e-4), true], [c && `zone ${c.rule === "reject" ? "rejection" : "break"}`, c, false]]) {
        if (!t) continue;
        out.push({ id: `zones|${setup}|${u.date}|${u.symbol}|${z.label}`, book: "zones", setup, symbol: u.symbol, date: u.date, market: "futures", side: t.side, entry: t.entry, stop: t.stop, exit: t.exit, r: t.r, exitReason: t.exitReason,
          entryLimit: limit, tags: [`zone ${G.kindOf(z)}`, `market ${u.symbol}`], mfeR: mfe(u.bars, t),
          // Futures costs, assumed as in experiments g and h.
          builtIn: { spread: (limit ? 0 : 1) + (t.exitReason === "target" ? 0 : 1), slip: t.exitReason === "stop" ? 1 : 0, fees: 1, funding: 0 } });
      }
    }
  }
  return out;
}
const files = dir => (fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith(".json")).map(f => read(path.join(dir, f))) : []);
function orbTrades(pool) {
  const dates = [...new Set(pool.flatMap(x => Object.keys(x.days)))].sort().filter(d => pool.filter(x => x.days[d]).length >= pool.length / 2);
  return orb.run(pool, dates, d => orb.stocksInPlay(pool, d), { cautious: true }).map(t => ({ ...t, id: `orb|orb stocks in play|${t.date}|${t.symbol}`, book: "orb", setup: "orb stocks in play", market: "us", entryLimit: false, tags: [] }));
}
// `date` is the entry week (trades inside a week overlap); `day` keeps the entry date.
const swingTrades = daily => BOOKS.swing.setups.flatMap(setup => daily.flatMap(x => swing.run(swing.barsOf(x.days), setup).map(t => ({ ...t, id: `swing|${setup}|${t.date}|${x.symbol}`, book: "swing", setup, symbol: x.symbol, market: "us", entryLimit: false, tags: [], day: t.date, date: swing.weekOf(t.date) }))));

// ---- the append-only record --------------------------------------------------------------
const lines = f => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);
// Adds the trades not yet on record that began after the start date. Returns every recorded trade.
function record(found, { dir = DIR, start }) {
  const file = path.join(dir, "trades.jsonl"), old = lines(file), have = new Set(old.map(t => t.id)), at = new Date().toISOString();
  const fresh = found.filter(t => (t.day || t.date) > start && !have.has(t.id)).map(t => ({ kind: "lab", session: "us", unit: "R", cur: "USD", notional: 1000 * t.entry / Math.abs(t.entry - t.stop), pnl: 1000 * t.r, ...t, recordedAt: at })); // sized to risk $1,000
  if (fresh.length) { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(file, fresh.map(t => JSON.stringify(t)).join("\n") + "\n"); }
  return [...old, ...fresh];
}

// A sized book against the same trades at fixed size: the size-weighted net mean R minus the plain one, resampling whole days.
function sized(out) {
  const days = Object.values(out.reduce((o, t) => { const d = (o[t.date] ||= { xr: 0, x: 0, r: 0, n: 0 }); d.xr += t.x * t.r; d.x += t.x; d.r += t.r; d.n++; return o; }, {}));
  const tot = (ds, k) => ds.reduce((s, d) => s + d[k], 0), gap = S.bootstrapDays(days, ds => tot(ds, "xr") / tot(ds, "x") - tot(ds, "r") / tot(ds, "n"));
  return { resized: out.filter(t => t.x !== 1).length, fixed: r2(S.mean(out.map(t => t.r))), learned: out.length ? r2(tot(days, "xr") / tot(days, "x")) : null, gap: r2(gap.value), ci: gap.ci?.map(r2) ?? null, helps: gap.ci?.[0] > 0 };
}

// ---- the learner -------------------------------------------------------------------------
const labKeys = t => [`method ${t.setup}`, `side ${t.side > 0 ? "long" : "short"}`, ...(t.tags || [])];
const liveKeys = TD.tradeKeys;
// trades: one book's net trades. Each gets x, the size the lessons of earlier days would have given it.
function learn(trades, keys) {
  const L = TD.LESSONS, sorted = [...trades].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)), out = [];
  let date = null, lessons = {};
  for (const t of sorted) {
    if (t.date !== date) { date = t.date; lessons = TD.lessons(sorted, date, keys); }
    out.push({ ...t, x: Math.min(L.maxX, Math.max(L.minX, keys(t).reduce((p, k) => p * (lessons[k]?.x ?? 1), 1))) });
  }
  const now = TD.lessons(sorted, "9999-99-99", keys); // what the next day will trade on
  return { trades: out, ...sized(out),
    lessons: Object.entries(now).filter(([, v]) => v.x !== 1).map(([trait, v]) => ({ trait, x: v.x, first: v.first, second: v.second })) };
}

// ---- the learner agent (TD.AGENT in src/desk.js): tabular Q-learning, one experience a trade
// A trade is advised only from trades that had closed before it was entered: earlier days,
// and earlier the same day where both times are saved. The live books run the same rule.
const AGENT = TD.AGENT;
function agent(trades, keys) {
  const state = t => TD.agentState(keys(t)), Q = {}, out = [], learnFrom = t => TD.agentLearn(Q, state(t), t.r);
  const byExit = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.exitSec ?? 0) - (b.exitSec ?? 0)); // the order the live book learns in
  const sorted = [...trades].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.entrySec ?? 0) - (b.entrySec ?? 0)));
  let open = [];
  for (const t of sorted) {
    const closed = p => p.date < t.date || (p.exitSec != null && t.entrySec != null && p.exitSec <= t.entrySec);
    open.filter(closed).sort(byExit).forEach(learnFrom);
    open = open.filter(p => !closed(p));
    out.push({ ...t, x: TD.agentSize(Q[state(t)]) }); open.push(t);
  }
  open.sort(byExit).forEach(learnFrom); // everything is closed by the next day: this is what the next trade is advised from
  return { trades: out, ...sized(out), policy: Object.entries(Q).filter(([, s]) => s.n >= AGENT.min).map(([st, s]) => ({ state: st, n: s.n, q: r2(s.q), x: TD.agentSize(s) })).sort((a, b) => Math.abs(b.q) - Math.abs(a.q)) };
}

// One book's rows (a setup each, the scoreboard's gate), its learning, and why its losers lost.
function bookOf(id, name, trades, keys, trials) {
  const by = {}; for (const t of trades) (by[t.setup] ||= []).push(t);
  const rows = Object.entries(by).map(([setup, l]) => {
    l.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const s = S.rowStats(l, { trials }), lost = l.filter(t => t.r < 0 && t.mfeR != null);
    return { setup, n: s.n, days: s.days, winRate: r2(s.winRate * 100), grossMean: r2(S.mean(l.map(t => t.grossR))), mean: r2(s.mean), t: r2(s.t), ci: s.ci?.map(r2) ?? null, needed: s.needed, status: s.status,
      // A loser that never went half a risk its way was wrong from the start; one that went a full risk and came back had a target too far.
      ...(lost.length ? { losers: { n: lost.length, never: lost.filter(t => t.mfeR < 0.5).length, reversed: lost.filter(t => t.mfeR >= 1).length } } : {}) };
  });
  const { trades: _, ...learned } = learn(trades, keys), { trades: __, ...agented } = agent(trades, keys), dates = trades.map(t => t.day || t.date).sort();
  return { id, name, n: trades.length, from: dates[0] ?? null, to: dates.at(-1) ?? null, rows, learn: learned, agent: agented,
    // Proof the live book follows the agent: trades it entered at a size other than 1x since the agent was switched on (Nov 15).
    sizedLive: trades.filter(t => t.date >= "2026-11-15" && t.riskX != null && t.riskX !== 1).length };
}

function summary(labTrades, liveTrades, { start, trials }) {
  const lab = labTrades.map(t => net(t)), live = liveTrades.filter(t => LIVE.includes(t.kind) && t.unit === "R").map(t => net(t)), liveBooks = [...new Set(live.map(t => t.book))].sort();
  return { generated: new Date().toISOString(), start, trials, gate: S.GATE,
    books: [...Object.entries(BOOKS).map(([id, b]) => ({ kind: "lab", ...bookOf(id, b.name, lab.filter(t => t.book === id), labKeys, trials) })),
      ...liveBooks.map(id => ({ kind: "live", ...bookOf(id, `Live book ${id}`, live.filter(t => t.book === id), liveKeys, trials) }))] };
}

function note(s) {
  const f = v => (v == null ? "—" : v), ci = c => (c ? `${c[0]} to ${c[1]}` : "—"), L = ["---", "type: trading-forward-lab", `updated: ${s.generated.slice(0, 10)}`, "tags: [trading-desk]", "---", "",
    "# Forward Lab", "", "[[Trading Desk]] · [[Experiments]] · [[Scoreboard]] · the experiments kept running on days they have never seen, with a learner reading every closed trade. Simulated paper trades after costs. Not in any live book or official account.", "",
    `Lab books count sessions after **${s.start}**; a recorded trade is never changed. The gate is the scoreboard's: PASS needs ${s.gate.passN}+ trades, a net mean above 0, t of ${s.gate.passT} or more and a Deflated Sharpe of ${s.gate.passDsr} or more (${s.trials} trials on record). FAIL is ${s.gate.failN}+ trades with a net mean of 0 or less.`, "",
    "**Learning.** After each day, every trait of a book's trades (its method, side, and for the zones the zone type and market) is checked on the book's own earlier days. A trait that lost 0.15R or more on both halves of that record trades at half size; one that won 0.15R or more on both trades at 1.5x. \"Learned\" is the result with those sizes, \"fixed\" with the same size on every trade. Learning counts only when the interval of the difference is above 0.", "",
    `**Learner agent.** A Q-learning agent takes one experience from every closed trade. Its state is the trade's method, side and time of day (for the zones: zone type); its action is the size. After each trade the state's value moves a tenth of the way to that trade's result, so recent trades count more. With ${AGENT.min}+ experiences, a state worth ${-AGENT.edge}R or less trades at ${AGENT.cut}x and one worth +${AGENT.edge}R or more at ${AGENT.press}x. Each trade is advised only from trades that closed before it. It is scored like the Coach. Since ${TD.PRACTICE.applied.agent ? "the user's decision of 2026-11-15 it sets the size in the live practice, Focus and Hyperliquid books" : "it resizes no live book"}; the comparison here is always against the same trades at fixed size.`, ""];
  for (const b of s.books) {
    L.push(`## ${b.name}`, "", b.n ? `${b.n} trades, ${b.from} to ${b.to}.` : `No trades yet: the first session after ${s.start} has not finished.`, "");
    if (!b.n) continue;
    L.push("| Setup | Trades | Days | Win rate | Mean gross | Mean net | t | 95% interval | Still needed | Gate | Losers that never worked | Losers that worked, then reversed |", "|---|---|---|---|---|---|---|---|---|---|---|---|",
      ...b.rows.map(r => `| ${r.setup} | ${r.n} | ${r.days} | ${f(r.winRate)}% | ${f(r.grossMean)}R | ${f(r.mean)}R | ${f(r.t)} | ${ci(r.ci)} | ${f(r.needed)} | **${r.status}** | ${r.losers ? `${r.losers.never} of ${r.losers.n}` : "—"} | ${r.losers ? `${r.losers.reversed} of ${r.losers.n}` : "—"} |`), "",
      `Fixed size ${f(b.learn.fixed)}R a trade, learned size ${f(b.learn.learned)}R: a difference of ${f(b.learn.gap)}R (95% interval ${ci(b.learn.ci)}), ${b.learn.helps ? "**learning helped**" : "not shown to help"}. ${b.learn.resized} trades were resized.`, "",
      `Learner agent: ${f(b.agent.learned)}R a trade against ${f(b.agent.fixed)}R fixed, a difference of ${f(b.agent.gap)}R (95% interval ${ci(b.agent.ci)}), ${b.agent.helps ? "**the agent helped**" : "not shown to help"}. ${b.agent.resized} trades were resized.${b.kind === "live" ? ` In the live book itself, ${b.sizedLive} closed trade${b.sizedLive === 1 ? " was" : "s were"} entered at the agent's size since it was switched on.` : ""}`, "",
      ...(b.agent.policy.length ? ["What the agent will do on the next trade:", "", "| State | Experiences | Value of one unit of size | Size |", "|---|---|---|---|", ...b.agent.policy.map(p => `| ${p.state} | ${p.n} | ${p.q}R | ${p.x}x |`), ""] : []),
      ...(b.learn.lessons.length ? ["Lessons in force for the next day:", "", ...b.learn.lessons.map(l => `- ${l.trait}: ${l.x}x size (${l.first.avg_r}R on ${l.first.signals} trades, then ${l.second.avg_r}R on ${l.second.signals})`), ""] : ["No lesson in force yet: no trait has 8 trades in each half of the record with the same clear result.", ""]));
  }
  return L.join("\n");
}

// from: judge the live books only on trades from that date (the user's decision of Nov 18; the CLI passes it).
function run({ dir = DIR, root = ROOT, vault = VAULT, registryFile = registry.FILE, fetch = true, from = null } = {}) {
  const stateFile = path.join(dir, "state.json"), today = new Date().toISOString().slice(0, 10);
  const state = fs.existsSync(stateFile) ? read(stateFile) : { start: today }; // the day the lab was switched on: only later sessions count
  // Logged before a single forward trade exists.
  const known = registry.read(registryFile), reg = (id, rule) => registry.register({ id: `lab|${id}`, family: "forward-lab", hypothesis: "The setup has a positive net mean R on sessions after the lab's start date.", rule, metric: "Net mean R a trade, the scoreboard's gate.", threshold: "PASS: 300+ trades, net mean above 0, t of 3 or more, Deflated Sharpe 0.95 or more." }, registryFile, known);
  for (const [id, b] of Object.entries(BOOKS)) { for (const s of b.setups) reg(`${id}|${s}`, `${b.name}: ${s}, rules as in its experiment, sessions after ${state.start}`); reg(`${id}|learned`, `${b.name}: sizes from TD.lessons on the book's own earlier days, against fixed size`); reg(`${id}|agent`, `${b.name}: sizes from the Q-learning agent, against fixed size`); }
  const step = (name, fn) => { try { return fn(); } catch (e) { console.log(`${name} skipped: ${e.message}`); return []; } };
  if (fetch) step("futures fetch", () => execFileSync(process.execPath, [path.join(__dirname, "experiment-zones.js"), "--fetch"], { timeout: 150000, stdio: "ignore" }));
  const found = [...step("zones", () => zoneTrades(G.futuresUnits("m5"))), ...step("orb", () => orbTrades(files(G.POOL).map(x => ({ symbol: x.symbol, days: x.days })))), ...step("swing", () => swingTrades(files(G.DAILY)))];
  const lab = record(found, { dir, start: state.start }), live = step("live books", () => (from ? judged(loadTrades(root), from) : loadTrades(root)));
  for (const id of new Set(live.filter(t => LIVE.includes(t.kind)).map(t => t.book))) reg(`${id}|learned${from ? `|from ${from}` : ""}`, `Live book ${id}${from ? `, trades from ${from} on` : ""}: sizes from TD.lessons on its own earlier days, against fixed size (shadow only: the live book is not resized)`), reg(`${id}|agent${from ? `|from ${from}` : ""}`, `Live book ${id}${from ? `, trades from ${from} on` : ""}: sizes from the Q-learning agent on trades closed before each entry, against fixed size`);
  const s = summary(lab, live, { start: state.start, trials: known.size });
  writeJson(stateFile, { ...state, lastRun: s.generated }, 1);
  writeJson(path.join(dir, "lab.json"), s, 0);
  if (fs.existsSync(path.join(root, "dist"))) fs.copyFileSync(path.join(dir, "lab.json"), path.join(root, "dist", "lab.json")); // the Home page reads it; no rebuild, no restart
  if (fs.existsSync(vault)) fs.writeFileSync(path.join(vault, "Forward Lab.md"), note(s));
  return s;
}

// The stock pool behind orb and swing, refreshed in its own hidden process at most once a day:
// 190 tickers take minutes, and the fetcher stops at the first rate limit so the live desk's feed is safe.
function refreshPoolOnce(dir = DIR) {
  const f = path.join(dir, "state.json"), st = read(f), today = new Date().toISOString().slice(0, 10);
  if (st.poolFetch === today || !fs.existsSync(G.POOL)) return false;
  writeJson(f, { ...st, poolFetch: today }, 1);
  spawn(process.execPath, [__filename, "--refresh-pool"], { cwd: ROOT, detached: true, stdio: "ignore", windowsHide: true }).unref();
  return true;
}

module.exports = { run, record, learn, agent, AGENT, summary, note, zoneTrades, orbTrades, swingTrades, mfe, labKeys, BOOKS };
if (require.main === module) {
  if (process.argv.includes("--refresh-pool")) {
    const tickers = fs.readdirSync(G.POOL).filter(f => f.endsWith(".json")).map(f => f.slice(0, -5));
    for (const extra of [[], ["--daily"]]) try { execFileSync(process.execPath, [path.join(__dirname, "fetch-bars.mjs"), ...extra, `--out=${extra.length ? "daily" : "pool"}`, ...tickers], { timeout: 2400000, stdio: "ignore" }); } catch (e) { console.log(`pool refresh incomplete: ${e.message}`); }
    run({ fetch: false, from: TD.PRACTICE.applied.from });
  } else {
    const s = run({ from: TD.PRACTICE.applied.from });
    console.log(`forward lab: ${s.books.map(b => `${b.id} ${b.n}`).join(", ")} trades; ${s.trials} trials on record${refreshPoolOnce() ? "; stock pool refresh started in the background" : ""}`);
  }
}
