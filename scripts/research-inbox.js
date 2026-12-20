// The Researcher: once a day, the newest trading papers on arXiv (q-fin TR, PM, ST) go into the vault's
// research inbox, tagged by topic and by the bots and mistakes they could speak to. Run by live.js; by hand:
//   node scripts/research-inbox.js
// Fetched text is untrusted data: it is shortened, stripped of links and markup, and shown, never acted
// on. Nothing here changes a bot. An idea worth trying goes to data/memory/ideas.json by a person (or from
// a research report), and from there to a registered trial before any test (research note
// learning_from_mistakes.md: published effects shrink by about half after publication).
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, ".."), DIR = path.join(ROOT, "data", "memory"), VAULT = path.join(ROOT, "vault"), OUT = path.join(VAULT, "Trading Desk", "Research");
const URL_ = "https://export.arxiv.org/api/query?search_query=cat:q-fin.TR+OR+cat:q-fin.PM+OR+cat:q-fin.ST&sortBy=submittedDate&sortOrder=descending&max_results=80";
// topic -> words that mark it; bots and mistakes each topic can speak to.
const TOPICS = {
  "costs": { re: /transaction cost|slippage|spread|market impact|execution cost|fees/i, mistakes: ["scratch: lost about the costs"] },
  "momentum / trend": { re: /momentum|trend[- ]follow|time[- ]series momentum|breakout/i, bots: ["trend", "breakout"] },
  "mean reversion": { re: /mean[- ]revers|reversal|overreaction|pairs trading|cointegrat|statistical arbitrage/i, bots: ["rsi2"] },
  "intraday": { re: /intraday|high[- ]frequency|order flow|limit order book|microstructure/i, bots: ["alerts", "goldgrid", "goldbuttons"], mistakes: ["stopped within 15 minutes"] },
  "crypto": { re: /crypto|bitcoin|ethereum|defi|memecoin|perpetual|funding rate/i, bots: ["copy", "cryptomom"] },
  "gold / commodities": { re: /\bgold\b|commodit|precious metal/i, bots: ["goldgrid", "goldbuttons", "breakout"] },
  "forex": { re: /foreign exchange|\bfx\b|currenc|carry trade|fixing/i, bots: ["trend"] },
  "risk / sizing": { re: /drawdown|position siz|kelly|risk management|stop[- ]loss|volatility target/i, mistakes: ["stop out: the account ran out of margin", "account wiped: no stop", "stop loss hit"] },
  "backtest overfitting": { re: /overfit|data snooping|multiple testing|deflated|false discover|look-ahead|lookahead/i },
  "AI agents": { re: /large language model|\bLLM\b|agent|reinforcement learning|deep learning|transformer/i },
};
const clean = s => String(s || "").replace(/<[^>]*>/g, " ").replace(/\[\[|\]\]|[`*#|>]/g, " ").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
const tag = s => Object.entries(TOPICS).filter(([, t]) => t.re.test(s)).map(([k]) => k);

// Atom entries -> { id, title, link, published, summary, tags, bots, mistakes }. Plain regex: arXiv's feed is regular.
function parse(xml) {
  return [...String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
    const get = k => (e.match(new RegExp(`<${k}[^>]*>([\\s\\S]*?)</${k}>`)) || [])[1] || "";
    const link = ((e.match(/<id>https?:\/\/arxiv\.org\/abs\/([^<\s]+)<\/id>/) || [])[1] || "").replace(/^(.+)$/, "https://arxiv.org/abs/$1"), title = clean(get("title")).slice(0, 200), summary = clean(get("summary")).slice(0, 600);
    const tags = tag(`${title} ${summary}`);
    return { id: link.split("/abs/")[1] || title, title, link, published: get("published").slice(0, 10), summary, tags,
      bots: [...new Set(tags.flatMap(t => TOPICS[t].bots || []))], mistakes: [...new Set(tags.flatMap(t => TOPICS[t].mistakes || []))] };
  }).filter(p => p.title && /^https:\/\/arxiv\.org\/abs\//.test(p.link));
}

function inboxNote(date, papers) {
  const L = ["---", "type: research-inbox", `date: ${date}`, `papers: ${papers.length}`, "tags: [trading-desk, td/research]", "---", "", `# Research inbox · ${date}`, "",
    "[[Trading Desk]] · [[Ideas]] · [[Bots]] · the newest trading papers on arXiv, tagged by the Researcher. Untrusted text, shown as found: nothing here changes a bot. A paper worth testing becomes an idea, then a registered trial.", ""];
  for (const p of papers) L.push(`### [${p.title}](${p.link})`, `${p.published} · ${p.tags.join(", ") || "untagged"}${p.bots.length ? ` · could speak to: ${p.bots.join(", ")}` : ""}`, "", `> ${p.summary.split(/(?<=\.)\s/).slice(0, 2).join(" ")}`, "");
  return L.join("\n");
}
function ideasNote(ideas) {
  const L = ["---", "type: research-ideas", `updated: ${new Date().toISOString().slice(0, 10)}`, "tags: [trading-desk, td/research]", "---", "", "# Ideas", "",
    "[[Trading Desk]] · [[Bots]] · [[Lessons]] · bot ideas from research, each on its way from idea to a registered test. Status: idea → registered → backtest → month test → verdict.", "",
    "| Idea | Status | Source | Why | Trial |", "|---|---|---|---|---|", ...ideas.map(i => `| ${i.title} | ${i.status} | ${clean(i.source)} | ${clean(i.why)} | ${i.trial || "—"} |`), ""];
  return L.join("\n");
}

async function run({ fetchImpl = fetch, write = true } = {}) {
  const date = new Date().toISOString().slice(0, 10), file = path.join(DIR, "research.json");
  let R = {}; try { R = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* first run */ }
  let ideas = []; try { ideas = JSON.parse(fs.readFileSync(path.join(DIR, "ideas.json"), "utf8")); } catch { /* none yet */ }
  if (R.fetchedOn !== date) {
    const r = await fetchImpl(URL_, { headers: { "user-agent": "trading-desk-research/1.0" }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`arXiv answered ${r.status}`);
    const seen = new Set((R.inbox || []).map(p => p.id)), fresh = parse(await r.text()).filter(p => !seen.has(p.id));
    R = { fetchedOn: date, inbox: [...fresh, ...(R.inbox || [])].slice(0, 400), fresh: fresh.length };
    if (write && fresh.length && fs.existsSync(path.join(VAULT, ".obsidian"))) { fs.mkdirSync(path.join(OUT, "Inbox"), { recursive: true }); fs.writeFileSync(path.join(OUT, "Inbox", `${date}.md`), inboxNote(date, fresh)); }
  }
  R.ideas = ideas;
  if (write) {
    fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(file, JSON.stringify(R, null, 1));
    if (fs.existsSync(path.join(VAULT, ".obsidian"))) {
      fs.mkdirSync(path.join(OUT, "Reports"), { recursive: true }); fs.writeFileSync(path.join(OUT, "Ideas.md"), ideasNote(ideas));
      // The deep-research reports (reports/) mirrored into the vault; the original stays the one to edit.
      const REPORTS = path.join(ROOT, "reports");
      for (const f of fs.existsSync(REPORTS) ? fs.readdirSync(REPORTS).filter(f => f.endsWith(".md")) : []) {
        const text = `---\ntype: research-report\nsource: "reports/${f}"\ntags: [trading-desk, td/research]\n---\n\n[[Trading Desk]] · [[Ideas]] · [[Bots]] · copied from reports/; edit the original there.\n\n${fs.readFileSync(path.join(REPORTS, f), "utf8")}`, dst = path.join(OUT, "Reports", f);
        if (!fs.existsSync(dst) || fs.readFileSync(dst, "utf8") !== text) fs.writeFileSync(dst, text);
      }
    }
  }
  return R;
}

module.exports = { run, parse, tag };
if (require.main === module) run().then(R => console.log(`research inbox: ${R.fresh ?? 0} new papers, ${R.inbox.length} kept, ${R.ideas.length} ideas`)).catch(e => { console.log(`research inbox: ${e.message}`); process.exitCode = 1; });
