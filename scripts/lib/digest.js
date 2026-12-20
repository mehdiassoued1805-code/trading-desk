// What the desk has learned, short enough for the model: every study in the trial registry (all 2,000+ trials,
// grouped by study) and every bot's closed trades, broken down by market, side, session, weekday, holding time
// (exit is left out: a take-profit exit always wins). The free Gemini tier allows about 15,000 tokens a minute, so the whole digest is kept near 6,000.
const { conditions } = require("./analysts");

const cut = (s, n) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const r3 = x => (Number.isFinite(x) ? +x.toFixed(3) : null);
// Study results come in many shapes: the mean a trade and whether it passed, wherever they are.
const MEAN = ["avgPct", "mean", "avg_r", "avgR", "avg", "meanR"];
function meanOf(res) {
  if (!res || typeof res !== "object") return null;
  for (const k of MEAN) if (Number.isFinite(res[k])) return res[k];
  for (const part of [res.all, res.newer, res.second, res.test, res.out]) { const m = meanOf(part); if (m != null) return m; }
  return null;
}
const nOf = res => res?.trades ?? res?.n ?? res?.all?.n ?? ((res?.first?.signals ?? res?.first?.trades ?? 0) + (res?.second?.signals ?? res?.second?.trades ?? 0) || null);
const passed = res => !!res && (res.promising === true || res.pass === true || res.status === "PASS" || res.verdict === "pass" || res.verdict === "promising");

// One line a study: what it asked, how many variants, how many passed, the best and worst mean a trade.
function tests(rows) {
  const studies = new Map();
  for (const t of rows) { const k = `${t.family}|${String(t.id).split("|")[0]}`; (studies.get(k) || studies.set(k, []).get(k)).push(t); }
  return [...studies.entries()].map(([k, v]) => {
    const done = v.filter(t => t.result), means = done.map(t => ({ id: t.id, m: meanOf(t.result) })).filter(x => x.m != null).sort((a, b) => b.m - a.m);
    const ok = done.filter(t => passed(t.result));
    return { study: k, asked: cut(v.find(t => t.hypothesis)?.hypothesis, 150), variants: v.length, results: done.length, passed: ok.length,
      ...(means.length ? { best: `${cut(means[0].id, 50)} ${r3(means[0].m)}`, worst: r3(means.at(-1).m) } : {}),
      ...(ok.length ? { passed_ids: ok.slice(0, 3).map(t => cut(t.id, 50)) } : {}) };
  }).sort((a, b) => b.passed - a.passed || b.results - a.results);
}

// One bot's closed trades in groups: count, win rate, mean a trade. Groups under 5 trades are left out.
function trades(B) {
  const k = B.k, all = B.trades, groups = {};
  for (const t of all) for (const c of conditions(t)) (groups[c] ||= []).push(t[k] ?? 0);
  const g = a => ({ n: a.length, win: Math.round(a.filter(x => x > 0).length / a.length * 100), mean: r3(a.reduce((s, x) => s + x, 0) / a.length) });
  const rows = Object.entries(groups).filter(([, a]) => a.length >= 5).map(([c, a]) => [c, g(a)]).sort((a, b) => b[1].mean - a[1].mean);
  return { bot: B.bot.name, unit: k === "r" ? "R" : "%", ...(all.length ? g(all.map(t => t[k] ?? 0)) : { n: 0 }),
    best_groups: rows.slice(0, 4).map(([c, s]) => `${c}: ${s.n} trades, ${s.win}% won, ${s.mean}`),
    worst_groups: rows.slice(-4).reverse().map(([c, s]) => `${c}: ${s.n} trades, ${s.win}% won, ${s.mean}`) };
}

// The trade journal (scripts/lib/journal.js): how each bot's trades won and lost, and the newest robot trades with
// why they entered and why they won or lost. Remember these before proposing or judging anything.
function journal() {
  const J = require("./journal").read(), L = require("./journal").line;
  if (!J) return null;
  const pick = t => `${t.botName} ${t.sym} ${t.side > 0 ? "long" : "short"} ${t.r != null ? `${t.r}R` : `${t.pct}%`}: entered because ${cut(t.entry, 140)}; ${t.kind === "win" ? "won" : "lost"} because ${cut(t.why, 140)}`;
  const closed = J.trades.filter(t => t.out != null && t.bot !== "goldgrid" && t.bot !== "goldbuttons" && (t.kind === "win" || t.kind === "loss"));
  return { why_bots_win_and_lose: Object.fromEntries(Object.values(J.summary).map(s => [s.name, L(s)])), newest_wins: closed.filter(t => t.kind === "win").slice(0, 6).map(pick), newest_losses: closed.filter(t => t.kind === "loss").slice(0, 8).map(pick) };
}

// The packet part: all studies, and all bots' trades. maxChars keeps it under the free tier's per-minute tokens.
function build({ rows, bots, maxChars = 22000 }) {
  const out = { note: "Means are a trade, in each study's own unit (R, or % of price); passed = met that study's registered bar.", all_tests: tests(rows), all_past_trades: bots.map(trades).filter(b => b.n), trade_journal: journal() };
  // shortcut: drops the least informative studies (no result) first when too long; raise maxChars on a paid key.
  while (JSON.stringify(out).length > maxChars && out.all_tests.length > 10) out.all_tests.pop();
  return out;
}

module.exports = { build, tests, trades, meanOf };
