// Capitol Watch: the stock trades members of the House disclose under the STOCK Act (periodic transaction reports),
// what they buy and what they sell. Read from the House Clerk's own filings by the trader-pelosi skill's ptr.py
// (index of every filing, then each PDF through pdftotext). capitoltrades.com shows the same filings but puts a
// bot check in front of its pages, so it is not scraped. Senate reports are not covered yet.
// A filing comes 5-45 days after the trade: display only, never a signal by itself.
//   node scripts/capitol.js          new filings since the last run (the first run reads the last 45 days)
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { writeJson } = require("./lib/store");

const ROOT = path.join(__dirname, "..");
const DIR = path.join(ROOT, "data", "capitol");
const FILE = path.join(DIR, "trades.json");
const PTR = process.env.PTR_PY || path.join(os.homedir(), ".claude", "skills", "trader-pelosi", "ptr.py");
const PDFTOTEXT = "C:\\Program Files\\Git\\ucrt64\\bin"; // Git for Windows ships pdftotext here
const KEEP = 300; // filings kept

// One row per trade, newest filing first: who, buy or sell, what, how much, when, how late.
const trades = filings => filings.flatMap(f => (f.rows || []).map(r => ({
  filed: f.filed, seen: f.seen ?? null, name: f.name, district: f.district, url: f.url, owner: r.owner_name, side: r.type_name, ticker: r.ticker,
  asset: r.asset, amount: r.amount, date: r.date, days: r.days_to_disclose ?? null, option: r.option ?? null,
})));

// New reports first, one per filing, the newest KEEP. seen: when Capitol Watch first read it (the feed's time).
function merge(old, reports, seen = new Date().toISOString()) {
  const fresh = reports.map(x => ({ doc_id: x.filing.doc_id, name: x.filing.name, district: x.filing.district, filed: x.filing.filed, seen, url: x.filing.url, rows: x.report?.rows ?? null }));
  const ids = new Set(fresh.map(f => f.doc_id));
  return [...fresh, ...old.filter(f => !ids.has(f.doc_id))].sort((a, b) => (b.filed || "").localeCompare(a.filed || "")).slice(0, KEEP);
}

function run() {
  if (!fs.existsSync(PTR)) { console.log(`Capitol Watch: ${PTR} not found (the trader-pelosi skill), nothing read.`); return; }
  const env = { ...process.env, PATH: fs.existsSync(PDFTOTEXT) ? `${PDFTOTEXT}${path.delimiter}${process.env.PATH}` : process.env.PATH };
  const args = ["-3", PTR, "new", "--read", "--json", "--state", path.join(DIR, "state.json"), "--pdf-dir", path.join(DIR, "pdfs")];
  execFile("py", args, { env, timeout: 900000, maxBuffer: 256 << 20 }, (e, out, err) => {
    let j; try { j = JSON.parse(out); } catch { console.log(`Capitol Watch: no answer from ptr.py: ${(err || e?.message || "").trim().slice(0, 300)}`); process.exitCode = 1; return; }
    let old = []; try { old = JSON.parse(fs.readFileSync(FILE, "utf8")).filings || []; } catch { /* first run */ }
    const filings = merge(old, j.reports);
    writeJson(FILE, { at: new Date().toISOString(), source: "House Clerk periodic transaction reports", filings });
    const T = trades(filings.filter(f => j.reports.some(x => x.filing.doc_id === f.doc_id)));
    console.log(`Capitol Watch: ${j.reports.length} new filings, ${T.length} trades (${T.filter(t => t.side === "purchase").length} buys, ${T.filter(t => /sale/.test(t.side)).length} sells).`);
    for (const t of T.filter(t => t.ticker).slice(0, 15)) console.log(`  ${t.name} (${t.district}) ${t.side} ${t.ticker} ${t.amount}, traded ${t.date}, filed ${t.filed}`);
  });
}

if (require.main === module) run();
module.exports = { trades, merge };
