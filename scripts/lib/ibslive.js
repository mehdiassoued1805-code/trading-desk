// Forward test of IBS (internal bar strength) on the TenTrade demo: experiment al's one daily rule that passed on
// its own markets (Dec 2: 2000-2026 after spread and swap, both halves positive; Nasdaq +0.22% a trade t 3.7,
// S&P +0.14% t 2.8, Dow +0.13% t 2.1, gold +0.08% t 3.1). The user asked for it the same day.
// Once a day, in the 5 minutes before the session's close: yesterday's trade is sold, and if today closes in the
// bottom 20% of today's range, it is bought, to be sold at the next close. The range is the real index's: the
// 09:30-16:00 New York cash session for the US indices (acted on at 15:55), COMEX's 18:00-17:00 day for gold (16:55),
// as in the test's Yahoo bars, not the CFD's 23-hour candle. The tested rule has no stop: a 5% disaster stop
// guards against a crash, sized to lose 1% of the balance (a position of about 20% of the account). Magic 20261130.
const registry = require("../registry");

const MARKETS = { "US500.c": { act: 955, span: 385 }, "USTEC.c": { act: 955, span: 385 }, "DJ30.c": { act: 955, span: 385 }, XAUUSD: { act: 1015, span: 1375 } }; // New York minute, range minutes
const MAGIC = 20261130, DAY = 86400;
const TRIAL = {
  id: "exp-al|ibs forward 4 markets|from 2026-12-03", family: "forward",
  hypothesis: "IBS, which passed experiment al on US500, USTEC, DJ30 and gold since 2000, earns more than its costs on new data.",
  rule: "On US500.c USTEC.c DJ30.c (at 15:55 New York, range 09:30-15:55) and XAUUSD (at 16:55, range from 18:00 the day before): sell yesterday's IBS trade at the market; if (last - low) / (high - low) < 0.2, buy at the market, to be sold at the next session's 15:55 / 16:55. TenTrade MT5 demo, magic 20261130. Added for the demo only: a 5% disaster stop, sized to lose 1% of the balance.",
  metric: "Mean return a closed trade in % of the entry price, after spread and swap, from the demo's fills.",
  threshold: "After 100+ closed trades: promising if the mean is above 0 with t of 2 or more; the PASS gate for anything beyond the demo.",
};

// New York date and minute of a UTC second.
const NY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function ny(t) { const p = Object.fromEntries(NY.formatToParts(new Date(t * 1000)).map(x => [x.type, x.value])); return { day: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute }; }

// 5-minute bars [UTC sec, o, h, l, c, ...]; m: MARKETS[sym]. At the act window: { day, ibs, buy } from today's range,
// or { skip } on a closed or short day (a half day ends before the window and is never traded).
function decide(raw, m, nowSec) {
  const n = ny(nowSec);
  if (n.min < m.act || n.min >= m.act + 5) return { skip: "not the window" };
  const end = Math.floor(nowSec / 300) * 300, from = end - m.span * 60, day = raw.filter(b => b[0] >= from && b[0] < end);
  if (!day.length || day.at(-1)[0] < end - 600) return { day: n.day, skip: "no prices in the last 10 minutes" };
  if (day.length < 0.8 * m.span / 5) return { day: n.day, skip: `only ${day.length} bars today` };
  const hi = Math.max(...day.map(b => b[2])), lo = Math.min(...day.map(b => b[3])), last = day.at(-1)[4];
  if (!(hi > lo)) return { day: n.day, skip: "no range" };
  const ibs = (last - lo) / (hi - lo);
  return { day: n.day, ibs, buy: ibs < 0.2, hi, lo, last };
}

async function run({ bridge, env, say, send, S, nowSec }) {
  const due = Object.entries(MARKETS).filter(([sym, m]) => { const n = ny(nowSec); return n.min >= m.act && n.min < m.act + 5 && !S.ibsDone?.[`${sym}|${n.day}`]; });
  if (!due.length) return;
  registry.register(TRIAL);
  const P = await bridge(env, ["positions", JSON.stringify({ magic: MAGIC })]);
  const B = await bridge(env, ["bars", JSON.stringify({ syms: due.map(([s]) => s), count: 320, tf: "M5" })], 120000);
  if (!P.ok || !B.ok) return say(`IBS test: ${P.reason || B.reason}`);
  S.ibsDone ||= {};
  for (const [sym, m] of due) {
    const d = decide(B.markets[sym]?.bars || [], m, nowSec), key = `${sym}|${d.day || ny(nowSec).day}`;
    if (d.skip) { say(`IBS test ${sym}: ${d.skip}`); S.ibsDone[key] = nowSec; continue; }
    S.ibsDone[key] = nowSec;
    const old = P.open.filter(p => p.symbol === sym && ny(p.time).day !== d.day); // yesterday's trade: out at this close
    if (old.length) {
      const r = await bridge(env, ["close", JSON.stringify({ magic: MAGIC, tickets: old.map(p => p.ticket) })]);
      const res = old.map(p => `${r.results?.[String(p.ticket)] || r.reason} (open profit ${p.profit})`).join(", ");
      say(`IBS test ${sym}: sold, ${res}`); await send(`📊 IBS test: SOLD ${sym} at today's close. ${res}.`);
    }
    if (!d.buy) { say(`IBS test ${sym}: IBS ${d.ibs.toFixed(2)}, no trade`); continue; }
    const r = await bridge(env, ["order", JSON.stringify({ sym, side: 1, stopPct: 0.05, targetPct: 0, riskPct: +env.IBS_RISK_PCT || 1, magic: MAGIC, comment: "desk ibs", maxOpen: Object.keys(MARKETS).length })]);
    say(`IBS test ${sym}: ${r.ok ? `bought ${r.lots} lots at ${r.price}` : `not placed, ${r.reason}`}`);
    await send(`📊 IBS test: BUY ${sym} - it closes ${Math.round(d.ibs * 100)}% up today's range (${d.lo} to ${d.hi}), under 20%. Out at the next session's close.\n` +
      (r.ok ? `MT5 demo: bought ${r.lots} lots at ${r.price}, disaster stop ${r.sl} (5%).` : `MT5 demo: not placed. ${r.reason}`));
  }
  for (const k in S.ibsDone) if (nowSec - S.ibsDone[k] > 10 * DAY) delete S.ibsDone[k];
}

module.exports = { decide, run, ny, MARKETS, MAGIC };
