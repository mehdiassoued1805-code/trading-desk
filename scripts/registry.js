// The trial registry: one line for every rule variant, filter and comparison the desk has
// ever tested, in data/registry/trials.jsonl. Append only. The count of trials sets how
// much evidence a result needs (the Deflated Sharpe Ratio in scripts/lib/stats.js).
//   register(row)        add a trial BEFORE it runs: { id, family, hypothesis, rule, metric, threshold }
//   record(id, result)   add its result afterwards; refuses an id that was never registered
//   node scripts/registry.js            show the count by family
//   node scripts/registry.js --backfill add every past trial found in the saved study files
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
const FILE = path.join(ROOT, "data", "registry", "trials.jsonl");

// id -> the trial with its latest result. A torn last line (a crash mid-append) is skipped.
function read(file = FILE) {
  const out = new Map();
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let row; try { row = JSON.parse(line); } catch { continue; }
    out.set(row.id, { ...out.get(row.id), ...row });
  }
  return out;
}
const append = (file, row) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, JSON.stringify(row) + "\n"); };

function register(row, file = FILE, known = read(file)) {
  if (!row.id || !row.family) throw new Error("a trial needs an id and a family");
  if (known.has(row.id)) return false;
  const full = { registeredAt: new Date().toISOString(), ...row };
  append(file, full); known.set(row.id, full);
  return true;
}
function record(id, result, file = FILE) {
  if (!read(file).has(id)) throw new Error(`trial ${id} was never registered: log it before it runs`);
  append(file, { id, result, resultAt: new Date().toISOString() });
}
const count = (file = FILE) => read(file).size;

// Past trials, rebuilt from the files each study saved. `at` is when that study ran.
function backfill(root = ROOT, file = FILE) {
  const { TD } = require("./lib/deskrun");
  const J = f => { try { return JSON.parse(fs.readFileSync(path.join(root, f), "utf8")); } catch { return null; } };
  const known = read(file), G = TD.VARIANT_GRID; let added = 0;
  const add = (family, key, at, source, rule, result) => { if (register({ id: `${family}|${key}`, family, registeredAt: at, backfilled: true, source, rule, ...(result ? { result } : {}) }, file, known)) added++; };
  const halves = x => x && { first: x.first ?? x.train, second: x.second ?? x.test };

  const search = J("data/search.json");
  if (search) { // 240 variants: the six methods of Nov 3 x 40 switch settings. Only the top 8 kept their numbers.
    const top = Object.fromEntries(search.top.map(t => [t.id, halves(t)]));
    for (const s of TD.STRATEGIES.filter(s => s.id !== "tjr_sweep_fvg")) for (const targetR of G.targetR) for (const longOnly of G.longOnly) for (const window of G.window) for (const trend of G.trend) {
      const id = TD.variantId({ strategy: s.id, targetR, longOnly, window, trend });
      add("search", id, search.generated, "data/search.json", "champion search: train on 34 sessions, check on 15", top[id]);
    }
  }
  const bt = J("data/backtest.json");
  for (const s of bt?.strategies || []) add("backtest", s.id, bt.generated, "data/backtest.json", "each method as published, 20 US stocks", s.stats);
  const world = J("data/world-results.json");
  for (const g of world?.groups || []) { // 140 variants per market group; only those positive on both halves kept numbers
    const kept = Object.fromEntries(g.consistent.map(c => [c.id, halves(c)]));
    for (const s of TD.STRATEGIES) for (const targetR of G.targetR) for (const longOnly of G.longOnly) for (const window of G.window) {
      const id = TD.variantId({ strategy: s.id, targetR, longOnly, window, trend: false });
      add("markets", `${g.group}|${id}`, world.generated, "data/world-results.json", "every method and switch on each market group, two halves", kept[id]);
    }
  }
  const replay = J("data/replay-study.json");
  for (const [acct, a] of Object.entries(replay?.accounts || {})) for (const k of Object.keys(a).filter(k => /_\d+$/.test(k)))
    add("replay", `${acct}|${k}`, replay.generated, "data/replay-study.json", "account rules or Grade A only, at 0 and 20 minutes of delay", { first: a[k].first, second: a[k].second });
  const tm = J("data/timemachine-study.json");
  for (const [region, r] of Object.entries(tm?.regions || {})) for (const mode of ["symbol", "method"]) add("timemachine", `${region}|${mode}`, tm.generated, "data/timemachine-study.json", "skip a method with a losing 60-day record", r[mode]);
  const lessons = J("data/lessons-study.json");
  for (const [region, r] of Object.entries(lessons?.regions || {})) for (const [name, v] of Object.entries(r)) add("lessons", `${region}|${name}`, lessons.generated, "data/lessons-study.json", "practice limits, minimum stop and Coach sizing", v);
  const delay = J("data/delay-study.json");
  for (const [region, r] of Object.entries(delay?.regions || {})) for (const x of r.rows)
    add("delay", `${region}|${x.strategy}|${x.targetR ?? "own"}|${x.window}|${x.entryMode}`, delay.generated, "data/delay-study.json", "setups at 20 minutes of delay after spread", { first: x.first, second: x.second, pass: x.pass });
  const practice = J("data/practice-study.json");
  for (const [region, r] of Object.entries(practice?.regions || {})) for (const x of r.table) add("practice-gate", `${region}|${x.strategy}`, practice.generated, "data/practice-study.json", "would the practice book be better without this method", x);
  const hl = J("data/hl-study.json");
  for (const [w, r] of Object.entries(hl?.windows || {})) for (const x of r.table) add("hl-study", `${w}|${x.strategy}`, hl.generated, "data/hl-study.json", "Hyperliquid books after 0.10% round-trip fees", x);
  const model = J("data/model.json");
  if (model) add("model", "logistic-gate", model.trained, "data/model.json", "skip signals a trained model scores low", { auc: model.oos?.auc, gate: model.gate });
  const st = J("data/forward/state.json");
  if (st) { // the Coach re-tests the same seven single changes after every session
    for (const v of TD.neighborVariants(st.variant)) add("coach", TD.variantId(v), `${st.startDate}T00:00:00.000Z`, "data/forward/<date>.json coach.tested", "one switch changed from the champion, tested after each session");
    for (const h of st.ruleHistory || []) add("coach", `${h.kind}|${h.from}>${h.to}`, `${h.date}T00:00:00.000Z`, "data/forward/state.json ruleHistory", h.label);
  }
  const kronos = J("data/kronos/backtest.json");
  if (kronos) add("kronos", "direction-5-sessions", kronos.created_at, "data/kronos/backtest.json", "Kronos forecast of the 5-session direction", { right: kronos.rows.reduce((s, r) => s + r.right, 0), windows: kronos.rows.reduce((s, r) => s + r.windows, 0) });
  // Recorded only in docs/OPERATIONS.md: their studies saved no file.
  const doc = "docs/OPERATIONS.md";
  add("btc-bot", "sma-9-21", "2026-11-06T00:00:00.000Z", doc, "BTC 9/21 moving-average cross");
  add("btc-bot", "trend-200+cooldown-12", "2026-11-09T00:00:00.000Z", doc, "buy only above the 200-candle average, wait 12 candles after a sell");
  add("fills", "cancel-near-stop", "2026-11-12T00:00:00.000Z", doc, "cancel a fill that drifted close to its stop (rejected)");
  add("fills", "max-fill-delay-5min", "2026-11-12T00:00:00.000Z", doc, "cancel a fill more than 5 minutes late on near real-time data (18 live trades)");
  return { added, total: known.size };
}

module.exports = { FILE, read, register, record, count, backfill };
if (require.main === module) {
  if (process.argv.includes("--backfill")) { const r = backfill(); console.log(`registry: added ${r.added}, ${r.total} trials on record`); }
  const by = {}; for (const t of read().values()) by[t.family] = (by[t.family] || 0) + 1;
  console.table(by); console.log(`${count()} trials`);
}
