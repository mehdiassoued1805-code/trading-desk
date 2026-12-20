// Phone alerts: right after each 5-minute candle closes, each watched market's chart goes through the
// same strategy finder as My Practice ("Which strategy fits each ticker"), and each new setup is sent
// once to Telegram, with its chart checklist, and placed on the MetaTrader 5 demo account.
// Only markets the demo broker (TenTrade) trades, on its own prices (scripts/mt5_bridge.py): an alert is
// always a trade that can happen there. Several markets at once, one trade per method per market, 10 open at most. Once a day the desk replays every past setup with its checklist and its
// result (src/learn.js) and learns rules that skip what kept losing; each new rule is sent to Telegram.
// Setup: TELEGRAM_BOT_TOKEN=<token from @BotFather> in trading-desk/.env, then /start to the bot from
// the phone (the first chat that does is the only one that gets alerts). MT5_DEMO=off stops orders.
// node scripts/alerts.js charts   only draws MetaTrader's charts (mt5/TradingDesk.mq5): no message, no order. live.js starts it.
const fs = require("node:fs");
const { execFile } = require("node:child_process"), { promisify } = require("node:util");
const net = require("node:net");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
for (const f of ["core", "indicators", "structure", "strategies", "practice", "learn"]) require(path.join(ROOT, "src", f + ".js"));
const TD = globalThis.TD, { parseEnv } = require("./lib/alpaca"), registry = require("./registry"), { chartRows, writeCharts } = require("./lib/mt5charts"), trend = require("./lib/trendlive"), rsi2 = require("./lib/rsi2live"), ibs = require("./lib/ibslive"), liqsweep = require("./lib/liqsweeplive");

// TenTrade's markets whose usual spread is at most about a quarter of a normal 5-minute move (measured
// 2026-11-23 from 3,000 bars each); one contract per asset. Chosen by cost, never by past results.
// History: futures (2026-11-19), Hyperliquid (2026-11-20), these TenTrade markets (2026-11-23), all the user's choice.
const WATCH = ["USTEC.c", "JP225.c", "ES35.c", "DJ30.c", "DE40.c", "HK50.c", "XAUUSD", "UKOIL.c", "USOIL.c",
  "Chainlink", "LTCUSD", "BTCUSD", "Ethereum", "USDZAR", "USDNOK", "USDSEK", "EURNOK", "USDJPY"];
const DIR = path.join(ROOT, "data", "alerts"), FILE = path.join(DIR, "state.json"), HISTORY = path.join(DIR, "history-mt5.json"), LOCK_PORT = 8126, CHARTS_PORT = 8128, STALE_SEC = 1800;
const TRIAL = "alerts|tentrade 18 markets|learned skip rules";
const say = text => console.log(`${new Date().toLocaleString()} ${text}`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const readJson = (file, empty) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return empty; } };
const load = () => readJson(FILE, { chat: null, sent: {} });
const save = S => { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(S, null, 1)); };
const toBars = raw => raw.map(b => [Math.floor(b[0] / 60) % 1440, ...b.slice(1, 5).map(p => +p.toFixed(TD.pxDigits(p))), b[5]]);
const ctxOf = bars => TD.strategyContext({ bars, session: false, rollingVwap: 78 });
const fine = fn => { TD.finePrices = true; try { return fn(); } finally { TD.finePrices = false; } }; // small prices keep their decimals, as on the page

// New setups on one market's bars ([UTC sec, o, h, l, c, v]), each with the confirmations it is missing.
// Skips a chart whose newest bar is over 30 minutes old (market closed: an old setup is not news) and a
// method that lost money on this chart over 10+ trades. sent: keys already sent, so each goes out once.
function setups(sym, raw, sent, nowSec, strategies = TD.STRATEGIES) {
  if (!raw?.length || nowSec - raw.at(-1)[0] > STALE_SEC) return [];
  // Right at a candle's close the next one may have no trade yet: a flat placeholder stands for it, so a
  // signal on the candle that just closed counts now, not one candle later.
  const last = raw.at(-1), rows = last[0] + 300 <= nowSec ? [...raw, [last[0] + 300, last[4], last[4], last[4], last[4], 0]] : raw;
  return fine(() => {
    const bars = toBars(rows), ctx = ctxOf(bars);
    return TD.strategyPicks(strategies, ctx).filter(x => x.now && !(x.stats.signals >= 10 && x.stats.avg_r < 0))
      .map(x => ({ key: `${sym}|${x.s.id}|${rows[x.now.i][0]}`, sym, x, flags: TD.confirmations(bars, ctx, x.now) }))
      .filter(a => !sent[a.key]);
  });
}
// Every finished past setup on one market's bars, with its result and the confirmations it was missing.
const history = (sym, raw, strategies = TD.STRATEGIES) => fine(() => {
  const bars = toBars(raw), ctx = ctxOf(bars);
  return strategies.filter(s => !s.needsSession).flatMap(s => TD.strategySignals(s, ctx, { entryStart: -1, entryEnd: 9999, max: Infinity })
    .filter(g => g.result.status === "closed")
    .map(g => ({ key: `${sym}|${s.id}|${raw[g.i][0]}`, sym, method: s.id, side: g.side, t: raw[g.i][0], r: g.result.r, flags: TD.confirmations(bars, ctx, g) })));
});

// The MetaTrader 5 demo order for an alert: the stop and target as distances from the signal price, so
// they land right even when the alert came from Hyperliquid's price for a market the broker also has.
const orderFor = ({ sym, x }, riskPct = 1) => ({ sym, side: x.now.side === "long" ? 1 : -1, stopPct: Math.abs(x.now.ref - x.now.stop) / x.now.ref,
  targetPct: Math.abs(x.now.target - x.now.ref) / x.now.ref, riskPct, comment: `desk ${x.s.id}` });
// Runs scripts/mt5_bridge.py, which refuses any account that is not a demo account.
const bridge = (env, args, timeout = 30000) => new Promise(res => execFile(env.MT5_PYTHON || "py", [...(env.MT5_PYTHON ? [] : ["-3"]), path.join(__dirname, "mt5_bridge.py"), ...args],
  { timeout, windowsHide: true, maxBuffer: 256 * 2 ** 20 }, (e, so) => { try { res(JSON.parse(so)); } catch { res({ ok: false, reason: e ? e.message.split("\n")[0] : "no answer from the MetaTrader bridge" }); } }));
const mt5Line = r => (r.ok ? `MT5 demo: placed ${r.lots} lots ${r.symbol} at ${r.price}, stop ${r.sl}, target ${r.tp} (ticket ${r.ticket}).` : `MT5 demo: not placed. ${r.reason}`);

function text({ sym, x, flags = [], feed }, last = "Paper practice only. Look at the chart in My Practice before deciding.") {
  const n = x.now, st = x.stats, f = TD.fmtPx;
  return [`${n.side === "long" ? "🟢 LONG" : "🔴 SHORT"} ${sym} · ${x.s.name} (${x.s.trader}) · 5m${feed ? ` · ${feed} prices` : ""}`,
    `Entry about ${f(n.ref)} · stop ${f(n.stop)} · target ${f(n.target)}`,
    `Why: ${n.note}`,
    `Checklist: ${flags.length ? `⚠ ${flags.map(k => TD.LEARN_FLAGS[k]).join("; ")}` : "✅ every confirmation present"}`,
    `Record on its chart: ${st.signals ? `${st.wins} of ${st.signals} won, average ${st.avg_r >= 0 ? "+" : ""}${st.avg_r}R before fees${st.signals < 20 ? " (too few to trust)" : ""}` : "no past trades"}`,
    last].join("\n");
}

async function tg(token, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`Telegram ${method}: ${j.description || `HTTP ${r.status}`}`);
  return j.result;
}

// Bars for every watched market from the demo broker ({ markets, offset, common }). None while MetaTrader 5
// is closed: then nothing is scanned.
async function feeds(env, count) {
  const mt = await bridge(env, ["bars", JSON.stringify({ syms: WATCH, count })], 180000);
  if (!mt.ok) say(`no TenTrade prices, nothing scanned: ${mt.reason}`);
  return mt.ok ? mt : { markets: {} };
}

// Once a day: replay every past setup (about 10 weeks of the broker's bars), keep each
// one ever seen, and learn the skip rules from all of them. New and dropped rules go to Telegram.
async function learn(env, token, S) {
  const day = new Date().toISOString().slice(0, 10);
  if (S.learnedOn === day) return;
  registry.register({ id: TRIAL, family: "alerts", rule: "phone alerts' setups on 18 TenTrade markets, traded on the MT5 demo (one per method per market, 10 open at most); a setup is skipped when a rule learned by TD.learnRules (src/learn.js) blocks it", source: "scripts/alerts.js" });
  const F = (await feeds(env, 20000)).markets;
  if (!Object.keys(F).length) return; // no prices today yet: try again on the next pass
  const H = readJson(HISTORY, {}), cut = Date.now() / 1000 - 180 * 86400;
  for (const sym of WATCH) if (F[sym]?.bars.length > 100) for (const h of history(sym, F[sym].bars)) H[h.key] ??= h;
  for (const k in H) if (H[k].t < cut) delete H[k];
  fs.writeFileSync(HISTORY, JSON.stringify(H));
  const all = Object.values(H), rules = TD.learnRules(all), was = new Set((S.rules || []).map(r => r.key)), now = new Set(rules.map(r => r.key));
  const added = rules.filter(r => !was.has(r.key)), dropped = (S.rules || []).filter(r => !now.has(r.key));
  S.rules = rules; S.learnedOn = day; S.learnedFrom = all.length; save(S);
  say(`learned from ${all.length} past setups: ${rules.length} skip rules`);
  if (added.length || dropped.length) await tg(token, "sendMessage", { chat_id: S.chat, text: [`🧠 The desk replayed ${all.length} past setups and changed what it skips.`,
    ...added.map(r => `➕ Skip: ${TD.ruleText(r)}`), ...dropped.map(r => `➖ No longer skipped (the losses did not hold): ${TD.ruleText(r)}`)].join("\n") });
}

const readEnv = () => { try { return parseEnv(fs.readFileSync(path.join(ROOT, ".env"), "utf8")); } catch { return {}; } };
// A market's chart file: the analysis, then E, the newest candle it has seen (so the chart can say it is out of date).
const chartFile = (sym, raw, setups, offset, rules) => fine(() => chartRows({ sym, raw, S: TD.structure(toBars(raw), { k: 5 }), offset, setups, rules })) + `E,${raw.at(-1)[0] + (offset || 0)}\r\n`;
// Draws only. Skipped while the alerts' MetaTrader is closed, which reading its prices would open.
async function drawOnly() {
  const { stdout } = await promisify(execFile)("powershell", ["-NoProfile", "-Command", "(Get-Process terminal64 -ErrorAction SilentlyContinue).Path"], { windowsHide: true, timeout: 30000 });
  if (!stdout.toLowerCase().includes("program files\\metatrader 5\\terminal64.exe")) return;
  const env = readEnv(), S = load(), now = Date.now() / 1000, F = await feeds(env, 1500), files = {};
  for (const sym of WATCH) { const raw = F.markets[sym]?.bars; if (raw?.length) files[sym] = chartFile(sym, raw, setups(sym, raw, {}, now), F.offset, S.rules || []); }
  if (F.common) writeCharts(F.common, files, WATCH);
}

// The Risk Manager's alarms (data/risk/risk.json, written by live.js every 30 s; scripts/lib/deskrisk.js):
// each new alert or halt goes to the phone once. A check that has been gone for 6 hours may be sent again.
async function riskAlarms(token, S) {
  let risk = null; try { risk = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "risk", "risk.json"), "utf8")); } catch { return; }
  if (!risk?.at || Date.now() - Date.parse(risk.at) > 10 * 60000) return; // the desk is down: its view is old
  const loud = (risk.checks || []).filter(c => c.level === "alert" || c.level === "halt"), sent = S.riskSent || {};
  for (const c of loud.filter(c => !sent[c.id])) {
    try { await tg(token, "sendMessage", { chat_id: S.chat, text: `${c.level === "halt" ? "⛔ RISK HALT" : "⚠️ Risk"} · ${c.text}\nDemo only. Nothing was closed: the Risk Manager only stops new desk orders.` }); sent[c.id] = Date.now(); }
    catch (e) { say(`risk alarm not sent: ${e.message}`); }
  }
  for (const id of Object.keys(sent)) if (!loud.some(c => c.id === id) && Date.now() - sent[id] > 6 * 3600e3) delete sent[id];
  S.riskSent = sent; save(S);
}

async function pass() {
  const env = readEnv();
  const token = env.TELEGRAM_BOT_TOKEN, S = load();
  if (!token) return say("waiting: add TELEGRAM_BOT_TOKEN to trading-desk/.env");
  if (!/^\d+:[\w-]{30,}$/.test(token)) return say("TELEGRAM_BOT_TOKEN in .env does not look like a bot token");
  if (!S.chat) {
    const m = (await tg(token, "getUpdates", { timeout: 0 })).map(u => u.message).find(x => x?.text?.startsWith("/start"));
    if (!m) return say("waiting: send /start to your bot from your phone");
    S.chat = m.chat.id; save(S);
    say(`linked to chat ${S.chat}`);
  }
  // A welcome on linking, and a note whenever the watched markets change.
  const labels = `the TenTrade demo's ${WATCH.length} markets (${WATCH.join(", ")})`;
  if (S.markets !== labels) {
    await tg(token, "sendMessage", { chat_id: S.chat, text: S.markets ? `Trading Desk alerts now cover ${labels} instead of ${S.markets}.` : `Trading Desk alerts are on: ${labels}, 5-minute charts, checked as each candle closes. Each new setup is sent once. Paper practice only.` });
    S.markets = labels; save(S);
  }
  await riskAlarms(token, S);
  const now = Date.now() / 1000, F = await feeds(env, 1500), files = {};
  for (const sym of WATCH) {
    const raw = F.markets[sym]?.bars;
    if (!raw) continue;
    const cur = setups(sym, raw, {}, now); // every current setup, for the MetaTrader chart; new ones are also sent
    files[sym] = chartFile(sym, raw, cur, F.offset, S.rules || []);
    for (const a of cur.filter(a => !S.sent[a.key])) {
      a.feed = "TenTrade";
      S.sent[a.key] = now; save(S); // marked first, so a failed message never places the same order twice
      const blocks = TD.ruleBlocks(S.rules || [], { flags: a.flags, method: a.x.s.id, sym });
      let last;
      if (blocks.length) last = `Not traded: the desk learned to skip this. ${TD.ruleText(blocks[0])}`;
      // The user stopped these demo orders on 2026-11-30 (5-minute methods lost about -0.16R a trade live and
      // -0.5R to -1.6R in the replay with real spread); the alerts still go out. MT5_ALERT_TRADES=on in .env restarts them.
      else if (env.MT5_ALERT_TRADES !== "on") last = "Not traded: 5-minute demo trades are off (MT5_ALERT_TRADES=on in .env turns them back on).";
      else if (env.MT5_DEMO !== "off") { // automatic demo orders, the user's choice on 2026-11-23
        const req = { ...orderFor(a, +env.MT5_RISK_PCT || 1), maxOpen: +env.MT5_MAX_OPEN || 10 }, r = await bridge(env, ["order", JSON.stringify(req)]);
        fs.appendFileSync(path.join(DIR, "mt5.jsonl"), JSON.stringify({ at: new Date().toISOString(), key: a.key, feed: a.feed, flags: a.flags, req, r }) + "\n");
        last = mt5Line(r);
      }
      say(`${a.key}: ${last || "alert only"}`);
      await tg(token, "sendMessage", { chat_id: S.chat, text: text(a, last) });
    }
  }
  // The analysis for mt5/TradingDesk.mq5 on MetaTrader's charts.
  if (F.common) try { writeCharts(F.common, files, WATCH); } catch (e) { say(`MetaTrader chart files: ${e.message}`); }
  // The IBS forward test (scripts/lib/ibslive.js): first, as it acts in the 5 minutes before a close.
  if (env.MT5_DEMO !== "off") await ibs.run({ bridge, env, say, S, nowSec: now, send: text => tg(token, "sendMessage", { chat_id: S.chat, text }) }).catch(e => say(`IBS test: ${e.message}`));
  // The 1-hour trend follower's forward test (scripts/lib/trendlive.js), once per new 1-hour candle.
  if (env.MT5_DEMO !== "off") await trend.run({ bridge, env, say, S, nowSec: now, send: text => tg(token, "sendMessage", { chat_id: S.chat, text }) }).catch(e => say(`trend test: ${e.message}`));
  // Connors' RSI(2) forward test on the index CFDs (scripts/lib/rsi2live.js), checked hourly, acts once a daily candle.
  if (env.MT5_DEMO !== "off") await rsi2.run({ bridge, env, say, S, nowSec: now, send: text => tg(token, "sendMessage", { chat_id: S.chat, text }) }).catch(e => say(`RSI(2) test: ${e.message}`));
  // Experiment av's liquidation sweep forward test on BTC/ETH (scripts/lib/liqsweeplive.js): each closed 15-minute candle, out after 1 h.
  if (env.MT5_DEMO !== "off") await liqsweep.run({ bridge, env, say, S, nowSec: now, send: text => tg(token, "sendMessage", { chat_id: S.chat, text }) }).catch(e => say(`liquidation sweep test: ${e.message}`));
  for (const k in S.sent) if (now - S.sent[k] > 3 * 86400) delete S.sent[k];
  save(S);
  await learn(env, token, S);
}

// One copy only: the port is a lock, so the engine's copy exits quietly (code 0, not restarted) if one runs.
if (require.main === module) {
  const charts = process.argv[2] === "charts", name = charts ? "chart drawings" : "alerts";
  process.once("disconnect", () => process.exit(0)); // live.js, which started the drawings, has ended
  net.createServer().once("error", () => { say(`${name} already running`); process.exit(0); }).listen(charts ? CHARTS_PORT : LOCK_PORT, "127.0.0.1", async () => {
    say(`${name} started for ${WATCH.length} TenTrade markets`);
    for (;;) {
      try { await (charts ? drawOnly() : pass()); } catch (e) { say(e.message); }
      await sleep(300000 - (Date.now() % 300000) + 3000); // 3 s after each 5-minute candle closes
    }
  });
}
module.exports = { setups, history, text, orderFor, mt5Line, chartFile };
