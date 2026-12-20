// Saves what Hyperliquid publicly reports about the desk's markets, for the cost model:
//   data/costs/hl-meta.json       each builder market's fee scale and growth mode
//   data/costs/hl-spreads.jsonl   one line per run: the bid-ask spread of every market, in bps
//   data/costs/funding/<sym>.json hourly funding rates, merged so history grows
// Public info endpoint only: no key, no account, no order. Safe to repeat.
//   node scripts/fetch-costs.js
const fs = require("node:fs");
const path = require("node:path");
const hl = require("./lib/hyperliquid");
const { DIR, fileSafe } = require("./lib/costs");
const { writeJson } = require("./lib/store");

const post = async body => {
  const r = await fetch(hl.INFO, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Hyperliquid answered HTTP ${r.status}`);
  return r.json();
};
const wait = ms => new Promise(r => setTimeout(r, ms));
const SINCE = Date.parse("2026-11-05T00:00:00Z"); // the first Hyperliquid book ran on Nov 6
// Best bid to best ask, in bps of the mid price. null when the book is empty or crossed.
const spreadBps = ([bids, asks]) => { const bid = +bids?.[0]?.px, ask = +asks?.[0]?.px; return bid > 0 && ask > bid ? Math.round((ask - bid) / ((ask + bid) / 2) * 1e6) / 100 : null; };
// Funding settles on the hour: key each rate by its hour mark in seconds.
const mergeFunding = (rates, rows) => { for (const r of rows) rates[Math.round(r.time / 3600000) * 3600] = +r.fundingRate; return rates; };

async function main() {
  fs.mkdirSync(path.join(DIR, "funding"), { recursive: true });
  const symbols = hl.symbolsAll(), now = Date.now(), failed = [];

  const meta = await post({ type: "meta", dex: "xyz" });
  const info = Object.fromEntries(meta.universe.filter(u => symbols.includes(u.name)).map(u => [u.name, { scale: +u.deployerFeeScale, growth: u.growthMode === "enabled" }]));
  writeJson(path.join(DIR, "hl-meta.json"), { at: new Date(now).toISOString(), source: "POST api.hyperliquid.xyz/info {type:'meta',dex:'xyz'}", symbols: info }, 1);

  const spreads = {};
  for (const sym of symbols) {
    try {
      const bps = spreadBps((await post({ type: "l2Book", coin: sym })).levels);
      if (bps != null) spreads[sym] = bps;
    } catch (e) { failed.push(`${sym} book: ${e.message}`); }
    await wait(150);
  }
  fs.appendFileSync(path.join(DIR, "hl-spreads.jsonl"), JSON.stringify({ at: new Date(now).toISOString(), spreads }) + "\n");

  for (const sym of symbols) {
    const f = path.join(DIR, "funding", `${fileSafe(sym)}.json`);
    let old = { symbol: sym, rates: {} };
    try { old = JSON.parse(fs.readFileSync(f, "utf8")); } catch { /* first run */ }
    let from = Math.max(SINCE, ...Object.keys(old.rates).map(s => s * 1000 + 1));
    try {
      for (;;) { // the endpoint serves 500 rows a call
        const rows = await post({ type: "fundingHistory", coin: sym, startTime: from, endTime: now });
        mergeFunding(old.rates, rows);
        if (rows.length < 500) break;
        from = rows.at(-1).time + 1; await wait(150);
      }
      writeJson(f, old, 0);
    } catch (e) { failed.push(`${sym} funding: ${e.message}`); }
    await wait(150);
  }
  console.log(`costs: ${Object.keys(info).length} builder markets, ${Object.keys(spreads).length} spreads, funding for ${symbols.length - failed.filter(x => x.includes("funding")).length} of ${symbols.length} markets${failed.length ? `; failed: ${failed.join("; ")}` : ""}`);
}

module.exports = { spreadBps, mergeFunding };
if (require.main === module) main().catch(e => { console.log(`costs: skipped (${e.message})`); process.exitCode = 1; });
