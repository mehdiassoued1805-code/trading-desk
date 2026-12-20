// Compares Yahoo's stored bars with Alpaca's free IEX bars. Read-only: it places no
// orders, changes no account and prints no keys. Results go to data/feed-compare.json.
//   node scripts/compare-feeds.js              the latest finished session
//   node scripts/compare-feeds.js 2026-11-05   one date
const path = require("node:path");
const { TD, ROOT, US, read } = require("./lib/deskrun");
const { writeJson } = require("./lib/store");
const alpaca = require("./lib/alpaca");

const ny = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const nyParts = sec => {
  const p = Object.fromEntries(ny.formatToParts(new Date(sec * 1000)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, mins: Number(p.hour) * 60 + Number(p.minute) };
};
const toBars = (rows, date) => TD.cleanRows(rows).rows.map(r => ({ ...nyParts(r.ts), r })).filter(x => x.date === date && x.mins >= 570 && x.mins <= 955).map(x => [x.mins, x.r.o, x.r.h, x.r.l, x.r.c, x.r.v]);
const median = l => { const s = [...l].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

(async () => {
  await alpaca.confirmPaperKey();
  console.log("Key accepted by Alpaca's paper endpoint.");
  const files = Object.fromEntries(US.map(s => [s, read(path.join(ROOT, "data", "bars", s + ".json"))]));
  const date = process.argv[2] || Object.keys(files.AAPL.days).sort().at(-1);
  const out = [];
  for (const s of US) {
    const yahoo = files[s].days[date];
    if (!yahoo) { console.log(`${s}: no Yahoo bars for ${date}`); continue; }
    const rows = await alpaca.bars(s, `${date}T00:00:00Z`, `${date}T23:59:59Z`);
    out.push({ symbol: s, ...TD.compareFeeds(yahoo, toBars(rows, date)) });
    await new Promise(r => setTimeout(r, 350));
  }
  const pick = k => median(out.map(x => x[k]).filter(x => x != null));
  const summary = { symbols: out.length, medianMissingFromB: pick("missingB"), medianCloseDiffBps: pick("medianCloseDiffBps"), medianVolumeShare: pick("volumeShare") };
  writeJson(path.join(ROOT, "data", "feed-compare.json"), { date, generated: new Date().toISOString(), a: "Yahoo stored bars", b: "Alpaca IEX", summary, symbols: out }, 1);
  console.log(`${date}: ${JSON.stringify(summary)}`);
  console.log("Saved data/feed-compare.json. Tell Claude it is done.");
})().catch(e => { console.log(`Stopped: ${e.message}`); process.exit(1); });
