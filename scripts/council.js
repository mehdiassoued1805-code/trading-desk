// The council: after each daily run the desk's agents put the evidence to a vote and apply
// what passes themselves. Nobody is asked (the user's decision of 2026-11-15). Run by
// scoreboard.daily(); by hand: node scripts/council.js
// What it may decide, in the live practice and Hyperliquid paper books only:
//   suspend      no new entries for a setup in a book whose forward record is a FAIL, or has
//                30+ trades with its whole 95% interval below 0
//   agent off    the learner agent stops sizing a book where it did worse than fixed size beyond
//                chance; back on only when it does better beyond chance
// Every motion lowers risk or returns to plain fixed size. The council cannot raise a limit,
// lift a suspension, touch the four official accounts or change code: a setup that passes
// the gate is written up as a promotion for a person to build. Paper only.
// Each agent votes by its own fixed rule, so the same evidence always gives the same vote.
// A motion passes with more yes than no and at least three yes, and never over the Risk Manager's no
// (its veto on safety). Before the vote each motion gets an independent review: the assumptions it rests
// on, the evidence it lacks, the strongest argument against it, and what the desk's records already say
// (scripts/lib/recall.js). The review never changes a vote: it is written into the minutes, and a motion
// that fails for lack of evidence becomes an investigation in the agents' work queue. Decisions go to
// data/live/council.json, which the live desk reads on every pass: no restart.
const fs = require("node:fs");
const path = require("node:path");
const { TD, ROOT } = require("./lib/deskrun");
const { writeJson } = require("./lib/store");
const recall = require("./lib/recall");
const FILE = path.join(ROOT, "data", "live", "council.json"), VAULT = path.join(ROOT, "vault", "Trading Desk");
const J = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const MIN_EARLY = 30, MIN_DAYS = 5, MIN_RESIZED = 30; // the same early bar as scripts/recommend.js
const ci = c => `${c[0]} to ${c[1]}`;

// A scoreboard row's live book: the practice book of its session, or the Hyperliquid book of its window.
const bookOf = r => { const [kind, , session] = r.key.split("|"); return kind === "practice" ? { region: session, id: `practice-${session}` } : kind === "hl" ? { region: `hl-${session}`, id: `hl-${session}` } : null; };
const vote = (who, yes, say) => ({ who, vote: yes == null ? "abstains" : yes ? "yes" : "no", say });

// The challenge round: what each motion assumes, lacks and could be wrong about, from its own numbers.
function review(m, r, idx) {
  const assumptions = [], missing = [], against = [];
  if (m.kind === "suspend") {
    assumptions.push("The scoreboard's cost model is right for this book.", "The loss belongs to the setup, not to one stretch of market.");
    if (r.days < 10) missing.push(`Only ${r.days} days: one kind of market may explain it.`);
    if (r.n < 100) missing.push(`Only ${r.n} trades, under the 100 the desk uses for a forward verdict.`);
    against.push("A suspended setup stops collecting forward evidence in this book, so the suspension can never be shown wrong.");
  } else {
    assumptions.push("The resized trades are a fair sample of what the agent would do next.");
    if (m.why && /resized/.test(m.why) && Number((m.why.match(/(\d+) trades resized/) || [])[1]) < 60) missing.push("Under 60 resized trades.");
    against.push(m.kind === "agentOff" ? "Fixed size gives up any learning the agent might still show." : "Turning it back on raises risk on evidence that has just turned.");
  }
  const p = idx ? recall.prior(idx, `${m.setup || ""} ${m.text}`) : null;
  const research = p && p.finding && p.finding.matched >= 2 ? `The desk's records: ${p.finding.title} (${p.finding.source}).` : null;
  return { assumptions, missing, against, research };
}

// state: the decisions in force. Returns the motions with every agent's vote.
function motions({ sb, lab, state, applied = TD.PRACTICE.applied, idx = null }) {
  const out = [], books = Object.fromEntries((lab?.books || []).map(b => [b.id, b]));
  for (const r of sb?.rows || []) {
    const b = bookOf(r); if (!b || r.unit !== "R") continue;
    const off = [...(applied.suspended[b.region] || []), ...(state.suspended[b.region] || []).map(s => s.setup)];
    const bad = r.status === "FAIL" ? "a FAIL: 150+ trades and a net mean of 0 or less" : r.n >= MIN_EARLY && r.ci && r.ci[1] < 0 ? "its whole 95% interval is below 0" : null;
    if (!bad || off.includes(r.setup)) continue;
    const seen = (books[b.id]?.agent?.policy || []).filter(p => p.state.startsWith(`method ${r.setup} ·`)), n = seen.reduce((s, p) => s + p.n, 0), q = n ? TD.r2(seen.reduce((s, p) => s + p.q * p.n, 0) / n) : null;
    out.push({ row: r, kind: "suspend", region: b.region, setup: r.setup, text: `Suspend ${r.setup} in ${b.id}`, why: `${r.n} trades on ${r.days} days, ${r.mean}R net a trade, interval ${ci(r.ci)}: ${bad}`, votes: [
      vote("Coach", true, `I move it. ${r.n} trades, ${r.mean}R net a trade, interval ${ci(r.ci)}: ${bad}.`),
      vote("Risk Manager", true, "Yes. It only removes risk, and open positions are still managed."),
      vote("Head Trader", r.t <= -2, r.t <= -2 ? `Yes. A t of ${r.t} with days as clusters is not noise.` : `No. A t of ${r.t} could still be noise.`),
      vote("Market Regime", r.days >= MIN_DAYS, r.days >= MIN_DAYS ? `Yes. ${r.days} days cover more than one kind of market.` : `No. ${r.days} days may be one kind of market.`),
      vote("Learner agent", q == null ? null : q < 0, q == null ? "I have under 8 trades of any kind of it." : `${q < 0 ? "Yes" : "No"}. Over ${n} trades I value it at ${q}R.`)] });
  }
  for (const b of (lab?.books || []).filter(b => b.kind === "live" && b.agent)) {
    const a = b.agent, isOff = !!state.agentOff[b.id], days = Math.max(0, ...b.rows.map(r => r.days));
    const hurts = a.resized >= MIN_RESIZED && a.ci && a.ci[1] < 0, helps = a.resized >= MIN_RESIZED && a.ci && a.ci[0] > 0;
    if (!(isOff ? helps : hurts) || !applied.agent) continue;
    out.push({ kind: isOff ? "agentOn" : "agentOff", book: b.id, text: `${isOff ? "Switch the learner agent back on" : "Switch the learner agent off"} in ${b.id}`, why: `agent ${a.learned}R against ${a.fixed}R at fixed size, difference ${a.gap}R, interval ${ci(a.ci)}, ${a.resized} trades resized`, votes: [
      vote("Coach", true, `I move it. Agent ${a.learned}R against ${a.fixed}R fixed: a difference of ${a.gap}R, interval ${ci(a.ci)}.`),
      vote("Risk Manager", !isOff || a.gap > 0, isOff ? "Yes. It earned its sizes back on the same trades." : "Yes. Fixed size is the smaller risk."),
      vote("Head Trader", Math.abs(a.gap) >= 0.05, Math.abs(a.gap) >= 0.05 ? `Yes. ${a.gap}R a trade matters.` : `No. ${a.gap}R a trade is too small to act on.`),
      vote("Market Regime", days >= MIN_DAYS, days >= MIN_DAYS ? `Yes. ${days} days.` : `No. Only ${days} days.`),
      vote("Learner agent", null, "I do not vote on myself.")] });
  }
  for (const m of out) {
    const yes = m.votes.filter(v => v.vote === "yes").length, no = m.votes.filter(v => v.vote === "no").length, veto = m.votes.some(v => v.who === "Risk Manager" && v.vote === "no");
    Object.assign(m, { yes, no, veto, passed: yes > no && yes >= 3 && !veto, review: review(m, m.row || {}, idx) });
    delete m.row;
  }
  return out;
}

// One meeting: decide, apply, keep the minutes. `date` is the day the decisions are made on.
function meet({ sb, lab, state, date, applied, idx }) {
  const next = { suspended: { ...state.suspended }, agentOff: { ...state.agentOff }, meetings: state.meetings || [] }, ms = motions({ sb, lab, state, applied, idx });
  for (const m of ms.filter(m => m.passed)) {
    if (m.kind === "suspend") next.suspended[m.region] = [...(next.suspended[m.region] || []), { setup: m.setup, since: date, why: m.why }];
    else if (m.kind === "agentOff") next.agentOff[m.book] = { since: date, why: m.why };
    else delete next.agentOff[m.book];
  }
  const promote = [...(sb?.rows || []).filter(r => r.status === "PASS").map(r => `${r.setup}, ${r.market}, ${r.kind}`), ...(lab?.books || []).flatMap(b => b.rows.filter(r => r.status === "PASS").map(r => `${r.setup} (forward lab, ${b.name})`))];
  next.meetings = [...next.meetings.filter(x => x.date !== date), { date, motions: ms, promote }].slice(-30);
  return next;
}

function note(s) {
  const last = s.meetings.at(-1), L = ["---", "type: trading-council", `updated: ${s.updated.slice(0, 10)}`, "tags: [trading-desk]", "---", "",
    "# Council", "", "[[Trading Desk]] · [[Scoreboard]] · [[Forward Lab]] · [[Recommendations]] · after each daily run the desk's agents vote on the evidence and apply what passes themselves. Nobody is asked. Paper books only; the four official accounts are never touched.", "",
    "A motion passes with more yes than no and at least three yes. The council can suspend a setup or switch the learner agent off in a book. It cannot raise a limit, lift a suspension or change code.", "",
    "## In force by council decision", "",
    ...(Object.keys(s.suspended).length || Object.keys(s.agentOff).length ? [
      ...Object.entries(s.suspended).flatMap(([region, l]) => l.map(x => `- ${x.setup} suspended in ${region} since ${x.since}: ${x.why}`)),
      ...Object.entries(s.agentOff).map(([book, x]) => `- Learner agent off in ${book} since ${x.since}: ${x.why}`)] : ["Nothing yet. The decisions you applied yourself are listed in [[Recommendations]]."]), ""];
  for (const m of [...s.meetings].reverse().slice(0, 10)) {
    L.push(`## Meeting of ${m.date}`, "");
    if (!m.motions.length) L.push("Nothing to decide: no row met the bar for a motion.", "");
    for (const x of m.motions) {
      L.push(`**${x.text}.** ${x.passed ? `Passed ${x.yes} to ${x.no}: in force from the next pass of the desk.` : x.veto ? "Not passed: the Risk Manager's veto." : `Not passed (${x.yes} yes, ${x.no} no).`}`, "", ...x.votes.map(v => `- ${v.who} (${v.vote}): ${v.say}`), "");
      const R = x.review;
      if (R) L.push(`> [!question]- Challenge round`, ...R.assumptions.map(a => `> - Assumes: ${a}`), ...R.missing.map(a => `> - Missing: ${a}`), ...R.against.map(a => `> - Against: ${a}`), ...(R.research ? [`> - ${R.research}`] : []), "");
    }
    if (m.promote.length) L.push(`Passed the gate and waiting for a person to build it into a live book: ${m.promote.join("; ")}.`, "");
  }
  if (!last) L.push("No meeting yet.", "");
  return L.join("\n");
}

function run({ file = FILE, vault = VAULT, root = ROOT, date = new Date().toISOString().slice(0, 10), sb = J(path.join(root, "data", "scoreboard.json")), lab = J(path.join(root, "data", "lab", "lab.json")) } = {}) {
  let idx = null; try { idx = recall.index(recall.corpus(root)); } catch { /* the review goes without the records */ }
  const state = J(file) || { suspended: {}, agentOff: {}, meetings: [] }, s = { updated: new Date().toISOString(), ...meet({ sb, lab, state, date, idx }) };
  writeJson(file, s, 1);
  if (fs.existsSync(path.join(root, "dist"))) fs.copyFileSync(file, path.join(root, "dist", "council.json")); // the Home page reads it
  if (fs.existsSync(vault)) fs.writeFileSync(path.join(vault, "Council.md"), note(s));
  return s;
}

module.exports = { run, meet, motions, note, review, FILE };
if (require.main === module) { const m = run().meetings.at(-1); console.log(`council ${m.date}: ${m.motions.length} motions, ${m.motions.filter(x => x.passed).length} passed${m.motions.map(x => `\n  ${x.passed ? "PASSED" : "not passed"} ${x.yes}-${x.no}: ${x.text}`).join("")}`); }
