// Live London Strategic Edge trades for the CME futures the desk shows, over its WebSocket (free key: 16 symbols at once,
// one connection, 50 GiB a month). Ticks become 1-minute bars of the CME sessions (18:00 to 17:00 New York) since the
// history files end. Read-only: prices in, nothing out. The key goes only to data-ws.londonstrategicedge.com, never to a log.
const fs = require("node:fs");
const path = require("node:path");
const lse = require("./lse");
const { sessionKey } = require("./futuresmath");

const URL = "wss://data-ws.londonstrategicedge.com";
const WANT = ["ES=F", "NQ=F", "YM=F", "RTY=F", "GC=F", "SI=F", "PL=F", "HG=F", "CL=F", "BZ=F", "NG=F", "6E=F", "6J=F", "6B=F", "ZN=F"]; // 15 of the 16 slots
const STATE = path.join(__dirname, "..", "..", "data", "lse", "stream.json"); // bytes received this UTC month
const BUDGET = 45 * 2 ** 30; // stop short of the free 50 GiB; the charts fall back to Yahoo until the month turns
const wire = Object.fromEntries(WANT.map(s => [`${lse.map(s)[1]}.F`, s])); // SP500.F -> ES=F
const S = Object.fromEntries(WANT.map(s => [s, { last: null, days: new Map() }]));
const health = { connected: false, since: null, error: null, ticks: 0, month: null, bytes: 0 };
let ws = null, retry = 5000, timers = [];
const key = t => sessionKey(t * 1000);

function load() { try { Object.assign(health, JSON.parse(fs.readFileSync(STATE, "utf8"))); } catch { /* first run */ } }
function save() { try { fs.mkdirSync(path.dirname(STATE), { recursive: true }); fs.writeFileSync(STATE, JSON.stringify({ month: health.month, bytes: health.bytes })); } catch { /* next time */ } }
const monthNow = () => new Date().toISOString().slice(0, 7);

// One trade into the 1-minute bars of its session; sessions older than three are dropped.
function onTick(s, price, t, vol, since) {
  const x = S[s]; if (!x || !(price > 0) || !Number.isFinite(t)) return;
  if (!x.last || t >= x.last.t) x.last = { price, t };
  if (since == null || t < since - 5) return; // the first tick after subscribing is the last price, maybe from days ago
  const d = key(t), m = t - (t % 60);
  if (!x.days.has(d)) { x.days.set(d, []); for (const k of [...x.days.keys()].sort().slice(0, -3)) x.days.delete(k); }
  const bars = x.days.get(d), b = bars.at(-1);
  if (b && b[0] === m) { b[2] = Math.max(b[2], price); b[3] = Math.min(b[3], price); b[4] = price; b[5] += vol || 0; }
  else if (!b || m > b[0]) bars.push([m, price, price, price, price, vol || 0]);
}

// Bars of the sessions after trade date `after` (the history files' last day) at `step` seconds ("day": one bar a session),
// or null when the stream was not connected for all of them, so a chart never shows a hole as if it were real.
function barsAfter(sym, after, step) {
  const x = S[sym]; if (!x || !health.connected || health.since == null) return null;
  const days = [...x.days.keys()].filter(d => d > after).sort();
  if (key(health.since) >= (days[0] ?? key(Date.now() / 1000))) return null;
  const out = [];
  for (const d of days) for (const b of x.days.get(d)) {
    const t = step === "day" ? x.days.get(d)[0][0] : b[0] - (b[0] % step), p = out.at(-1);
    if (p && p[0] === t) { p[2] = Math.max(p[2], b[2]); p[3] = Math.min(p[3], b[3]); p[4] = b[4]; p[5] += b[5]; } else out.push([t, ...b.slice(1)]);
  }
  return out;
}
const last = sym => S[sym]?.last ?? null;

function connect() {
  if (ws || !lse.key()) return;
  if (health.month !== monthNow()) { health.month = monthNow(); health.bytes = 0; }
  if (health.bytes > BUDGET) { health.error = "monthly streaming allowance nearly used: stopped until next month"; return later(36e5); }
  ws = new WebSocket(URL);
  ws.onmessage = e => {
    health.bytes += e.data.length || 0;
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.type === "welcome") ws.send(JSON.stringify({ action: "auth", api_key: lse.key() }));
    else if (m.type === "authenticated") { health.connected = true; health.since = Date.now() / 1000; health.error = null; retry = 5000; for (const w of Object.keys(wire)) ws.send(JSON.stringify({ action: "subscribe", symbol: w })); }
    else if (m.type === "tick") { health.ticks++; onTick(wire[m.symbol], +m.price, Date.parse(String(m.ts).replace(/(\.\d{3})\d+/, "$1")) / 1000, +m.volume, health.since); }
    else if (m.type === "error") health.error = String(m.message || m.code || "refused").slice(0, 200);
    if (health.bytes > BUDGET) ws.close();
  };
  ws.onclose = () => { ws = null; health.connected = false; health.since = null; save(); later(retry); retry = Math.min(retry * 2, 3e5); };
  ws.onerror = () => { health.error ||= "connection failed"; };
}
function later(ms) { const t = setTimeout(connect, ms); t.unref?.(); timers.push(t); }

function start() {
  if (timers.length || !lse.key() || typeof WebSocket !== "function") return false;
  load(); connect();
  const ping = setInterval(() => { try { ws?.send(JSON.stringify({ action: "ping" })); } catch { /* reconnects on close */ } save(); }, 3e5);
  ping.unref?.(); timers.push(ping);
  return true;
}

module.exports = { start, barsAfter, last, health, WANT, onTick, _state: S };
