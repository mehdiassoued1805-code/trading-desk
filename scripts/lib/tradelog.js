// Every closed paper trade the desk has saved, in one shape. Read only.
//   official   the four 50 EUR accounts (data/forward): decided after the session
//   mirror, gradeA, practice, focus, hl   the forward-only books (data/live/books)
//   btc        the BTC moving-average bot (btc-bot/data/state.json), measured in % not R
// A trade: { id, kind, book, market, session, setup, date, symbol, side, entry, exit, stop,
//   r, unit, notional, pnl, cur, entrySec, exitSec, exitReason, entryLimit, riskX, delayMin, regime }
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..", "..");
const read = f => JSON.parse(fs.readFileSync(f, "utf8"));
const REASON = r => (r === "stop" || r === "target" ? r : "eos");

function official(root) {
  const F = path.join(root, "data", "forward"), st = read(path.join(F, "state.json")), out = [];
  const add = (acct, setup, market, date, t, extra) => out.push({ id: `official|${acct}|${date}|${t.ticker}|${t.entryMin}`, kind: "official", book: acct, market, session: market, setup, date,
    symbol: t.ticker, side: t.side === "long" ? 1 : -1, entry: t.entry, exit: t.exit, stop: t.stop, r: t.r, unit: "R", pnl: t.pnlEur, cur: "EUR",
    entrySec: null, exitSec: null, exitReason: REASON(t.exitReason), entryLimit: false, riskX: 1, delayMin: 0, regime: null, ...extra });
  for (const [acct, days, pick] of [["crabel", st.days, d => d], ["tjr", st.tjr?.days || [], d => d.tjr]]) for (const s of days) {
    const f = path.join(F, `${s.date}.json`); if (!fs.existsSync(f)) continue;
    const file = read(f), day = pick(file);
    for (const t of day?.trades || []) add(acct, s.rules.split("|")[0], "us", s.date, t, { notional: t.shares * t.entry / file.eurusd });
  }
  for (const w of st.world || []) for (const d of w.days) for (const t of d.trades) add(w.id, w.variant.strategy, w.id, d.date, t, { notional: t.notional });
  return out;
}

function books(root) {
  const dir = path.join(root, "data", "live", "books"), out = [];
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}-.+\.json$/.test(f)).sort()) {
    for (const [key, b] of Object.entries(read(path.join(dir, f)))) {
      for (const it of Object.values(b.items)) if (it.status === "CLOSED") out.push(itemTrade(b, it, whereOf(key)));
    }
  }
  return out;
}
// Which kind of book, market and session a book key ("<account>:<policy>") stands for.
function whereOf(key) {
  const [acct, policy] = key.split(":"), hl = acct.startsWith("hl-"), session = /-(us|europe|asia)$/.exec(acct)?.[1] ?? (acct === "europe" || acct === "asia" ? acct : "us");
  return { kind: hl ? "hl" : acct.startsWith("practice-") ? "practice" : acct.startsWith("focus-") ? "focus" : policy, book: acct, market: hl ? "hl" : session, session };
}
// One closed item of a paper book (live or replayed) as a trade.
const itemTrade = (b, it, where) => ({ id: it.id, ...where, setup: it.cand.strategy || b.strategy, date: b.date,
  symbol: it.symbol, side: it.side, entry: it.entry, exit: it.exit, stop: it.plan.stop, r: it.r, unit: "R", notional: it.notional, pnl: it.pnlEur, cur: b.currency || "EUR",
  entrySec: it.entrySec, exitSec: it.exitSec, exitReason: REASON(it.exitReason), entryLimit: it.plan.entryCondition.startsWith("Limit"),
  planEntry: it.plan.entryPrice, riskX: it.riskX ?? 1, delayMin: it.delayToFillMin ?? 0, regime: b.regime?.label ?? null, entryMin: it.entryMin, exitMin: it.exitMin, signalMin: it.m, grade: it.grade });

// One row per BUY then SELL. The bot's fills already include 0.1% fee and 0.05% slippage a
// side, so its saved result is the net one; the gross result adds those back.
function btc(root) {
  const f = path.join(root, "btc-bot", "data", "state.json"), out = [];
  if (!fs.existsSync(f)) return out;
  let buy = null;
  for (const t of read(f).trades) {
    if (t.side === "BUY") { buy = t; continue; }
    if (!buy) continue;
    const cashIn = buy.qty * buy.price + buy.fee, netPct = t.pnl / cashIn * 100;
    const slip = 0.05, fees = (buy.fee + t.fee) / cashIn * 100, grossPct = netPct + fees + 2 * slip;
    out.push({ id: `btc|${buy.at}`, kind: "btc", book: "btc-bot", market: "crypto", session: "24h", setup: "sma_cross", date: new Date(t.at).toISOString().slice(0, 10),
      symbol: "BTC", side: 1, entry: buy.price, exit: t.price, stop: null, r: grossPct, unit: "%", notional: cashIn, pnl: t.pnl + cashIn * (grossPct - netPct) / 100, cur: "USD",
      entrySec: buy.at / 1000, exitSec: t.at / 1000, exitReason: "eos", entryLimit: false, riskX: 1, delayMin: 0, regime: null,
      builtIn: { spread: 0, slip: 2 * slip * 100, fees: fees * 100, funding: 0 } }); // in bps of the cash put in
    buy = null;
  }
  return out;
}

const loadTrades = (root = ROOT) => [...official(root), ...books(root), ...btc(root)];
// The user's decision of Nov 18: the live paper books (practice, Focus, Hyperliquid) are judged only on
// trades from `from` on (TD.PRACTICE.applied.from, the day the minimum stops cut costs from about 1R to
// 0.05R a trade). Earlier trades stay saved and in the cost report; the other books are untouched.
const LIVE_KINDS = ["practice", "focus", "hl"];
const judged = (trades, from) => trades.filter(t => !LIVE_KINDS.includes(t.kind) || t.date >= from);
module.exports = { LIVE_KINDS, judged, loadTrades, official, books, btc, itemTrade, whereOf };
