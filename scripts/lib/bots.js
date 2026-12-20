// Every bot on the desk in one list, what each one is doing now, and its closed trades in one shape.
// Read-only: it reads the bots' own pages and files and the two MetaTrader demo ledgers
// (scripts/mt5_ledger.py). It never changes a bot. Used by the terminal (live.js /terminal.json)
// and by the vault memory (scripts/bot-memory.js), which is how every bot reaches the agents.
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { execFile } = require("node:child_process");
const deskrisk = require("./deskrisk");

const ROOT = path.join(__dirname, "..", "..");
// The user's month of testing every bot (said 2026-12-01). Each bot's month is a registered trial.
const MONTH = { from: "2026-12-01", to: "2027-01-01" };
// The desk's agents that review every bot each day (scripts/bot-memory.js); the council votes on what they find.
const REVIEWERS = ["Coach", "Risk Manager", "Head Trader", "Market Regime", "Researcher", "Council"];
const mt5 = (terminal, magic, comment) => t => t.magic === magic && (!comment || comment.test(t.comment || ""));
const BOTS = [
  { id: "desk", name: "Desk agents", kind: "paper", where: "paper books · this app", about: "ATLAS, LUMEN, APOLLO, HYDRA and the Head Trader trade the practice, Focus and Hyperliquid paper books.", notes: ["Council", "Scoreboard", "Forward Lab"] },
  { id: "alerts", name: "5-minute setups", kind: "mt5", terminal: "main", magic: 20261123, match: mt5("main", 20261123), trial: "alerts|tentrade 18 markets|learned skip rules", unit: "R", riskPct: 1, about: "Telegram alerts on 18 TenTrade markets; demo orders off since Nov 30 (MT5_ALERT_TRADES=on turns them on)." },
  { id: "trend", name: "Hourly trend follower", kind: "mt5", terminal: "main", magic: 20261124, match: mt5("main", 20261124), trial: "exp-j|trend_h1 forward 9 markets|from 2026-11-23", unit: "R", riskPct: t => (t.open >= Date.parse("2026-12-01T17:30:00Z") / 1000 ? 2 : 1), /* 2% a trade from Dec 1, the user's request */ about: "100-bar breakout with EMA 50/200 and a 3 ATR trailing stop on 9 markets. Forward test." },
  { id: "rsi2", name: "RSI(2) indices", kind: "mt5", terminal: "main", magic: 20261127, match: mt5("main", 20261127), trial: "exp-w|rsi2 forward 7 indices|from 2026-11-30", unit: "R", riskPct: 1, about: "Connors RSI(2) on 7 index CFDs, daily. Passed its backtest; forward test." },
  { id: "ibs", name: "IBS indices and gold", kind: "mt5", terminal: "main", magic: 20261130, match: mt5("main", 20261130), trial: "exp-al|ibs forward 4 markets|from 2026-12-03", unit: "R", riskPct: 1, about: "Buys US500, USTEC, DJ30 and gold when a day closes in the bottom 20% of its range, sells at the next close. Passed its 2000-2026 backtest (exp-al); forward test." },
  { id: "liqsweep", name: "Liquidation sweep (BTC, ETH)", kind: "mt5", terminal: "main", magic: 20261205, match: mt5("main", 20261205), trial: "exp-av|liqsweep forward BTC ETH|from 2026-12-05", unit: "R", riskPct: 1, about: "Fades a big sweep of the model's estimated liquidation levels on Binance for 1 hour, on the demo's BTCUSD/ETHUSD. Its backtest (exp-av) has NOT passed: interim result negative after fees. Demo only, the user's choice on Dec 5." },
  { id: "breakout", name: "Hourly breakout (any chart)", kind: "mt5", terminal: "main", magic: 20261129, match: mt5("main", 20261129), unit: "R", riskPct: 1, about: "HourlyBreakout robot: GoldTrend's 100-bar hourly breakout on the charts the user puts it on, 2 ATR exit. Forward test (exp-aj)." },
  { id: "goldgrid", name: "Gold grid", kind: "mt5", terminal: "gold", magic: 20261125, match: mt5("gold", 20261125, /gold grid/i), about: "Expert advisor: quick gold rounds by candle colour. Its replays lost about the spread a round." },
  { id: "goldbuttons", name: "Gold buttons", kind: "mt5", terminal: "gold", magic: 20261125, match: mt5("gold", 20261125, /gold buttons/i), about: "BUY/SELL/CLOSE panel with an AUTO mode. You press the buttons." },
  { id: "hand", name: "Your own trades", kind: "mt5", terminal: "both", match: t => t.magic === 0, about: "Trades opened by hand on either demo (desktop or phone). Not evidence for any robot." },
  { id: "copy", name: "Copy Bot", kind: "paper", port: 8125, account: 23, trial: "copy|proven-shadow", about: "Paper copies of Solana memecoin wallets, priced on chain. Rebuilt Dec 12: copies only wallets with 20+ winning shadow copies (the old account lost 16.6% a copy)." },
  // The month's new bots (scripts/month-bots.js): paper forward tests of the Dec 1 research ideas. No orders.
  { id: "cryptomom", name: "Crypto momentum", kind: "paper", file: "cryptomom", trial: "exp-af|crypto weekly momentum|top30 coin perps", about: "Paper: weekly long the top fifth, short the bottom fifth of 30 coin perpetuals by 14-day return. Backtest: +1.25% a week, t 1.66, did not pass (today's coins flatter it)." },
  { id: "funding", name: "Low-funding long", kind: "paper", file: "funding", trial: "exp-au|BTCUSDT", about: "Paper: buys BTC, ETH or SOL perpetuals for 24 h after a funding print in the bottom tenth of the past 90 days. Backtest 2020-2026 (exp-au): BTC +0.15% a trade, t 1.1, newer half negative; did not pass. Shown on the Crypto page's ALPHA tab." },
];

const readJson = (f, empty = null) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return empty; } };
const lines = f => { try { return fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const getJson = async (url, ms = 2500) => { try { const r = await fetch(url, { signal: AbortSignal.timeout(ms) }); return r.ok ? await r.json() : null; } catch { return null; } };
const listening = port => new Promise(res => { const s = net.connect({ port, host: "127.0.0.1" }); s.setTimeout(1500); s.on("connect", () => { s.destroy(); res(true); }); s.on("error", () => res(false)); s.on("timeout", () => { s.destroy(); res(false); }); });
const ageOf = f => { try { return (Date.now() - fs.statSync(f).mtimeMs) / 1000; } catch { return null; } };

// The two demo ledgers, read at most every minute each (a read takes about 2 s; the Risk Manager wants them fresh). A read can take over a minute while the terminal is
// busy, so callers get the last good reading at once while the next one runs (only the first ever read waits).
const cache = {};
function read(name, days) {
  return new Promise(res => execFile("py", ["-3", path.join(ROOT, "scripts", "mt5_ledger.py"), name, String(days)], { timeout: 180000, windowsHide: true, maxBuffer: 64 * 2 ** 20 },
    (e, so, se) => { try { res(JSON.parse(so)); } catch { res({ ok: false, terminal: name, reason: e?.killed ? "MetaTrader took over 3 minutes to answer" : (String(se || "").trim().split("\n").at(-1) || e?.message.split("\n")[0] || "no answer").slice(0, 160) }); } }));
}
// wait: true waits for the first read however long it takes (the memory job); the terminal gets "reading" after 4 s.
function ledger(name, wait = false, days = 45) {
  const c = (cache[name] ||= { at: 0, good: null, p: null });
  if (!c.p && Date.now() - c.at > 60000) {
    c.at = Date.now();
    c.p = read(name, days).then(r => { if (r.ok) c.good = { ...r, readAt: Date.now() }; else if (c.good) c.good = { ...c.good, stale: r.reason }; return c.good || r; }).finally(() => { c.p = null; });
  }
  if (c.good) return Promise.resolve(c.good);
  if (!c.p) return Promise.resolve({ ok: false, terminal: name, reason: "MetaTrader did not answer; trying again within 5 minutes" });
  return wait ? c.p : Promise.race([c.p, new Promise(r => setTimeout(() => r({ ok: false, terminal: name, reason: "reading MetaTrader…" }), 4000))]);
}

// Closed trades of one bot, oldest first: { t, out, sym, side, money, pct, r, exit, comment }. pct is % of the
// account (MT5) or of the stake (paper bots); r is pct / risk for bots that risk a fixed share.
function tradesOf(bot, L) {
  if (bot.kind === "mt5") {
    const src = bot.terminal === "both" ? ["main", "gold"] : [bot.terminal];
    return src.flatMap(k => (L[k]?.ok ? L[k].closed.filter(bot.match).map(t => {
      const pct = t.profit / L[k].balance * 100;
      return { t: t.open, out: t.close, sym: t.symbol, side: t.side, money: t.profit, pct, r: bot.riskPct ? pct / (typeof bot.riskPct === "function" ? bot.riskPct(t) : bot.riskPct) : null, exit: t.exit, comment: t.comment, account: k, priceIn: t.priceIn, priceOut: t.priceOut, closedBy: t.closedBy };
    }) : [])).sort((a, b) => a.out - b.out);
  }
  if (bot.file) return readJson(path.join(ROOT, "data", "month", `${bot.file}.json`))?.trades || [];
  if (bot.id === "copy") return lines(path.join(ROOT, "data", "copy", "trades-proven.jsonl")).map(c => ({ t: c.entryAt / 1000, out: c.exitAt / 1000, sym: c.symbol, side: 1, money: c.back - c.cost, pct: c.r * 100, r: null, exit: c.why, comment: c.trader }));
  return [];
}

// n, mean and t of one measure (r when the bot risks a fixed share, else pct), and the forward-test verdict:
// promising only with 100+ trades, a mean above 0 and t >= 2 (the desk's rule for forward tests).
function stats(trades, key = "pct") {
  const x = trades.map(t => t[key]).filter(v => v != null && isFinite(v)), n = x.length, mean = n ? x.reduce((s, v) => s + v, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(x.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)) : 0, t = sd ? mean / (sd / Math.sqrt(n)) : 0;
  const money = trades.reduce((s, t) => s + (t.money || 0), 0), win = n ? trades.filter(t => (t[key] ?? 0) > 0).length / n * 100 : 0;
  const verdict = n < 100 ? `testing ${n}/100` : mean > 0 && t >= 2 ? "promising" : mean <= 0 ? "failing" : "unclear";
  return { n, key, mean: +mean.toFixed(3), t: +t.toFixed(2), win: Math.round(win), money: +money.toFixed(2), verdict };
}
const keyOf = bot => (bot.unit === "R" ? "r" : "pct");
const inMonth = t => { const d = new Date(t.out * 1000).toISOString().slice(0, 10); return d >= MONTH.from && d < MONTH.to; };

// Is it running? Paper bots by their page, the alerts by its lock port, MT5 robots by their terminal.
async function liveOf(bot, L, desk) {
  if (bot.id === "desk") return { up: true, line: desk?.status || "running in this app" };
  if (bot.file) { const f = path.join(ROOT, "data", "month", `${bot.file}.json`), a = ageOf(f), n = readJson(f)?.trades?.length || 0;
    return { up: a != null && a < 3 * 3600, line: a == null ? "first run pending" : `paper since Dec 1 · ${n} trade${n === 1 ? "" : "s"} · rebuilt ${Math.round(a / 60)} min ago` }; }
  if (bot.port) {
    const s = await getJson(`http://127.0.0.1:${bot.port}/state.json`);
    if (!s) return { up: false, line: `page on port ${bot.port} not answering` };
    if (bot.id === "copy") return { up: true, line: `${s.paused ? "paused · " : ""}equity $${s.equity?.toFixed?.(2)} · ${s.positions?.length || 0} open copies`, equity: s.equity, open: s.positions?.length || 0 };
    return { up: true, line: `${s.attempts?.[0]?.end ? `last account ${s.attempts[0].end}` : "running"} · ${s.wiped ?? 0} wiped, ${s.won ?? 0} won` };
  }
  const src = bot.terminal === "both" ? ["main", "gold"] : [bot.terminal], open = src.flatMap(k => (L[k]?.ok ? L[k].open.filter(bot.match) : []));
  // A robot the user attaches is up only while MetaTrader's journal shows it on a chart; it reports its own state in its log.
  const name = Object.keys(deskrisk.EA).find(k => deskrisk.EA[k] === bot.id), eas = name ? src.flatMap(k => (L[k]?.experts || []).filter(e => e.name === name)) : null;
  const algo = src.map(k => L[k]?.algo).find(v => v != null), up = src.some(k => L[k]?.ok) && (!eas || eas.length > 0);
  let line = !src.some(k => L[k]?.ok) ? src.map(k => L[k]?.reason).filter(Boolean)[0] || "terminal closed" : eas && !eas.length ? `not attached to any chart · ${open.length} open` : `${open.length} open`;
  if (eas?.length) line += ` · on ${eas.map(e => `${e.symbol} ${e.tf}`).join(", ")}${eas.find(e => e.last) ? ` · says "${eas.find(e => e.last).last.say}"` : ""}`;
  if (algo === false && bot.id !== "hand") line += " · ALGO TRADING OFF";
  if (bot.id === "alerts") line += (await listening(8126)) ? " · scanning every 5 min" : " · alert job down";
  return { up, line, attached: eas, algo, open: open.length, openMoney: +open.reduce((s, p) => s + p.profit, 0).toFixed(2), positions: open.map(p => ({ sym: p.symbol, side: p.side, volume: p.volume, profit: p.profit, since: p.time })) };
}

// Everything at once. desk: optional { status } from the live desk.
async function status({ desk } = {}) {
  const [main, gold] = await Promise.all([ledger("main"), ledger("gold")]), L = { main, gold }, today = new Date().toISOString().slice(0, 10);
  const sb = readJson(path.join(ROOT, "data", "scoreboard.json")), memory = readJson(path.join(ROOT, "data", "memory", "bots.json"), { bots: {} });
  const bots = await Promise.all(BOTS.map(async bot => {
    const trades = tradesOf(bot, L), k = keyOf(bot), live = await liveOf(bot, L, desk);
    const deskStats = bot.id === "desk" && sb ? { n: sb.totalTrades, rows: sb.rows.length, pass: sb.rows.filter(r => r.status === "PASS").length, fail: sb.rows.filter(r => r.status === "FAIL").length } : null;
    // The desk is judged by its scoreboard, the analyzer never trades: their own words instead of "testing 0/100".
    const all = deskStats ? { ...stats([], k), n: deskStats.n, verdict: `${deskStats.pass} pass · ${deskStats.fail} fail` } : bot.kind === "analyzer" ? { ...stats([], k), verdict: "draws only" } : stats(trades, k);
    return { id: bot.id, name: bot.name, kind: bot.kind, where: bot.where || (bot.terminal === "gold" ? "gold demo" : bot.terminal === "main" ? "main demo" : bot.terminal === "both" ? "both demos" : `paper · port ${bot.port}`),
      about: bot.about, trial: bot.trial || null, unit: k === "r" ? "R" : "%", reviewers: REVIEWERS, ...live, desk: deskStats,
      all, month: stats(trades.filter(inMonth), k), today: +trades.filter(t => new Date(t.out * 1000).toISOString().slice(0, 10) === today).reduce((s, t) => s + (t.money || 0), 0).toFixed(2),
      last: trades.slice(-8).reverse(), memory: memory.bots?.[bot.id] ? { top: memory.bots[bot.id].top, lessons: memory.bots[bot.id].lessons?.length || 0, verdict: memory.bots[bot.id].verdict } : null };
  }));
  const acct = k => (L[k].ok ? { login: L[k].login, balance: L[k].balance, equity: L[k].equity, currency: L[k].currency, stale: L[k].stale || null, algo: L[k].algo ?? null, marginLevel: L[k].marginLevel ?? null, experts: L[k].experts || [] } : { error: L[k].reason });
  return { at: new Date().toISOString(), month: MONTH, accounts: { main: acct("main"), gold: acct("gold") }, bots, risk: deskrisk.assess({ ledgers: L, bots }) };
}

module.exports = { BOTS, MONTH, REVIEWERS, status, tradesOf, stats, ledger, keyOf, inMonth };
