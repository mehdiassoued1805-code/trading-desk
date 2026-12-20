// The trade journal: every open and closed trade of the desk's MetaTrader robots and the Copy Bot, why it was
// entered, and why it won or lost, read from the price path itself (MetaTrader 5-minute bars):
//   entry  the bot's rule, plus the hourly trend (EMA 50/200) and where price stood in its 100-hour range
//   win    target reached / ran, and the trailing stop locked part of it / closed by its rule in profit
//   loss   against it from the start / in profit first, then reversed / stopped, then price came back (noise)
// Built hourly by scripts/bot-memory.js into data/memory/trades.json. The Trades page, the vault note Trade
// Journal, the Coach and every AI call (scripts/lib/digest.js) read it. Memory only: it changes no bot.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const ROOT = path.join(__dirname, "..", "..");
const FILE = path.join(ROOT, "data", "memory", "trades.json");
const HOUR = 3600, DAY = 86400;

const RULE = {
  alerts: t => `5-minute ${String(t.comment || "").replace(/^desk /, "")} setup from the alert scanner`,
  trend: () => "100-hour breakout in the direction of the EMA 50/200 trend, 3 ATR trailing stop",
  rsi2: () => "daily close above its 200-day average with RSI(2) under 10; out on a daily close above the 5-day average",
  ibs: () => "the day closed in the bottom 20% of its range (IBS under 0.2); out at the next session's close",
  breakout: () => "price broke its 100-hour high or low; 2 ATR stop",
  goldgrid: () => "a candle-colour round on gold",
  goldbuttons: () => "your BUY/SELL button (or AUTO)",
  hand: () => "opened by hand",
  copy: t => `copied memecoin wallet ${t.comment || "?"}`,
};
const r2 = v => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const sg = v => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(Math.abs(v) < 1 ? 2 : 1)}`;

// Hourly bars [t, o, h, l, c] from 5-minute ones.
function hourly(m5) {
  const out = [];
  for (const [t, o, h, l, c] of m5) {
    const k = Math.floor(t / HOUR) * HOUR, b = out.at(-1);
    if (b && b[0] === k) { b[2] = Math.max(b[2], h); b[3] = Math.min(b[3], l); b[4] = c; } else out.push([k, o, h, l, c]);
  }
  return out;
}
const ema = (xs, n) => { let e = null; const k = 2 / (n + 1); for (const x of xs) e = e == null ? x : x * k + e * (1 - k); return e; };

// The market when the trade opened: hourly trend and where price was in its 100-hour range.
function context(m5, t) {
  const H = hourly(m5.filter(b => b[0] < Math.floor(t.t / HOUR) * HOUR)), price = t.priceIn;
  if (H.length < 100 || price == null) return null;
  const closes = H.map(b => b[4]), last = H.slice(-100), hi = Math.max(...last.map(b => b[2])), lo = Math.min(...last.map(b => b[3]));
  const trend = H.length >= 200 ? (ema(closes, 50) > ema(closes, 200) ? 1 : -1) : null, pos = hi > lo ? (price - lo) / (hi - lo) : null;
  return { trend, withTrend: trend == null ? null : trend === t.side, pos: r2(pos), hi, lo };
}

// How far price went for and against the trade while open (in R, or % of price without a known risk), and in the
// next 24 hours after it closed. The first 5-minute bar may include prices from just before the fill.
function path_(m5, t) {
  const inside = m5.filter(b => b[0] + 300 > t.t && b[0] <= (t.out ?? Infinity)), after = t.out ? m5.filter(b => b[0] > t.out && b[0] <= t.out + DAY) : [];
  if (!inside.length || t.priceIn == null) return null;
  const risk = t.r && Math.abs(t.r) > 0.05 && t.priceOut != null ? Math.abs(t.priceOut - t.priceIn) / Math.abs(t.r) : null;
  const unit = risk || t.priceIn / 100, R = x => r2(x / unit);
  const hi = Math.max(...inside.map(b => b[2])), lo = Math.min(...inside.map(b => b[3]));
  const best = t.side > 0 ? hi - t.priceIn : t.priceIn - lo, worst = t.side > 0 ? t.priceIn - lo : hi - t.priceIn;
  const back = after.find(b => (t.side > 0 ? b[2] >= t.priceIn : b[3] <= t.priceIn));
  const ran = after.length ? Math.max(...after.map(b => (t.side > 0 ? b[2] - t.priceOut : t.priceOut - b[3]))) : null;
  // size: the yardstick for "how far" when the risk is unknown (buttons, grid, hand): the trade's own final move.
  const move = t.priceOut != null ? Math.abs(t.priceOut - t.priceIn) : 0, size = risk ? 1 : move ? best / move : null;
  return { unit: risk ? "R" : "%", best: R(best), worst: R(worst), bestVsSize: risk ? r2(best / risk) : r2(size), backToEntryH: back ? r2((back[0] - t.out) / HOUR) : null, after24: ran == null ? null : R(ran) };
}

// Why it won or lost, from the exit and the path: kind, a short reason (counted per bot), for stops what price did
// next (after), and the sentence shown. Pure, so the test can check each case.
function explain(t, p) {
  const v = t.r ?? t.pct ?? 0, u = p?.unit || "R", vu = t.r != null ? "R" : "%";
  // the Copy Bot's exits name the wallet: grouped as one reason each
  const exit = String(t.exit || "").replace(/^\S+ sold\b.*$/, "the copied wallet sold").replace(/^\S+ no longer holds it.*$/, "the copied wallet no longer holds it"), stop = /stop/i.test(exit);
  const byHand = t.closedBy ? t.closedBy === "hand" : /^hand/.test(exit);
  const say = (kind, reason, why, after = null) => ({ kind, reason, after, why });
  if (t.out == null) {
    // No take-profit is by design for these bots: experiment an (scripts/experiment-tp.js) found every fixed target
    // earned less than letting the trailing stop close the trade.
    const lock = t.sl && t.priceIn ? t.side * (t.sl - t.priceIn) / t.priceIn * 100 : null;
    const exit = t.tp ? `take-profit at ${t.tp}` : t.sl ? `no take-profit by design: the trailing stop at ${t.sl} follows the price and ${lock >= 0 ? `locks ${sg(lock)}%` : `risks ${sg(lock)}%`} from the entry` : "no stop and no take-profit";
    return say("open", "open", `${p ? `best so far ${sg(p.best)}${u}, worst ${sg(-p.worst)}${u}; ` : ""}${exit}`);
  }
  if (byHand && t.bot !== "hand") return say(v >= 0 ? "win" : "loss", "closed by hand", `closed by hand at ${sg(v)}${vu}, not by the robot`);
  if (Math.abs(v) < 0.1 && t.r != null) return say("scratch", "break-even", "about break-even: the costs decided it");
  if (v > 0) {
    if (/take profit|target/i.test(exit)) return say("win", "target reached", `reached its target${p ? `; the best it got was ${sg(p.best)}${u}` : ""}`);
    if (stop) return say("win", "trailing stop locked a run", `ran ${p ? sg(p.best) + u : "in its favour"}, then the trailing stop locked ${sg(v)}${vu}`);
    if (!p && exit) return say("win", `exit: ${exit}`, `closed in profit (${exit})`);
    return say("win", "rule exit in profit", `closed by its rule in profit${p ? `; the best it got was ${sg(p.best)}${u}` : ""}`);
  }
  if (!p) return say("loss", stop ? "stop hit" : exit ? `exit: ${exit}` : "rule exit at a loss", stop ? "hit its stop (no price data to say more)" : `closed at a loss${exit ? ` (${exit})` : ""}`);
  // x: the best it got in R, or as a share of the loss it ended with when the risk is unknown
  const x = p.unit === "R" ? p.best : p.bestVsSize ?? p.best, of = p.unit === "R" ? "" : ` (${x == null ? "?" : x.toFixed(1)}x the loss it took)`;
  const [reason, how] = x < 0.3 ? ["false start", `went against it from the start (never better than ${sg(p.best)}${u}${of})`]
    : x >= 1 ? ["in profit first, then reversed", `was ${sg(p.best)}${u} in profit first${of}, then reversed and gave it all back`]
    : ["small move, then turned", `got only ${sg(p.best)}${u} in its favour, then turned`];
  if (!stop) return say("loss", reason, `${how}; closed by its rule`);
  const after = p.backToEntryH != null ? "price came back: stopped by noise" : "price kept going: the stop saved money";
  return say("loss", reason, `${how}; ${p.backToEntryH != null ? `price came back to the entry ${p.backToEntryH} h after the stop: stopped by noise` : "price kept going the wrong way: the stop saved money"}`, after);
}

// 5-minute bars for every market traded, from the main MetaTrader (count covers the trades and 200 hours before).
function fetchBars(syms, days) {
  if (!syms.length) return {};
  try {
    const q = JSON.parse(execFileSync("py", ["-3", path.join(ROOT, "scripts", "mt5_bridge.py"), "bars", JSON.stringify({ syms, count: Math.ceil((days + 12) * 288), tf: "M5" })], { maxBuffer: 512 * 2 ** 20, timeout: 300000, windowsHide: true }));
    return q.ok ? Object.fromEntries(Object.entries(q.markets).map(([s, v]) => [s, v.bars])) : {};
  } catch { return {}; }
}
const base = s => String(s).replace(/\.(cnt|ecn)$/i, ""); // the gold demo's XAUUSD.cnt is the main demo's XAUUSD

// rows: [{ bot, name, trade }] with trades in bots.js tradesOf's shape; open: positions as { bot, name, p }.
function build(rows, open, bars = null) {
  const items = [...rows.map(x => ({ bot: x.bot, name: x.name, ...x.trade })), ...open.map(x => ({ bot: x.bot, name: x.name, t: x.p.time, out: null, sym: x.p.symbol, side: x.p.side, priceIn: x.p.price, money: x.p.profit, sl: x.p.sl || null, tp: x.p.tp || null, comment: x.p.comment }))];
  const mt = items.filter(x => x.bot !== "copy"), oldest = Math.min(...mt.map(x => x.t), Date.now() / 1000);
  const B = bars || fetchBars([...new Set(mt.map(x => base(x.sym)))], Math.ceil((Date.now() / 1000 - oldest) / DAY));
  const trades = items.map(x => {
    const m5 = B[base(x.sym)] || [], p = x.bot === "copy" ? null : path_(m5, x), c = x.bot === "copy" ? null : context(m5, x), e = explain(x, p);
    const at = c ? [c.trend == null ? null : `hourly trend ${c.trend > 0 ? "up" : "down"}${c.withTrend ? " (with it)" : " (against it)"}`, c.pos == null ? null : c.pos > 0.95 ? "at the top of its 100-hour range" : c.pos < 0.05 ? "at the bottom of its 100-hour range" : `${Math.round(c.pos * 100)}% up its 100-hour range`].filter(Boolean).join(", ") : null;
    return { bot: x.bot, botName: x.name, sym: x.sym, side: x.side, t: x.t, out: x.out ?? null, priceIn: x.priceIn ?? null, priceOut: x.priceOut ?? null, money: r2(x.money), r: r2(x.r), pct: r2(x.pct), exit: x.exit || null,
      entry: `${(RULE[x.bot] || (() => x.comment || "?"))(x)}${at ? `; ${at}` : ""}`, withTrend: c?.withTrend ?? null, ...e, path: p };
  }).sort((a, b) => (b.out ?? Infinity) - (a.out ?? Infinity) || b.t - a.t);
  return { at: new Date().toISOString(), trades, summary: summary(trades) };
}

// Per bot: how its winners won and its losers lost, counted, and how it did with and against the hourly trend.
function summary(trades) {
  const out = {};
  for (const t of trades.filter(x => x.out != null)) {
    const s = (out[t.bot] ||= { name: t.botName, wins: {}, losses: {}, afterStop: {}, withTrend: [0, 0], againstTrend: [0, 0] });
    if (t.kind === "win") s.wins[t.reason] = (s.wins[t.reason] || 0) + 1; else if (t.kind === "loss") s.losses[t.reason] = (s.losses[t.reason] || 0) + 1;
    if (t.after) s.afterStop[t.after] = (s.afterStop[t.after] || 0) + 1;
    if (t.withTrend != null) { const g = t.withTrend ? s.withTrend : s.againstTrend; g[0]++; if (t.kind === "win") g[1]++; }
  }
  return out;
}

// One bot's summary in a sentence, for the Coach and the AI.
function line(s) {
  const list = o => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k}`).join(", ") || "none";
  const tr = ([n, w], label) => (n ? `${label} ${w}/${n} won` : null);
  return [`wins: ${list(s.wins)}`, `losses: ${list(s.losses)}`, Object.keys(s.afterStop).length ? `after the stops: ${list(s.afterStop)}` : null,
    [tr(s.withTrend, "with the hourly trend"), tr(s.againstTrend, "against it")].filter(Boolean).join(", ") || null].filter(Boolean).join("; ") + ".";
}

// The vault note agents/Trading Desk/Trade Journal.md.
function note(J) {
  const d = s => new Date(s * 1000).toISOString().slice(0, 16).replace("T", " "), cell = x => String(x ?? "—").replace(/\|/g, "/");
  const res = t => (t.r != null ? `${sg(t.r)}R` : t.pct != null ? `${sg(t.pct)}%` : "") + (t.money != null ? ` ($${t.money})` : "");
  const row = t => `| ${d(t.t)} | ${t.out ? d(t.out) : "open"} | ${cell(t.botName)} | ${t.sym} ${t.side > 0 ? "long" : "short"} | ${res(t)} | ${cell(t.entry)} | ${cell(t.why)} |`;
  const head = ["| Opened | Closed | Bot | Trade | Result | Why it entered | Why it won or lost |", "|---|---|---|---|---|---|---|"];
  const T = J.trades;
  return ["---", "type: trade-journal", `updated: ${J.at.slice(0, 10)}`, "tags: [trading-desk]", "---", "", "# Trade Journal", "",
    "[[Trading Desk]] · [[Bots]] · [[Lessons]] · every trade of the MetaTrader robots and the Copy Bot: why it entered (its rule and the market then) and why it won or lost (what price did while it was open, and after a stop). Written each hour by scripts/bot-memory.js; the agents and every AI call read it.", "",
    "## What the trades say, bot by bot", "", ...Object.values(J.summary).map(s => `- **${s.name}:** ${line(s)}`), "",
    "## Open now", "", ...head, ...T.filter(t => t.kind === "open").map(row), "",
    "## Winners", "", ...head, ...T.filter(t => t.kind === "win").slice(0, 60).map(row), "",
    "## Losers", "", ...head, ...T.filter(t => t.kind === "loss").slice(0, 60).map(row), ""].join("\n");
}

const read = () => { try { return JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { return null; } };
module.exports = { build, explain, context, path: path_, hourly, summary, line, note, read, FILE };
