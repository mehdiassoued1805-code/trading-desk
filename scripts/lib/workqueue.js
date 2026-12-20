// The agents' work queue: one list of investigations shared by the six desk agents, worked by priority.
// Pure (no files): scripts/desk-work.js loads and saves the state around each cycle.
//   enqueue(S, task)   adds a task unless the same question (its key) is open or was already answered;
//                      a repeat of answered work is counted as avoided instead of done twice
//   cycle(S, ctx, H)   runs ready tasks (dependencies done) by priority, at most `perAgent` per agent so
//                      one agent's backlog never starves the others; a task that throws is retried on the
//                      next cycle and given up after 3 tries; follow-ups an answer raises join the queue
//                      and may run in the same cycle; a task that keeps itself open (a risk check that
//                      has not cleared) is looked at again every cycle until it closes
// The counters measure work that mattered (answers, findings, validated lessons, problems resolved,
// repeats avoided), not messages.
const AGENTS = ["Coach", "Risk Manager", "Head Trader", "Market Regime", "Researcher", "Council"];
const KEEP_DONE = 400, KEEP_CYCLES = 200;

const blank = () => ({ investigations: 0, findings: 0, mistakesFound: 0, lessonsValidated: 0, lessonsRefuted: 0, problemsResolved: 0, researchDone: 0, proposals: 0, knownFailuresAvoided: 0, repeatsAvoided: 0, failed: 0, modelOpinions: 0, modelUsd: 0, unverifiedNumbers: 0 });
function createState() { return { seq: 0, tasks: [], keys: {}, avoided: {}, metrics: blank(), byAgent: Object.fromEntries(AGENTS.map(a => [a, blank()])), cycles: [], proposals: [], validated: [] }; }

function enqueue(S, c, now = Date.now(), parent = null) {
  if (!c?.key || !c.kind) throw new Error("a task needs a key and a kind");
  const seen = S.keys[c.key];
  if (seen) { if (seen !== "open" && !S.avoided[c.key]) { S.avoided[c.key] = now; S.metrics.repeatsAvoided++; } return null; }
  const t = { id: `t${++S.seq}`, key: c.key, kind: c.kind, owner: c.owner || "Coach", priority: c.priority ?? 50, title: c.title || c.key, why: c.why || "", data: c.data || {},
    dependsOn: c.dependsOn || [], status: "open", createdAt: now, parent, attempts: 0, followUps: [] };
  S.tasks.push(t); S.keys[c.key] = "open";
  return t;
}
const byId = (S, id) => S.tasks.find(t => t.id === id);
const ready = (S, t) => t.status === "open" && t.dependsOn.every(id => (byId(S, id)?.status ?? "done") === "done");
const bump = (S, owner, k, n = 1) => { S.metrics[k] += n; (S.byAgent[owner] ||= blank())[k] += n; };

async function cycle(S, ctx, H, { now = Date.now(), budget = 60, perAgent = 15 } = {}) {
  const run = { at: new Date(now).toISOString(), done: 0, added: 0, stillOpen: 0, failed: 0, retried: 0, byAgent: {} }, ran = new Set();
  while (budget > 0) {
    const t = S.tasks.filter(x => ready(S, x) && !ran.has(x.id) && (run.byAgent[x.owner] || 0) < perAgent).sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt)[0];
    if (!t) break;
    budget--; ran.add(t.id); run.byAgent[t.owner] = (run.byAgent[t.owner] || 0) + 1;
    const t0 = Date.now();
    let res;
    try { const h = H[t.kind]; if (!h) throw new Error(`no agent handles ${t.kind}`); res = (await h(t, ctx)) || {}; }
    catch (e) {
      t.attempts++; t.lastError = String(e.message || e).slice(0, 200);
      if (t.attempts >= 3) { t.status = "failed"; t.doneAt = now; S.keys[t.key] = "failed"; bump(S, t.owner, "failed"); run.failed++; } else run.retried++;
      continue;
    }
    t.lastRun = now; t.result = { summary: res.summary || "", findings: res.findings || [], ms: Date.now() - t0 };
    if (res.keepOpen) { run.stillOpen++; continue; }
    if (res.model) { const o = (S.metrics.modelOpinions || 0); S.metrics.modelOpinions = o + 1; S.metrics.modelUsd = +((S.metrics.modelUsd || 0) + res.model.usd).toFixed(5); S.metrics.unverifiedNumbers = (S.metrics.unverifiedNumbers || 0) + (res.model.unverified?.length || 0); t.result.model = res.model.model; }
    t.status = "done"; t.doneAt = now; run.done++;
    if (res.resolved) { delete S.keys[t.key]; bump(S, t.owner, "problemsResolved"); } else S.keys[t.key] = "done"; // a risk problem may come back: then it is a new task
    bump(S, t.owner, "investigations"); bump(S, t.owner, "findings", t.result.findings.length);
    const sig = t.result.findings.filter(f => f.mistake).length;
    if (sig) bump(S, t.owner, "mistakesFound", sig);
    for (const f of t.result.findings) if (f.verdict === "confirmed") bump(S, t.owner, "lessonsValidated"); else if (f.verdict === "refuted") bump(S, t.owner, "lessonsRefuted");
    if (/^research\./.test(t.kind)) bump(S, t.owner, "researchDone");
    if (res.avoided) bump(S, t.owner, "knownFailuresAvoided");
    if (res.validated) S.validated = [...S.validated.filter(v => !(v.bot === res.validated.bot && v.condition === res.validated.condition)), { ...res.validated, at: run.at, task: t.id }];
    if (res.proposal) { bump(S, t.owner, "proposals"); S.proposals = [...S.proposals.filter(p => p.id !== res.proposal.id), { ...res.proposal, at: run.at }]; }
    for (const f of res.followUps || []) { const n = enqueue(S, f, now, t.id); if (n) { t.followUps.push(n.id); run.added++; } }
  }
  run.open = S.tasks.filter(t => t.status === "open").length;
  // Keep the open tasks and the latest answers; every key stays, so an answered question is never redone.
  const done = S.tasks.filter(t => t.status !== "open").sort((a, b) => b.doneAt - a.doneAt).slice(0, KEEP_DONE), keep = new Set(done.map(t => t.id));
  S.tasks = S.tasks.filter(t => t.status === "open" || keep.has(t.id));
  S.cycles = [...S.cycles, run].slice(-KEEP_CYCLES);
  return run;
}

module.exports = { AGENTS, createState, enqueue, cycle, ready };
