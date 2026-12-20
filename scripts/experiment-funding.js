// Experiment au (Dec 5, from the AXON spec review): buy a Binance perpetual for 24 hours after its funding rate falls into the
// bottom tenth of its own past 90 days. The quick check that day used cut-offs from the whole sample (look-ahead) and
// showed +0.40% a trade on BTC (t 1.8); this is the honest version: each cut-off comes from the 270 prints before the signal.
// Entry at the funding hour's open, exit 24 h later at that hour's open, one trade at a time per coin. Costs: taker fee
// 0.05% a side, plus the funding paid (or received) at the two prints inside the hold.
//   node scripts/experiment-funding.js        (downloads once into data/funding/, then only what is new)
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./registry");
const { verdict } = require("./experiment-2y");
const M = require("./lib/cryptomath");
const SYMS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"], DIR = path.join(__dirname, "..", "data", "funding"), FROM = Date.UTC(2020, 0, 1), WINDOW = 270, FEE = 0.05, H = 36e5;
const TRIAL = {
  family: "experiment",
  hypothesis: "After a Binance USD-M perpetual's funding print falls into the bottom tenth of its own previous 270 prints (90 days, known at the time), holding it long for 24 hours earns more than the taker fees and the funding paid.",
  rule: "scripts/experiment-funding.js: at each print <= the 10th percentile of the 270 prints before it, buy at that hour's open and sell 24 h later at that hour's open; one trade at a time per coin; funding at the prints inside the hold; 0.05% fee a side. BTCUSDT, ETHUSDT, SOLUSDT from 2020.",
  metric: "Net % a trade, older and newer half by entry time, with t.",
  threshold: "Promising only if both halves have 100+ trades and a mean above 0 and the newer half's t is 2 or more (experiment-2y verdict). Three cells.",
};

// fund: [{ t (ms), r }] in time order; open: Map(hour ms -> open price). Trades from `from` (ms) on.
function trades(fund, open, from = 0) {
  const r = fund.map(f => f.r), out = [];
  let busy = 0;
  for (let i = WINDOW; i < fund.length; i++) {
    const t = Math.floor(fund[i].t / H) * H;
    if (t < from || t < busy) continue;
    const cut = M.pastQuantile(r, i, WINDOW, 0.1);
    if (r[i] > cut) continue;
    const a = open.get(t), b = open.get(t + 24 * H);
    if (!a || !b) continue;
    const paid = fund.slice(i + 1).filter(f => f.t < t + 24 * H).reduce((s, f) => s + f.r, 0) * 100; // a long pays positive funding
    const gross = (b / a - 1) * 100, cost = 2 * FEE + paid;
    out.push({ t: t / 1000, out: (t + 24 * H) / 1000, r: gross - cost, gross, cost, rate: r[i], cut });
    busy = t + 24 * H;
  }
  return out;
}

async function getJson(url) { const r = await fetch(url, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`Binance answered ${r.status}`); return r.json(); }
async function load(sym, from = FROM) {
  const f = path.join(DIR, `${sym}.json`);
  let d = { fund: [], bars: [] }; try { d = JSON.parse(fs.readFileSync(f, "utf8")); } catch {}
  for (let s = d.fund.length ? d.fund.at(-1).t + 1 : from; ;) { const rows = await getJson(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${sym}&limit=1000&startTime=${s}`); d.fund.push(...rows.map(x => ({ t: x.fundingTime, r: +x.fundingRate }))); if (rows.length < 1000) break; s = rows.at(-1).fundingTime + 1; }
  for (let s = d.bars.length ? d.bars.at(-1)[0] + H : from; ;) { const rows = (await getJson(`https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=1h&limit=1500&startTime=${s}`)).filter(k => k[6] < Date.now()); d.bars.push(...rows.map(k => [k[0], +k[1]])); if (rows.length < 1500) break; s = rows.at(-1)[0] + H; await new Promise(z => setTimeout(z, 150)); }
  fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(f, JSON.stringify(d));
  return { fund: d.fund, open: new Map(d.bars) };
}

async function main() {
  for (const s of SYMS) registry.register({ id: `exp-au|${s}`, ...TRIAL });
  const out = { ran: new Date().toISOString(), cells: {} };
  for (const s of SYMS) {
    const { fund, open } = await load(s), tr = trades(fund, open), v = verdict(tr), years = {};
    for (const t of tr) (years[new Date(t.t * 1000).getUTCFullYear()] ||= []).push(t.r);
    out.cells[`exp-au|${s}`] = { ...v, gross: +(tr.reduce((a, x) => a + x.gross, 0) / tr.length).toFixed(3), cost: +(tr.reduce((a, x) => a + x.cost, 0) / tr.length).toFixed(3), perYear: Object.fromEntries(Object.entries(years).map(([y, a]) => [y, +(a.reduce((p, x) => p + x, 0) / a.length).toFixed(3)])), from: new Date(fund[0].t).toISOString().slice(0, 10) };
    registry.record(`exp-au|${s}`, { n: v.all.n, avg: v.all.avg, t: v.all.t, promising: v.promising });
    console.log(s, JSON.stringify(out.cells[`exp-au|${s}`]));
  }
  fs.writeFileSync(path.join(__dirname, "..", "data", "shadow", "exp-au.json"), JSON.stringify(out, null, 1));
}
module.exports = { trades, load, SYMS, WINDOW };
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
