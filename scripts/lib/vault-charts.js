// The day in pictures: SVG charts for each Days note, written to
// Trading Desk/Charts/<date>/ and embedded with ![[...]]. Reads only saved files.
const fs = require("node:fs");
const path = require("node:path");
const S = require("./svgchart.js");
const { stoppedBy } = require("./vault-agents.js");
const ROOT = path.join(__dirname, "..", "..");
const BOOKS = path.join(ROOT, "data", "live", "books"), BTC = path.join(ROOT, "btc-bot", "data", "state.json");
const REGIONS = ["asia", "europe", "us", "hl-asia", "hl-europe", "hl-us"];
// Where a rejected setup stopped, by the trace stage that said no.
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const clock = sec => new Date(sec * 1000).toTimeString().slice(0, 5);
const localDate = sec => { const d = new Date(sec * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

function practiceBooks(date) {
  const out = [];
  for (const r of REGIONS) {
    const file = readJson(path.join(BOOKS, `${date}-${r}.json`));
    for (const b of Object.values(file || {})) if (b.policy === "all") out.push(b);
  }
  return out;
}

// Returns markdown lines; writes the SVGs beside the notes. vaultDir is "…/agents".
function dayCharts(day, state, vaultDir) {
  const date = day.date, rel = `Trading Desk/Charts/${date}`, dir = path.join(vaultDir, rel), out = [];
  fs.mkdirSync(dir, { recursive: true });
  const put = (name, svg, caption) => { if (!svg) return; fs.writeFileSync(path.join(dir, name), svg); out.push(`![[${rel}/${name}]]`, caption ? `*${caption}*` : "", ""); };

  // The four €50 accounts: today's result and every trade on one clock.
  const world = (state.world || []).map(a => ({ a, d: a.days.find(x => x.date === date) })).filter(x => x.d);
  const accounts = [{ label: "Crabel (main)", value: day.pnlEur, note: `${day.trades.length} trades` }];
  if (day.tjr) accounts.push({ label: "TJR", value: day.tjr.pnlEur, note: `${day.tjr.trades.length} trades` });
  for (const { a, d } of world) accounts.push({ label: a.name.split(" · ")[0], value: d.pnlEur, note: `${d.trades.length} trades` });
  put("accounts.svg", S.bars(`€50 accounts on ${date}`, accounts, "€"), "Each official account's result for the day.");

  const usOpen = 570, trades = [
    ...day.trades.map(t => ({ label: `${t.ticker} · Crabel`, from: t.entryMin - usOpen, to: t.exitMin - usOpen, value: t.pnlEur })),
    ...(day.tjr?.trades || []).map(t => ({ label: `${t.ticker} · TJR`, from: t.entryMin - usOpen, to: t.exitMin - usOpen, value: t.pnlEur })),
    ...world.flatMap(({ a, d }) => d.trades.map(t => ({ label: `${t.ticker} · ${a.name.split(" · ")[0]}`, from: t.afterOpen, to: t.afterOpen + t.heldMin, value: t.pnlEur }))),
  ];
  if (trades.length) put("timeline.svg", S.timeline("Every official trade, hours after its market's open", trades.slice(0, 40)), "Bar = time in the trade; green made money, red lost.");

  // Running equity of the official accounts up to this day.
  const upTo = days => days.filter(d => d.date <= date);
  const path4 = [{ name: "Crabel", days: upTo(state.days) }, ...(state.tjr ? [{ name: "TJR", days: upTo(state.tjr.days) }] : []), ...(state.world || []).map(a => ({ name: a.name.split(" · ")[0], days: upTo(a.days) }))]
    .filter(s => s.days.length).map(s => ({ name: s.name, points: [[0, 50], ...s.days.map((d, i) => [i + 1, d.endEur])] }));
  put("equity.svg", S.lines("Official accounts since the start (€)", path4, { xLabel: x => x ? `day ${Math.round(x)}` : "start", ticks: 30 }), "Each account started at 50 €.");

  // Practice, Focus and Hyperliquid books: intraday P&L, methods, and where setups stopped.
  const books = practiceBooks(date);
  // Short tape (the desk was busy or asleep): rebuild the curve from closed trades instead.
  const fromTrades = b => { let run = 0; const c = Object.values(b.items || {}).filter(i => i.status === "CLOSED" && i.exitSec).sort((x, y) => x.exitSec - y.exitSec);
    return c.length ? [[c[0].entrySec || c[0].exitSec, 0], ...c.map(i => [i.exitSec, run += i.pnlEur || 0])] : []; };
  const curves = books.map(b => ({ name: b.name.replace(" · $100k", ""), points: b.tape?.length > 2 ? b.tape.map(p => [p.t, p.e - b.startEur]) : fromTrades(b) })).filter(c => c.points.length > 1);
  const quiet = books.map(b => b.name.replace(" · $100k", "")).filter(n => !curves.some(c => c.name === n));
  put("practice.svg", S.lines("Practice books during the day ($ since the open of each book)", curves, { xLabel: clock, zeroLine: true }), `Times are your local time.${quiet.length ? ` No trades: ${quiet.join(", ")}.` : ""}`);
  const closed = books.flatMap(b => Object.values(b.items || {})).filter(i => i.status === "CLOSED");
  const byMethod = {};
  for (const i of closed) { const k = i.cand?.strategyName || i.cand?.strategy || "other"; (byMethod[k] ||= { value: 0, n: 0 }); byMethod[k].value += i.pnlEur || 0; byMethod[k].n++; }
  const methods = Object.entries(byMethod).map(([label, v]) => ({ label: label.length > 24 ? `${label.slice(0, 23)}…` : label, value: Math.round(v.value), note: `${v.n}` })).sort((a, b) => b.value - a.value);
  if (methods.length) put("methods.svg", S.bars("Practice books: result by method ($, trades)", methods, "$"), "All practice, Focus and Hyperliquid books together.");
  const funnel = {};
  for (const i of books.flatMap(b => Object.values(b.items || {}))) {
    const s = stoppedBy(i), k = s === "traded" ? "Traded" : s === "expired" ? "Expired, no fill" : s === "cancelled" ? "Cancelled" : `Stopped by ${s}`;
    funnel[k] = (funnel[k] || 0) + 1;
  }
  const f = Object.entries(funnel).map(([label, value]) => ({ label, value, color: label === "Traded" ? "#3fbf8f" : undefined })).sort((a, b) => b.value - a.value);
  if (f.length) put("funnel.svg", S.bars("What happened to every setup the scanner found", f, "", { signed: false }), "Count of setups across all practice books.");

  // BTC bot: equity against simply holding, with its trades.
  const btc = readJson(BTC);
  if (btc) {
    const pts = (btc.curve || []).filter(p => localDate(p.ts) === date), tr = (btc.state?.trades || btc.trades || []).filter(t => localDate(t.ts) === date);
    if (pts.length > 1) {
      const near = ts => pts.reduce((a, p) => Math.abs(p.ts - ts) < Math.abs(a.ts - ts) ? p : a);
      put("btc.svg", S.lines(`BTC bot on ${date} ($)`, [
        { name: "Bot", points: pts.map(p => [p.ts, p.equity]), marks: tr.map(t => [near(t.ts).ts, near(t.ts).equity, t.side === "BUY" ? "#5ab8f0" : "#f0b45a"]) },
        { name: "Hold BTC", points: pts.map(p => [p.ts, p.hold]), color: "#8494a7" }], { xLabel: clock }), `${tr.length} trades: blue dot buy, orange dot sell.`);
    }
  }
  return out.length ? ["## The day in pictures", "", ...out] : [];
}

// Hub chart: official equity across all days.
function hubChart(state, vaultDir) {
  const rel = "Trading Desk/Charts", dir = path.join(vaultDir, rel);
  fs.mkdirSync(dir, { recursive: true });
  const series = [{ name: "Crabel", days: state.days }, ...(state.tjr ? [{ name: "TJR", days: state.tjr.days }] : []), ...(state.world || []).map(a => ({ name: a.name.split(" · ")[0], days: a.days }))]
    .filter(s => s.days.length).map(s => ({ name: s.name, points: [[0, 50], ...s.days.map((d, i) => [i + 1, d.endEur])] }));
  const svg = S.lines("Official accounts (€)", series, { xLabel: x => x ? `day ${Math.round(x)}` : "start", ticks: 30 });
  if (!svg) return [];
  fs.writeFileSync(path.join(dir, "equity.svg"), svg);
  return [`![[${rel}/equity.svg]]`, ""];
}

module.exports = { dayCharts, hubChart };
