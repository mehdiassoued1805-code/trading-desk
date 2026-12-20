// Draws the local desk's state. There is no sample data here: an empty state shows
// an empty panel with the reason.
const $ = id => document.getElementById(id);
const el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
const eur = v => (v == null ? "n/a" : `${v > 0 ? "+" : v < 0 ? "−" : ""}€${Math.abs(v).toFixed(2)}`);
const row = (cells, cls) => { const tr = el("tr", cls); for (const c of cells) tr.append(c instanceof Node ? (() => { const td = el("td"); td.append(c); return td; })() : el("td", "", c ?? "")); return tr; };
const signed = v => el("span", v > 0 ? "pos" : v < 0 ? "neg" : "", eur(v));
const none = (cols, text) => { const tr = el("tr"), td = el("td", "empty", text); td.colSpan = cols; tr.append(td); return tr; };
const ago = iso => { if (!iso) return "not yet"; const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? "just now" : m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
let selected = null, radarTab = "us", bookId = null, flowId = null, last = null;

async function tick() {
  let s, h;
  try { [s, h] = await Promise.all([fetch("state.json").then(r => r.json()), fetch("health.json").then(r => r.json())]); }
  catch { $("alert").hidden = false; $("alert").textContent = "The live desk isn't answering. It restarts by itself; if this stays, check trading-desk/data/live.log."; return; }
  last = s;
  const D = s.desk;
  $("alert").hidden = !D.safety.halted;
  if (D.safety.halted) $("alert").textContent = `Safety halt: ${D.safety.reason}. No new simulated entries. Open positions are still managed.`;
  $("updated").textContent = s.updated ? `Last new bar ${new Date(s.updated).toLocaleTimeString()} · checks every 30 seconds` : "Loading today's bars…";
  drawSessions(s); drawAgents(D); drawAccounts(s); drawRadar(D); drawBooks(D); drawDecisions(D); drawPerformance(D); drawHealth(h);
  if (!selected || !s.charts.includes(selected)) selected = s.charts.find(x => x === "SPY") || s.charts[0];
  $("tickers").replaceChildren(...s.charts.filter(x => x !== "SPY").sort().map(x => {
    const c = el("button", "chip" + (x === selected ? " on" : ""), x); c.onclick = () => { selected = x; drawChart(); }; return c;
  }));
  drawChart(); drawMoney();
}

function drawSessions(s) {
  $("sessions").replaceChildren(...["asia", "europe", "us"].map(id => {
    const x = s.sessions[id]; if (!x) return el("div", "card", id);
    const box = el("div", "card" + (x.open ? " open" : "")), b = el("b");
    b.append(el("span", "dot"), x.name, el("span", "muted", x.holiday ? `closed: ${x.holiday}` : x.earlyClose ? "early close" : x.open ? "open" : "closed"));
    box.append(b, el("span", "muted", `${x.opens}–${x.closes} your time`),
      el("span", x.freshness === "stale" ? "warn" : "muted", x.open ? (x.delayMin != null ? `Latest bar ${x.lastBar}, ${x.delayMin} min behind${x.freshness === "stale" ? ": too old to trade" : ""}` : "Waiting for the first bar") : (x.lastBar ? `Last bar ${x.lastBar}` : "")));
    return box;
  }));
}

function drawAgents(D) {
  $("agents").replaceChildren(...D.agents.map(a => {
    const box = el("div", "card"), b = el("b");
    const recent = a.last && Date.now() - Date.parse(a.last) < 600000;
    b.append(el("span", "dot" + (recent ? " on" : "")), a.name);
    box.append(b, el("span", "muted", a.role), el("span", "muted", `${a.detail} · ${ago(a.last)}`));
    return box;
  }));
}

function drawAccounts(s) {
  const D = s.desk, O = D.official || {}, book = (a, p) => D.books.find(b => b.id === `${a}:${p}`);
  $("acct-note").textContent = "Official: decided after each session and never rewritten. Live view: same rules, estimated during the session. Books: delayed fills only, a separate €50 record for each policy.";
  const usd = v => `$${Number(v).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  const practiceRows = ["asia", "europe", "us"].map(r => { const pb = book(`practice-${r}`, "all"), x = D.practice?.[r], total = x?.total;
    return row([`Practice ${x?.name ?? r}`, total ? usd(total.equity) : usd(100000), total ? `${total.days.length} days` : "", "", pb ? `${pb.funnel.closed} trades, ${pb.dayPnl >= 0 ? "+" : "−"}${usd(Math.abs(pb.dayPnl))} ${pb.date.slice(5)}` : "starts next session", "", ""]); });
  const focusRows = ["europe", "asia"].map(r => { const fb = book(`focus-${r}`, "all"); return row([`Focus ${r}`, usd(100000), "", "", fb ? `${fb.funnel.closed} trades, ${fb.dayPnl >= 0 ? "+" : "−"}${usd(Math.abs(fb.dayPnl))} ${fb.date.slice(5)}` : "starts next session", "", ""]); });
  const hlRows = ["asia", "europe"].map(r => { const b = book(`hl-${r}`, "all"), total = D.practice?.[`hl-${r}`]?.total; return row([`Hyperliquid ${r} (live data)`, total ? usd(total.equity) : usd(100000), total ? `${total.days.length} days` : "", "", b ? `${b.funnel.closed} trades, ${b.dayPnl >= 0 ? "+" : "−"}${usd(Math.abs(b.dayPnl))} ${b.date.slice(5)}` : "starts next window", "", ""]); });
  $("accounts").replaceChildren(...hlRows, ...practiceRows, ...focusRows, ...["crabel", "tjr", "europe", "asia"].map(id => {
    const o = O[id], l = s.accounts[id], m = book(id, "mirror"), g = book(id, "gradeA");
    return row([o?.name ?? id, o ? `€${o.equity.toFixed(2)}` : "n/a", o ? `${o.days}/${O.plannedDays ?? 7}` : "", l ? `€${l.equity.toFixed(2)}` : "n/a", l ? (() => { const d = el("span"); d.append(signed(l.realized + l.unrealized), ` ${l.date.slice(5)}${l.note?.startsWith("warm") ? " warm-up" : ""}`); return d; })() : "", m ? `€${m.equity.toFixed(2)}` : "not started", g ? `€${g.equity.toFixed(2)}` : "not started"]);
  }));
}

function drawRadar(D) {
  $("radar-tabs").replaceChildren(...["asia", "europe", "us"].map(id => { const c = el("button", "chip" + (id === radarTab ? " on" : ""), id); c.onclick = () => { radarTab = id; drawRadar(last.desk); }; return c; }));
  const rows = D.radar[radarTab] || [];
  rows.sort((a, b) => (b.signal ? 1 : 0) - (a.signal ? 1 : 0) || a.symbol.localeCompare(b.symbol));
  $("radar").replaceChildren(...(rows.length ? rows.map(r => {
    const tr = row([r.symbol, el("span", `st ${r.status.replace(" ", "")}`, r.status), r.last, r.changePct != null ? `${r.changePct}%` : "", r.aboveVwap == null ? "" : r.aboveVwap ? "above" : "below", r.relVol ?? "n/a", r.delayMin != null ? `${r.delayMin}m` : "",
      r.signal ? `${r.signal.direction} ${r.signal.grade ? "· " + r.signal.grade : ""}` : "none"], "click");
    tr.onclick = () => { selected = r.symbol; drawChart(); };
    return tr;
  }) : [none(8, "This market has not been scanned yet.")]));
}

function drawBooks(D) {
  const sel = $("book"), ids = D.books.map(b => b.id);
  if (sel.options.length !== ids.length) sel.replaceChildren(...D.books.map(b => { const o = el("option", "", `${b.name} · ${b.label} · ${b.date}`); o.value = b.id; return o; }));
  if (!bookId || !ids.includes(bookId)) bookId = ids[0] ?? null;
  sel.value = bookId ?? ""; sel.onchange = () => { bookId = sel.value; drawBooks(last.desk); drawMoney(); };
  const b = D.books.find(x => x.id === bookId);
  if (!b) {
    $("funnel").replaceChildren(el("p", "empty", "No book yet. A book opens when its session runs, and never after the fact."));
    $("risk").replaceChildren(el("p", "empty", "Nothing to monitor until a session runs.")); $("risk-kv").replaceChildren();
    return;
  }
  const f = b.funnel, max = Math.max(1, f.signals);
  const stage = (label, n, cls = "") => { const r = el("div", "bar"), t = el("div", "track"), i = el("div", `fill ${cls}`); t.append(i); i.style.width = `${n / max * 100}%`; r.append(el("span", "", label), t, el("span", "", n)); return r; };
  $("funnel").replaceChildren(stage("Signals (ATLAS)", f.signals), stage("Match strategy", f.matched), stage("Grade A", f.gradeA, "gold"), stage("Grade B", f.gradeB), stage("Grade C", f.gradeC, "bad"), stage("HYDRA vetoes", f.vetoed, "bad"), stage("Approved", f.approved, "good"), stage("Filled", f.filled, "good"));
  const R = D.rules, dayPnl = b.dayPnl, limit = -R.dailyLossLimitPct / 100 * b.startEur, cur = b.currency === "USD" ? "$" : "€", cash = v => `${v > 0 ? "+" : v < 0 ? "−" : ""}${cur}${Math.abs(v).toFixed(2)}`, practice = /^(practice|focus|hl-)/.test(b.account), maxPos = practice ? 8 : R.maxOpenPositions, maxStreak = practice ? 8 : R.maxConsecutiveLosses;
  const gauge = (label, val, top, text, bad) => { const r = el("div", "bar"), t = el("div", "track"), i = el("div", `fill ${bad ? "bad" : ""}`); t.append(i); i.style.width = `${Math.min(100, val / Math.max(top, 1e-9) * 100)}%`; r.append(el("span", "", label), t, el("span", "", text)); return r; };
  $("risk").replaceChildren(gauge("Day loss used", Math.max(0, -dayPnl), -limit, `${Math.round(Math.max(0, -dayPnl) / -limit * 100)}%`, dayPnl <= limit),
    gauge("Open positions", b.positions.length, maxPos, `${b.positions.length}/${maxPos}`), gauge("Losing streak", b.streak, maxStreak, `${b.streak}/${maxStreak}`), gauge("Buying power", b.exposure, b.equity * R.buyingPowerX, `${Math.round(b.exposure / (b.equity * R.buyingPowerX) * 100)}%`));
  const kv = (k, v) => { const d = el("div"); d.append(el("span", "", k), v); return d; };
  $("risk-kv").replaceChildren(kv("Book equity", `${cur}${b.equity.toFixed(2)}`), kv("Day P&L with open trades", cash(dayPnl)), kv("Limit today", cash(limit)), kv("Risk per trade", `${practice ? 0.25 : R.riskPerTradePct}%`), kv("Regime", b.regime ?? "n/a"), kv("Max in one group", practice ? 3 : D.policy.maxPerGroup), kv("Max data delay", `${D.policy.maxDataDelayMin} min`));
}

function drawDecisions(D) {
  $("decisions").replaceChildren(...(D.decisions.length ? D.decisions.map(x => {
    const tr = row([x.time, x.symbol, `${x.account.split(" · ")[0]} ${x.policy === "gradeA" ? "A" : "rules"}`, x.grade ? el("span", `st ${x.grade}`, `${x.grade} ${x.score}`) : "", x.head ?? x.status, x.pnlEur != null ? signed(x.pnlEur) : ""], "click");
    tr.onclick = () => { flowId = x.id; selected = x.symbol; drawFlow(); drawChart(); };
    return tr;
  }) : [none(6, "No signals recorded in the current sessions.")]));
  if (flowId) drawFlow();
}

const STAGES = [["regime", "REGIME"], ["atlas", "ATLAS"], ["lumen", "LUMEN"], ["news", "NEWS"], ["apollo", "APOLLO"], ["hydra", "HYDRA"], ["head", "HEAD TRADER"], ["paper", "PAPER FILL"], ["coach", "COACH"]];
async function drawFlow() {
  const d = await (await fetch(`decision.json?id=${encodeURIComponent(flowId)}`)).json();
  if (!d) return;
  $("flow-title").textContent = `${d.symbol} · ${d.account} · ${d.policy} · ${d.status}. ID ${d.id}`;
  $("flow").replaceChildren(...STAGES.map(([k, label]) => {
    const steps = d.trace.filter(x => x.stage === k), t = steps.at(-1);
    const s = String(t?.status ?? "");
    const tone = !t ? "" : /VETO|REJECT|filtered|cancelled|expired|Grade C|stop/i.test(s) ? "no" : /WAIT|REQUEST|BLACKOUT|UNKNOWN|Grade B|review/i.test(s) ? "hold" : "ok";
    const n = el("div", `node ${tone}`); n.append(el("b", "", label), el("i", "", t ? `${s}: ${t.detail}` : "not reached")); return n;
  }));
}

function drawPerformance(D) {
  const O = D.official;
  if (O?.curves) {
    const days = [...new Set(Object.values(O.curves).flat().map(p => p[0]))].sort();
    drawLines($("equity"), O.curves, days);
  }
  const c = O?.costs;
  if (c) {
    const any = Object.values(c)[0];
    $("cost-a").textContent = `After ${any.commissionFree.model}`; $("cost-b").textContent = `After ${any.perOrder.model}`;
    $("costs").replaceChildren(...Object.entries(c).map(([id, x]) => row([id, x.trades, signed(x.commissionFree.gross), signed(x.commissionFree.net), signed(x.perOrder.net)])));
  }
  const names = { mirror_0: ["account rules", "0m"], gradeA_0: ["Grade A", "0m"], mirror_20: ["account rules", "20m"], gradeA_20: ["Grade A", "20m"] };
  const S = D.study?.accounts;
  $("study").replaceChildren(...(S ? Object.values(S).flatMap(a => a.rows.map(r => row([a.name.split(" · ")[0], names[r.k][0], names[r.k][1], `${r.first.avgR}R (${r.first.trades})`, `${r.second.avgR}R (${r.second.trades})`]))) : [none(5, "Run scripts/replay-book.js to build the study.")]));
  const C = D.coach, gates = S ? Object.values(S).flatMap(a => Object.entries(a.gate || {}).filter(([, g]) => g.pass).map(([d, g]) => `${a.name.split(" · ")[0]} at ${d}m: ${g.detail}`)) : [];
  $("coach").textContent = (C?.trades ? `Book so far: ${C.trades} trades, ${C.avgR}R average, exits ${JSON.stringify(C.exits)}, vetoes ${JSON.stringify(C.vetoes)}, fills ${C.avgDelayToFillMin} min after the signal, ${C.cancelled} cancelled, ${C.expired} expired. ` : "No closed book trades yet. ")
    + (gates.length ? `Grade A passed the Coach's gate here: ${gates.join("; ")}. Eight comparisons were run, so this is a proposal for review and nothing was changed.` : "Grade A has not passed the Coach's gate.");
  const boards = Object.values(D.practice || {}).filter(x => x.review).map(x => { const paused = Object.entries(x.paused || {}).map(([k, v]) => `${k} (${v.evidence})`);
    return `${x.name}: ${x.review.trades} trades, ${x.review.avgR}R average, ${x.review.table.map(t => `${t.strategy} ${t.avgR}R (${t.trades})`).join(", ")}. ${paused.length ? `Paused: ${paused.join("; ")}.` : "No method paused."}`; });
  $("practice").textContent = boards.length ? `Practice scoreboard. ${boards.join(" ")}` : "Practice scoreboard starts after the first finished practice session.";
  $("reconcile").replaceChildren(...(D.reconcile.length ? D.reconcile.map(r => row([r.date, r.account, eur(r.official), eur(r.book), signed(r.diff)])) : [none(5, "Fills in after the first day with both an official result and a book.")]));
}

// Official equity per account, one line per account, €50 as the base line.
function drawLines(cv, curves, days) {
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = 200, g = cv.getContext("2d");
  cv.width = w * dpr; cv.height = h * dpr; g.scale(dpr, dpr); g.clearRect(0, 0, w, h);
  const vals = [50, ...Object.values(curves).flat().map(p => p[1])], lo = Math.min(...vals) - .2, hi = Math.max(...vals) + .2;
  const x = k => 40 + k / Math.max(1, days.length) * (w - 110), y = v => 12 + (hi - v) / (hi - lo) * (h - 34);
  g.strokeStyle = "rgba(160,220,235,.12)"; g.beginPath(); g.moveTo(40, y(50)); g.lineTo(w - 70, y(50)); g.stroke();
  g.fillStyle = "#9fc6cf"; g.font = "11px Inter, sans-serif"; g.fillText("€50", 4, y(50) + 4);
  const colors = { crabel: "#46e1e1", tjr: "#f2c56b", europe: "#5aebaa", asia: "#7fb2ff" };
  for (const [id, pts] of Object.entries(curves)) {
    if (!pts.length) continue;
    g.strokeStyle = colors[id]; g.lineWidth = 2; g.beginPath(); g.moveTo(x(0), y(50));
    pts.forEach(([d, v]) => g.lineTo(x(days.indexOf(d) + 1), y(v))); g.stroke();
    const end = pts.at(-1); g.fillStyle = colors[id]; g.fillText(`${id} ${end[1].toFixed(2)}`, x(days.indexOf(end[0]) + 1) + 6, y(end[1]) + 4);
  }
}

function drawHealth(h) {
  const kv = (k, v, bad) => { const d = el("div"); d.append(el("span", "", k), el("b", bad ? "neg" : "", v)); return d; };
  const p = h.provider, dl = h.daily || {};
  $("health").replaceChildren(kv("Real orders possible", "No"), kv("Safety", h.safety.halted ? "HALTED" : "OK", h.safety.halted), kv("Up for", `${h.uptimeMin} min`), kv("Memory", `${h.memoryMb} MB`),
    kv("Last check", `${ago(h.tick?.at)}, took ${h.tick?.ms ?? "?"} ms`), kv("Feed", p.provider), kv("Requests / failures", `${p.requests} / ${p.failures}`, p.failures > 20), kv("Rate limited", p.pausedUntil ? "paused" : String(p.rateLimited), !!p.pausedUntil), kv("Bad rows dropped", p.droppedRows),
    kv("Last feed error", p.lastError?.message ?? "none"), kv("Calendar", h.calendar ? (h.calendar.ok ? `ok, ${ago(h.calendar.at)}` : h.calendar.error) : "not checked", h.calendar && !h.calendar.ok), kv("Earnings", h.earnings ? (h.earnings.ok ? (h.earnings.tickers.join(", ") || "none on the watchlist today") : h.earnings.error) : "not checked", h.earnings && !h.earnings.ok),
    kv("Data delay by exchange", Object.entries(h.delay || {}).map(([k, v]) => `${k} ${v.median}m (${v.min}-${v.max}, n=${v.n})`).join("; ") || "measured while sessions are open"), kv("Hyperliquid feed", h.hl ? `${h.hl.requests} requests, ${h.hl.failures} failed, ${h.hl.lastOk ? ago(h.hl.lastOk) : "not yet"}` : "off", h.hl?.failures > 20), kv("Desk paused (PC asleep)", h.gaps.length ? `${h.gaps.length} times, last ${h.gaps.at(-1).min} min` : "none since start", h.gaps.length > 0), kv("Alpaca paper mirror", !h.mirror?.enabled ? "off" : h.mirror.refused ? "refused" : h.mirror.lastError ? h.mirror.lastError.message : `on, ${h.mirror.sent} sent, ${h.mirror.skipped} skipped${h.mirror.open.length ? `, open: ${h.mirror.open.join(", ")}` : ""}`, !!h.mirror?.refused || !!h.mirror?.lastError), kv("Book saved", ago(h.lastBookWrite)), kv("Official run", dl.at ? `${dl.ok ? "ok" : "errors"}, ${ago(dl.at)}` : "not yet", dl.ok === false));
}

// TradingView Lightweight Charts, on each session's own bar clock.
const TFS = ["5m", "15m", "1h", "4h", "1d"];
let tf = "5m"; try { tf = localStorage.getItem("deskTf") || tf; } catch {}
let chart, candle, moneyChart, moneyLine, shown = "", framedMoney = "";
const chartBase = () => ({ autoSize: true, layout: { background: { color: "transparent" }, textColor: "#9fc6cf" }, grid: { vertLines: { color: "rgba(160,220,235,.12)" }, horzLines: { color: "rgba(160,220,235,.12)" } }, timeScale: { timeVisible: true, secondsVisible: false, borderColor: "rgba(160,220,235,.12)" }, rightPriceScale: { borderColor: "rgba(160,220,235,.12)" } });
function ensureCharts() {
  if (chart || !window.LightweightCharts) return !!chart;
  chart = LightweightCharts.createChart($("candles"), chartBase());
  candle = chart.addCandlestickSeries({ upColor: "#5aebaa", downColor: "#ff8a7e", wickUpColor: "#5aebaa", wickDownColor: "#ff8a7e", borderVisible: false });
  moneyChart = LightweightCharts.createChart($("money"), chartBase());
  moneyLine = moneyChart.addAreaSeries({ lineColor: "#46e1e1", topColor: "rgba(70,225,225,.28)", bottomColor: "rgba(70,225,225,0)", lineWidth: 2 });
  $("tf").replaceChildren(...TFS.map(k => { const x = el("button", k === tf ? "on" : "", k); x.onclick = () => { tf = k; try { localStorage.setItem("deskTf", k); } catch {} document.querySelectorAll("#tf button").forEach(n => n.classList.toggle("on", n.textContent === k)); drawChart(); }; return x; }));
  return true;
}
const unit = cur => (cur === "USD" ? "$" : "€");
async function drawMoney() {
  if (!bookId || !ensureCharts()) return;
  const b = await (await fetch(`book.json?id=${encodeURIComponent(bookId)}`)).json();
  if (!b) return;
  const U = unit(b.currency), pnl = b.equity - b.start, money = v => `${v > 0 ? "+" : v < 0 ? "−" : ""}${U}${Math.abs(v).toFixed(2)}`;
  $("money-note").textContent = `${b.name} · ${b.date} · ${U}${b.equity.toFixed(2)} (${money(pnl)}) · updates with each new bar. Paper only.`;
  const off = t => t - new Date(t * 1000).getTimezoneOffset() * 60;
  moneyLine.setData(b.tape.map(p => ({ time: off(p.t), value: p.e })));
  if (framedMoney !== b.id) { moneyChart.timeScale().fitContent(); framedMoney = b.id; }
  $("fills").textContent = `${b.trades.length} fill${b.trades.length === 1 ? "" : "s"} · ${b.wins}/${b.closed} closed won · max drawdown ${b.maxDrawdownPct}% · newest first`;
  $("fill-rows").replaceChildren(...(b.trades.length ? b.trades.map(t => {
    const tr = row([new Date(t.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), t.symbol, el("span", t.side === "BUY" ? "pos" : "neg", t.side), t.entry, `${U}${t.value.toFixed(0)}`, el("span", t.pnl > 0 ? "pos" : t.pnl < 0 ? "neg" : "", money(t.pnl)), t.r ?? "", t.grade ?? "", t.strategy, t.reason], "click");
    tr.onclick = () => { selected = t.symbol; drawChart(); }; return tr;
  }) : [none(10, "No fills in this book yet.")]));
}

async function drawChart() {
  if (!selected || !ensureCharts()) return;
  const want = selected, wantTf = tf, c = await (await fetch(`chart.json?symbol=${encodeURIComponent(want)}`)).json();
  const q = await (await fetch(`candles.json?symbol=${encodeURIComponent(want)}&tf=${wantTf}`)).json();
  if (want !== selected || wantTf !== tf) return;
  $("chart-title").textContent = `${want} · ${wantTf} candles`;
  $("chart-note").textContent = c?.indexed ? "Prices are indexed (first close of the history = 100). The time axis counts each session from 09:30, whatever its real hours." : "Time axis in New York session time. Arrows mark the paper books' fills.";
  document.querySelectorAll("#tickers .chip").forEach(b => b.classList.toggle("on", b.textContent === want));
  const key = `${want}|${wantTf}`, fresh = key !== shown;
  candle.setData(q.bars);
  if (fresh) { chart.timeScale().fitContent(); shown = key; }
  const from = q.bars[0]?.time ?? 0;
  candle.setMarkers(q.marks.filter(m => m.time >= from).map(m => ({ time: m.time, position: m.buy ? "belowBar" : "aboveBar", color: m.buy ? "#5aebaa" : "#ff8a7e", shape: m.buy ? "arrowUp" : "arrowDown", text: m.text })));
  if (!c) return;
  const list = c.plans || [];
  $("plans").replaceChildren(...(list.length ? list.slice(-3).map(p => {
    const box = el("div", "kv"), kv = (k, v) => { const d = el("div"); d.append(el("span", "", k), v ?? "n/a"); return d; };
    box.style.cssText = "border-top:1px solid var(--line);padding-top:8px;margin-top:8px";
    box.append(kv("Plan", `${p.direction} ${c.symbol}, ${p.strategy}`), kv("Status", `${p.status}, HYDRA ${p.riskStatus}`), kv("Entry zone", p.zone.join(" – ")), kv("Stop", p.stop), kv("Target", p.target), kv("Reward to risk", `${p.rr}R`), kv("Timeframe", p.timeframe), kv("Expires", `${p.expires} bar clock`), kv("Invalidated by", p.invalidation.join("; ")), kv("Could fail because", p.risks.join("; ") || "not assessed"));
    return box;
  }) : [el("p", "empty", "No trade plan on this instrument today.")]));
}

tick(); setInterval(tick, 5000);
window.addEventListener("resize", () => { if (last) drawPerformance(last.desk); });
