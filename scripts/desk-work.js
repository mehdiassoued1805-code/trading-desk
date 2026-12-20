// The desk agents' working hour: what changed since the last cycle becomes investigations, the agents
// work them by priority, check each other's results, and keep every answer. Run hourly by live.js after
// the bots' memory; by hand: node scripts/desk-work.js
// Reads: every bot's closed trades (scripts/lib/bots.js, read-only), the agents' bot reviews
// (data/memory/bots.json), the desk-wide risk view (scripts/lib/deskrisk.js), the research inbox and the
// council's last meeting. Writes: data/memory/work.json (the queue), data/memory/work.jsonl (every answer,
// append only), vault note Trading Desk/Work Queue.md, and the AI rule ideas' trials (data/registry, append only).
// Changes no bot, book or rule.
const fs = require("node:fs");
const path = require("node:path");
const B = require("./lib/bots");
const Q = require("./lib/workqueue");
const A = require("./lib/analysts");
const recall = require("./lib/recall");
const deskrisk = require("./lib/deskrisk");
const LLM = require("./lib/llm");
const ADV = require("./lib/advisors");
const HANDLERS = { ...A.HANDLERS, ...ADV.HANDLERS };
const MODEL_CALLS_PER_CYCLE = 8; // spreads the day's model budget over the hours
const ROOT = path.join(__dirname, ".."), DIR = path.join(ROOT, "data", "memory"), FILE = path.join(DIR, "work.json"), LOG = path.join(DIR, "work.jsonl");
const VAULT = path.join(ROOT, "vault"), NOTE = path.join(VAULT, "Trading Desk", "Work Queue.md");
const J = (f, e = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return e; } };
const isoWeek = d => { const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7)); return `${t.getUTCFullYear()}-W${String(Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7)).padStart(2, "0")}`; };

// Everything the agents look at in one cycle.
async function context({ root = ROOT } = {}) {
  const ledgers = { main: await B.ledger("main", true), gold: await B.ledger("gold", true) }, st = await B.status();
  const mem = J(path.join(root, "data", "memory", "bots.json"), { bots: {} }), research = J(path.join(root, "data", "memory", "research.json"), {}), council = J(path.join(root, "data", "live", "council.json"));
  const bots = B.BOTS.filter(b => b.kind !== "analyzer" && b.id !== "desk").map(bot => ({ bot, trades: B.tradesOf(bot, ledgers), k: B.keyOf(bot), mem: mem.bots?.[bot.id] || null }));
  const now = new Date(), llm = LLM.create({ root }); // each extra free key adds its share to the hour's calls
  return { bots, risk: st.risk || deskrisk.assess({ ledgers, bots: st.bots }), papers: research.inbox || [], council: council?.meetings?.at(-1) || null,
    idx: recall.index(recall.corpus(root)), today: now.toISOString().slice(0, 10), week: isoWeek(now), llm, llmLeft: MODEL_CALLS_PER_CYCLE * (llm.slots || 1) };
}

async function run(ctx, { file = FILE, log = LOG, now = Date.now() } = {}) {
  const S = J(file) || Q.createState();
  ctx.work = { validated: S.validated, proposals: S.proposals };
  let added = 0;
  for (const c of [...A.detect(ctx), ...ADV.detect(ctx)]) if (Q.enqueue(S, c, now)) added++;
  const r = await Q.cycle(S, ctx, HANDLERS, { now });
  r.added += added;
  const answers = S.tasks.filter(t => t.doneAt === now).map(t => ({ at: r.at, id: t.id, key: t.key, owner: t.owner, kind: t.kind, title: t.title, status: t.status, summary: t.result?.summary, findings: t.result?.findings, parent: t.parent }));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(S));
  if (answers.length) fs.appendFileSync(log, answers.map(a => JSON.stringify(a)).join("\n") + "\n");
  return { S, run: r, answers };
}

const cell = s => String(s ?? "—").replace(/\|/g, "/").replace(/\n/g, " ");
function note(S, risk, models = null) {
  const m = S.metrics, last = S.cycles.at(-1) || {}, open = S.tasks.filter(t => t.status === "open").sort((a, b) => b.priority - a.priority);
  const done = S.tasks.filter(t => t.status === "done").sort((a, b) => b.doneAt - a.doneAt).slice(0, 40);
  const L = ["---", "type: trading-work-queue", `updated: ${new Date().toISOString().slice(0, 16)}`, `open: ${open.length}`, `investigations: ${m.investigations}`, `lessons_validated: ${m.lessonsValidated}`, "tags: [trading-desk]", "---", "",
    "# Work Queue", "", "[[Trading Desk]] · [[Bots]] · [[Lessons]] · [[Council]] · what the six desk agents are investigating, what they found, and what they checked for each other. Every hour, only what changed becomes work. Nothing here changes a bot: proposals wait for your yes.", "",
    `> [!${risk?.level === "halt" ? "danger" : risk?.level === "alert" ? "warning" : "info"}] Desk risk: **${risk?.level || "unknown"}**${risk?.checks?.length ? ` · ${risk.checks.slice(0, 3).map(c => cell(c.text)).join(" · ")}` : ""}`, "",
    "## What the work has produced", "", "| Measure | Count |", "|---|---|",
    ...[["Investigations completed", m.investigations], ["Findings", m.findings], ["Mistakes found beyond chance", m.mistakesFound], ["Lessons validated on unseen trades", m.lessonsValidated], ["Claims refuted on unseen trades", m.lessonsRefuted],
      ["Risk problems resolved", m.problemsResolved], ["Research answered", m.researchDone], ["Proposals waiting for you", S.proposals.length], ["Known failures not re-tested", m.knownFailuresAvoided], ["Repeat investigations avoided", m.repeatsAvoided], ["Tasks given up after 3 tries", m.failed]].map(([k, v]) => `| ${k} | ${v} |`), "",
    `Last cycle ${last.at?.slice(0, 16).replace("T", " ") || "—"}: ${last.done ?? 0} done, ${last.added ?? 0} new, ${last.stillOpen ?? 0} still open, ${last.retried ?? 0} retried.`, "",
    ...(models ? ["## Models", "", models.on ? `On (${models.provider}). Today ${models.calls} of ${models.capCalls} calls, $${models.spent.toFixed(2)} of the $${models.cap.toFixed(2)} cap. ${m.modelOpinions || 0} model opinions so far ($${(m.modelUsd || 0).toFixed(2)}), ${m.unverifiedNumbers || 0} numbers that were not in their evidence. Routes: ${Object.entries(models.routes).map(([k, r]) => `${k} ${r.model}${r.effort ? ` (${r.effort})` : ""}`).join(", ")}.` : `Off: ${models.why}. The agents work on their fixed rules alone.`, ""] : []),
    "## By agent", "", "| Agent | Investigations | Findings | Validated | Resolved | Research |", "|---|---|---|---|---|---|",
    ...Object.entries(S.byAgent).map(([a, x]) => `| ${a} | ${x.investigations} | ${x.findings} | ${x.lessonsValidated} | ${x.problemsResolved} | ${x.researchDone} |`), "",
    "## Open", "", ...(open.length ? ["| Priority | Agent | Task | Why | Tries |", "|---|---|---|---|---|", ...open.map(t => `| ${t.priority} | ${t.owner} | ${cell(t.title)} | ${cell(t.result?.summary || t.why)} | ${t.attempts} |`)] : ["Nothing open."]), "",
    "## Proposals waiting for your yes", "", ...(S.proposals.length ? S.proposals.map(p => `- **${cell(p.hypothesis)}** ${cell(p.rule)} Prior trials: ${p.prior?.map(x => `${x.id} (${x.outcome})`).join(", ") || "none close"}.`) : ["None."]), "",
    "## Validated lessons", "", ...(S.validated.length ? S.validated.map(v => `- ${v.bot}: ${v.condition} (${v.sign < 0 ? "worse" : "better"} than the rest, confirmed on the newer half, ${v.at.slice(0, 10)})`) : ["None yet: a lesson counts only after a second agent confirms it on trades it was not found on."]), "",
    "## Latest answers", ""];
  for (const t of done) L.push(`### ${cell(t.title)}`, `${t.owner} · ${new Date(t.doneAt).toISOString().slice(0, 16).replace("T", " ")}${t.parent ? ` · follow-up` : ""}`, "", ...(t.result?.findings || []).map(f => `- ${f.significant ? "**" : ""}${cell(f.text)}${f.significant ? "**" : ""}`), "");
  return L.join("\n");
}

async function main() {
  const ctx = await context(), { S, run: r } = await run(ctx);
  if (fs.existsSync(path.join(VAULT, ".obsidian"))) fs.writeFileSync(NOTE, note(S, ctx.risk, ctx.llm.stats()));
  console.log(`desk work ${r.at}: ${r.done} done, ${r.added} new, ${r.stillOpen} still open, ${r.open} open in all · ${S.metrics.investigations} investigations, ${S.metrics.lessonsValidated} validated, ${S.proposals.length} proposals · models ${ctx.llm.on ? `on (${ctx.llm.provider}), $${ctx.llm.spentToday().toFixed(3)} today` : `off (${ctx.llm.why})`}`);
}

module.exports = { run, context, note, FILE };
if (require.main === module) main().catch(e => { console.log(`desk work failed: ${e.stack || e.message}`); process.exitCode = 1; });
