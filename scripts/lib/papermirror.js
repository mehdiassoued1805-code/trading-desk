// Copies the $100,000 practice book to an Alpaca PAPER account, so the trades can be watched
// on a phone at app.alpaca.markets. It can reach only the paper address below, stays
// off until .env has ALPACA_MIRROR=on, and refuses an account that isn't a paper one.
// It never decides anything: it copies decisions the desk already made. A mirror
// failure never touches the desk, the books or the official accounts.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { writeJson, readJson } = require("./store");
const { parseEnv, headers } = require("./alpaca");

const PAPER = "https://paper-api.alpaca.markets";
const ROOT = path.join(__dirname, "..", "..");
const FILE = path.join(ROOT, "data", "live", "mirror.json");
const LIMITS = {
  maxOpen: 8,        // the practice book's own limit
  maxOrderUsd: 50000, // whole shares only, so a position can be long or short
  maxSignalAgeSec: 1200, // a fill older than 20 minutes is not copied
  lastEntryMin: 945,  // no new copies after 15:45 ET
  flatMin: 950,       // everything flat at 15:50 ET: the desk's own exit arrives after the close
};

const clientId = (id, kind) => `td-${crypto.createHash("sha1").update(`${id}|${kind}`).digest("hex").slice(0, 28)}`;

// Pure decision step: what to send now. items are the books' trades, ctx is the moment.
function planActions(state, items, ctx, limits = LIMITS) {
  const actions = [], orders = state.orders, byId = new Map(items.map(x => [x.id, x]));
  const open = () => Object.values(orders).filter(o => o.status === "open");
  for (const o of open()) {
    const it = byId.get(o.id);
    const reason = o.date !== ctx.date ? "left from an earlier day" : ctx.nyMins >= limits.flatMin ? "flat before the close" : it && it.status === "CLOSED" ? it.exitReason : null;
    if (reason && ctx.marketOpen) actions.push({ kind: "exit", id: o.id, symbol: o.symbol, side: o.side === "buy" ? "sell" : "buy", qty: o.qty, reason });
  }
  const skip = (it, reason) => actions.push({ kind: "skip", id: it.id, symbol: it.symbol, reason });
  let count = open().length;
  const busy = new Set(open().map(o => o.symbol));
  for (const it of items) {
    if (it.status !== "OPEN" || orders[it.id]) continue;
    if (!ctx.marketOpen) { skip(it, "market closed"); continue; }
    if (ctx.nowSec - it.entrySec > limits.maxSignalAgeSec) { skip(it, "fill too old to copy"); continue; }
    if (ctx.nyMins > limits.lastEntryMin) { skip(it, "too close to the end of the session"); continue; }
    if (busy.has(it.symbol)) { skip(it, "another account already holds this ticker here"); continue; }
    if (count >= limits.maxOpen) { skip(it, "mirror position limit"); continue; }
    const qty = Math.floor(Math.min(it.usd, limits.maxOrderUsd) / it.entry);
    if (!(qty >= 1)) { skip(it, "size rounds to zero shares"); continue; }
    actions.push({ kind: "entry", id: it.id, symbol: it.symbol, side: it.side > 0 ? "buy" : "sell", qty, account: it.account, date: ctx.date });
    busy.add(it.symbol); count++;
  }
  return actions;
}

// Applies actions through send(path, body). A failed entry is not retried, because
// the moment has passed. A failed exit stays open and is tried again on the next pass.
async function applyActions(state, actions, send, nowIso) {
  const note = (a, text) => { state.log = [...state.log, { at: nowIso, symbol: a.symbol, text }].slice(-60); };
  for (const a of actions) {
    if (a.kind === "skip") { state.orders[a.id] = { id: a.id, symbol: a.symbol, status: "skipped", reason: a.reason }; continue; }
    const body = { symbol: a.symbol, qty: String(a.qty), side: a.side, type: "market", time_in_force: "day", client_order_id: clientId(a.id, a.kind) };
    try {
      await send("/v2/orders", body);
      if (a.kind === "entry") state.orders[a.id] = { id: a.id, symbol: a.symbol, side: a.side, qty: a.qty, account: a.account, date: a.date, status: "open", sentAt: nowIso };
      else Object.assign(state.orders[a.id], { status: "closed", closedAt: nowIso, reason: a.reason });
      note(a, `${a.side} ${a.qty}, ${a.kind === "entry" ? a.account : a.reason}`);
      state.lastError = null;
    } catch (e) {
      state.lastError = { at: nowIso, message: e.message };
      if (a.kind === "entry") state.orders[a.id] = { id: a.id, symbol: a.symbol, status: "skipped", reason: e.message };
      note(a, `failed: ${e.message}`);
    }
  }
  return state;
}

const flag = () => {
  try { return parseEnv(fs.readFileSync(path.join(ROOT, ".env"), "utf8")).ALPACA_MIRROR === "on"; } catch { return false; }
};

async function call(route, body) {
  const r = await fetch(`${PAPER}${route}`, { method: body ? "POST" : "GET", headers: { ...headers(), "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  // The same client id twice means the order already went in, for example before a restart.
  if (r.status === 422 && /client_order_id/.test(j.message || "")) return j;
  if (!r.ok) throw new Error(`Alpaca answered HTTP ${r.status}${j.message ? `: ${String(j.message).slice(0, 120)}` : ""}`);
  return j;
}

// Paper account numbers start with PA. Anything else stops the mirror for good.
async function verifyPaper() {
  const a = await call("/v2/account");
  if (!String(a.account_number || "").startsWith("PA")) throw new Error("This is not a paper account, so the mirror refuses to run");
  return { status: a.status };
}

const load = () => { try { return readJson(FILE).value; } catch { return { orders: {}, log: [], lastError: null }; } };
let state = null, verified = false, refused = null;

async function sync({ items, nyDate, nyMins }) {
  if (refused || !flag()) return;
  state ||= load();
  try {
    if (!verified) { await verifyPaper(); verified = true; }
    const hasOpen = Object.values(state.orders).some(o => o.status === "open");
    const fresh = items.filter(x => x.status === "OPEN" && !state.orders[x.id]);
    if (!hasOpen && !fresh.length) return;
    const clock = await call("/v2/clock");
    const nowSec = Date.now() / 1000;
    const actions = planActions(state, items, { nowSec, nyMins, date: nyDate, marketOpen: !!clock.is_open });
    if (!actions.length) return;
    await applyActions(state, actions, call, new Date().toISOString());
    writeJson(FILE, state, 1);
  } catch (e) {
    if (e.message.includes("not a paper account")) refused = e.message;
    state.lastError = { at: new Date().toISOString(), message: e.message };
    console.log(`Paper mirror: ${e.message}`);
  }
}

function status() {
  if (!flag()) return { enabled: false };
  const s = state || load(), list = Object.values(s.orders);
  return { enabled: true, refused, verified, open: list.filter(o => o.status === "open").map(o => `${o.side} ${o.qty} ${o.symbol}`), sent: list.filter(o => o.status === "open" || o.status === "closed").length, skipped: list.filter(o => o.status === "skipped").length, lastError: s.lastError, log: s.log.slice(-8) };
}

module.exports = { LIMITS, clientId, planActions, applyActions, verifyPaper, sync, status };

// node scripts/lib/papermirror.js   checks the account and sends nothing.
if (require.main === module) {
  verifyPaper().then(a => console.log(`Paper account confirmed, status ${a.status}. No orders were sent.`)).catch(e => { console.log(`Stopped: ${e.message}`); process.exit(1); });
}
