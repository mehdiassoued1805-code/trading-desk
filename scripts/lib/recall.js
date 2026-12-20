// The agents' memory recall: before an agent starts an investigation it asks what the desk already
// knows. One search over everything the desk has kept: the trial registry (every test ever run, with
// its result), the desk's standing findings below, the bots' lessons, the research inbox and ideas, and
// the council's minutes. Plain keyword scoring with rarity weights (no model, no network): the same
// question always gives the same answer, and every hit names its source so it can be checked.
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..", "..");

// What the desk has learned for certain, each tied to the trials that showed it. An investigation that
// would re-test one of these is stopped before it starts unless it is genuinely different.
const FINDINGS = [
  { id: "fast-costs", verdict: "failed", text: "Fast intraday methods on M1, M5 and M15 lose to the spread and costs; before costs they are about zero, so no filter or cost cut makes them positive.", evidence: ["exp-v", "exp-y", "exp-z", "exp-r", "exp-s"], words: "scalp scalping intraday fast m1 m5 m15 5-minute 1-minute spread cost costs fee fees quick high-frequency hft tick" },
  { id: "mtf-agree", verdict: "failed", text: "Multi-timeframe agreement (M1-H4 votes vs the 20 EMA) gives no short-term directional edge: P(up in 5 minutes) is 46-50% at every score.", evidence: ["exp-ah"], words: "multi-timeframe timeframe agreement confluence votes ema trend alignment direction" },
  { id: "tjr", verdict: "failed", text: "TJR liquidity sweep, break of structure and FVG entries are about break-even before spread and a small loss after, over 6 years of US500 and USTEC.", evidence: ["exp-u", "exp-aa", "exp-ab", "exp-ac"], words: "tjr sweep liquidity bos break structure fvg fair value gap smart money ict" },
  { id: "gold-robots", verdict: "failed", text: "Quick gold robots (grid, candle colour, flip, spammer, scalper) lose about the spread each round; with no stop the account is wiped.", evidence: ["exp-k", "exp-l", "exp-m", "exp-n", "exp-o", "exp-p", "exp-r", "exp-s", "exp-ag"], words: "gold xauusd grid candle colour color spammer scalper martingale no stop round robot" },
  { id: "seller-hit-rate", verdict: "failed", text: "A seller's hit rate means nothing until it beats random levels of the same width: the 89% zones were respected 91% of the time when random.", evidence: ["exp-g", "exp-h"], words: "zones zone indicator accuracy hit rate respected levels support resistance tiktok seller" },
  { id: "skip-rules", verdict: "failed", text: "Learned skip rules and spread filters cut losses but create no edge: what remains still loses.", evidence: ["alerts", "exp-z"], words: "filter skip rules learned lessons avoid spread filter cut losses" },
  { id: "vwap-fade", verdict: "failed", text: "Session VWAP band fades lose before costs on index CFDs and gold.", evidence: ["exp-x"], words: "vwap band bands fade volume profile mean reversion intraday" },
  { id: "orderflow", verdict: "failed", text: "Order flow rules on BTC candles (absorption, delta divergence, delta momentum) lose after fees.", evidence: ["exp-of"], words: "order flow delta absorption divergence taker volume btc bitcoin footprint" },
  { id: "orb", verdict: "failed", text: "Opening-range breakouts on US500 lose about the spread over 4 years.", evidence: ["exp-k|"], words: "opening range breakout orb crabel first 15 minutes" },
  { id: "stock-cfd-rsi2", verdict: "failed", text: "RSI(2) on stock CFDs: the wide spread and swap take more than the pullback earns.", evidence: ["exp-ad"], words: "rsi2 rsi stocks stock cfd single stocks pullback" },
  { id: "slow-survivors", verdict: "open", text: "Only slow rules survived costs in replay: RSI(2) on 7 index CFDs (daily) and the gold hourly breakout. Both are in forward tests; neither is proven.", evidence: ["exp-w|rsi2", "exp-y", "exp-q"], words: "rsi2 rsi daily d1 index indices hourly breakout trend slow swing forward" },
  { id: "kronos", verdict: "failed", text: "The Kronos forecast model called 5-session direction worse than always-up (38/80 vs 47/80).", evidence: ["kronos"], words: "kronos forecast model neural prediction deep learning transformer" },
];

const STOP = new Set("a an and are as at be by for from has have in into is it its of on or that the their this to was were with without not no than then over under per each one two its about after before".split(" "));
const words = s => String(s || "").toLowerCase().replace(/[^a-z0-9$%.\- ]+/g, " ").split(/\s+/).map(w => w.replace(/^[.\-]+|[.\-]+$/g, "")).filter(w => w.length > 1 && !STOP.has(w));

// A registry result in one word: passed, failed or open (no result, or a result without a verdict).
function outcome(r) {
  if (!r) return "open";
  if (r.pass === true || r.promising === true || r.status === "PASS") return "passed";
  if (r.pass === false || r.promising === false || r.status === "FAIL") return "failed";
  const m = r.mean ?? r.avg ?? r.avgR ?? r.avgPct;
  return typeof m === "number" && (r.n ?? r.trades ?? 0) >= 100 && m <= 0 ? "failed" : "open";
}

const J = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
// Every document the desk keeps, as { kind, id, title, text, outcome, source }.
function corpus(root = ROOT) {
  const docs = FINDINGS.map(f => ({ kind: "finding", id: f.id, title: f.text, text: `${f.text} ${f.words}`, outcome: f.verdict, source: `trials ${f.evidence.join(", ")}` }));
  const reg = path.join(root, "data", "registry", "trials.jsonl"), rows = new Map();
  try { for (const l of fs.readFileSync(reg, "utf8").split("\n")) { if (!l.trim()) continue; try { const r = JSON.parse(l); rows.set(r.id, { ...rows.get(r.id), ...r }); } catch { /* torn line */ } } } catch { /* no registry */ }
  for (const t of rows.values()) docs.push({ kind: "trial", id: t.id, title: t.id, text: `${t.id} ${t.family} ${t.hypothesis || ""} ${t.rule || ""}`, outcome: outcome(t.result), source: "data/registry/trials.jsonl", at: t.resultAt || t.registeredAt });
  const mem = J(path.join(root, "data", "memory", "bots.json"));
  for (const b of Object.values(mem?.bots || {})) for (const l of b.lessons || []) docs.push({ kind: "lesson", id: `${b.id}:${l.text.slice(0, 40)}`, title: `${b.name}: ${l.text}`, text: `${b.name} ${b.id} lesson ${l.text}`, outcome: "open", source: `vault Trading Desk/Bots/${b.name}` });
  const R = J(path.join(root, "data", "memory", "research.json"));
  for (const p of R?.inbox || []) docs.push({ kind: "paper", id: p.id, title: p.title, text: `${p.title} ${p.summary} ${(p.tags || []).join(" ")}`, outcome: "open", source: p.link });
  for (const i of R?.ideas || []) docs.push({ kind: "idea", id: i.title, title: i.title, text: `${i.title} ${i.why} ${i.source}`, outcome: /fail|did not pass/i.test(i.status) ? "failed" : "open", source: "Ideas.md" });
  const C = J(path.join(root, "data", "live", "council.json"));
  for (const m of C?.meetings || []) for (const x of m.motions || []) docs.push({ kind: "council", id: `${m.date}:${x.text}`, title: `${m.date}: ${x.text} (${x.passed ? "passed" : "not passed"})`, text: `${x.text} ${x.why}`, outcome: "open", source: "Council.md" });
  return docs;
}

// An index over a corpus: search(query, { limit, kinds }) -> hits [{ ...doc, score }], best first.
function index(docs) {
  const tf = docs.map(d => { const c = {}; for (const w of words(d.text)) c[w] = (c[w] || 0) + 1; return c; }), df = {};
  for (const c of tf) for (const w of Object.keys(c)) df[w] = (df[w] || 0) + 1;
  const N = docs.length, idf = w => Math.log(1 + N / (df[w] || 0.5));
  const lens = tf.map(c => Object.values(c).reduce((s, v) => s + v, 0)), avg = lens.reduce((s, v) => s + v, 0) / (N || 1);
  function search(query, { limit = 8, kinds = null, min = 1.5 } = {}) {
    const q = [...new Set(words(query))], out = [];
    docs.forEach((d, i) => {
      if (kinds && !kinds.includes(d.kind)) return;
      let s = 0, matched = 0;
      for (const w of q) if (tf[i][w]) matched++, s += idf(w) * (tf[i][w] * 2.2) / (tf[i][w] + 1.2 * (0.25 + 0.75 * lens[i] / avg)); // BM25
      if (d.kind === "finding") s *= 1.5; // standing findings first: they summarise many trials
      if (s >= min) out.push({ ...d, score: +s.toFixed(2), matched });
    });
    return out.sort((a, b) => b.score - a.score).slice(0, limit);
  }
  return { search, size: N };
}

// Has the desk already tested this? The standing findings and trials that match, and a verdict:
// "known failure" when a failed finding matches strongly, "tested before" when trials do, else "new".
function prior(idx, text) {
  const hits = idx.search(text, { limit: 12 }), F = hits.filter(h => h.kind === "finding"), T = hits.filter(h => h.kind === "trial");
  const failed = F.find(f => f.outcome === "failed" && f.score >= 6 && f.matched >= 2); // one shared word is not the same idea
  const verdict = failed ? "known failure" : T.filter(t => t.score >= 6).length >= 2 ? "tested before" : "new";
  return { verdict, finding: failed || F[0] || null, trials: T.slice(0, 5).map(t => ({ id: t.id, outcome: t.outcome, score: t.score })), hits };
}

module.exports = { FINDINGS, corpus, index, prior, outcome, words };
