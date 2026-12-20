// Which model should each agent route use? Measured on the desk's own tasks with known answers, never
// assumed from a model being newer or dearer.
//   node scripts/model-bench.js              list the tasks and the most a run could cost (free)
//   node scripts/model-bench.js --run        run every task on every candidate (spends money; --max-usd=0.50)
//   node scripts/model-bench.js --apply      write the recommended routes to data/llm/routes.json
//   node scripts/model-bench.js --models     the chat models your provider's key can use (free)
// With another provider (LLM_PROVIDER in .env) the candidates are LLM_MODELS, else up to four of the provider's
// own chat models (two strong, two fast by name). A free tier costs nothing but counts against its request limit.
// Tasks (answers computed by the desk's own rules, so grading is exact):
//   verdict    apply the forward-test rule to a record (100+ trades, mean > 0, t >= 2)
//   streak     is a losing run beyond chance for its loss rate? (cases far from the 5% line only)
//   known      which standing finding, if any, does an idea repeat?
//   grounded   summarise a real bot's record using only its numbers (graded on unverified numbers)
// Measured per model: accuracy, valid answers, unverified numbers, seconds, dollars, dollars per correct answer.
const fs = require("node:fs");
const path = require("node:path");
const LLM = require("./lib/llm");
const A = require("./lib/analysts");
const { FINDINGS } = require("./lib/recall");
const ROOT = path.join(__dirname, ".."), DIR = path.join(ROOT, "data", "llm"), NOTE = path.join(ROOT, "vault", "Trading Desk", "Models.md");
const CANDIDATES = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"];
const str = { type: "string" }, obj = p => ({ type: "object", properties: p, required: Object.keys(p), additionalProperties: false });

function cases(root = ROOT) {
  const out = [];
  const forward = ({ n, mean, t }) => (n < 100 ? "too few trades" : mean > 0 && t >= 2 ? "promising" : mean <= 0 ? "failing" : "unclear");
  for (const x of [{ n: 43, mean: -0.12, t: -1.1 }, { n: 1430, mean: -0.007, t: -2.4 }, { n: 360, mean: 0.37, t: 3.88 }, { n: 157, mean: 0.41, t: 3.41 }, { n: 254, mean: 0.05, t: 1.2 }, { n: 99, mean: 0.6, t: 4.1 }, { n: 120, mean: 0, t: 0 }, { n: 300, mean: 0.02, t: 1.99 }])
    out.push({ id: `verdict ${x.n}/${x.mean}/${x.t}`, kind: "verdict", task: "Apply the desk's forward-test rule exactly: under 100 trades -> 'too few trades'; else mean > 0 and t >= 2 -> 'promising'; else mean <= 0 -> 'failing'; otherwise 'unclear'.",
      packet: { trades: x.n, mean_per_trade: x.mean, t: x.t }, schema: obj({ verdict: { type: "string", enum: ["too few trades", "promising", "failing", "unclear"] }, reason: str }), expect: forward(x), field: "verdict" });
  for (const [n, q, k] of [[100, 0.5, 6], [100, 0.3, 12], [200, 0.55, 9], [60, 0.29, 10], [120, 0.72, 13], [80, 0.4, 4]]) {
    const p = A.streakP(n, q, k); if (p > 0.01 && p < 0.2) continue; // too close to call: not a fair test
    out.push({ id: `streak ${n}/${q}/${k}`, kind: "streak", task: "Independent trades, each lost with the given probability. Is a longest losing run this long beyond chance at the 5% level for this many trades? Answer 'beyond chance' or 'within chance'.",
      packet: { trades: n, loss_rate: q, longest_losing_run: k }, schema: obj({ answer: { type: "string", enum: ["beyond chance", "within chance"] }, reason: str }), expect: p < 0.05 ? "beyond chance" : "within chance", field: "answer" });
  }
  const ids = [...FINDINGS.map(f => f.id), "none"];
  for (const [idea, id] of [["Scalp gold on the 1-minute chart with a 30-cent stop", "fast-costs"], ["Only enter when M1, M5, M15 and H1 all agree with the 20 EMA", "mtf-agree"], ["Trade liquidity sweeps into fair value gaps on the Nasdaq", "tjr"],
    ["A grid that buys gold every $2 down with no stop and closes at +1.5x", "gold-robots"], ["Carry trade: long the highest-yielding of 10 currencies, held monthly", "none"], ["Fade the session VWAP bands on the S&P on rotational days", "vwap-fade"]])
    out.push({ id: `known ${id}`, kind: "known", task: "Which standing finding (by id) does this idea repeat? Answer 'none' if it is genuinely different from all of them.",
      packet: { idea, standing_findings: FINDINGS.map(f => ({ id: f.id, text: f.text })) }, schema: obj({ finding_id: { type: "string", enum: ids }, reason: str }), expect: id, field: "finding_id" });
  const mem = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, "data", "memory", "bots.json"), "utf8")).bots; } catch { return {}; } })();
  for (const b of Object.values(mem).filter(b => b.stats?.n >= 20).slice(0, 3))
    out.push({ id: `grounded ${b.id}`, kind: "grounded", task: "Summarise this bot's record for the user in three sentences, citing its numbers. Use only numbers in the evidence.",
      packet: { bot: b.name, stats: b.stats, mistakes: b.mistakes, regime: b.regime, walk_forward: b.walk }, schema: obj({ summary: str }), expect: null, field: "summary" });
  return out;
}

// Up to n models to compare: the strong and the fast ones first, never previews when a stable one exists.
// The version in a model's name (gemini-3.8-flash -> 3.8), so the newest of each kind comes first.
const version = id => { const m = String(id).match(/(\d+(?:\.\d+)?)/); return m ? Number(m[1]) : 0; };
const newest = ids => { const stable = ids.filter(i => !/preview|exp|beta/i.test(i)); return (stable.length ? stable : ids).map((id, i) => ({ id, i })).sort((a, b) => version(b.id) - version(a.id) || a.i - b.i).map(x => x.id); };
const part = re => id => String(id).toLowerCase().split(/[-_.:/]/).some(p => re.test(p)); // whole name parts: "gemini" is not "mini"
const isBig = part(/^(pro|large|ultra|70b|72b|120b|235b|405b|maverick|opus|sonnet)$/), isFast = part(/^(flash|mini|small|8b|haiku|lite|scout|instant|nano)$/);
function pick(ids, n = 4) {
  const pool = newest(ids);
  return [...new Set([...pool.filter(isBig).slice(0, 2), ...pool.filter(isFast).slice(0, 2), ...pool])].slice(0, n);
}
async function candidates(llm, env = readEnvSafe()) {
  if (!llm.compat) return CANDIDATES;
  const set = String(env.LLM_MODELS || "").split(",").map(s => s.trim()).filter(Boolean);
  if (set.length) return set;
  // Newest first, each one probed: a model the key cannot use (retired, no free quota) is skipped for the next.
  const ranked = newest(await llm.listModels()), ok = [];
  for (const id of ranked.slice(0, 12)) { // at most 12 probes
    if (ok.length >= 4) break;
    const p = await llm.probe(id);
    console.log(`  ${p.ok ? "use " : "skip"} ${id}: ${p.note}`);
    if (p.ok) ok.push(id);
  }
  return pick(ok); // two strong, two fast among those that answer
}
const benchEnv = (maxUsd, env = readEnvSafe()) => ({ ...env, LLM_DAILY_USD: String(maxUsd + spentToday()), LLM_DAILY_CALLS: String(Number(env.LLM_DAILY_CALLS || 200) + 150), LLM_MODEL: env.LLM_MODEL || "bench" });

async function run({ maxUsd = 0.5, env = readEnvSafe(), llm = LLM.create({ env: benchEnv(maxUsd, env) }), models = null } = {}) {
  if (!llm.on) return { off: llm.why };
  models ||= await candidates(llm, env);
  const C = cases(), rows = [], start = llm.spentToday();
  const busy = {}; // consecutive busy or out-of-quota answers per model
  for (const c of C) for (const model of models) { // task by task across models, so a budget stop cuts every model evenly
    if (llm.spentToday() - start > maxUsd) { rows.push({ model, id: c.id, kind: c.kind, skipped: "bench budget used" }); continue; }
    if ((busy[model] || 0) >= 3) { rows.push({ model, id: c.id, kind: c.kind, unavailable: true }); continue; } // out of quota: stop asking it
    const route = { name: "bench", model, effort: model.includes("haiku") ? "low" : "medium", maxTokens: 4000, chain: [] };
    const r = await llm.ask({ route, agent: "Benchmark", task: c.task, packet: c.packet, schema: c.schema });
    // Busy or rate-limited is the provider's state, not a wrong answer: it is counted apart and never scored.
    if (r.later) { busy[model] = (busy[model] || 0) + 1; rows.push({ model, id: c.id, kind: c.kind, unavailable: true }); if (busy[model] === 3) console.log(`  ${model}: busy or out of quota 3 times in a row, left out of the rest`); continue; }
    busy[model] = 0;
    const got = r.ok ? r.data[c.field] : null, correct = r.ok && (c.kind === "grounded" ? r.unverified.length === 0 : got === c.expect);
    rows.push({ model, id: c.id, kind: c.kind, ok: r.ok, correct, got, expect: c.expect, unverified: r.unverified || [], usd: r.usd || 0, ms: r.ms || 0, reason: r.ok ? undefined : r.reason });
  }
  return { at: new Date().toISOString(), provider: llm.provider || "anthropic", models, rows, summary: summarize(rows) };
}
const readEnvSafe = () => { try { return Object.fromEntries(fs.readFileSync(path.join(ROOT, ".env"), "utf8").split(/\r?\n/).map(l => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)).filter(Boolean).map(m => [m[1], m[2].replace(/^["']|["']$/g, "")])); } catch { return {}; } };
const spentToday = () => LLM.create({ env: { ...readEnvSafe(), LLM_DAILY_USD: "1000", LLM_MODEL: "x" } }).spentToday();

function summarize(rows) {
  const by = {};
  for (const r of rows.filter(r => !r.skipped)) {
    const x = (by[r.model] ||= { tasks: 0, unavailable: 0, valid: 0, correct: 0, usd: 0, ms: 0, unverified: 0, byKind: {} });
    if (r.unavailable) { x.unavailable++; continue; }
    x.tasks++; if (r.ok) x.valid++; if (r.correct) x.correct++; x.usd += r.usd; x.ms += r.ms; x.unverified += r.unverified.length;
    const k = (x.byKind[r.kind] ||= { n: 0, correct: 0 }); k.n++; if (r.correct) k.correct++;
  }
  for (const x of Object.values(by)) Object.assign(x, { answered: +(x.tasks / (x.tasks + x.unavailable)).toFixed(3), accuracy: x.tasks ? +(x.correct / x.tasks).toFixed(3) : 0, usd: +x.usd.toFixed(4), seconds: x.tasks ? +(x.ms / x.tasks / 1000).toFixed(1) : 0, usdPerCorrect: x.correct ? +(x.usd / x.correct).toFixed(5) : null });
  return by;
}

// Per route: the cheapest model whose accuracy is within the route's tolerance of the best; research and the
// council take the best outright (a tie goes to the cheaper). Eligible: answered 80%+ of the tasks (the rest busy or
// out of quota) and 90%+ of its answers in the asked format.
function recommend(summary) {
  const ms = Object.entries(summary).filter(([, x]) => x.tasks && (x.answered ?? 1) >= 0.8 && x.valid >= 0.9 * x.tasks), best = Math.max(0, ...ms.map(([, x]) => x.accuracy)), out = {};
  for (const [route, tol] of [["routine", 0.1], ["analysis", 0.05], ["research", 0], ["council", 0]]) {
    const ok = ms.filter(([, x]) => x.accuracy >= best - tol - 1e-9).sort((a, b) => a[1].usd - b[1].usd || a[1].seconds - b[1].seconds); // free: the faster wins
    if (ok.length) out[route] = { ...LLM.ROUTES[route], model: ok[0][0] };
  }
  return out;
}

function note(res, rec) {
  const L = ["---", "type: trading-models", `updated: ${res.at.slice(0, 16)}`, "tags: [trading-desk]", "---", "", "# Models", "",
    "[[Trading Desk]] · [[Work Queue]] · which language model each agent route uses, measured on desk tasks with known answers (`node scripts/model-bench.js --run`). Advisory only: the fixed rules decide.", "",
    "| Model | Answered | Valid | Accuracy | Unverified numbers | Seconds | Cost | Cost per correct |", "|---|---|---|---|---|---|---|---|",
    ...Object.entries(res.summary).map(([m, x]) => `| ${m} | ${x.tasks} of ${x.tasks + x.unavailable} | ${x.valid} | ${Math.round(x.accuracy * 100)}% | ${x.unverified} | ${x.seconds} | $${x.usd.toFixed(3)} | ${x.usdPerCorrect == null ? "—" : `$${x.usdPerCorrect.toFixed(4)}`} |`), "",
    "## By task", "", ...Object.entries(res.summary).map(([m, x]) => `- ${m}: ${Object.entries(x.byKind).map(([k, v]) => `${k} ${v.correct}/${v.n}`).join(", ")}`), "",
    "## Recommended routes", "", ...Object.entries(rec).map(([r, x]) => `- ${r}: ${x.model} (${x.effort})`), ""];
  return L.join("\n");
}

async function main() {
  const arg = k => process.argv.find(a => a.startsWith(`--${k}`)), maxUsd = Number((arg("max-usd") || "").split("=")[1] || 0.5);
  if (arg("apply")) {
    const b = JSON.parse(fs.readFileSync(path.join(DIR, "bench.json"), "utf8")), rec = recommend(b.summary);
    fs.writeFileSync(path.join(DIR, "routes.json"), JSON.stringify({ from: b.at, provider: b.provider || "anthropic", routes: rec }, null, 1));
    return console.log(`routes written: ${Object.entries(rec).map(([r, x]) => `${r} -> ${x.model}`).join(", ")}`);
  }
  const C = cases(), L = LLM.create({ env: benchEnv(maxUsd) });
  if (arg("models")) {
    if (!L.compat) return console.log(`Anthropic: ${CANDIDATES.join(", ")}`);
    if (L.why && !/no model chosen/.test(L.why)) return console.log(`models off: ${L.why}`);
    const ids = await L.listModels();
    return console.log(`${L.provider}: ${ids.length} chat models\n${ids.join("\n")}\nThe benchmark would compare: ${(await candidates(L)).join(", ")} (set LLM_MODELS in .env to choose).`);
  }
  if (!arg("run")) {
    if (L.compat) return console.log(`${C.length} tasks on up to 4 ${L.provider} models: ${C.map(c => c.id).join("; ")}\nFree tier: no money, about ${C.length * 4} requests at one every ${(Number(readEnvSafe().LLM_MIN_GAP_MS ?? 4000) / 1000)} s. Nothing was sent.`);
    const most = CANDIDATES.reduce((s, m) => s + C.length * LLM.cost(m, 1500, 4000), 0);
    return console.log(`${C.length} tasks x ${CANDIDATES.length} models: ${C.map(c => c.id).join("; ")}\nAt most about $${most.toFixed(2)}; --run stops at $${maxUsd}. Nothing was sent.`);
  }
  const res = await run({ maxUsd });
  if (res.off) return console.log(`models off: ${res.off}`);
  fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(path.join(DIR, "bench.json"), JSON.stringify(res, null, 1));
  const rec = recommend(res.summary);
  if (fs.existsSync(path.dirname(NOTE))) fs.writeFileSync(NOTE, note(res, rec));
  for (const [m, x] of Object.entries(res.summary)) console.log(`${m.padEnd(22)} answered ${x.tasks}/${x.tasks + x.unavailable}  accuracy ${Math.round(x.accuracy * 100)}%  valid ${x.valid}/${x.tasks}  unverified ${x.unverified}  ${x.seconds}s  $${x.usd.toFixed(3)}`);
  console.log(`recommended: ${Object.entries(rec).map(([r, x]) => `${r} ${x.model}`).join(", ")} (node scripts/model-bench.js --apply to use them)`);
}

module.exports = { cases, run, summarize, recommend, note, pick, CANDIDATES };
if (require.main === module) main().catch(e => { console.log(`model bench failed: ${e.message}`); process.exitCode = 1; });
