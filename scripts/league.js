// The Bot League (the user, Dec 2: "test them together first in past years then in live, and whoever makes more
// wins stays"). Every bot that trades by a fixed rule is replayed on the SAME four years (Dec 1, 2022 to Dec 1, 2026,
// the longest window every one of their markets has prices for), after spread and swap, and turned into money on the
// same $10,000 at the size it trades on the demo now. Then the live part: each bot's money on the demo since Dec 1
// (scripts/lib/bots.js). Read only: it changes no bot.
// The rule, fixed before the live month ends (Jan 1, 2027): a bot stays if it made money in the past four years AND
// did not lose money live; every other one is proposed for deletion, which waits for the user's yes.
// Left out of the past part: Gold Buttons (you press it), Gold grid and the Copy Bot (no price history), the
// 5-minute setups (demo orders off), crypto momentum (its backtest uses today's coins: it would win by hindsight).
//   node scripts/league.js          the past part (minutes: it reads every bar), then the table
//   node scripts/league.js live     the table again with today's live numbers, from the saved past part
const fs = require("node:fs");
const path = require("node:path");
const { bars } = require("./experiment-tjr");
const { trendTrades } = require("./experiment-trend");
const { breakout, swapOf, yahoo, median, SWAP, YAHOO } = require("./experiment-5y");
const { rsi2 } = require("./experiment-ideas");
const { RULES } = require("./experiment-daily");
const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "data", "league.json"), NOTE = path.join(ROOT, "vault", "Trading Desk", "Bot League.md");
const FROM = Date.UTC(2022, 11, 1) / 1000, TO = Date.UTC(2026, 11, 1) / 1000, ACCOUNT = 10000;
const year = t => new Date(t * 1000).getUTCFullYear();

// Each bot: its markets, its trades as % of the account each (a = the trade's share of the account), and its size now.
const TREND = ["USTEC.c", "JP225.c", "DE40.c", "HK50.c", "XAUUSD", "BTCUSD", "Ethereum", "Chainlink", "USDJPY"]; // scripts/lib/trendlive.js
const BOTS = [
  { id: "trend", name: "Hourly trend follower", size: "2% risk a trade", markets: TREND, fn: (raw, sym) => trendSwap(raw, sym).map(x => ({ t: x.t, a: x.r * 2 })) },
  { id: "breakout", name: "Hourly breakout (gold, DE40)", size: "1% risk a trade", markets: ["XAUUSD", "DE40.c"], fn: (raw, sym) => breakout(raw, sym).map(x => ({ t: x.t, a: x.r * 1 })) },
  { id: "rsi2", name: "RSI(2) indices", size: "10% of the account a trade (1% risk at a 10% stop)", markets: Object.keys(YAHOO), daily: true, fn: (raw, sym, cost) => rsi2(raw, sym, px => cost.night * px).map(x => ({ t: x.t, a: x.r * 0.10 })) },
  { id: "ibs", name: "IBS indices and gold", size: "20% of the account a trade (1% risk at a 5% stop)", markets: ["US500.c", "USTEC.c", "DJ30.c", "XAUUSD"], daily: true, fn: (raw, sym, cost) => RULES.ibs(raw, cost).map(x => ({ t: x.t, a: x.r * 0.20 })) },
];

// The trend follower's replay charges the spread only; it holds for days, so the broker's swap is added here.
function trendSwap(raw, sym, rules) {
  const at = new Map(raw.map((b, i) => [b[0], i])), sw = swapOf(sym);
  return trendTrades(raw, rules).map(x => {
    const i = at.get(x.t), risk = x.costR > 0 ? raw[i][6] / x.costR : 0, j = Math.min(raw.length - 1, i + x.bars);
    const nights = Math.floor(raw[j][0] / 86400) - Math.floor(x.t / 86400), night = (x.side > 0 ? sw.long : sw.short) * raw[i][1] / sw.per;
    return { ...x, r: risk ? x.r + nights * night / risk : x.r };
  });
}

function summary(trades) {
  const T = trades.filter(x => x.t >= FROM && x.t < TO).sort((a, b) => a.t - b.t), years = {};
  let sum = 0, peak = 0, dd = 0;
  for (const x of T) { sum += x.a; peak = Math.max(peak, sum); dd = Math.min(dd, sum - peak); (years[year(x.t)] ||= 0); years[year(x.t)] += x.a; }
  return { trades: T.length, perMonth: +(T.length / 48).toFixed(1), win: T.length ? Math.round(T.filter(x => x.a > 0).length / T.length * 100) : 0,
    pct: +sum.toFixed(2), money: Math.round(sum / 100 * ACCOUNT), worstDrop: Math.round(dd / 100 * ACCOUNT), years: Object.fromEntries(Object.entries(years).map(([y, v]) => [y, Math.round(v / 100 * ACCOUNT)])) };
}

async function past() {
  const yh = {}, out = {}, mix = [];
  for (const bot of BOTS) {
    const all = [];
    for (const sym of bot.markets) {
      if (bot.daily) {
        const d1 = bars(sym, "D1", 5000).slice(-260), [mode, long, , point, now] = SWAP[sym];
        const cost = { spread: median(d1.map(b => (b[6] || 0) / b[1])), night: mode === 1 ? -long * point / now : 0 };
        const raw = (yh[sym] ||= await yahoo(sym === "XAUUSD" ? "GC=F" : YAHOO[sym], 0));
        const spreaded = raw.map(b => [...b.slice(0, 6), b[1] * cost.spread]); // rsi2() reads the spread from the bar
        all.push(...bot.fn(bot.id === "rsi2" ? spreaded : raw, sym, cost));
      } else all.push(...bot.fn(bars(sym, "H1", 99000), sym));
    }
    out[bot.id] = { name: bot.name, size: bot.size, markets: bot.markets, ...summary(all) };
    mix.push(...all);
    console.log(`${bot.name.padEnd(30)} ${String(out[bot.id].trades).padStart(5)} trades  win ${out[bot.id].win}%  ${out[bot.id].money >= 0 ? "+" : ""}$${out[bot.id].money}  worst drop $${out[bot.id].worstDrop}`);
  }
  // The user, Dec 4: "can u mix all strategies in one ?" They already share one demo account; this is that account.
  out.mix = { name: "All bots together, one account", ...summary(mix) };
  console.log(`${out.mix.name.padEnd(30)} ${String(out.mix.trades).padStart(5)} trades  win ${out.mix.win}%  ${out.mix.money >= 0 ? "+" : ""}$${out.mix.money}  worst drop $${out.mix.worstDrop}`);
  return out;
}

// Live: money on the demo since Dec 1, from the bots' own fills.
async function live() {
  const s = await require("./lib/bots").status();
  return Object.fromEntries(s.bots.map(b => [b.id, { trades: b.month?.n || 0, money: +(b.month?.money ?? 0).toFixed(2), up: b.up }]));
}

function table(P, L) {
  const rows = BOTS.map(b => ({ id: b.id, name: b.name, size: b.size, past: P[b.id], live: L[b.id] || { trades: 0, money: 0 } }))
    .map(r => ({ ...r, stays: r.past.money > 0 && r.live.money >= 0 })).sort((a, b) => b.past.money - a.past.money);
  return rows;
}
function note(rows, at, mix) {
  const yrs = [2022, 2023, 2024, 2025, 2026];
  return ["---", "tags: [trading-desk, league]", `updated: ${at}`, "---", "# Bot League", "",
    "Every bot with a fixed rule on the same four years (Dec 1, 2022 to Dec 1, 2026), after spread and swap, as money on the same $10,000 at the size it trades now. Then live on the demo since Dec 1. Written by `scripts/league.js`.", "",
    "**Rule (fixed Dec 2, 2026):** on Jan 1, 2027 a bot stays if it made money in the past four years AND did not lose money live. The others are proposed for deletion; nothing is deleted without your yes.", "",
    "| Rank | Bot | Size | Past trades | Won | Past money | Worst drop | Live trades | Live money | If the month ended today |", "|---|---|---|---|---|---|---|---|---|---|",
    ...(mix ? [`| — | **${mix.name}** | each at its own size | ${mix.trades} | ${mix.win}% | ${mix.money >= 0 ? "+" : ""}$${mix.money} | $${mix.worstDrop} | | | |`] : []),
    ...rows.map((r, i) => `| ${i + 1} | ${r.name} | ${r.size} | ${r.past.trades} | ${r.past.win}% | ${r.past.money >= 0 ? "+" : ""}$${r.past.money} | $${r.past.worstDrop} | ${r.live.trades} | ${r.live.money >= 0 ? "+" : ""}$${r.live.money} | ${r.stays ? "stays" : "proposed for deletion"} |`), "",
    "## Past money by year", "", `| Bot | ${yrs.join(" | ")} |`, `|---|${yrs.map(() => "---").join("|")}|`,
    ...rows.map(r => `| ${r.name} | ${yrs.map(y => r.past.years[y] ?? 0).join(" | ")} |`), "",
    "**Read the past part with care:** each bot's markets were picked by looking at this same history (the trend follower's 9 of 18 on Nov 23, the breakout's and IBS's on Dec 2), so its past money is flattered; the live month is the fair test. The worst drop is the fall from a high in money on $10,000, all markets at once.", "", "Not in the past part: Gold Buttons (you press it), Gold grid and the Copy Bot (no price history), the 5-minute setups (demo orders off), crypto momentum (its backtest picks today's coins). The gold-only copy of the hourly breakout (GoldTrend) was removed on Dec 4 at the user's request: the hourly breakout already trades gold.", ""].join("\n");
}

async function main(mode = process.argv[2]) {
  const P = mode === "live" ? JSON.parse(fs.readFileSync(OUT, "utf8")).past : await past();
  const L = await live(), rows = table(P, L), at = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify({ at, from: "2022-12-01", to: "2026-12-01", past: P, live: L, rows }, null, 1));
  try { fs.writeFileSync(NOTE, note(rows, at.slice(0, 10), P.mix)); } catch (e) { console.log(`vault note: ${e.message}`); }
  console.log(""); for (const [i, r] of rows.entries()) console.log(`${i + 1}. ${r.name.padEnd(30)} past ${r.past.money >= 0 ? "+" : ""}$${r.past.money}  live ${r.live.money >= 0 ? "+" : ""}$${r.live.money} (${r.live.trades})  ${r.stays ? "would stay" : "would be proposed for deletion"}`);
}

if (require.main === module) main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
module.exports = { summary, table, trendSwap, BOTS };
