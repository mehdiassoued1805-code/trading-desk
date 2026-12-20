// My Practice's AI coach (POST /practice/coach from app/practicecoach.js). One of the desk's free AI keys reads
// what the practice page already shows (TDPractice.snapshot: the chart, your plan, the setups, the scanner,
// your drawings, your recent actions and your journal) and sends 1 to 3 short notes. Advice only: nothing here
// can place an order, and the AI sees no key, account or file.
const llm = require("./llm");

const SYSTEM = [
  "You are a trading coach watching one person practise on a paper-trading page (no real money). You get a JSON snapshot of what their page shows right now and what they did in the last minutes.",
  "Write 1 to 3 short notes that help them practise better right now: which chart or ticker deserves a look and why, what their plan or drawing is missing, a risk rule they are breaking, or a habit their journal shows.",
  "Rules: use only the numbers in the snapshot and never invent a price, level or record. A record under 20 trades is too few to trust; say so if you lean on one. No setup on this desk has passed its evidence test, so never promise a win. Each note is at most 2 sentences.",
  "Do not repeat a note listed in alreadySaid. If nothing useful is new, send one note that says what to watch next.",
  'Reply with one JSON object only: {"notes":[{"title":"under 8 words","text":"1-2 sentences","tone":"info|warn|good","look":{"sym":"a ticker from tickers","tf":"1m|5m|15m"} or null}]}',
].join("\n");

const MIN_GAP = 60000;
let last = 0;

// The model's reply, kept only in the shape the page draws: 3 notes at most, plain text, a ticker the session has.
function clean(v, tickers) {
  const notes = Array.isArray(v?.notes) ? v.notes : [];
  return notes.map(n => ({
    title: String(n?.title ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
    text: String(n?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 500),
    tone: ["info", "warn", "good"].includes(n?.tone) ? n.tone : "info",
    look: tickers.includes(n?.look?.sym) ? { sym: n.look.sym, tf: ["1m", "5m", "15m"].includes(n.look.tf) ? n.look.tf : null } : null,
  })).filter(n => n.title && n.text).slice(0, 3);
}

// The snapshot is cut to about 6,000 characters (Groq's free tier allows ~8k tokens a minute): the longest lists go first.
function fit(snap, max = 6000) {
  const s = JSON.parse(JSON.stringify(snap));
  for (const k of ["activity", "drawings", "otherTickers", "setupsHere", "lastClosed", "alreadySaid"]) {
    while (JSON.stringify(s).length > max && Array.isArray(s[k]) && s[k].length) s[k].shift();
  }
  const t = JSON.stringify(s);
  return t.length > max ? t.slice(0, max) : t;
}

async function coach({ root, snap, now = Date.now(), create = llm.create }) {
  if (!snap || typeof snap !== "object" || !snap.chart?.sym) return { ok: false, reason: "Nothing on the chart yet." };
  if (now - last < MIN_GAP) return { ok: false, reason: "The coach answered under a minute ago." };
  last = now;
  const tickers = Array.isArray(snap.tickers) ? snap.tickers.map(String) : [];
  const L = create({ root }), left = x => 1 - x.used() / x.capCalls;
  const keys = (L.pool || [L]).filter(x => x.on).sort((a, b) => left(b) - left(a));
  if (!keys.length) return { ok: false, reason: "No AI key is set up on the desk." };
  const user = `The practice page now:\n${fit(snap)}`;
  let why = "";
  for (const x of keys.slice(0, 3)) {
    const r = await x.say({ messages: [{ role: "user", content: user }], model: x.routes.analysis?.model, system: SYSTEM, maxTokens: 700 });
    if (!r.ok) { why = r.reason || why; continue; }
    const notes = clean(llm.parseJson(r.text), tickers);
    if (notes.length) return { ok: true, notes, provider: r.provider || x.provider, model: r.model || x.routes.analysis?.model };
    why = "its reply had no usable note";
  }
  return { ok: false, reason: `The AIs did not answer (${why || "no reply"}).` };
}

module.exports = { coach, clean, fit, SYSTEM };
