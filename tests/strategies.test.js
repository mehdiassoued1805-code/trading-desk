// node --test tests/   Strategy Lab and indicator checks on the fetched bars.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
if (!fs.existsSync(path.join(ROOT, "data", "bars", "SPY.json"))) return void test("needs downloaded price data (see README)", { skip: true }, () => {});
for (const f of ["core", "indicators", "agents", "session", "coach", "strategies"]) require(path.join(ROOT, "src", f + ".js"));
const TD = globalThis.TD;

const load = s => JSON.parse(fs.readFileSync(path.join(ROOT, "data", "bars", s + ".json"), "utf8"));
const DATE = "2026-10-30";
const ctxFor = (days, date) => {
  const prior = Object.keys(days).filter(d => d < date).sort().slice(-10).map(d => ({ date: d, bars: days[d], ...TD.daySummary(days[d]) }));
  return TD.strategyContext({ bars: days[date], prior, profile: TD.slotProfile(prior.map(p => p.bars)) });
};

test("Indicators stay in range and are flat on a flat series", () => {
  const flat = Array.from({ length: 60 }, (_, i) => [570 + 5 * i, 10, 10, 10, 10, 100]);
  const ind = TD.indicators(flat);
  assert.ok(ind.ema20.every(x => Math.abs(x - 10) < 1e-9));
  const real = TD.indicators(load("TSLA").days[DATE]);
  assert.ok(real.rsi.filter(x => x != null).every(x => x >= 0 && x <= 100));
  assert.ok(real.adx.filter(x => x != null).every(x => x >= 0 && x <= 100));
});

test("No strategy looks ahead: scrambling bars after 12:00 keeps every earlier signal", () => {
  const cut = 720;
  for (const t of ["TSLA", "NVDA", "COIN", "AAPL"]) {
    const days = load(t).days, scr = JSON.parse(JSON.stringify(days));
    scr[DATE] = scr[DATE].map(b => (b[0] > cut ? [b[0], 1, 999, 0.5, 2, 1e9] : b));
    for (const s of TD.STRATEGIES) {
      const sigs = d => { const c = ctxFor(d, DATE); const out = [];
        for (let i = s.minBar; i < c.bars.length && c.bars[i][0] <= cut; i++) { const x = s.detect(i, c); if (x) out.push([i, x]); }
        return out; };
      assert.deepStrictEqual(sigs(scr), sigs(days), `${s.id} on ${t}`);
    }
  }
});

test("Signals simulate to stop, target or flat with sane R", () => {
  let n = 0;
  for (const t of ["TSLA", "NVDA", "COIN", "PLTR", "AMD"]) for (const s of TD.STRATEGIES) {
    for (const x of TD.strategySignals(s, ctxFor(load(t).days, DATE))) {
      n++;
      assert.ok(["closed", "open"].includes(x.result.status));
      if (x.result.reason === "stop") assert.ok(x.result.r < 0);
      if (x.result.reason === "target") assert.ok(x.result.r > 0);
    }
  }
  assert.ok(n > 0, "some strategy fired on some ticker");
});

test("Time Machine is repeatable with a seed and its odds add up", () => {
  const days = load("TSLA").days, c = ctxFor(days, DATE);
  const prior = Object.keys(days).filter(d => d < DATE).sort().slice(-20).map(d => days[d]);
  const b = c.bars[10], signal = { side: 1, stop: b[C()] - 1, target: b[C()] + 2 };
  function C() { return TD.BAR.C; }
  const a1 = TD.timeMachine({ bars: c.bars, i: 10, signal, priorDays: prior, n: 2000 });
  const a2 = TD.timeMachine({ bars: c.bars, i: 10, signal, priorDays: prior, n: 2000 });
  assert.deepStrictEqual(a1, a2);
  assert.ok(Math.abs(a1.target_first + a1.stop_first + a1.neither - 100) < 0.05);
});

test("fine prices are a Chart Analysis switch: off, a fill keeps the 1-cent tick", () => {
  const bars = [[570, 6.27, 6.28, 6.26, 6.27, 1], [575, 6.2733, 6.30, 6.27, 6.29, 1], [580, 6.29, 6.40, 6.28, 6.39, 1]];
  const s = { side: 1, stop: 6.2597, target: 6.2837 };
  assert.equal(TD.finePrices, false);
  assert.equal(TD.simulateSignal(bars, 0, s, { session: false }).entry, TD.r2(6.2733 + 0.01));
  TD.finePrices = true;
  try { assert.equal(TD.simulateSignal(bars, 0, s, { session: false }).entry, 6.2734); } finally { TD.finePrices = false; }
});

// The picture's bearish setup: range, sweep of its high, break below the range low,
// pullback into the gap. A close back above the swept high before the break is a breakout, not a sweep.
test("TJR sweep: fires on the textbook short, not on a failed sweep", () => {
  const S = TD.STRATEGIES.find(s => s.id === "tjr_sweep_fvg");
  const rows = [[100, 101, 99, 100.5], [100.5, 100.9, 99.6, 100], [100, 100.8, 99.5, 100.4], [100.4, 100.9, 99.7, 100.2], [100.2, 101, 99.8, 100.6],
    [100.6, 100.9, 100, 100.1], [100.1, 100.5, 99.5, 99.8], [99.8, 100.6, 99.6, 100.4], [100.4, 100.95, 100.1, 100.7], [100.7, 100.9, 99.9, 100.2],
    [100.2, 100.8, 99.9, 100.5], [100.9, 101.6, 100.6, 100.8], [100.8, 100.9, 100.3, 100.4], [100.3, 100.35, 99, 99.1], [99.1, 99.2, 98.4, 98.5],
    [98.5, 98.9, 98.2, 98.7], [99.4, 99.6, 99, 99.1]];
  const at = rs => S.detect(rs.length - 1, { bars: rs.map(([o, h, l, c], i) => [570 + 5 * i, o, h, l, c, 1000]), prev: { high: 102, low: 98 } });
  const s = at(rows);
  assert.equal(s?.side, -1); assert.equal(s.stop, 101.61);
  const failed = rows.map(r => r.slice()); failed[12] = [100.8, 101.5, 100.7, 101.2];
  assert.equal(at(failed), null);
});
