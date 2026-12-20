// My Practice: drawing tools on the chart (the Crypto page's live/cryptodraw.js, loaded after this file) and a
// coach that watches what you do here and sends short notes in blocks at the bottom right: a ticker with a setup
// worth a look, the price at one of your lines, an alert hit, a trade closed, and every few minutes a note from
// one of the desk's free AIs (POST /practice/coach). It reads only what the page shows; nothing here can place an order.
(function () {
  const $ = id => document.getElementById(id), css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const nf = (v, d = 2) => (v == null || !Number.isFinite(+v) ? "—" : Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
  // What cryptodraw.js expects from the Crypto page's shell.
  window.CX ||= { el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; },
    nf, px: p => TD.fmtPx(p), C: { up: css("--up") || "#4fd1a0", down: css("--down") || "#e5555f", fg: css("--fg") || "#ecebe6" } };
  const on = () => $("view-analysis")?.classList.contains("practice"), api = () => window.bigChartApi?.(), redraw = () => window.bigChartRedraw?.();
  const store = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem(k) || "null"); localStorage.setItem(k, JSON.stringify(v)); } catch { return null; } };

  // ---------- drawing: bar index <-> time, so drawings stay on their candles through zoom, scroll and new bars ----------
  let tc = { o: null, n: 0, t: [] };
  const times = () => { const o = api()?.o, n = o?.bars?.length || 0; if (tc.o !== o || tc.n !== n) { const t = []; for (let i = 0; i < n; i++) { const s = o.time(i) * 1000; t.push(i && s <= t[i - 1] ? t[i - 1] + 1000 : s); } tc = { o, n, t }; } return tc.t; };
  const tOf = l => { const t = times(), n = t.length; if (n < 2) return t[0] ?? 0; if (l <= 0) return t[0] + l * (t[1] - t[0]); if (l >= n - 1) return t[n - 1] + (l - n + 1) * (t[n - 1] - t[n - 2]); const i = Math.floor(l); return t[i] + (l - i) * (t[i + 1] - t[i]); };
  const iOf = ms => { const t = times(), n = t.length; if (n < 2) return 0; if (ms <= t[0]) return (ms - t[0]) / (t[1] - t[0]); if (ms >= t[n - 1]) return n - 1 + (ms - t[n - 1]) / (t[n - 1] - t[n - 2]);
    let a = 0, b = n - 1; while (b - a > 1) { const m = (a + b) >> 1; if (t[m] <= ms) a = m; else b = m; } return a + (ms - t[a]) / (t[b] - t[a]); };
  const H = {
    sym: () => `practice:${sym}`,
    pt(x, y, snap) {
      const c = api(), l = c.chart.timeScale().coordinateToLogical(x) ?? 0, p = c.price.coordinateToPrice(y);
      const i = Math.round(l), b = snap && c.o.bars[i]; // the magnet: the nearest open, high, low or close within 14 px
      if (b) { let best = null; for (const v of b.slice(1, 5)) { const d = Math.abs(c.price.priceToCoordinate(v) - y); if (d < 14 && (!best || d < best[0])) best = [d, v]; } if (best) return { t: tOf(i), p: best[1] }; }
      return { t: tOf(l), p };
    },
    xy(q) { const c = api(); return [c.chart.timeScale().logicalToCoordinate(iOf(q.t)) ?? -1e4, c.price.priceToCoordinate(q.p) ?? -1e4]; },
    W: () => { const c = api(); return c.box.clientWidth - c.chart.priceScale("right").width(); },
    mainH: () => api().chart.paneSize(0).height,
    redraw,
    alert(p) { const a = store(AKEY) || []; a.push({ sym, p, above: p > last }); store(AKEY, a.slice(-30)); event(`set a price alert on ${sym} at ${TD.fmtPx(p)}`); note({ title: `Alert set at ${TD.fmtPx(p)}`, text: `A note pops up here when ${sym} reaches it, while this page is open.`, tone: "info" }); redraw(); },
  };
  const AKEY = "td.practice.alerts";
  let T = null, sym = null, tf = null, last = null, drag = false, before = 0;
  const drawings = s => store(`td.crypto.draw.practice:${s}`) || [];
  window.TDDrawLayer = g => {
    const c = api(); if (!T || !on() || !c?.price) return;
    g.save(); g.beginPath(); g.rect(0, 0, H.W(), H.mainH()); g.clip(); T.render(g);
    for (const a of (store(AKEY) || []).filter(a => a.sym === sym)) { const y = c.price.priceToCoordinate(a.p); if (y == null) continue; g.strokeStyle = g.fillStyle = css("--warn") || "#e9a23b"; g.setLineDash([2, 4]); g.beginPath(); g.moveTo(0, y); g.lineTo(H.W(), y); g.stroke(); g.setLineDash([]); g.font = "11px Inter, sans-serif"; g.fillText(`🔔 ${TD.fmtPx(a.p)}`, H.W() - 90, y - 3); }
    g.restore();
  };
  const box = $("achart"), rel = e => { const r = box.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const busy = () => !T || !on() || !api()?.price;
  box.addEventListener("mousemove", e => {
    if (busy()) return; const [x, y] = rel(e);
    if (T.move(e, x, y)) redraw();
    const c = drag ? "move" : y < H.mainH() ? T.cursor(x, y) : null, ov = api().overlay; // the chart keeps its own zoom and scroll unless a tool or a drawing is under the mouse
    ov.style.pointerEvents = c ? "auto" : "none"; ov.style.cursor = c || "";
  });
  box.addEventListener("mousedown", e => { if (busy() || e.button) return; const [x, y] = rel(e); before = drawings(sym).length; if (y < H.mainH() && T.down(e, x, y)) { drag = true; e.preventDefault(); redraw(); } });
  addEventListener("mouseup", e => {
    if (!drag) return; drag = false; T.up(e, ...rel(e)); redraw();
    const d = drawings(sym); if (d.length > before) event(`drew a ${d.at(-1).k} on ${sym} at ${d.at(-1).pts.map(q => TD.fmtPx(q.p)).join(" / ")}`, true);
  });
  // Over a drawing the layer takes the mouse: hand the wheel back to the chart so zoom still works there.
  box.addEventListener("wheel", e => { const ov = api()?.overlay; if (e.target !== ov) return; e.preventDefault(); ov.style.pointerEvents = "none"; document.elementFromPoint(e.clientX, e.clientY)?.dispatchEvent(new WheelEvent("wheel", e)); }, { passive: false });
  box.addEventListener("mouseleave", () => { const ov = api()?.overlay; if (ov && !drag) ov.style.pointerEvents = "none"; });
  box.addEventListener("dblclick", e => { if (!busy() && T.dbl(...rel(e))) redraw(); });
  addEventListener("keydown", e => { if (busy() || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.target.isContentEditable) return; if (T.key(e)) { e.preventDefault(); redraw(); } });

  // ---------- notes: blocks at the bottom right, and the last 20 in the AI coach panel ----------
  const log = [], said = new Set(), el = (t, a, ...k) => window.TDApp.el(t, a, ...k);
  function note(n) {
    n = { ...n, at: Date.now() }; log.unshift(n); log.length = Math.min(log.length, 20); paintLog();
    if (!on()) return;
    const b = el("div", { class: `pc-note ${n.tone || "info"}`, role: "status" },
      el("button", { class: "pc-x", type: "button", "aria-label": "Dismiss this note", onclick: () => b.remove() }, "×"),
      el("strong", { text: n.title }), el("p", { text: n.text }),
      el("div", { class: "pc-foot" }, el("span", { class: "hint", text: `${n.from || "the page"} · ${new Date(n.at).toLocaleTimeString()}` }),
        n.look && n.look.sym !== sym ? el("button", { class: "btn", type: "button", onclick: () => { b.remove(); TDPractice.open(n.look.sym); } }, `Open ${n.look.sym}${n.look.tf ? ` · look at ${n.look.tf}` : ""}`) : ""));
    $("pc-stack").prepend(b); while ($("pc-stack").children.length > 4) $("pc-stack").lastChild.remove();
  }
  const once = (key, n) => { if (said.has(key)) return; said.add(key); note(n); };
  function paintLog() {
    $("pc-log").replaceChildren(...(log.length ? log.map(n => el("div", { class: "read-row" }, el("span", { class: `pill ${n.tone === "warn" ? "warn" : n.tone === "good" ? "ok" : "info"}`, text: new Date(n.at).toLocaleTimeString() }),
      el("span", {}, el("strong", { text: `${n.title}. ` }), n.text, el("span", { class: "hint", text: ` · ${n.from || "the page"}` })))) : [el("p", { class: "empty", text: "No notes yet. Draw, plan or trade on the chart: notes appear here and at the bottom right." })]));
  }

  // ---------- what you did, for the AI ----------
  let acts = [], soon = null, asked = Date.now() - 120000, active = Date.now(), waiting = false;
  for (const ev of ["mousemove", "keydown", "wheel"]) addEventListener(ev, () => { active = Date.now(); }, { passive: true });
  function event(text, quick) { acts.push(`${new Date().toLocaleTimeString()} ${text}`); acts = acts.slice(-12); if (quick && aiOn()) { clearTimeout(soon); soon = setTimeout(() => ask(), 20000); } }
  const aiOn = () => store("td.practice.coach") !== false;
  const status = t => { $("pc-status").textContent = t; };
  async function ask(byHand) {
    const s = TDPractice.snapshot(); if (waiting || !s) return;
    waiting = true; asked = Date.now(); status("Asking the AI…");
    const snap = { ...s, drawings: drawings(s.chart.sym).slice(-10).map(d => ({ kind: d.k, prices: d.pts.map(q => TD.fmtPx(q.p)), text: d.text })), alerts: (store(AKEY) || []).filter(a => a.sym === s.chart.sym).map(a => TD.fmtPx(a.p)), activity: acts, alreadySaid: log.slice(0, 6).map(n => n.title) };
    try {
      const r = await (await fetch("../practice/coach", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ snap }) })).json();
      if (!r.ok) { status(`No AI note this time: ${r.reason}`); asked = Date.now() - 120000; /* try again in a minute, not three */ if (byHand) note({ title: "The AI did not answer", text: r.reason, tone: "warn" }); return; }
      for (const n of r.notes) note({ ...n, look: s.tickers.includes(n.look?.sym) ? n.look : null, from: `${r.provider} · ${r.model}` });
      status(`Last AI note at ${new Date().toLocaleTimeString()} from ${r.provider}. Next in about 3 minutes while you are on this page, or 20 seconds after a trade or a drawing.`);
    } catch { status("The local desk is not reachable, so the AI cannot be asked."); } finally { waiting = false; }
  }

  // ---------- each draw of the practice tab (practice.js calls this) ----------
  let closedSeen = null;
  function tick() {
    const s = TDPractice.snapshot(); if (!s) return;
    if (s.chart.sym !== sym || !T) { sym = s.chart.sym; T = CX.Draw(H); T.toolbar.classList.add("practice-only"); $("pc-draw").replaceChildren(T.toolbar); redraw(); }
    if (tf !== `${sym} ${s.chart.tf}`) { tf = `${sym} ${s.chart.tf}`; event(`opened ${tf}${s.chart.replay ? " (practising on past bars)" : ""}`); }
    last = api()?.o?.bars?.at(-1)?.[4] ?? null;
    if (last != null) {
      // A price alert crossed.
      const a = store(AKEY) || [], hit = a.filter(x => x.sym === sym && (x.above ? last >= x.p : last <= x.p));
      if (hit.length) { store(AKEY, a.filter(x => !hit.includes(x))); for (const x of hit) note({ title: `${sym} reached ${TD.fmtPx(x.p)}`, text: `Your alert. Price is ${TD.fmtPx(last)}: check your plan before acting.`, tone: "warn" }); redraw(); }
      // The price at one of your own lines or zone edges.
      for (const d of drawings(sym)) for (const p of levels(d)) {
        const key = `near|${sym}|${d.id}|${p}`, gap = Math.abs(last - p) / last;
        if (gap < 0.0015) once(key, { title: `${sym} is at your ${d.k === "rect" ? "zone" : "line"}`, text: `Price ${TD.fmtPx(last)} is within 0.15% of the ${d.k === "rect" ? "zone edge" : "line"} you drew at ${TD.fmtPx(p)}. Watch how the next candles react before you act.`, tone: "info" });
        else if (gap > 0.006) said.delete(key); // far away again: the next touch tells you again
      }
    }
    // Another ticker in this session has a setup now from a method that made money on its own chart.
    for (const r of s.otherTickers.filter(r => r.tested).slice(0, 2)) once(`look|${r.sym}|${r.method}|${r.at}`, { title: `Look at ${r.sym}`, text: `${r.method}: ${r.side} setup at ${r.at}, stop ${r.stop}, target ${r.target}. On ${r.sym}'s past bars it ${r.record}, before fees: a guide, not a promise.`, tone: "info", look: { sym: r.sym, tf: s.chart.tf }, from: "the scanner" });
    // A trade of yours closed.
    const ids = new Set(s.lastClosed.map(t => t.id));
    if (closedSeen) for (const t of s.lastClosed.filter(t => !closedSeen.has(t.id))) { note({ title: `${t.sym} ${t.side} closed: ${t.result}`, text: t.against.length ? `It was entered against: ${t.against.join(", ")}. Your journal compares trades like it with your others.` : "It was entered with a clean checklist.", tone: /\+/.test(t.result) ? "good" : "warn" }); event(`trade closed: ${t.sym} ${t.result}`, true); }
    closedSeen = new Set([...(closedSeen || []), ...ids]);
    if (aiOn() && on() && !document.hidden && Date.now() - active < 300000 && Date.now() - asked > 180000) ask();
  }
  // Prices a drawing puts on the chart now: lines, zone edges, and where a trend line or ray is at the newest bar.
  function levels(d) {
    const [a, b] = d.pts, now = times().at(-1);
    if (d.k === "hline") return [a.p];
    if (d.k === "rect" && b) return [a.p, b.p];
    if ((d.k === "trend" || d.k === "ray") && b && b.t !== a.t && now >= Math.min(a.t, b.t) && (d.k === "ray" || now <= Math.max(a.t, b.t))) return [a.p + (b.p - a.p) * (now - a.t) / (b.t - a.t)];
    return [];
  }

  $("pc-on").checked = aiOn();
  $("pc-on").onchange = e => { store("td.practice.coach", e.target.checked); status(e.target.checked ? "The AI looks every 3 minutes while you are on this page." : "AI notes are off. The page's own notes (scanner, your lines, alerts, closed trades) still show."); };
  $("pc-ask").onclick = () => ask(true);
  status(aiOn() ? "The AI looks every 3 minutes while you are on this page, and 20 seconds after a trade or a drawing." : "AI notes are off.");
  paintLog();
  window.TDCoach = { tick, event };
})();
