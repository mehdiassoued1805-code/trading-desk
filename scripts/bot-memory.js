// The desk's memory of every bot, kept in the Obsidian vault (agents/Trading Desk/Bots). Run hourly by
// live.js and in the daily run; by hand: node scripts/bot-memory.js
// For each bot (scripts/lib/bots.js) the agents review its closed trades:
//   Coach          sorts every loss into one mistake type and keeps the lessons
//   Risk Manager   drawdown from the peak, worst day, stop-outs
//   Head Trader    the verdict by the desk's forward rule (100+ trades, mean > 0, t >= 2)
//   Market Regime  when it wins and loses (session, weekday)
//   Researcher     what the research notes say about its worst mistake
// A lesson is a condition (market, side, session, weekday, holding time) that lost in BOTH halves of the
// bot's history over 30+ trades (TD.learnRules, the same rule the alerts use). The walk-forward check
// re-learns the lessons from earlier trades only and asks whether skipping would have helped on the
// trades that came after. Lessons never change a running bot: forward tests keep their registered rules
// and the MT5 robots are yours. A lesson that helps out of sample is listed for a registered test.
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
for (const f of ["core", "learn"]) require(path.join(ROOT, "src", f + ".js"));
const TD = globalThis.TD;
const B = require("./lib/bots");
const registry = require("./registry");
const tradeJournal = require("./lib/journal");
const VAULT = path.join(ROOT, "vault"), HUB = path.join(VAULT, "Trading Desk"), DIR = path.join(ROOT, "data", "memory");
const r2 = v => Math.round(v * 1e4) / 1e4, sgn = v => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(Math.abs(v) < 0.1 && v ? 3 : 2), usd = v => (v == null ? "—" : `${v < 0 ? "−" : ""}$${Math.abs(v).toFixed(2)}`);
const cell = s => String(s ?? "—").replace(/\|/g, "/").replace(/\n/g, " ");
const readJson = (f, e = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return e; } };
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// One loss, one mistake type: the first that fits. med: the bot's median absolute result in its unit;
// hold: its median minutes held, so a quick stop means quick for that bot (a scalper's trades are all short).
function mistake(t, k, med, bot, hold = Infinity) {
  const v = t[k] ?? 0, mins = (t.out - t.t) / 60, exit = String(t.exit || "");
  if (v >= 0) return null;
  if (/stop out/.test(exit)) return "stop out: the account ran out of margin";
  if (/wiped/.test(exit)) return "account wiped: no stop";
  if (/^hand/.test(exit) && bot.id !== "hand") return "closed by hand at a loss";
  if (Math.abs(v) < med * 0.25) return "scratch: lost about the costs";
  if (mins < Math.min(15, hold / 4)) return "stopped within 15 minutes";
  if (/stop/i.test(exit)) return "stop loss hit";
  return "rule exit at a loss";
}
// The journals' first split (research note learning_from_mistakes.md): did it break its rules, pay costs, or
// follow its rules and lose (a bad break, judged only over many trades)?
const CLASS = { "stop out: the account ran out of margin": "rule broken (size)", "account wiped: no stop": "edge suspect (no stop)", "closed by hand at a loss": "rule broken (hand exit)",
  "scratch: lost about the costs": "cost drag", "stopped within 15 minutes": "bad break (noise)", "stop loss hit": "bad break", "rule exit at a loss": "bad break" };
// The conditions a lesson can be about, from the trade alone.
function flags(t) {
  const d = new Date(t.t * 1000), h = d.getUTCHours(), mins = (t.out - t.t) / 60;
  return [`market ${t.sym}`, `${t.side > 0 ? "long" : "short"} side`, `${h < 7 ? "Asia" : h < 13 ? "Europe" : h < 21 ? "US" : "late US"} session`, `${DAYS[d.getUTCDay()]}`,
    `held ${mins < 5 ? "under 5 min" : mins < 60 ? "5-60 min" : mins < 1440 ? "1-24 h" : "over a day"}`];
}
const asLearn = (trades, k) => trades.filter(t => t[k] != null).map(t => ({ t: t.out, r: t[k], flags: flags(t), method: "all", sym: t.sym }));
const lessonText = (r, unit) => `${r.key.slice(5)}: ${r.n} trades averaged ${sgn(r.avg)}${unit} (${r.halves.map(sgn).join(`${unit}, then `)}${unit} by half), the other ${r.others} ${sgn(r.othersAvg)}${unit}.`;

// Would the lessons have helped on trades they had not seen? Re-learned every `every` trades from the past only.
function walkForward(L, { min = 30, every = 25 } = {}) {
  const all = [...L].sort((a, b) => a.t - b.t);
  let rules = [], fixed = 0, kept = 0, n = 0, skipped = 0;
  for (let i = 2 * min; i < all.length; i++) {
    if ((i - 2 * min) % every === 0) rules = TD.learnRules(all.slice(0, i), { min }).filter(r => r.key.startsWith("flag:"));
    n++; fixed += all[i].r;
    if (TD.ruleBlocks(rules, all[i]).length) skipped++; else kept += all[i].r;
  }
  if (n < 30) return { n, verdict: `too few trades after the first ${2 * min} to check (${n})` };
  const gap = (kept - fixed) / n; // skipped trades count as 0: the money not risked
  return { n, skipped, fixedAvg: r2(fixed / n), learnedAvg: r2(kept / n), gap: r2(gap), verdict: !skipped ? "no lesson fired on later trades" : gap > 0 ? "skipping the lessons would have helped" : "skipping the lessons would NOT have helped" };
}

function drawdown(trades) {
  let eq = 0, peak = 0, dd = 0; const days = {};
  for (const t of trades) { eq += t.money || 0; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak); const d = new Date(t.out * 1000).toISOString().slice(0, 10); days[d] = (days[d] || 0) + (t.money || 0); }
  const worst = Object.entries(days).sort((a, b) => a[1] - b[1])[0];
  return { dd: r2(dd), worstDay: worst ? { date: worst[0], money: r2(worst[1]) } : null };
}
// Best and worst session or weekday with 10+ trades.
function regime(trades, k) {
  const by = {};
  for (const t of trades) for (const f of flags(t).slice(2, 4)) (by[f] ||= []).push(t[k] ?? 0);
  const rows = Object.entries(by).filter(([, a]) => a.length >= 10).map(([f, a]) => ({ f, n: a.length, avg: r2(a.reduce((s, v) => s + v, 0) / a.length) })).sort((a, b) => a.avg - b.avg);
  return rows.length >= 2 ? { worst: rows[0], best: rows.at(-1) } : null;
}
// What the research notes say about a mistake: ideas whose tags match (scripts/research-inbox.js writes them).
const ADVICE = {
  "scratch: lost about the costs": "Costs, not the idea, decide trades this small: slower timeframes or fewer, larger moves (experiment z found the spread is about a third of a 5-minute stop).",
  "stopped within 15 minutes": "Stops inside the normal noise: a volatility (ATR) stop or a later entry is the usual fix; test it as a new variant, never live.",
  "closed by hand at a loss": "Hand exits break the robot's test: decide exits before the trade, or count those rounds as yours, not the robot's.",
  "account wiped: no stop": "No stop means one bad run takes everything: every replay of this rule ended wiped.",
  "stop out: the account ran out of margin": "Position size too large for the account: size from the stop and a fixed share of the balance.",
  "stop loss hit": "Normal losses for a rule with a stop: judge the rule over 100+ trades, not single stops.",
  "rule exit at a loss": "The rule's own exit: judge it over 100+ trades before changing anything.",
};

function review(bot, s, trades) {
  const k = B.keyOf(bot), unit = k === "r" ? "R" : "%", losses = trades.filter(t => (t[k] ?? 0) < 0);
  const median = a => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const med = median(trades.map(t => Math.abs(t[k] ?? 0))) || 0, hold = median(trades.map(t => (t.out - t.t) / 60)) ?? Infinity;
  const types = {};
  for (const t of losses) { const m = mistake(t, k, med, bot, hold); if (m) { const x = (types[m] ||= { n: 0, money: 0, sum: 0 }); x.n++; x.money += t.money || 0; x.sum += t[k]; } }
  const mistakes = Object.entries(types).map(([type, x]) => ({ type, class: CLASS[type], n: x.n, money: r2(x.money), avg: r2(x.sum / x.n) })).sort((a, b) => (a.money || a.avg * a.n) - (b.money || b.avg * b.n));
  const L = asLearn(trades, k), lessons = L.length >= 60 ? TD.learnRules(L).filter(r => r.key.startsWith("flag:")) : [], walk = walkForward(L);
  const dd = drawdown(trades), reg = regime(trades, k), acct = bot.account || 10000, top = mistakes[0]?.type || null;
  let streak = 0, run = 0; for (const t of trades) { run = (t[k] ?? 0) < 0 ? run + 1 : 0; streak = Math.max(streak, run); }
  const agents = {
    Coach: !trades.length ? "No closed trades yet, so nothing to learn from." : `${losses.length} of ${trades.length} trades lost. ${mistakes.length ? `Costliest mistake: ${top}, ${mistakes[0].n} times${mistakes[0].money ? `, ${usd(mistakes[0].money)}` : ""}.` : ""} ${lessons.length ? `${lessons.length} lesson${lessons.length > 1 ? "s" : ""} held in both halves.` : L.length < 60 ? `Lessons need 60+ trades; ${L.length} so far.` : "No condition lost in both halves: no lesson yet."} Longest losing run: ${streak}.`,
    "Risk Manager": trades.length ? `Deepest fall from its best: ${usd(dd.dd)}${dd.dd < -0.1 * acct ? `, over 10% of its $${acct.toLocaleString("en-US")} account: no more risk for it` : ", within 10% of its account"}. Worst day ${dd.worstDay?.date} ${usd(dd.worstDay?.money)}.${mistakes.some(m => /stop out|wiped/.test(m.type)) ? " It has blown through its money before." : ""}` : "Nothing at risk yet.",
    "Head Trader": s.n < 100 ? `${s.verdict}: ${s.n ? `${sgn(s.mean)}${unit} a trade so far, t ${s.t}. ` : ""}Too few trades to judge; it keeps its rules.` : s.verdict === "promising" ? `Promising: ${s.n} trades at ${sgn(s.mean)}${unit}, t ${s.t}. Still the demo only; the PASS gate needs 300+.` : `${s.verdict === "failing" ? "Failing" : "Unclear"}: ${s.n} trades at ${sgn(s.mean)}${unit}, t ${s.t}. I would not give it more risk.`,
    "Market Regime": reg ? `Best: ${reg.best.f} (${sgn(reg.best.avg)}${unit}, ${reg.best.n} trades). Worst: ${reg.worst.f} (${sgn(reg.worst.avg)}${unit}, ${reg.worst.n}). Seen in this data only: a test, not a rule.` : "Under 10 trades in any session yet.",
    Researcher: top ? ADVICE[top] || "" : "Nothing to look up yet.",
    Council: bot.id === "desk" ? "Votes on the paper books every day: see [[Council]]." : "Advisory only: this bot's rules stay fixed while it is tested. A lesson that helps out of sample is listed in [[Lessons]] as a new variant to register.",
  };
  return { id: bot.id, name: bot.name, unit, stats: s, month: B.stats(trades.filter(B.inMonth), k), mistakes, top, lessons: lessons.map(r => ({ text: lessonText(r, unit), n: r.n, avg: r.avg })), walk, dd, regime: reg, streak, agents, verdict: s.verdict };
}

const exists = f => fs.existsSync(f);
const writeIf = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); if (!exists(f) || fs.readFileSync(f, "utf8") !== text) fs.writeFileSync(f, text); };
const noteName = b => `Trading Desk/Bots/${b.name}`;

function botNote(b, live, journal, research) {
  const s = b.stats, u = b.unit, L = ["---", "type: trading-bot", `bot: ${b.id}`, `status: ${live.up ? "running" : "down"}`, `verdict: "${s.verdict}"`, `trades: ${s.n}`, `money: ${s.money}`,
    `month_trades: ${b.month.n}`, `lessons: ${b.lessons.length}`, `top_mistake: "${b.top || "none"}"`, `trial: "${live.trial || "none"}"`, "tags: [trading-desk, td/bot]", "---", "",
    `# ${b.name}`, "", `[[Trading Desk]] · [[Bots]] · [[Lessons]] · ${live.where} · ${live.about}`, "",
    `> [!info] Now: ${live.up ? "running" : "down"} · ${cell(live.line)}`, `> ${s.n} closed trades, ${sgn(s.mean)}${u} a trade, t ${s.t}, ${s.win}% won, ${usd(s.money)} · this month ${b.month.n} trades, ${usd(b.month.money)} · **${s.verdict}**`, "",
    "## What the agents say", "", ...Object.entries(b.agents).map(([a, say]) => `- **${a}:** ${say}`), "",
    "## Mistakes (losing trades by type)", "", ...(b.mistakes.length ? ["| Mistake | Kind | Trades | Money | Average |", "|---|---|---|---|---|", ...b.mistakes.map(m => `| ${m.type} | ${m.class} | ${m.n} | ${usd(m.money)} | ${sgn(m.avg)}${u} |`)] : ["None yet."]), "",
    "## Lessons", "", ...(b.lessons.length ? b.lessons.map(l => `- ${l.text}`) : ["None: a lesson needs 60+ trades and a condition that lost in both halves."]), "",
    `**Would the lessons have helped on later trades?** ${b.walk.verdict}${b.walk.fixedAvg != null ? ` (${b.walk.n} later trades: ${sgn(b.walk.fixedAvg)}${u} as traded, ${sgn(b.walk.learnedAvg)}${u} with the lessons, ${b.walk.skipped} skipped).` : "."}`, "",
    ...(research.length ? ["## From the research", "", ...research.map(x => `- ${x}`), ""] : []),
    "## Journal", "", "| Date | Trades | Money | This month | Top mistake | Lessons |", "|---|---|---|---|---|---|",
    ...journal.slice(-31).reverse().map(j => `| ${j.date} | ${j.n} | ${usd(j.money)} | ${j.month} | ${cell(j.top)} | ${j.lessons} |`), "",
    "## Last trades", "", "| Closed | Market | Side | Result | Exit |", "|---|---|---|---|---|",
    ...live.last.map(t => `| ${new Date(t.out * 1000).toISOString().slice(0, 16).replace("T", " ")} | ${t.sym} | ${t.side > 0 ? "long" : "short"} | ${usd(t.money)} ${t[u === "R" ? "r" : "pct"] != null ? `(${sgn(t[u === "R" ? "r" : "pct"])}${u})` : ""} | ${cell(t.exit)} |`), ""];
  return L.join("\n");
}

async function run({ write = true } = {}) {
  const ledgers = { main: await B.ledger("main", true), gold: await B.ledger("gold", true) }; // first, so status() below reads the same
  const st = await B.status(), today = new Date().toISOString().slice(0, 10), out = { at: st.at, month: st.month, bots: {} }, research = readJson(path.join(DIR, "research.json"), { ideas: [] });
  const jfile = path.join(DIR, "journal.jsonl"), journal = fs.existsSync(jfile) ? fs.readFileSync(jfile, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
  const add = [];
  // The trade journal: every trade, why it was entered, why it won or lost (scripts/lib/journal.js).
  const traded = B.BOTS.filter(b => b.kind === "mt5" || b.id === "copy");
  const J = tradeJournal.build(traded.flatMap(bot => B.tradesOf(bot, ledgers).map(trade => ({ bot: bot.id, name: bot.name, trade }))),
    traded.filter(b => b.kind === "mt5").flatMap(bot => (bot.terminal === "both" ? ["main", "gold"] : [bot.terminal]).flatMap(k => (ledgers[k]?.ok ? ledgers[k].open.filter(bot.match) : []).map(p => ({ bot: bot.id, name: bot.name, p })))));
  for (const bot of B.BOTS) {
    const trades = B.tradesOf(bot, ledgers), live = st.bots.find(b => b.id === bot.id), s = B.stats(trades, B.keyOf(bot)), b = review(bot, s, trades);
    // The desk is judged row by row on its scoreboard; the analyzer never trades.
    if (bot.id === "desk") Object.assign(b, { verdict: "see the Scoreboard" }, { agents: { ...b.agents, "Head Trader": "Judged setup by setup on the [[Scoreboard]] (PASS needs 300+ trades); the council votes on its books every day." } });
    if (bot.kind === "analyzer") Object.assign(b, { verdict: "draws only" }, { agents: { ...b.agents, "Head Trader": "It never trades, so there is nothing to judge. Its setups are TJR's rules, which lost in experiments u, aa, ab and ac." } });
    b.stats = { ...b.stats, verdict: b.verdict };
    const js = J.summary[bot.id];
    if (js) b.agents.Coach += ` Why: ${tradeJournal.line(js)}`;
    out.bots[bot.id] = b;
    if (!journal.some(j => j.date === today && j.bot === bot.id)) add.push({ date: today, bot: bot.id, n: s.n, money: s.money, month: b.month.n, top: b.top, lessons: b.lessons.length });
    const mine = [...journal, ...add].filter(j => j.bot === bot.id), ideas = (research.ideas || []).filter(i => (i.mistakes || []).includes(b.top) || (i.bots || []).includes(bot.id)).map(i => `[[${i.note}|${i.title}]] (${i.status}): ${i.why}`);
    // Your month of testing: each bot's month is a registered trial, scored once the month is over.
    if (write && bot.kind !== "analyzer" && bot.id !== "desk") {
      const id = `month|${bot.id}|${B.MONTH.from}`, known = registry.read();
      registry.register({ id, family: "month", hypothesis: `${bot.name} runs as designed for a month and its results match what its tests assumed.`, rule: `${bot.name}'s own rules, unchanged; trades closed ${B.MONTH.from} to ${B.MONTH.to}`,
        metric: `mean result a trade (${b.unit}), trades, t; fills and costs against its backtest`, threshold: "Month verdict by the forward rule (100+ trades, mean > 0, t >= 2). One month cannot prove an edge; under 100 trades the verdict is too few.", source: "scripts/bot-memory.js" }, registry.FILE, known);
      if (today >= B.MONTH.to && !known.get(id)?.result) registry.record(id, b.month);
    }
    if (write && exists(path.join(VAULT, ".obsidian"))) writeIf(path.join(VAULT, noteName(bot) + ".md"), botNote(b, live, mine, ideas));
  }
  if (write) {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(path.join(DIR, "bots.json"), JSON.stringify(out, null, 1));
    fs.writeFileSync(tradeJournal.FILE, JSON.stringify(J));
    if (add.length) fs.appendFileSync(jfile, add.map(j => JSON.stringify(j)).join("\n") + "\n");
    if (exists(path.join(VAULT, ".obsidian"))) { writeIf(path.join(HUB, "Bots.md"), hubNote(out, st)); writeIf(path.join(HUB, "Lessons.md"), lessonsNote(out)); writeIf(path.join(HUB, "Trade Journal.md"), tradeJournal.note(J)); }
  }
  return out;
}

function hubNote(out, st) {
  const L = ["---", "type: trading-bots", `updated: ${out.at.slice(0, 10)}`, `month: ${out.month.from} to ${out.month.to}`, "tags: [trading-desk]", "---", "", "# Bots", "",
    `[[Trading Desk]] · [[Lessons]] · [[Council]] · every bot on the desk, reviewed by the agents each hour. Your month of testing runs ${out.month.from} to ${out.month.to}. Paper and demo only.`, "",
    `Demo accounts: main ${st.accounts.main.balance ?? "—"} ${st.accounts.main.currency || ""}, gold ${st.accounts.gold.balance ?? "—"} ${st.accounts.gold.currency || ""}.`, "",
    "| Bot | Where | Now | Trades | Per trade | Money | This month | Verdict | Top mistake | Lessons |", "|---|---|---|---|---|---|---|---|---|---|"];
  for (const live of st.bots) { const b = out.bots[live.id]; L.push(`| [[${noteName(live)}\\|${live.name}]] | ${live.where} | ${live.up ? "running" : "down"} | ${b.stats.n} | ${sgn(b.stats.mean)}${b.unit} | ${usd(b.stats.money)} | ${b.month.n} | ${b.verdict} | ${cell(b.top)} | ${b.lessons.length} |`); }
  return L.join("\n") + "\n";
}
function lessonsNote(out) {
  const L = ["---", "type: trading-lessons", `updated: ${out.at.slice(0, 10)}`, "tags: [trading-desk]", "---", "", "# Lessons", "",
    "[[Trading Desk]] · [[Bots]] · what each bot's losses taught, by the same rule as the alerts' skip rules: a condition that lost in both halves of the bot's history over 30+ trades. The walk-forward line says whether skipping it would have helped on trades the lesson had not seen. Lessons never change a running bot.", ""];
  for (const b of Object.values(out.bots)) {
    if (!b.stats.n) continue;
    L.push(`## [[Trading Desk/Bots/${b.name}|${b.name}]]`, "", ...(b.lessons.length ? b.lessons.map(l => `- ${l.text}`) : ["- No lesson yet."]), `- Walk-forward: ${b.walk.verdict}${b.walk.gap != null ? ` (${sgn(b.walk.gap)}${b.unit} a trade)` : ""}.`, "");
  }
  return L.join("\n");
}

module.exports = { run, mistake, flags, walkForward, review };
if (require.main === module) run().then(o => { for (const b of Object.values(o.bots)) console.log(`${b.name.padEnd(22)} ${String(b.stats.n).padStart(5)} trades  ${b.verdict.padEnd(14)} top mistake: ${b.top || "-"} · ${b.lessons.length} lessons · ${b.walk.verdict}`); });
