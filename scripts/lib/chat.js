// "Talk to AIs" (live/chat.html, a Terminal tab): talk with each AI model the desk has a key for (scripts/lib/llm.js,
// LLM_* .. LLM9_* in .env), one at a time or all at once. Talk only: nothing here places, changes or closes a trade,
// and every reply counts against that key's daily calls. Keys never leave the server.
//   list(root) -> [{ id, slot, provider, model, calls, capCalls }]
//   brief(desk, words) -> the desk as text for the AI: the trades your words name first, then every bot, trade and decision
//   reply({ root, id, messages, desk }) -> { ok, text, model, provider, ms, sources } or { ok: false, reason }
// With the desk shared, each question also gets the best-matching passages of the vault, docs, code and memory
// (scripts/lib/knowledge.js), and the reply lists them as sources.
const llm = require("./llm");
const knowledge = require("./knowledge");

const SYSTEM = [
  "You are the AI analyst built into the user's own trading desk app (paper and demo accounts only, no real money).",
  "You are connected to it: the DESK BRIEF below is live data from the app, read seconds ago. It lists every bot (strategy) with its rules and record, every trade in the trade journal (open and closed, with why it was entered and how it went), the money in each account, the agents and their last decisions.",
  "You also get NOTES: the passages of the user's Obsidian vault (agents/), the project's docs and reports, what each script does, and the desk's memory (findings, every registered test, lessons, ideas) that best match the question. Cite a note you used by its name in brackets, like [Trading Desk/Bots/Copy Bot]. If the notes do not cover something, say so and name the note or part of the project that would.",
  "The DESK BRIEF is live; a note shows when it was last written and can be out of date. When they disagree, the brief wins: a bot that a note describes but the brief's BOTS list does not have has been removed from the desk; say so.",
  "When the user says 'this strategy', 'the project', 'my trades', 'the bot' or names a market (Chainlink, gold, DE40...), they mean what is in the brief. Look it up there and answer with its real numbers and rules. Never ask the user for details the brief already has; ask only for what is genuinely missing, and say it is missing.",
  "Use only numbers from the brief; never invent one. Under 100 trades nothing is proven: say so when it matters, but still give your honest read of the trades and the rule.",
  "Talk plainly and briefly, like a sharp trading colleague. You are not a licensed financial adviser: explain, judge the setup and the rule, point out risks; do not tell the user to put real money on anything.",
].join("\n");

const pool = root => { const L = llm.create({ root }); return L.pool || [L]; };
const modelsOf = x => [...new Set([x.routes.analysis?.model, ...(x.routes.analysis?.chain || []), ...Object.values(x.routes).map(r => r.model)].filter(Boolean))];

function list(root) {
  return pool(root).filter(x => x.on).flatMap(x => modelsOf(x).map(model => ({ id: `${x.slot}|${model}`, slot: x.slot, provider: x.provider, model, calls: x.used(), capCalls: x.capCalls })));
}

// messages come from the page: only user/assistant turns, the last 12, each cut to 4,000 characters.
function clean(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-12).map(m => ({ role: m.role, content: m.content.slice(0, 4000) }));
}

const n = v => (v == null || v === "" ? "?" : typeof v === "number" ? +v.toFixed(4) : v);
const when = t => (t ? new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ") : "?");
// One journal trade as a line; full adds why it was entered and how the price moved.
function tradeLine(t, full) {
  const side = t.side > 0 ? "long" : "short", res = t.kind === "open" ? `OPEN, now ${n(t.money)} $` : `closed ${when(t.out)} at ${n(t.priceOut)}, ${n(t.money)} $${t.r != null ? `, ${n(t.r)}R` : ""}, exit: ${t.exit || t.reason}`;
  const base = `${when(t.t)} UTC | ${t.botName} | ${t.sym} ${side} at ${n(t.priceIn)} | ${res}`;
  return full ? `${base}\n    entered because: ${t.entry}\n    how it went: ${t.why}${t.after ? `\n    after the exit: ${t.after}` : ""}${t.path ? `\n    path: ${JSON.stringify(t.path)}` : ""}` : base;
}

// The desk as the AI reads it, most useful first, cut to `max` characters by whole sections.
function brief(d, words = "", max = 16000) {
  if (!d) return "";
  const J = d.journal || { trades: [], summary: {} }, trades = [...(J.trades || [])].sort((a, b) => b.t - a.t);
  const terms = [...new Set(String(words).toLowerCase().match(/[a-z0-9]{3,}/g) || [])].filter(w => !/^(the|and|what|this|that|you|about|think|trade|trades|with|for|how|why|was|are|did|does|our|its|can|out|now|bot|bots|project|strategy)$/.test(w));
  const hit = s => terms.some(w => String(s || "").toLowerCase().includes(w));
  const named = trades.filter(t => hit(t.sym) || hit(t.botName) || hit(t.bot));
  const sb = d.scoreboard, open = trades.filter(t => t.kind === "open");
  const S = [];
  S.push(`DESK BRIEF (${new Date().toISOString().slice(0, 16)} UTC). Paper and demo only.
Sessions: ${(d.sessions || []).map(s => `${s.name} ${s.open ? "open" : "closed"}`).join(", ")}. Safety: ${d.safety?.halted ? `HALTED (${d.safety.reason})` : "running"}. Desk risk level: ${d.risk ?? "?"}.
Evidence: ${sb ? `${sb.trials} strategy variants tested, ${sb.rows.filter(r => r.status === "PASS").length} passed, ${sb.rows.filter(r => r.status === "FAIL").length} failed` : "no scoreboard yet"}.`);
  if (named.length) S.push(`TRADES YOUR QUESTION NAMES (${named.length}, newest first):\n${named.slice(0, 15).map(t => tradeLine(t, true)).join("\n")}`);
  S.push(`OPEN TRADES NOW (${open.length}):\n${open.map(t => tradeLine(t, !named.includes(t))).join("\n") || "none"}`);
  S.push(`BOTS / STRATEGIES (${(d.bots || []).length}):\n${(d.bots || []).map(b => `- ${b.name} [${b.kind}, ${b.where}]: ${b.about || ""} Status: ${b.line}. Record: ${b.all ? `${b.all.n} trades, mean ${n(b.all.mean)}${b.unit || ""}, win ${n(b.all.win)}%, money ${n(b.all.money)}, ${b.all.verdict}` : "none"}. This month: ${b.month?.verdict || "?"}.`).join("\n")}`);
  S.push(`WHY TRADES WON AND LOST, BY BOT:\n${Object.values(J.summary || {}).map(s => `- ${s.name}: ${s.line}`).join("\n") || "no journal yet"}`);
  S.push(`ACCOUNTS:\n${(d.money || []).map(m => `- ${m.name}: ${n(m.now)} ${m.currency} (start ${n(m.start)})${m.date ? `, ${m.date}` : ""}`).join("\n")}`);
  S.push(`RECENT CLOSED TRADES (newest first):\n${trades.filter(t => t.kind !== "open" && !named.includes(t)).slice(0, 30).map(t => tradeLine(t, false)).join("\n")}`);
  S.push(`AGENTS NOW:\n${(d.agents || []).map(a => `- ${a.name} (${a.role}): ${a.detail}`).join("\n")}\nLAST DECISIONS:\n${(d.decisions || []).slice(0, 12).map(x => `- ${x.time} ${x.account} ${x.symbol} ${x.direction} grade ${x.grade}: ${x.head} (${x.reason}) ${x.status}${x.pnlEur != null ? `, ${x.pnlEur} EUR` : ""}`).join("\n")}`);
  let out = "";
  for (const s of S) { if (out.length + s.length + 2 > max) { out += `\n\n[${S.length - S.indexOf(s)} more section(s) left out to keep this short]`; break; } out += (out ? "\n\n" : "") + s; }
  return out;
}

async function reply({ root, id, messages, desk }) {
  const [slot, ...rest] = String(id || "").split("|"), model = rest.join("|"), x = pool(root).find(p => p.on && String(p.slot) === slot);
  if (!x || !modelsOf(x).includes(model)) return { ok: false, reason: "That AI is not set up on the desk." };
  const msgs = clean(messages);
  if (msgs.at(-1)?.role !== "user") return { ok: false, reason: "Nothing to answer." };
  const words = msgs.filter(m => m.role === "user").slice(-3).map(m => m.content).join(" "); // "in chainlink trade" then "and now?" still finds Chainlink
  if (!desk) return x.say({ messages: msgs, model, system: `${SYSTEM}\n\n(The user turned off sharing the desk: you have no desk data or notes this time. Say so if asked about it.)` });
  let K = null; try { K = knowledge.get({ root }); } catch { /* the notes cannot be read: answer from the desk alone */ }
  // The search leaves out the words of talking about the notes ("what does the vault say"), which match everything.
  const query = words.replace(/\b(vault|notes?|obsidian|say|says|said|tell|told|know|knows|found|find|test|tests|tested|strategy|strategies|project|desk|what|does|did|about|think|explain|please|everything|anything)\b/gi, " ");
  // Full size first; a free tier that refuses it as too big (Groq allows about 8,000 tokens a minute) gets a short version once.
  const ask = async (deskChars, noteChars, overview) => {
    const notes = K ? K.search(query, { limit: 10, chars: noteChars }) : [];
    const said = notes.map(h => `[${h.note || h.title}] (${h.source})\n${h.text}`).join("\n\n---\n\n");
    const system = `${SYSTEM}\n\n${brief(desk, words, deskChars)}${overview ? `\n\nPROJECT OVERVIEW (vault: Trading Desk/Trading Desk):\n${K?.overview || "not readable"}` : ""}\n\nNOTES FOR THIS QUESTION (${notes.length} of ${K?.size ?? 0} passages from ${K?.notes ?? 0} vault notes, the docs, the code and the desk's memory):\n${said || "none matched"}`;
    return { ...(await x.say({ messages: msgs, model, system })), sources: notes.map(h => ({ note: h.note, title: h.title, source: h.source })) };
  };
  const r = await ask(11000, 8000, true);
  if (r.ok || !/\b(413|429)\b|too large|tokens per minute|TPM|context length|maximum context/i.test(r.reason || "")) return r;
  const s = await ask(4500, 3500, false);
  return s.ok ? { ...s, short: true } : s;
}

module.exports = { list, reply, clean, brief, tradeLine, SYSTEM };
