// The agents' model-backed work (scripts/lib/llm.js), run through the same work queue as their fixed rules.
// Each one is a second opinion next to a rule, never instead of it:
//   llm.coach      Coach      reads a bot's record after the rule-based review: normal variance or a weakness?
//   llm.paper      Researcher reads a new paper against the desk's standing findings and trials
//   llm.council    Council    an independent vote and the strongest objection on each motion
//   llm.synthesis  Head Trader once a day: what matters most, what to stop, which questions to research
//   llm.idea       Researcher once a day: one new rule in a fixed form, backtested and registered by fixed code
// A disagreement with a rule is recorded and shown, not acted on. An answer that cites a number missing from
// its evidence, or a finding id the desk does not have, is marked as unverified.
const { FINDINGS, prior } = require("./recall");

const str = { type: "string" }, strs = (max = 4) => ({ type: "array", items: str, maxItems: max });
const obj = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const SCHEMA = {
  coach: obj({ verdict: { type: "string", enum: ["normal variance", "recurring weakness", "too few trades"] }, reasons: strs(4), missing_evidence: strs(3), next_question: str }),
  paper: obj({ claim: str, testable_hypothesis: str, data_needed: str, related_findings: strs(4), differs_from_desk: str, worth_testing: { type: "boolean" }, reason: str }),
  council: obj({ vote: { type: "string", enum: ["yes", "no", "abstain"] }, strongest_objection: str, missing_evidence: strs(3), reason: str }),
  synthesis: obj({ priorities: { type: "array", maxItems: 3, items: obj({ title: str, why: str }) }, stop_doing: strs(3), research_questions: strs(3) }),
};
const FINDING_IDS = FINDINGS.map(f => f.id);
const standing = () => FINDINGS.map(f => ({ id: f.id, verdict: f.verdict, text: f.text }));
const flag = r => (r.unverified?.length ? ` (unverified numbers: ${r.unverified.join(", ")})` : "");
// A model that could not answer today keeps the task open: the budget or the API may be back next hour.
const wait = r => ({ keepOpen: true, summary: `Waiting: ${r.reason}` });
const take = ctx => { if (ctx.llmLeft != null) { if (ctx.llmLeft <= 0) return false; ctx.llmLeft--; } return true; };
// Every study the desk ran and every bot's past trades, in short (lib/digest.js); built once a cycle.
const history = ctx => (ctx.history ||= require("./digest").build({ rows: [...(ctx.registry || require("../registry")).read().values()], bots: ctx.bots }));

// Event triggers for the model work that does not follow another task.
function detect(ctx) {
  if (!ctx.llm?.on) return [];
  const out = [];
  for (const m of ctx.council?.motions || []) out.push({ key: `llm.council:${ctx.council.date}:${m.text}`, kind: "llm.council", owner: "Council", priority: 42, title: `Independent view: ${m.text}`, why: "Every motion gets a vote from a model that did not write the rule.", data: { motion: m } });
  out.push({ key: `llm.synthesis:${ctx.today}`, kind: "llm.synthesis", owner: "Head Trader", priority: 38, title: `What matters most today (${ctx.today})`, why: "Once a day the Head Trader reads the whole desk.", data: {} });
  out.push({ key: `llm.idea:${ctx.today}`, kind: "llm.idea", owner: "Researcher", priority: 34, title: `A new rule idea, backtested (${ctx.today})`, why: "Once a day the model proposes one rule in the fixed rule form; fixed code tests it.", data: {} });
  return out;
}

const HANDLERS = {
  async "llm.coach"(task, ctx) {
    const B = ctx.bots.find(b => b.bot.id === task.data.bot); if (!B) return { summary: "Bot no longer listed." };
    if (!take(ctx)) return { keepOpen: true, summary: "Waiting: this cycle's model calls are used." };
    const m = B.mem || {}, packet = { bot: B.bot.name, about: B.bot.about, unit: B.k === "r" ? "R" : "%", stats: m.stats, mistakes: m.mistakes, regime: m.regime, lessons: m.lessons, walk_forward: m.walk, longest_losing_run: m.streak, all_trades_by_group: require("./digest").trades(B),
      rule_review: task.data.findings, last_trades: B.trades.slice(-30).map(t => ({ closed: new Date(t.out * 1000).toISOString().slice(0, 16), sym: t.sym, side: t.side, result: +(t[B.k] ?? 0).toFixed(4), exit: t.exit })) };
    const r = await ctx.llm.ask({ route: "analysis", agent: "Coach", task: "Is this bot's losing normal variance for its rules, or a recurring weakness? Judge only from the evidence. Name what evidence is missing and the one question worth investigating next.", packet, schema: SCHEMA.coach });
    if (!r.ok) return r.budget || r.later ? wait(r) : { summary: `No model opinion: ${r.reason}` };
    const rule = /beyond chance/.test(task.data.summary || "") ? "recurring weakness" : B.trades.length < 100 ? "too few trades" : "normal variance", agree = r.data.verdict === rule || (rule === "too few trades" && r.data.verdict === "normal variance");
    return { summary: `${r.data.verdict}${agree ? "" : ` (the rule says ${rule})`}: ${r.data.reasons[0] || ""}${flag(r)}`, model: r,
      findings: [...r.data.reasons.map(text => ({ text })), ...r.data.missing_evidence.map(x => ({ text: `Missing: ${x}` })), { text: `Next question: ${r.data.next_question}` }, ...(agree ? [] : [{ text: `Disagrees with the fixed rule (${rule}); the rule stands.`, significant: true }])] };
  },

  async "llm.paper"(task, ctx) {
    const P = task.data.paper;
    if (!take(ctx)) return { keepOpen: true, summary: "Waiting: this cycle's model calls are used." };
    const packet = { standing_findings: standing(), close_trials: task.data.trials || [], desk_bots: ctx.bots.map(b => ({ id: b.bot.id, name: b.bot.name, about: b.bot.about })) };
    const r = await ctx.llm.ask({ route: "research", agent: "Researcher", task: "Read the paper abstract. State its claim, a hypothesis this desk could test on its own data, the data it needs, which standing findings it relates to (by id only), and how it differs from what the desk already tested. worth_testing is true only if it is genuinely different from every failed finding and could survive spreads and costs.", packet, schema: SCHEMA.paper, untrusted: `${P.title}\n\n${P.summary}\n${P.link}` });
    if (!r.ok) return r.budget || r.later ? wait(r) : { summary: `No model reading: ${r.reason}` };
    const unknown = r.data.related_findings.filter(id => !FINDING_IDS.includes(id)), d = r.data;
    const findings = [{ text: `Claim: ${d.claim}` }, { text: `Testable here: ${d.testable_hypothesis} (needs ${d.data_needed})` }, { text: `Differs from the desk's tests: ${d.differs_from_desk}` }, { text: `${d.worth_testing ? "Worth a registered test" : "Not worth a test now"}: ${d.reason}`, significant: d.worth_testing }];
    if (unknown.length) findings.push({ text: `Cited finding ids the desk does not have: ${unknown.join(", ")} (ignored).` });
    return { summary: `${d.worth_testing ? "Worth testing" : "Not worth testing"}: ${d.testable_hypothesis}${flag(r)}`, findings, model: r,
      followUps: d.worth_testing && !unknown.length ? [{ key: `head.proposal:paper:${P.id}`, kind: "head.proposal", owner: "Head Trader", priority: 40, title: `Propose a paper test from: ${P.title.slice(0, 80)}`, why: d.reason,
        data: { text: `${d.testable_hypothesis} ${d.claim}`, hypothesis: d.testable_hypothesis, rule: `Registered paper test before any run; data: ${d.data_needed}. Source: ${P.link}` } }] : [] };
  },

  async "llm.council"(task, ctx) {
    const m = task.data.motion;
    if (!take(ctx)) return { keepOpen: true, summary: "Waiting: this cycle's model calls are used." };
    const packet = { motion: m.text, why: m.why, votes: m.votes, passed: m.passed, challenge_round: m.review, standing_findings: standing() };
    const r = await ctx.llm.ask({ route: "council", agent: "Council member", task: "Vote on this motion independently of the other votes. Give the strongest objection to it even if you vote yes, and the evidence that would change your vote.", packet, schema: SCHEMA.council });
    if (!r.ok) return r.budget || r.later ? wait(r) : { summary: `No independent vote: ${r.reason}` };
    const majority = m.passed ? "yes" : "no", differs = r.data.vote !== "abstain" && r.data.vote !== majority;
    return { summary: `Votes ${r.data.vote}${differs ? ` against the council's ${majority}` : ""}: ${r.data.reason}${flag(r)}`, model: r,
      findings: [{ text: `Strongest objection: ${r.data.strongest_objection}` }, ...r.data.missing_evidence.map(x => ({ text: `Would change the vote: ${x}` })), ...(differs ? [{ text: "Dissent recorded; the council's fixed votes decide.", significant: true }] : [])] };
  },

  async "llm.synthesis"(task, ctx) {
    if (!take(ctx)) return { keepOpen: true, summary: "Waiting: this cycle's model calls are used." };
    const packet = { bots: ctx.bots.map(b => ({ name: b.bot.name, trades: b.trades.length, verdict: b.mem?.verdict, mean: b.mem?.stats?.mean, t: b.mem?.stats?.t, top_mistake: b.mem?.top, lessons: b.mem?.lessons?.length || 0 })),
      risk: (ctx.risk?.checks || []).map(c => ({ level: c.level, text: c.text })), validated_lessons: ctx.work?.validated || [], proposals: (ctx.work?.proposals || []).map(p => p.hypothesis), standing_findings: standing(), ...history(ctx) };
    const r = await ctx.llm.ask({ route: "research", agent: "Head Trader", task: "Read the whole desk, including all_tests (every study the desk ran) and all_past_trades. Name at most three priorities for the agents today with why, what the desk should stop doing, and at most three research questions that are genuinely new (not a standing failed finding).", packet, schema: SCHEMA.synthesis });
    if (!r.ok) return r.budget || r.later ? wait(r) : { summary: `No synthesis today: ${r.reason}` };
    const d = r.data;
    return { summary: `${d.priorities[0]?.title || "No priority named"}${flag(r)}`, model: r,
      findings: [...d.priorities.map(p => ({ text: `Priority: ${p.title}. ${p.why}`, significant: true })), ...d.stop_doing.map(x => ({ text: `Stop: ${x}` }))],
      // The agents set their own next work: each question becomes a Researcher task over the desk's records.
      followUps: d.research_questions.slice(0, 3).map((q, i) => ({ key: `research.cause:synthesis:${ctx.today}:${i}`, kind: "research.cause", owner: "Researcher", priority: 36, title: `Question from the Head Trader: ${q.slice(0, 100)}`, why: "Raised by the daily synthesis.", data: { topic: q } })) };
  },

  // The model writes one rule in the fixed form (lib/ideabook.js); the desk registers it, backtests it on the demo's
  // own bars and spreads, and records the result either way. Only a promising rule becomes a proposal, which
  // waits for the user's yes like every other. The model never writes code and never changes a bot.
  async "llm.idea"(task, ctx) {
    const IB = require("./ideabook"), reg = ctx.registry || require("../registry"), getBars = ctx.getBars || require("../experiment-tjr").bars;
    let spec = task.data.spec, model;
    if (!spec) {
      if (!take(ctx)) return { keepOpen: true, summary: "Waiting: this cycle's model calls are used." };
      const tried = [...reg.read().values()].filter(t => t.family === "ai-idea").slice(-8).map(t => ({ rule: t.rule, result: t.result ? (t.result.promising ? "promising" : `failed: ${t.result.trades} trades, ${t.result.avgPct}% a trade`) : "not run" }));
      const packet = { rule_form: { conditions: IB.KINDS, markets: IB.MARKETS, timeframes: Object.keys(IB.TIMEFRAMES), stop_and_target: "multiples of ATR(14); target 0 means none", max_bars: "time limit in bars" },
        standing_findings: standing(), already_tried_by_you: tried, validated_lessons: (ctx.work?.validated || []).slice(-5), ...history(ctx) };
      const r = await ctx.llm.ask({ route: "research", agent: "Researcher", task: "Propose ONE new trading rule in the rule form only, to be backtested on this broker's own prices and spreads. It must differ from every standing failed finding and from what you already tried, and have a reason to survive costs. Pool 2-4 markets that behave alike so it can reach 200 trades. Use all_tests (every study the desk ran) and all_past_trades (where the bots made and lost money, by market, side, session, weekday and holding time): build on what came closest to passing and avoid what failed.", packet, schema: IB.SCHEMA });
      if (!r.ok) return r.budget || r.later ? wait(r) : { summary: `No idea today: ${r.reason}` };
      spec = task.data.spec = r.data; model = r; // kept on the task: a retry for missing bars does not ask the model again
    }
    const c = IB.check(spec);
    if (!c.ok) return { summary: `Refused: the idea is outside the rule form (${c.why}).`, findings: [{ text: `Refused idea: ${spec.hypothesis || "?"} (${c.why})` }] };
    const p = prior(ctx.idx, spec.hypothesis || "");
    if (p.verdict === "known failure") return { summary: `Dropped: the desk already knows "${p.finding.title}".`, findings: [{ text: `Matches a known failure: ${p.finding.id}.` }], avoided: "known failure" };
    const id = IB.idOf(c.rule), text = IB.describe(c.rule), old = reg.read().get(id);
    if (old?.result) return { summary: `Already tested: ${text} (${old.result.promising ? "promising" : "failed"}).`, findings: [{ text: `Repeat of trial ${id}.` }] };
    // Registered before it runs, like every trial: a failed idea still counts against the next one's luck.
    reg.register({ id, family: "ai-idea", hypothesis: spec.hypothesis, rule: text, metric: "Mean return a trade in % of price after the spread, pooled, older and newer half by entry time, with t.",
      threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more; promising earns a proposal for a forward demo test, after the user's yes." });
    let T; try { T = IB.test(c.rule, getBars); } catch (e) { return { keepOpen: true, summary: `Waiting for bars: ${e.message}` }; }
    const v = T.verdict;
    reg.record(id, { trades: v.all.n, avgPct: v.all.avgPct, older: v.older, newer: v.newer, promising: v.promising, per: T.per });
    const line = `${v.all.n} trades, ${v.all.avgPct >= 0 ? "+" : ""}${v.all.avgPct}% a trade after spread (older ${v.older.avgPct}%, newer ${v.newer.avgPct}% t ${v.newer.t})`;
    const findings = [{ text: `Idea: ${spec.hypothesis}` }, { text: `Rule: ${text}` }, { text: `Backtest: ${line}. ${v.promising ? "Promising." : "Not promising: recorded as a failed trial."}`, significant: v.promising }];
    return { summary: `${v.promising ? "Promising" : "Failed"}: ${spec.hypothesis} (${line})`, findings, model,
      followUps: v.promising ? [{ key: `head.proposal:ai-idea:${id}`, kind: "head.proposal", owner: "Head Trader", priority: 40, title: `Propose a forward test of the AI's rule ${id}`, why: `${spec.why} Backtest: ${line}.`, data: { text: spec.hypothesis, hypothesis: spec.hypothesis, rule: `${text} Trial ${id}.` } }] : [] };
  },
};

module.exports = { detect, HANDLERS, SCHEMA };
