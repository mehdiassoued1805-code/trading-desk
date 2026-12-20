// What a paper trade would have cost: spread, extra slippage on stops, fees and taxes,
// and hourly funding on Hyperliquid perps. Nothing here changes a saved trade: costs are
// taken off when a trade is read. Rates are assumptions unless marked measured; change
// them in COSTS and every report follows. All rates are basis points (1 bp = 0.01%).
//
// One round trip pays:
//   entry  market order: half the spread + fee        limit order: fee only (maker on Hyperliquid)
//   exit   stop: half the spread + stop slippage + fee    end of session: half the spread + fee
//          target: fee only (a resting limit order; maker on Hyperliquid)
//   taxes on the buy and on the sell, and funding for every hour mark a perp was held.
// Every paper fill already moves one tick against the trade, so that is not charged twice.
// Not included: currency conversion, borrow fees on shorts, order minimums (a $1 minimum
// alone would erase a 50 EUR account), and market impact of $100k-sized orders.
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..", "..");
const DIR = path.join(ROOT, "data", "costs");

const COSTS = {
  us: { spreadBps: 2, stopSlipBps: 1, feeBps: 0, why: "Liquid US large caps at a zero-commission broker. Assumption." },
  europe: { spreadBps: 4, stopSlipBps: 2, feeBps: 5, why: "Large caps, 0.05% a side (Interactive Brokers tiered). Assumption." },
  asia: { spreadBps: 6, stopSlipBps: 2, feeBps: 8, why: "Tokyo, Hong Kong and Seoul large caps, 0.08% a side. Assumption." },
  // Hyperliquid's published schedule, tier 0, checked 2026-11-13 at hyperliquid.gitbook.io/hyperliquid-docs/trading/fees.
  // Builder-deployed (HIP-3, "xyz:") markets pay base x (1 + deployer scale), and a tenth of that in growth mode.
  hl: { stopSlipBps: 1, takerBps: 4.5, makerBps: 1.5, spreadBps: { core: 1, hip3: 5 }, why: "Fees from Hyperliquid's docs; spread and funding measured from its public data when a snapshot exists." },
};
// Transaction taxes by exchange suffix, on the buy and on the sell.
// .L: UK stamp duty 0.5% on purchases. .HK: stamp duty 0.1% each side. .KS: 0.20% on sales (2026).
// France's and Italy's taxes apply to positions held overnight, so day trades pay none.
const TAXES = { ".L": { buy: 50, sell: 0 }, ".HK": { buy: 10, sell: 10 }, ".KS": { buy: 0, sell: 20 } };

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const fileSafe = sym => sym.replace(/[^A-Za-z0-9.-]/g, "_");
const median = a => { const s = [...a].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : null; };

// Hyperliquid facts saved by scripts/fetch-costs.js. Missing files fall back to COSTS.hl.
function loadHl(dir = DIR) {
  const meta = readJson(path.join(dir, "hl-meta.json"), { symbols: {} }), spreads = {}, funding = {};
  let lines = [];
  try { lines = fs.readFileSync(path.join(dir, "hl-spreads.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)); } catch { /* no snapshot yet */ }
  for (const l of lines) for (const [s, bps] of Object.entries(l.spreads)) (spreads[s] ||= []).push(bps);
  return { meta: meta.symbols, at: meta.at ?? null, snapshots: lines.length, spread: s => median(spreads[s] || []),
    funding: s => (funding[s] ||= readJson(path.join(dir, "funding", `${fileSafe(s)}.json`), { rates: {} }).rates) };
}

function hlFees(symbol, hl) {
  const C = COSTS.hl, hip3 = symbol.includes(":"), m = hl.meta[symbol];
  const x = hip3 ? (1 + (m?.scale ?? 1)) * (m?.growth ? 0.1 : 1) : 1;
  return { taker: C.takerBps * x, maker: C.makerBps * x, spread: hl.spread(symbol) ?? (hip3 ? C.spreadBps.hip3 : C.spreadBps.core) };
}
// Funding paid (positive) or received over the hour marks inside the holding time.
function fundingBps(t, hl) {
  const rates = hl.funding(t.symbol), from = Math.floor(t.entrySec / 3600) + 1, to = Math.floor(t.exitSec / 3600);
  let bps = 0, known = true;
  for (let h = from; h <= to; h++) { const r = rates[h * 3600]; if (r == null) known = false; else bps += r * 1e4 * t.side; }
  return { bps, known };
}

// t: a trade from tradelog.js. Returns the round-trip cost in bps of the entry notional, by part.
function tradeCost(t, hl = HL()) {
  if (t.builtIn) return { ...t.builtIn, total: t.builtIn.spread + t.builtIn.slip + t.builtIn.fees + t.builtIn.funding, fundingKnown: true };
  const C = COSTS[t.market];
  if (!C) throw new Error(`no cost model for market ${t.market}`);
  const stop = t.exitReason === "stop", target = t.exitReason === "target", marketEntry = !t.entryLimit;
  let spread, fees, funding = 0, fundingKnown = true;
  if (t.market === "hl") {
    const f = hlFees(t.symbol, hl), fund = fundingBps(t, hl);
    spread = f.spread; fees = (marketEntry ? f.taker : f.maker) + (target ? f.maker : f.taker);
    funding = fund.bps; fundingKnown = fund.known;
  } else {
    const tax = Object.entries(TAXES).find(([sfx]) => t.symbol.endsWith(sfx))?.[1];
    spread = C.spreadBps; fees = 2 * C.feeBps + (tax ? tax.buy + tax.sell : 0);
  }
  const paid = spread / 2 * ((marketEntry ? 1 : 0) + (target ? 0 : 1)), slip = stop ? C.stopSlipBps : 0;
  return { spread: paid, slip, fees, funding, total: paid + slip + fees + funding, fundingKnown };
}

// The trade again with costs taken off. R falls by the cost measured against the stop distance.
function net(t, hl = HL()) {
  const c = tradeCost(t, hl), frac = c.total / 1e4;
  const costR = t.unit === "%" ? c.total / 100 : frac * t.entry / Math.abs(t.entry - t.stop);
  return { ...t, cost: c, grossR: t.r, r: t.r - costR, costR, grossPnl: t.pnl, pnl: t.pnl - frac * t.notional, costMoney: frac * t.notional };
}

let cached = null;
const HL = () => (cached ||= loadHl());

module.exports = { COSTS, TAXES, DIR, loadHl, hlFees, fundingBps, tradeCost, net, fileSafe };
