// Price alerts for the Crypto chart. Kept in data/crypto/alerts.json and checked every 2 s against the high and low of
// every second the Binance USD-M trade stream saw since the last check, so a wick through the level counts.
// An alert only tells you; it never places an order.
const fs = require("node:fs");
const path = require("node:path");
const C = require("./cryptostream");
const FILE = path.join(__dirname, "..", "..", "data", "crypto", "alerts.json"), MAX = 50;
let list = null, last = {}, timer = null;
const load = () => { if (!list) { try { list = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { list = []; } } return list; };
const save = () => { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(list, null, 1)); };
const lastPrice = sym => C.S.sym[sym]?.tape.at(-1)?.p ?? null;

// Validated here because the body comes from a browser.
function change(q) {
  load();
  if (q?.action === "del") { const n = list.length; list = list.filter(a => a.id !== String(q.id)); if (list.length !== n) save(); return { ok: list.length !== n }; }
  if (q?.action === "clear") { const n = list.length; list = list.filter(a => !(a.hit && a.sym === q.sym)); if (list.length !== n) save(); return { ok: true }; }
  if (q?.action !== "add") return { error: "action must be add, del or clear" };
  const price = Number(q.price), now = lastPrice(q.sym);
  if (!C.SYMS[q.sym]) return { error: "unknown symbol" };
  if (!(price > 0) || !Number.isFinite(price)) return { error: "price must be a positive number" };
  if (now == null) return { error: "no live price yet: the trade stream has not sent a trade for this symbol" };
  if (list.filter(a => !a.hit).length >= MAX) return { error: `at most ${MAX} waiting alerts` };
  const a = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, sym: q.sym, price, dir: price >= now ? "above" : "below", note: String(q.note || "").slice(0, 80), at: Date.now(), from: now, hit: null, hitPrice: null };
  list.push(a); save(); return { ok: true, alert: a };
}

// rows: [t, o, h, l, c, v, takerBuy] per second (cryptomath.addSecond); pure so it can be tested.
function check(alerts, rowsBySym, now) {
  let changed = false;
  for (const a of alerts) {
    if (a.hit) continue;
    for (const r of rowsBySym[a.sym] || []) if (r[0] >= a.at - 1000 && (a.dir === "above" ? r[2] >= a.price : r[3] <= a.price)) { a.hit = Math.max(r[0], a.at); a.hitPrice = a.dir === "above" ? r[2] : r[3]; changed = true; break; }
  }
  return changed;
}

function tick() {
  load(); if (!list.some(a => !a.hit)) return;
  const rows = {};
  for (const s of Object.keys(C.SYMS)) { const from = last[s] ?? Date.now() - 5000; rows[s] = [...(C.S.sym[s].secs?.values() || [])].filter(r => r[0] >= from - 1000); last[s] = Date.now(); }
  if (check(list, rows, Date.now())) save();
}
const forSym = sym => load().filter(a => a.sym === sym);
function start() { if (!timer) { timer = setInterval(tick, 2000); timer.unref?.(); } }

module.exports = { change, check, forSym, start };
