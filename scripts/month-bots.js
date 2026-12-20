// The month's new bots (from the Dec 1 research; backtests in experiments ae and af): paper forward tests on
// live prices from 2026-12-01, rebuilt from the bars every hour by live.js (so a missed hour loses nothing).
// Nothing is ordered anywhere. It did not pass its backtest; it runs because the user asked to test
// new bot ideas for a month, and each month is scored like every other bot (scripts/bot-memory.js).
// (FX fix reversal and Gotobi were deleted on Dec 2 at the user's request: neither passed.)
//   cryptomom  weekly long top fifth / short bottom fifth of 30 coin perpetuals by 14-day return
//   funding    long BTC/ETH/SOL perps 24 h after funding in its past 90 days' bottom tenth (exp-au)
//   node scripts/month-bots.js
const fs = require("node:fs");
const path = require("node:path");
const C = require("./experiment-cryptomom");
const ROOT = path.join(__dirname, ".."), DIR = path.join(ROOT, "data", "month");
const START = Date.UTC(2026, 11, 1) / 1000;

const save = (id, trades, note) => { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(path.join(DIR, `${id}.json`), JSON.stringify({ updated: new Date().toISOString(), note, trades }, null, 1)); };

// The coins are fixed on the first run (2026-12-01) so the month cannot pick its winners afterwards.
async function crypto() {
  const uf = path.join(DIR, "cryptomom-universe.json");
  let U; try { U = JSON.parse(fs.readFileSync(uf, "utf8")); } catch { U = { at: new Date().toISOString(), syms: (await C.load()).syms }; fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(uf, JSON.stringify(U)); }
  const closes = {};
  for (const s of U.syms) {
    const r = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${s}&interval=1d&limit=60`, { signal: AbortSignal.timeout(30000) });
    if (r.ok) closes[s] = (await r.json()).map(k => [Math.floor(k[0] / 1000), +k[4]]);
    await new Promise(z => setTimeout(z, 120));
  }
  const W = C.weeks(closes, START).map(w => ({ t: w.t, out: w.t + 7 * 86400, sym: "30-coin basket", side: 1, pct: +w.r.toFixed(4), money: null, exit: "weekly rebalance", comment: `long ${w.longs.join(" ")} · short ${w.shorts.join(" ")}` }));
  save("cryptomom", W, "paper forward test; backtest exp-af did not pass");
}

// Low-funding long (experiment au, did not pass; added Dec 5 with the Crypto page): the same rule on live prints from Dec 1.
async function funding() {
  const F = require("./experiment-funding"), all = [];
  for (const s of F.SYMS) {
    const { fund, open } = await F.load(s);
    all.push(...F.trades(fund, open, START * 1000).map(t => ({ t: t.t, out: t.out, sym: s, side: 1, pct: +t.r.toFixed(4), money: null, exit: "24 h", comment: `funding ${(t.rate * 100).toFixed(4)}% <= cut ${(t.cut * 100).toFixed(4)}%; costs ${t.cost.toFixed(3)}%` })));
  }
  save("funding", all.sort((a, b) => a.t - b.t), "paper forward test; backtest exp-au did not pass");
}

async function run() {
  const out = {};
  for (const [k, fn] of [["crypto", crypto], ["funding", funding]]) { try { await fn(); out[k] = "ok"; } catch (e) { out[k] = e.message; } }
  return out;
}
module.exports = { run };
if (require.main === module) run().then(o => console.log(`month bots: ${JSON.stringify(o)}`));
