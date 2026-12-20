// The desk agents' investigations: what each agent looks into, and how. Pure functions on the bots'
// closed trades and the desk's records; scripts/desk-work.js runs them through the work queue.
//   detect(ctx)          event triggers -> candidate tasks (a new batch of trades, a risk check, a
//                        mistake shared by several bots, a new paper, a motion that lacked evidence)
//   HANDLERS[kind]       one agent's investigation -> { summary, findings, followUps, proposal, keepOpen }
// An investigation never changes a bot, a book or a rule. Its strongest output is a proposal for a new
// registered paper test, which waits for the user's yes. Every claim of an effect is re-checked by a
// second agent on trades it was not found on (verify.holdout) before it counts as a validated lesson.
const { normCdf } = require("./stats");
const { prior } = require("./recall");

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const r3 = v => (v == null || !isFinite(v) ? null : Math.round(v * 1000) / 1000);
const mean = a => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
const sd = a => { const m = mean(a); return a.length > 1 ? Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)) : 0; };
// Welch's t of a minus b, with a two-sided p from the normal (fine at the 10+ trades a side we require).
function welch(a, b) {
  if (a.length < 2 || b.length < 2) return { t: 0, p: 1, diff: 0 };
  const se = Math.sqrt(sd(a) ** 2 / a.length + sd(b) ** 2 / b.length), diff = mean(a) - mean(b), t = se ? diff / se : 0;
  return { t: r3(t), p: r3(2 * (1 - normCdf(Math.abs(t)))), diff: r3(diff) };
}
// Holm's step-down adjustment: the p-values, each raised for the number of conditions tried alongside it.
function holm(ps) {
  const o = ps.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p), adj = new Array(ps.length);
  let run = 0;
  o.forEach(({ p, i }, k) => { run = Math.max(run, Math.min(1, p * (ps.length - k))); adj[i] = run; });
  return adj;
}
// Chance of a losing run at least `k` long in `n` independent trades that each lose with probability q.
function streakP(n, q, k, sims = 4000, seed = 7) {
  if (k <= 1) return 1;
  let s = seed, hit = 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  for (let i = 0; i < sims; i++) { let run = 0; for (let j = 0; j < n; j++) { run = rnd() < q ? run + 1 : 0; if (run >= k) { hit++; break; } } }
  return hit / sims;
}
// The conditions an effect can be about, from the trade alone (same as bot-memory's lesson flags).
function conditions(t) {
  const d = new Date(t.t * 1000), h = d.getUTCHours(), mins = (t.out - t.t) / 60;
  return [`market ${t.sym}`, `${t.side > 0 ? "long" : "short"} side`, `${h < 7 ? "Asia" : h < 13 ? "Europe" : h < 21 ? "US" : "late US"} session`, DAYS[d.getUTCDay()],
    `held ${mins < 5 ? "under 5 min" : mins < 60 ? "5-60 min" : mins < 1440 ? "1-24 h" : "over a day"}`];
}
const val = (t, k) => t[k] ?? 0;
// What to look up for each mistake type (bot-memory's types): the words the desk's records use for it.
const TOPIC = { "scratch: lost about the costs": "spread cost costs fees scalping fast intraday", "stopped within 15 minutes": "stop noise atr volatility tight stop fast intraday m5",
  "stop loss hit": "stop loss risk normal losses", "rule exit at a loss": "exit rule time stop trend breakout", "account wiped: no stop": "no stop grid martingale wiped gold robot",
  "stop out: the account ran out of margin": "position size margin risk sizing", "closed by hand at a loss": "hand exit discipline" };
const unitOf = k => (k === "r" ? "R" : "%");

// Event triggers. ctx: { bots: [{ bot, trades, k, mem }], risk, papers, council, today }.
function detect(ctx) {
  const out = [];
  for (const { bot, trades, mem } of ctx.bots) {
    // Every 5 new closed trades (the user's choice, Dec 1; was 25). The model's second opinion stays every 25 (llm.coach) to spare the free quota.
    if (trades.length >= 5) out.push({ key: `coach.review:${bot.id}:${Math.floor(trades.length / 5)}`, kind: "coach.review", owner: "Coach", priority: mem?.verdict === "failing" ? 65 : 60,
      title: `Review ${bot.name}'s last ${trades.length} trades`, why: `${trades.length} closed trades: 5 new since the last review.`, data: { bot: bot.id } });
  }
  for (const c of ctx.risk?.checks || []) if (c.level !== "ok")
    out.push({ key: `risk.watch:${c.id}:${ctx.today}`, kind: "risk.watch", owner: "Risk Manager", priority: { halt: 100, alert: 90, watch: 50 }[c.level], title: c.text, why: `Desk-wide risk check at level ${c.level}.`, data: { id: c.id, level: c.level, since: Date.now() } });
  // A mistake that is the costliest for two or more bots may share one cause.
  const by = {};
  for (const { bot, mem } of ctx.bots) if (mem?.top && (mem.stats?.n || 0) >= 20) (by[mem.top] ||= []).push(bot.id);
  for (const [m, ids] of Object.entries(by)) if (ids.length >= 2)
    out.push({ key: `cross.mistake:${m}:${ids.sort().join(",")}`, kind: "cross.mistake", owner: "Coach", priority: 50, title: `"${m}" is the costliest mistake of ${ids.length} bots`, why: `Shared by ${ids.join(", ")}: one cause or several?`, data: { mistake: m, bots: ids } });
  // New papers that speak to a bot with a record, three a cycle at most (newest first).
  const live = new Set(ctx.bots.filter(b => b.trades.length >= 20).map(b => b.bot.id)), tops = new Set(ctx.bots.map(b => b.mem?.top).filter(Boolean));
  for (const p of (ctx.papers || []).filter(p => (p.bots || []).some(b => live.has(b)) || (p.mistakes || []).some(m => tops.has(m))).slice(0, 3))
    out.push({ key: `research.paper:${p.id}`, kind: "research.paper", owner: "Researcher", priority: 30, title: `Read: ${p.title.slice(0, 90)}`, why: `Tagged ${p.tags.join(", ")}; could speak to ${[...(p.bots || []), ...(p.mistakes || [])].join(", ")}.`, data: { paper: p } });
  for (const m of (ctx.council?.motions || []).filter(m => !m.passed))
    out.push({ key: `council.evidence:${m.text}:${ctx.week}`, kind: "council.evidence", owner: "Market Regime", priority: 45, title: `Evidence the council lacked: ${m.text}`, why: `Not passed ${m.yes} to ${m.no}.`, data: { motion: m } });
  return out;
}

const botCtx = (ctx, id) => ctx.bots.find(b => b.bot.id === id);

const HANDLERS = {
  // Coach: is this bot's losing normal variance or a recurring weakness? Never "change it" after one loss.
  "coach.review"(task, ctx) {
    const B = botCtx(ctx, task.data.bot); if (!B) return { summary: "Bot no longer listed." };
    const { bot, trades, k } = B, u = unitOf(k), x = trades.map(t => val(t, k)), n = x.length, wins = x.filter(v => v > 0), losses = x.filter(v => v < 0);
    const q = losses.length / n; let run = 0, longest = 0; for (const v of x) { run = v < 0 ? run + 1 : 0; longest = Math.max(longest, run); }
    const pRun = streakP(n, q, longest), third = Math.floor(n / 3), decay = n >= 45 ? welch(x.slice(-third), x.slice(0, n - third)) : null;
    const exits = {}; for (const t of trades) { const e = String(t.exit || "other").replace(/\s*\(.*\)/, ""); (exits[e] ||= []).push(val(t, k)); }
    const exitRows = Object.entries(exits).map(([e, a]) => `${e} ${a.length} (${r3(mean(a))}${u})`).join(", ");
    const costShare = B.mem?.mistakes?.find(m => /cost/.test(m.class))?.n / Math.max(1, losses.length) || 0;
    const findings = [
      { text: `${n} trades, ${Math.round(wins.length / n * 100)}% won, average win ${r3(mean(wins))}${u}, average loss ${r3(mean(losses))}${u}, ${r3(mean(x))}${u} a trade.` },
      { mistake: pRun < 0.05, text: pRun < 0.05 ? `Losses cluster beyond chance: a run of ${longest} losses has a ${(pRun * 100).toFixed(1)}% chance at a ${Math.round(q * 100)}% loss rate. A recurring weakness, not bad luck.`
        : `The longest losing run (${longest}) is within chance (${Math.round(pRun * 100)}% at a ${Math.round(q * 100)}% loss rate): normal variance, no reason to change the rules.`, significant: pRun < 0.05 },
      { text: `Exits: ${exitRows}.` }];
    if (decay) findings.push({ mistake: decay.t <= -2, text: decay.t <= -2 ? `Deteriorating: the last ${third} trades average ${decay.diff}${u} worse than before (t ${decay.t}).` : `No decay beyond chance between the last ${third} trades and the earlier ones (t ${decay.t}).`, significant: decay.t <= -2 });
    if (costShare >= 0.3) findings.push({ mistake: true, text: `${Math.round(costShare * 100)}% of the losses are about the size of the costs: cost drag.`, significant: true });
    const followUps = [];
    if (n >= 40) followUps.push({ key: `regime.split:${bot.id}:${Math.floor(n / 25)}`, kind: "regime.split", owner: "Market Regime", priority: 55, title: `When does ${bot.name} win and lose?`, why: "Coach review asked for the conditions behind the result.", data: { bot: bot.id } });
    if (costShare >= 0.3) followUps.push({ key: `research.cause:costs:${bot.id}`, kind: "research.cause", owner: "Researcher", priority: 35, title: `What the desk knows about cost drag (${bot.name})`, why: "Coach found cost-sized losses.", data: { topic: "spread cost costs fees scalping fast intraday", bot: bot.id } });
    if (ctx.llm?.on) followUps.push({ key: `llm.coach:${bot.id}:${Math.floor(n / 25)}`, kind: "llm.coach", owner: "Coach", priority: 48, title: `Second opinion on ${bot.name}`, why: "A model reads the same record after the rule-based review.", data: { bot: bot.id, summary: findings[1].text, findings: findings.map(f => f.text) } });
    if (decay?.t <= -2) followUps.push({ key: `head.judge:decay:${bot.id}:${Math.floor(n / 25)}`, kind: "head.judge", owner: "Head Trader", priority: 60, title: `${bot.name} is deteriorating: what follows?`, why: findings.at(-1).text, data: { bot: bot.id, claim: "decay" } });
    return { summary: findings[1].text, findings, followUps };
  },

  // Market Regime: conditions (market, side, session, weekday, holding time) that differ from the rest beyond
  // chance, with Holm's adjustment for trying many at once. A significant one goes to a second agent to re-check.
  "regime.split"(task, ctx) {
    const B = botCtx(ctx, task.data.bot); if (!B) return { summary: "Bot no longer listed." };
    const { bot, trades, k } = B, u = unitOf(k), groups = {};
    trades.forEach((t, i) => { for (const c of conditions(t)) (groups[c] ||= []).push(i); });
    const rows = Object.entries(groups).filter(([, ix]) => ix.length >= 10 && ix.length <= trades.length - 10).map(([c, ix]) => {
      const inSet = new Set(ix), a = ix.map(i => val(trades[i], k)), b = trades.filter((_, i) => !inSet.has(i)).map(t => val(t, k));
      return { c, n: a.length, avg: r3(mean(a)), ...welch(a, b) };
    });
    const adj = holm(rows.map(r => r.p)); rows.forEach((r, i) => (r.adj = r3(adj[i])));
    const sig = rows.filter(r => r.adj < 0.05).sort((a, b) => a.adj - b.adj);
    const findings = sig.length ? sig.slice(0, 4).map(r => ({ mistake: r.diff < 0, text: `${r.c}: ${r.n} trades at ${r.avg}${u}, ${r.diff > 0 ? "better" : "worse"} than the rest by ${Math.abs(r.diff)}${u} (t ${r.t}, Holm p ${r.adj}).`, significant: true }))
      : [{ text: `No condition differs from the rest beyond chance once ${rows.length} conditions are counted (Holm). Where it wins and loses looks like noise.` }];
    return { summary: findings[0].text, findings, followUps: sig.slice(0, 2).map(r => ({ key: `verify.holdout:${bot.id}:${r.c}`, kind: "verify.holdout", owner: "Head Trader", priority: 70,
      title: `Re-check on unseen trades: ${bot.name}, ${r.c}`, why: `Market Regime found it on all trades; does it hold on the newer half alone?`, data: { bot: bot.id, condition: r.c, sign: Math.sign(r.diff) } })), rows };
  },

  // Head Trader checks Market Regime: the effect must point the same way in the older and the newer half,
  // and be at least |t| 1.5 in the newer half alone. Only then is it a validated lesson.
  "verify.holdout"(task, ctx) {
    const B = botCtx(ctx, task.data.bot); if (!B) return { summary: "Bot no longer listed." };
    const { bot, trades, k } = B, u = unitOf(k), half = Math.floor(trades.length / 2), { condition: c, sign } = task.data;
    const part = ts => { const inn = ts.filter(t => conditions(t).includes(c)).map(t => val(t, k)), out = ts.filter(t => !conditions(t).includes(c)).map(t => val(t, k)); return { n: inn.length, ...welch(inn, out) }; };
    const older = part(trades.slice(0, half)), newer = part(trades.slice(half));
    const ok = older.n >= 10 && newer.n >= 10 && Math.sign(older.diff) === sign && Math.sign(newer.diff) === sign && Math.abs(newer.t) >= 1.5;
    const text = `${c}: older half ${older.diff}${u} (t ${older.t}, ${older.n} trades), newer half ${newer.diff}${u} (t ${newer.t}, ${newer.n} trades). ${ok ? "Confirmed on unseen trades: a validated lesson." : "Not confirmed: seen in one half only, so it is not a lesson."}`;
    return { summary: text, findings: [{ text, significant: ok, verdict: ok ? "confirmed" : "refuted" }], validated: ok ? { bot: bot.id, condition: c, sign } : null,
      followUps: ok && sign < 0 ? [{ key: `head.proposal:skip:${bot.id}:${c}`, kind: "head.proposal", owner: "Head Trader", priority: 40, title: `Propose a paper test: ${bot.name} without ${c}`, why: text,
        data: { bot: bot.id, text: `${bot.name} ${c} skip filter variant`, hypothesis: `${bot.name} does better without trades in ${c}.`, rule: `${bot.name}'s own rules, skipping ${c}, as a separate paper book next to the unchanged bot.` } }] : [] };
  },

  // Head Trader: what a deterioration means. Never a rule change: a call on evidence and what to collect next.
  "head.judge"(task, ctx) {
    const B = botCtx(ctx, task.data.bot); if (!B) return { summary: "Bot no longer listed." };
    const s = B.mem?.stats || {}, text = s.n >= 100 ? `${B.bot.name}: ${s.n} trades, ${s.mean} a trade, t ${s.t} (${s.verdict}). The decay is one more reason not to give it risk; its registered rules stay as they are while the test runs.`
      : `${B.bot.name}: only ${s.n} trades, so the decay may still be noise. Keep collecting to 100 before any judgement; no rule change.`;
    return { summary: text, findings: [{ text }] };
  },

  // Head Trader turns a validated finding into a proposal, after asking what the desk already tried.
  "head.proposal"(task, ctx) {
    const p = prior(ctx.idx, task.data.text);
    if (p.verdict === "known failure") return { summary: `Dropped: the desk already knows "${p.finding.title}" (${p.finding.source}).`, findings: [{ text: `Matches a known failure: ${p.finding.id}.` }], avoided: "known failure" };
    const proposal = { id: task.key, bot: task.data.bot, hypothesis: task.data.hypothesis, rule: task.data.rule, prior: p.trials.slice(0, 3), status: "awaiting your yes", why: task.why };
    return { summary: `Proposal written: ${task.data.hypothesis} It runs only as a separate registered paper test after your yes.`, findings: [{ text: task.data.hypothesis }], proposal };
  },

  // Risk Manager keeps a check open while it lasts and closes it when the check clears: a problem is revisited, not reported once and forgotten.
  "risk.watch"(task, ctx) {
    const still = (ctx.risk?.checks || []).find(c => c.id === task.data.id);
    if (still) return { keepOpen: true, summary: `Still there (${still.level}): ${still.text}` };
    return { summary: `Cleared after ${Math.round((Date.now() - task.data.since) / 60000)} min.`, findings: [{ text: `Resolved: ${task.title}` }], resolved: true };
  },

  // Coach: one mistake across several bots. Where it happens, and whether the bots share a market or a session.
  "cross.mistake"(task, ctx) {
    const rows = task.data.bots.map(id => botCtx(ctx, id)).filter(Boolean).map(B => {
      const losing = B.trades.filter(t => val(t, B.k) < 0), sess = {};
      for (const t of losing) { const s = conditions(t)[2]; sess[s] = (sess[s] || 0) + 1; }
      const top = Object.entries(sess).sort((a, b) => b[1] - a[1])[0];
      return { id: B.bot.id, name: B.bot.name, markets: [...new Set(B.trades.map(t => t.sym))], top: top ? `${top[0]} (${top[1]} of ${losing.length} losses)` : "—" };
    });
    const shared = rows.length > 1 ? rows.map(r => r.markets).reduce((a, b) => a.filter(m => b.includes(m))) : [];
    const findings = rows.map(r => ({ text: `${r.name}: most of its losses in the ${r.top}.` }));
    findings.push({ text: shared.length ? `They share ${shared.join(", ")}: a common market cause is possible.` : "They trade different markets: the shared mistake is more likely the shared style (stop size, holding time) than one market." });
    return { summary: findings.at(-1).text, findings, followUps: [{ key: `research.cause:${task.data.mistake}`, kind: "research.cause", owner: "Researcher", priority: 35, title: `What the desk knows about "${task.data.mistake}"`, why: "Shared by several bots.", data: { topic: TOPIC[task.data.mistake] || task.data.mistake } }] };
  },

  // Researcher: what the desk's records and inbox say about a cause. Sources named for every line.
  "research.cause"(task, ctx) {
    const p = prior(ctx.idx, task.data.topic), papers = ctx.idx.search(task.data.topic, { kinds: ["paper"], limit: 3 });
    const findings = [];
    if (p.finding && p.finding.score >= 6 && p.finding.matched >= 2) findings.push({ text: `Standing finding: ${p.finding.title} (${p.finding.source}).` });
    for (const t of p.trials.filter(t => t.score >= 6).slice(0, 3)) findings.push({ text: `Trial ${t.id}: ${t.outcome}.` });
    for (const x of papers) findings.push({ text: `Paper: ${x.title} (${x.source}).` });
    if (!findings.length) findings.push({ text: "Nothing in the desk's records or inbox speaks to it yet." });
    return { summary: findings[0].text, findings };
  },

  // Researcher: has the desk already tested what this paper is about?
  "research.paper"(task, ctx) {
    const P = task.data.paper, p = prior(ctx.idx, `${P.title} ${P.summary}`);
    const text = p.verdict === "known failure" ? `Already tested by the desk: ${p.finding.title} (${p.finding.source}). Not worth a new test as it stands.`
      : p.verdict === "tested before" ? `Close to trials the desk ran: ${p.trials.slice(0, 3).map(t => `${t.id} (${t.outcome})`).join(", ")}. Worth reading for what is different.`
      : `New to the desk. Worth reading in full (${P.link}); published effects shrink by about half after publication, so any test must be registered first.`;
    return { summary: text, findings: [{ text }], avoided: p.verdict === "known failure" ? "known failure" : null,
      followUps: p.verdict !== "known failure" && ctx.llm?.on ? [{ key: `llm.paper:${P.id}`, kind: "llm.paper", owner: "Researcher", priority: 33, title: `Read against the desk: ${P.title.slice(0, 80)}`, why: text, data: { paper: P, trials: p.trials } }] : [] };
  },

  // Market Regime: how much more evidence a failed motion needs before the council can decide.
  "council.evidence"(task) {
    const m = task.data.motion, needs = [];
    for (const v of m.votes || []) if (v.vote === "no") needs.push(`${v.who}: ${v.say}`);
    const t = Number(((m.votes || []).map(v => v.say).join(" ").match(/t of (-?[\d.]+)/) || [])[1]);
    return { summary: needs.length ? `The council needs: ${needs.join(" ")}` : "No agent said no; it lacked yes votes.", findings: needs.map(text => ({ text })).concat(isFinite(t) && t ? [{ text: `At the same average, about ${Math.ceil((2 / Math.abs(t)) ** 2 * 100) - 100}% more trades would reach t 2.` }] : []) };
  },
};

module.exports = { detect, HANDLERS, welch, holm, streakP, conditions };
