// The AIs work on Gold Buttons' losing exits. Every AI key (scripts/lib/llm.js pool) proposes exit settings on
// its own; fixed code replays each one on every real round (scripts/lib/exitlab.js) against today's settings;
// then each AI sees everyone's results and refines. Every variant is registered before it runs (family
// ai-exit). Better means: more $ a round than today's settings on the same rounds, in both halves of the week,
// Holm-adjusted p < 0.05 over every variant tried, days as the unit. A better one is a proposal: you change the
// robot's inputs yourself (F7 on its chart). Nothing here touches the robot or the account.
//   py -3 scripts/gold_ticks.py 8 XAUUSD.ecn   (the prices, first)
//   node scripts/exit-lab.js [--rounds 2]
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const X = require("./lib/exitlab");
const B = require("./lib/bots");
const LLM = require("./lib/llm");
const registry = require("./registry");
const { holm } = require("./lib/analysts");

const ROOT = path.join(__dirname, ".."), TICKS = path.join(ROOT, "data", "futures", "XAUUSD.ecn_1s.bin");
const OUT = path.join(ROOT, "data", "shadow", "exit-lab.json"), NOTE = path.join(ROOT, "vault", "Trading Desk", "Gold Buttons exits.md");
const WORK = path.join(ROOT, "data", "memory", "work.json");
const q = (v, p) => v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : null;

// How far each round went for and against it in its first 5 minutes: what any exit can work with.
function excursions(T, R) {
  const fav = [], adv = [], at5 = [];
  for (const r of R) {
    const g = X.path(T, r, 300); if (!g.length) continue;
    fav.push(Math.max(...g)); adv.push(Math.min(...g)); at5.push({ best: Math.max(...g), end: g.at(-1) });
  }
  const s = v => { v = [...v].sort((a, b) => a - b); return { p25: +q(v, 0.25).toFixed(2), median: +q(v, 0.5).toFixed(2), p75: +q(v, 0.75).toFixed(2) }; };
  return { best_move_in_5min: s(fav), worst_move_in_5min: s(adv), rounds_ahead_30c_then_below_entry_at_5min: at5.filter(x => x.best >= 0.3 && x.end < 0).length };
}

async function main() {
  const rounds = +(process.argv[process.argv.indexOf("--rounds") + 1] || 2) || 2;
  const L = { main: await B.ledger("main", true), gold: await B.ledger("gold", true) };
  if (!L.gold.ok) throw new Error(`gold demo not read: ${L.gold.reason}`);
  const T = X.ticks(TICKS, L.gold.offset || 0), all = X.rounds(B.tradesOf(B.BOTS.find(b => b.id === "goldbuttons"), L));
  const base = new Map(), R = [];
  for (const r of all) { const v = X.replay(T, r, X.CURRENT), a = X.actual(T, r); if (v && a) { base.set(r, v); R.push(r); } }
  const actual = X.summary(R.map(r => ({ ...X.actual(T, r), why: "real close" }))), current = X.summary(R.map(r => base.get(r)));
  console.log(`${R.length} of ${all.length} rounds have prices. Real: ${actual.mean} $/oz a round. Today's settings replayed: ${current.mean}.`);
  const facts = { rounds: R.length, from: new Date(R[0].t * 1000).toISOString(), to: new Date(R.at(-1).t * 1000).toISOString(), spread_typical: 0.1, real_result: actual, todays_settings: { exits: X.CURRENT, ...current }, ...excursions(T, R),
    note: "Gains are $ of gold per ounce a round, bid/ask included. Entries stay as they were; only the exits change. A setting that only wins by luck on 6 days will be rejected." };

  const llm = LLM.create({ root: ROOT }), pool = (llm.pool || [llm]).filter(x => x.on);
  if (!pool.length) throw new Error(`no AI key: ${llm.why}`);
  const tried = new Map(), results = [];
  const test = (x, who, why) => {
    const k = X.key(x); if (tried.has(k)) return tried.get(k);
    const id = `ai-exit|goldbuttons|${crypto.createHash("sha1").update(k).digest("hex").slice(0, 10)}`;
    registry.register({ id, family: "ai-exit", hypothesis: `Gold Buttons loses less with these exits: ${k} (${who}: ${why})`, rule: `Replay of every Gold Buttons round on XAUUSD.ecn 1-second bid/ask with GoldButtons.mq5 ExitWhy; ${k}; entries unchanged.`,
      metric: "Mean $ of gold a round minus today's settings on the same rounds; days as the unit.", threshold: "Both halves better, Holm-adjusted p < 0.05 over every exit variant of the run." });
    const c = { id, who, why, ...X.compare(T, R, x, base) }; registry.record(id, c); tried.set(k, c); results.push(c);
    console.log(`${who.padEnd(11)} ${k}: ${c.mean} $/oz (${c.better >= 0 ? "+" : ""}${c.better} vs today, t ${c.t}, older ${c.olderBetter}, newer ${c.newerBetter})`);
    return c;
  };
  for (let round = 1; round <= rounds; round++) {
    for (const ai of pool) {
      const packet = round === 1 ? facts : { ...facts, everyones_results_so_far: results.map(r => ({ by: r.who, exits: r.exits, mean: r.mean, vs_today: r.better, t: r.t, older_half: r.olderBetter, newer_half: r.newerBetter, by_exit: r.byExit })) };
      const task = round === 1
        ? "Gold Buttons loses on its exits. Propose up to 3 different exit settings (give_back, stall_sec, stop_move, cap_move in $ of gold; minutes) that you expect to lose less, each with why. They will be replayed on every real round."
        : "Here are every AI's exit settings and their replayed results. Propose up to 3 new settings that improve on the best so far without repeating any, each with why. Prefer settings that hold up in both halves.";
      const r = await ai.ask({ route: "analysis", agent: "Coach", task, packet, schema: X.SCHEMA });
      if (!r.ok) { console.log(`${ai.provider}: no answer (${r.reason.slice(0, 120)})`); continue; }
      for (const v of r.data.variants || []) { const c = X.check(v); if (!c.ok) { console.log(`${ai.provider}: refused (${c.why})`); continue; } test(c.exits, ai.provider, String(v.why || "").slice(0, 200)); }
    }
  }
  const adj = holm(results.map(r => r.p ?? 1));
  results.forEach((r, i) => { r.holmP = +adj[i].toFixed(3); r.passed = r.better > 0 && r.olderBetter > 0 && r.newerBetter > 0 && r.holmP < 0.05 && r.days >= 4; });
  results.sort((a, b) => b.better - a.better);
  const out = { ran: new Date().toISOString(), facts, keys: pool.map(p => p.provider), results };
  fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  const passed = results.filter(r => r.passed);
  if (passed.length) { // a proposal waits for the user's yes, like every other
    const S = JSON.parse(fs.readFileSync(WORK, "utf8")), p = passed[0];
    S.proposals = (S.proposals || []).filter(x => !String(x.id).startsWith("exit-lab:goldbuttons"));
    S.proposals.push({ id: `exit-lab:goldbuttons:${p.id}`, bot: "goldbuttons", hypothesis: `Gold Buttons with exits ${X.key(p.exits)} loses ${p.better} $/oz a round less than today (both halves, Holm p ${p.holmP}).`, rule: `Change the robot's inputs yourself (F7): AutoGiveBack ${p.exits.give_back}, AutoStall ${p.exits.stall_sec}, AutoStopMove ${p.exits.stop_move}, AutoCapMove ${p.exits.cap_move}, AutoMinutes ${p.exits.minutes}.`, status: "awaiting your yes", why: p.why });
    fs.writeFileSync(WORK, JSON.stringify(S));
  }
  fs.mkdirSync(path.dirname(NOTE), { recursive: true });
  fs.writeFileSync(NOTE, `---\ntags: [trading-desk, gold-buttons, ai]\nupdated: ${out.ran}\n---\n# Gold Buttons exits\n\nThe AIs (${out.keys.join(", ")}) proposed exit settings; fixed code replayed each on ${R.length} real rounds (${facts.from.slice(0, 10)} to ${facts.to.slice(0, 10)}), $ of gold per ounce a round, spread included. Entries unchanged. See [[Work Queue]].\n\n- Real result: ${actual.mean} $/oz a round, ${actual.win}% won.\n- Today's settings replayed: ${current.mean} $/oz (${X.key(X.CURRENT)}).\n- Best move in the first 5 minutes, median: ${facts.best_move_in_5min.median} $; worst: ${facts.worst_move_in_5min.median} $.\n\n| By | Exits | $/oz a round | vs today | Older half | Newer half | Holm p | Passed |\n|---|---|---|---|---|---|---|---|\n${results.map(r => `| ${r.who} | ${X.key(r.exits)} | ${r.mean} | ${r.better} | ${r.olderBetter} | ${r.newerBetter} | ${r.holmP} | ${r.passed ? "yes" : "no"} |`).join("\n")}\n\n${passed.length ? `**A proposal waits for your yes:** ${X.key(passed[0].exits)}. You change the robot's inputs yourself.` : "No setting passed: none beat today's exits clearly enough in both halves."}\n`);
  console.log(`\n${results.length} settings tried by ${out.keys.join(", ")}; ${passed.length} passed.`);
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { excursions };
