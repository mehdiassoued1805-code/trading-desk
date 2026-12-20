// node --test tests/   The champion's €50 paper day keeps the Risk Manager's rules.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
if (!fs.existsSync(path.join(ROOT, "data", "bars", "SPY.json"))) return void test("needs downloaded price data (see README)", { skip: true }, () => {});
for (const f of ["core", "indicators", "agents", "session", "coach", "strategies", "forward"]) require(path.join(ROOT, "src", f + ".js"));
const TD = globalThis.TD;

const TICKERS = ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "NFLX", "AVGO", "JPM", "BAC", "XOM", "PLTR", "COIN", "UBER", "MU", "INTC", "SMCI", "MARA"];
const market = Object.fromEntries(["SPY", ...TICKERS].map(s => [s, JSON.parse(fs.readFileSync(path.join(ROOT, "data", "bars", s + ".json"), "utf8"))]));
const variant = { strategy: "crabel_orb", targetR: null, longOnly: false, window: "day", trend: false };

test("Never more than 3 positions open, never two in one ticker, 1% risk sizing", () => {
  for (const date of TD.replayableDates(market).slice(-10)) {
    const r = TD.championDay({ market, date, watchlist: TICKERS, variant, equityEur: 50, eurusd: 1.1 });
    for (const t of r.trades) {
      const open = r.trades.filter(o => o.entryMin <= t.entryMin && o.exitMin >= t.entryMin);
      assert.ok(open.length <= 3, `${date} ${t.ticker} ${t.entryTime}: ${open.length} open`);
      assert.equal(open.filter(o => o.ticker === t.ticker).length, 1);
      const riskEur = t.shares * Math.abs(t.entry - t.stop) / 1.1;
      assert.ok(riskEur <= 0.5 * 1.15 + 1e-9, `risk ${riskEur} € > 1% of ~50 €`);
    }
  }
});

test("The Coach logs a lesson per trade and only proposes changes that win on both halves", () => {
  const dates = TD.replayableDates(market), cache = {};
  const day = TD.championDay({ market, date: dates.at(-1), watchlist: TICKERS, variant, equityEur: 50, eurusd: 1.1 });
  const c = TD.forwardCoach({ market, tickers: TICKERS, day, variant, dates, cache });
  assert.equal(c.journal.filter(j => j.agent !== "Risk Manager").length, day.trades.length);
  assert.ok(c.journal.every(j => j.text && j.agent));
  if (c.proposal) {
    const half = Math.floor(dates.length / 2);
    for (const ds of [dates.slice(0, half), dates.slice(half)]) {
      const now = TD.variantStats(market, TICKERS, ds, variant, cache), next = TD.variantStats(market, TICKERS, ds, c.proposal.variant, cache);
      assert.ok(next.avg_r >= now.avg_r + 0.03 && next.signals >= 40);
    }
  }
});

test("World accounts keep the risk limits and lose about 1% on a full stop", () => {
  const W = path.join(ROOT, "data", "world"), idx = JSON.parse(fs.readFileSync(path.join(W, "index.json"), "utf8"));
  const load = g => idx[g].map(s => JSON.parse(fs.readFileSync(path.join(W, s.replace(/[^A-Za-z0-9.-]/g, "_") + ".json"), "utf8")));
  const accounts = [["Europe stocks", { strategy: "aziz_abcd", targetR: 2, longOnly: true, window: "am", trend: false }],
    ["Asia stocks", { strategy: "shannon_vwap", targetR: 3, longOnly: true, window: "am", trend: false }]];
  for (const [g, v] of accounts) {
    const inst = load(g), dates = Object.keys(inst[0].days).sort().slice(-20);
    let n = 0;
    for (const date of dates) {
      const r = TD.regionDay({ instruments: inst, date, variant: v, equityEur: 50 });
      for (const t of r.trades) {
        n++;
        assert.ok(r.trades.filter(o => o.entryMin <= t.entryMin && o.exitMin >= t.entryMin).length <= 3);
        assert.ok(t.pnlEur >= -0.8, `${t.ticker} lost ${t.pnlEur} € on a 50 € account`);
        assert.ok(t.afterOpen >= 5 && t.afterOpen <= 95, `${t.ticker} entered ${t.afterOpen} min after the open`);
      }
      assert.ok(Math.abs(r.endEur - r.startEur - r.trades.reduce((s, t) => s + t.pnlEur, 0)) < 0.02);
    }
    assert.ok(n > 0, `${g} traded`);
  }
});

test("A day in progress matches the finished day: what happened by noon doesn't change", () => {
  const cut = 720, date = "2026-11-03", cutBars = m => {
    const out = {};
    for (const [s, v] of Object.entries(m)) out[s] = { ...v, days: { ...v.days, [date]: v.days[date].filter(b => b[0] <= cut) } };
    return out;
  };
  const full = TD.championDay({ market, date, watchlist: TICKERS, variant, equityEur: 50, eurusd: 1.1, tieBreak: "relVol" });
  const part = TD.championDay({ market: cutBars(market), date, watchlist: TICKERS, variant, equityEur: 50, eurusd: 1.1, tieBreak: "relVol" });
  assert.ok(part.trades.length > 0);
  for (const t of part.trades.filter(x => x.exit != null)) {
    const f = full.trades.find(x => x.ticker === t.ticker && x.entryMin === t.entryMin);
    assert.ok(f, `${t.ticker} ${t.entryTime} is in the full day`);
    assert.equal(f.exit, t.exit); assert.equal(f.pnlEur, t.pnlEur);
  }
  for (const t of part.trades.filter(x => x.exit == null)) {
    const f = full.trades.find(x => x.ticker === t.ticker && x.entryMin === t.entryMin);
    assert.ok(f, `open ${t.ticker} stays in the full day`); assert.ok(f.exitMin > cut);
  }
  const W = path.join(ROOT, "data", "world"), idx = JSON.parse(fs.readFileSync(path.join(W, "index.json"), "utf8"));
  const inst = idx["Europe stocks"].map(s => JSON.parse(fs.readFileSync(path.join(W, s.replace(/[^A-Za-z0-9.-]/g, "_") + ".json"), "utf8")));
  const v = { strategy: "aziz_abcd", targetR: 2, longOnly: true, window: "am", trend: false };
  for (const d of Object.keys(inst[0].days).sort().slice(-15)) {
    const whole = TD.regionDay({ instruments: inst, date: d, variant: v, equityEur: 50 });
    const noon = inst.map(x => ({ ...x, days: { ...x.days, [d]: x.days[d]?.filter(b => b[0] <= cut) } }));
    const p = TD.regionDay({ instruments: noon, date: d, variant: v, equityEur: 50, inProgress: true });
    for (const t of p.trades) {
      const f = whole.trades.find(x => x.ticker === t.ticker && x.entryMin === t.entryMin);
      assert.ok(f, `${d} ${t.ticker}`);
      if (t.exit != null) assert.equal(f.pnlEur, t.pnlEur); else assert.ok(f.exitMin > cut);
    }
  }
});

test("The TJR account keeps the same risk limits", () => {
  const tjr = { strategy: "tjr_sweep_fvg", targetR: null, longOnly: false, window: "day", trend: false };
  let trades = 0;
  for (const date of TD.replayableDates(market).slice(-15)) {
    const r = TD.championDay({ market, date, watchlist: TICKERS, variant: tjr, equityEur: 50, eurusd: 1.1, tieBreak: "relVol" });
    trades += r.trades.length;
    for (const t of r.trades) {
      assert.ok(r.trades.filter(o => o.entryMin <= t.entryMin && o.exitMin >= t.entryMin).length <= 3);
      assert.ok(t.shares * Math.abs(t.entry - t.stop) / 1.1 <= 0.5 * 1.15 + 1e-9);
      assert.ok(TD.tradeLesson(t, market[t.ticker].days[date]).text);
    }
  }
  assert.ok(trades > 0, "the method fired on some day");
});

test("Relative-volume tie-break takes the most active stocks first on a crowded bar", () => {
  const date = "2026-11-03";
  const r = TD.championDay({ market, date, watchlist: TICKERS, variant, equityEur: 50, eurusd: 1.1, tieBreak: "relVol" });
  for (const t of r.trades) {
    const sameBarNo = r.decisions.filter(d => d.decision !== "TRADE" && d.time === TD.fmtTime(t.entryMin) && /positions open/.test(d.reason));
    for (const d of sameBarNo) assert.ok((t.relVol ?? 0) >= (d.relVol ?? 0), `${t.ticker} ${t.relVol} taken before ${d.ticker} ${d.relVol}`);
  }
  const alpha = TD.championDay({ market, date, watchlist: TICKERS, variant, equityEur: 50, eurusd: 1.1 });
  assert.ok(alpha.trades.length > 0 && r.trades.length > 0);
});

test("Euro P&L adds up and the day stops at the 3% loss limit", () => {
  for (const date of TD.replayableDates(market).slice(-10)) {
    const r = TD.championDay({ market, date, watchlist: TICKERS, variant, equityEur: 50, eurusd: 1.1 });
    assert.ok(Math.abs(r.endEur - r.startEur - r.trades.reduce((s, t) => s + t.pnlEur, 0)) < 0.02);
    const stops = r.decisions.filter(d => /Daily loss limit/.test(d.reason));
    for (const d of stops) {
      const before = r.trades.filter(t => t.exitTime < d.time).reduce((s, t) => s + t.pnlEur, 0);
      assert.ok(before <= -1.5 + 0.02, `blocked at ${before} €`);
    }
  }
});
