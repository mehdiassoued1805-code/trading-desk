// Drawing tools for the Crypto chart (live/cryptochart.js calls CX.Draw(host)). Every drawing is kept as time/price
// points per symbol in this browser's localStorage, so it stays put through refreshes, zoom and timeframe changes.
// Only the alert tool talks to the desk (POST /crypto/alerts); nothing here can place an order.
(() => {
  const { el, px, nf, C } = CX;
  // [id, icon, title, clicks (-1 = freehand drag)]
  const TOOLS = [["cursor", "↖", "Select: drag to move, drag a handle to edit, Delete removes, double-click text to edit", 0], ["trend", "╱", "Trend line", 2], ["ray", "↗", "Ray (extends right)", 2], ["hline", "─", "Horizontal line", 1], ["vline", "│", "Vertical line", 1],
    ["channel", "▱", "Parallel channel (3 clicks)", 3], ["rect", "▭", "Rectangle / zone", 2], ["fib", "Fib", "Fibonacci retracement", 2], ["fibx", "Ext", "Trend-based Fibonacci extension (3 clicks)", 3], ["text", "T", "Text note", 1], ["arrow", "➚", "Arrow", 2],
    ["measure", "⇕", "Measure price, % and time (not saved)", 2], ["long", "L", "Long position: click entry, then stop (target starts at 2R; drag it)", 2], ["short", "S", "Short position: click entry, then stop (target starts at 2R)", 2], ["brush", "✎", "Freehand (drag)", -1], ["alert", "🔔", "Price alert: click a price", 1]];
  const COLORS = ["#e9a23b", "#6aa8ff", "#4fd1a0", "#e5555f", "#a99be0", "#ecebe6"];
  const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1], FIBX = [0, 0.618, 1, 1.272, 1.618, 2, 2.618];
  const uid = () => Math.random().toString(36).slice(2, 9);
  const segD = (x, y, [ax, ay], [bx, by]) => { const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L)) : 0; return Math.hypot(x - ax - t * dx, y - ay - t * dy); };

  CX.Draw = H => {
    const store = `td.crypto.draw.${H.sym()}`, legacy = `td.crypto.levels.${H.sym()}`;
    let list = (() => { try { const l = JSON.parse(localStorage.getItem(store) || "null"); if (l) return l; return JSON.parse(localStorage.getItem(legacy) || "[]").map(p => ({ id: uid(), k: "hline", pts: [{ t: 0, p }], color: COLORS[0] })); } catch { return []; } })();
    let tool = "cursor", color = COLORS[0], magnet = true, sel = null, pend = null, cur = null, drag = null, meas = null; const undo = [];
    const save = () => { try { localStorage.setItem(store, JSON.stringify(list)); localStorage.removeItem(legacy); } catch {} };
    const snap = () => { undo.push(JSON.stringify(list)); if (undo.length > 60) undo.shift(); };
    const need = k => TOOLS.find(t => t[0] === k)[3];
    const pt = (x, y) => H.pt(x, y, magnet && tool !== "cursor" && tool !== "brush");
    // shapes: what to stroke for each drawing, in pixels (also used for hit tests)
    function geom(d, pts = d.pts) {
      const P = pts.map(H.xy), W = H.W(), MH = H.mainH(), segs = [], extra = {};
      const [a, b, c] = P;
      if (P.length < 2 && !["hline", "vline", "text"].includes(d.k)) return { P, segs: [] }; // first click of a two-point tool
      if (d.k === "trend" || d.k === "arrow" || d.k === "measure") segs.push([a, b]);
      else if (d.k === "ray") { const dx = b[0] - a[0], k = dx ? (W - a[0]) / dx : 0; segs.push([a, dx > 0 ? [W, a[1] + (b[1] - a[1]) * k] : b]); }
      else if (d.k === "hline") segs.push([[0, a[1]], [W, a[1]]]);
      else if (d.k === "vline") segs.push([[a[0], 0], [a[0], MH]]);
      else if (d.k === "channel") { segs.push([a, b]); if (c) { const dx = b[0] - a[0], ly = dx ? a[1] + (b[1] - a[1]) * (c[0] - a[0]) / dx : a[1], off = c[1] - ly; segs.push([[a[0], a[1] + off], [b[0], b[1] + off]]); } }
      else if (d.k === "rect") { const [x0, y0] = a, [x1, y1] = b; segs.push([[x0, y0], [x1, y0]], [[x1, y0], [x1, y1]], [[x1, y1], [x0, y1]], [[x0, y1], [x0, y0]]); }
      else if (d.k === "fib" || d.k === "fibx") { const L = d.k === "fib" ? FIB : FIBX, x0 = Math.min(...P.map(q => q[0])), x1 = Math.max(W, ...P.map(q => q[0])); extra.levels = L.map(r => { const pr = d.k === "fib" ? pts[1].p + (pts[0].p - pts[1].p) * r : pts[2] ? pts[2].p + (pts[1].p - pts[0].p) * r : null; return pr == null ? null : { r, pr, y: H.xy({ t: pts[0].t, p: pr })[1] }; }).filter(Boolean); for (const l of extra.levels) segs.push([[x0, l.y], [x1, l.y]]); segs.push([a, b]); if (c) segs.push([b, c]); }
      else if (d.k === "long" || d.k === "short") { const x1 = Math.max(b[0], a[0] + 40), tp = P[2] || b; extra.box = { x0: a[0], x1, ye: a[1], ys: b[1], yt: tp[1] }; segs.push([[a[0], a[1]], [x1, a[1]]], [[a[0], b[1]], [x1, b[1]]], [[a[0], tp[1]], [x1, tp[1]]]); }
      else if (d.k === "brush") for (let i = 1; i < P.length; i++) segs.push([P[i - 1], P[i]]);
      else if (d.k === "text") { extra.text = a; }
      return { P, segs, ...extra };
    }
    function paint(g, d, pts, selected) {
      const s = geom(d, pts), col = d.color || COLORS[0]; g.strokeStyle = g.fillStyle = col; g.lineWidth = selected ? 2 : 1.4; g.setLineDash(d.k === "measure" ? [4, 3] : []);
      if (d.k === "rect" && s.P[1]) { g.globalAlpha = 0.12; g.fillRect(Math.min(s.P[0][0], s.P[1][0]), Math.min(s.P[0][1], s.P[1][1]), Math.abs(s.P[1][0] - s.P[0][0]), Math.abs(s.P[1][1] - s.P[0][1])); g.globalAlpha = 1; }
      if (d.k === "channel" && s.segs[1]) { const [[a, b], [c, e]] = s.segs; g.globalAlpha = 0.08; g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.lineTo(...e); g.lineTo(...c); g.fill(); g.globalAlpha = 1; }
      if (s.box) { const { x0, x1, ye, ys, yt } = s.box; g.globalAlpha = 0.16; g.fillStyle = C.down; g.fillRect(x0, Math.min(ye, ys), x1 - x0, Math.abs(ys - ye)); g.fillStyle = C.up; g.fillRect(x0, Math.min(ye, yt), x1 - x0, Math.abs(yt - ye)); g.globalAlpha = 1; }
      g.beginPath(); for (const [a, b] of s.segs) { g.moveTo(...a); g.lineTo(...b); } g.stroke(); g.setLineDash([]);
      g.font = "11px Inter, sans-serif";
      if (d.k === "arrow" && s.P[1]) { const [[ax, ay], [bx, by]] = s.P, an = Math.atan2(by - ay, bx - ax); g.beginPath(); g.moveTo(bx, by); g.lineTo(bx - 11 * Math.cos(an - 0.4), by - 11 * Math.sin(an - 0.4)); g.lineTo(bx - 11 * Math.cos(an + 0.4), by - 11 * Math.sin(an + 0.4)); g.closePath(); g.fill(); }
      if (d.k === "hline") g.fillText(px(pts[0].p), 6, s.P[0][1] - 3);
      if (s.levels) for (const l of s.levels) g.fillText(`${nf(l.r, 3)}  ${px(l.pr)}`, Math.min(...s.P.map(q => q[0])) + 3, l.y - 3);
      if (d.k === "text") { g.font = "13px Inter, sans-serif"; g.fillText(d.text || "", s.text[0] + 4, s.text[1] - 4); }
      if (d.k === "measure" && pts[1]) { const [a, b] = pts, dp = b.p - a.p, pc = dp / a.p * 100, mins = Math.round((b.t - a.t) / 60000), lab = `${dp >= 0 ? "+" : ""}${px(dp)}  (${nf(pc, 2)}%)  ${Math.abs(mins) >= 1440 ? `${nf(mins / 1440, 1)} d` : Math.abs(mins) >= 60 ? `${nf(mins / 60, 1)} h` : `${mins} min`}`; g.fillStyle = dp >= 0 ? "rgba(79,209,160,.15)" : "rgba(229,85,95,.15)"; g.fillRect(Math.min(s.P[0][0], s.P[1][0]), Math.min(s.P[0][1], s.P[1][1]), Math.abs(s.P[1][0] - s.P[0][0]), Math.abs(s.P[1][1] - s.P[0][1])); g.fillStyle = C.fg; g.fillText(lab, s.P[1][0] + 6, s.P[1][1] + (dp >= 0 ? -6 : 14)); }
      if (s.box && pts[1]) { const [e, st] = pts, tp = pts[2] || st, risk = Math.abs(e.p - st.p), rew = Math.abs(tp.p - e.p), sign = d.k === "long" ? 1 : -1; g.fillStyle = C.fg; const lab = `${d.k === "long" ? "Long" : "Short"} ${px(e.p)}  stop ${px(st.p)} (${nf(-risk / e.p * 100, 2)}%)  target ${px(tp.p)} (${nf(sign * (tp.p - e.p) / e.p * 100, 2)}%)  R:R ${risk ? nf(rew / risk, 2) : "—"}`; g.fillText(lab, Math.max(2, Math.min(s.box.x0 + 4, H.W() - g.measureText(lab).width - 4)), Math.min(s.box.ye, s.box.ys, s.box.yt) - 5); }
      if (selected) for (const [x, y] of s.P) { g.fillStyle = "#000"; g.strokeStyle = col; g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill(); g.stroke(); }
      g.lineWidth = 1;
    }
    function render(g) {
      for (const d of list) paint(g, d, d.pts, d.id === sel);
      if (pend) paint(g, pend, cur ? [...pend.pts, cur] : pend.pts, true);
      if (meas) paint(g, meas, meas.pts, false);
    }
    function hit(x, y) {
      for (let j = list.length - 1; j >= 0; j--) {
        const d = list[j], s = geom(d), h = s.P.findIndex(([px2, py]) => Math.hypot(px2 - x, py - y) < 7);
        if (h >= 0) return { d, h };
        if (d.k === "text" && x >= s.text[0] && x <= s.text[0] + 8 * (d.text || "").length + 8 && y <= s.text[1] && y >= s.text[1] - 18) return { d, h: -1 };
        if (s.segs.some(([a, b]) => segD(x, y, a, b) < 5) || (s.box && x >= s.box.x0 && x <= s.box.x1 && y >= Math.min(s.box.ye, s.box.ys, s.box.yt) && y <= Math.max(s.box.ye, s.box.ys, s.box.yt))) return { d, h: -1 };
      }
      return null;
    }
    function finish() {
      const d = pend; pend = null; cur = null;
      if (d.k === "measure") { meas = d; setTool("cursor"); return; }
      if (d.k === "long" || d.k === "short") { const [e, s] = d.pts; if ((d.k === "long") === (s.p > e.p)) s.p = 2 * e.p - s.p; /* stop on the losing side */ if (s.t <= e.t) s.t = e.t + Math.abs(H.pt(120, 0).t - H.pt(0, 0).t); /* clicked left of the entry: 120 px wide */ d.pts.push({ t: s.t, p: e.p + 2 * (e.p - s.p) }); }
      if (d.k === "text") { const t = prompt("Text for this note:", ""); if (!t) { setTool("cursor"); return; } d.text = t.slice(0, 200); }
      snap(); list.push(d); sel = d.id; save(); setTool("cursor");
    }
    function down(e, x, y) {
      meas = null; const p0 = pt(x, y);
      if (tool === "alert") { H.alert(p0.p); setTool("cursor"); return true; }
      if (tool === "brush") { pend = { id: uid(), k: "brush", pts: [p0], color }; drag = { brush: true }; return true; }
      if (tool !== "cursor") { if (!pend) pend = { id: uid(), k: tool, pts: [], color }; pend.pts.push(p0); if (pend.pts.length >= need(tool)) finish(); return true; }
      const h = hit(x, y); if (!h) { sel = null; return false; }
      sel = h.d.id; snap(); drag = { d: h.d, h: h.h, from: H.pt(x, y, false), orig: JSON.parse(JSON.stringify(h.d.pts)) }; return true;
    }
    function move(e, x, y) {
      if (drag?.brush) { const q = pt(x, y), l = pend.pts.at(-1), [lx, ly] = H.xy(l); if (Math.hypot(lx - x, ly - y) > 3) pend.pts.push(q); return true; }
      if (drag) { const now = H.pt(x, y, false); if (drag.h >= 0) { const q = H.pt(x, y, magnet); if ((drag.d.k === "long" || drag.d.k === "short") && drag.h === 2) drag.d.pts[2] = { t: drag.orig[2].t, p: q.p }; else drag.d.pts[drag.h] = q; } else { const dt = now.t - drag.from.t, dp = now.p - drag.from.p; drag.d.pts = drag.orig.map(q => ({ t: q.t + dt, p: q.p + dp })); } return true; }
      if (pend) { cur = pt(x, y); return true; }
      return false;
    }
    function up() { if (drag?.brush) { drag = null; if (pend.pts.length > 1) { snap(); list.push(pend); save(); } pend = null; return; } if (drag) { save(); drag = null; } }
    function key(e) {
      if ((e.key === "Delete" || e.key === "Backspace") && sel) { snap(); list = list.filter(d => d.id !== sel); sel = null; save(); return true; }
      if (e.key === "Escape") { pend = null; cur = null; sel = null; meas = null; setTool("cursor"); return true; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { if (undo.length) { list = JSON.parse(undo.pop()); sel = null; save(); } return true; }
      return false;
    }
    function dbl(x, y) { const h = hit(x, y); if (h?.d.k !== "text") return false; const t = prompt("Edit the note:", h.d.text || ""); if (t != null) { snap(); h.d.text = t.slice(0, 200); save(); } return true; }
    const cursor = (x, y) => (tool !== "cursor" ? "crosshair" : hit(x, y) ? "move" : null);
    // toolbar
    const bar = el("div", "drawbar"), btns = {};
    function setTool(t) { tool = t; pend = null; cur = null; for (const [k, b] of Object.entries(btns)) b.setAttribute("aria-pressed", String(k === t)); }
    for (const [id, icon, title] of TOOLS) { const b = el("button", null, icon); b.title = title; b.setAttribute("aria-label", title); b.onclick = () => setTool(tool === id ? "cursor" : id); btns[id] = b; bar.append(b); }
    bar.append(el("hr"));
    const mg = el("button", null, "🧲"); mg.title = "Magnet: snap new points to the nearest open, high, low or close"; mg.setAttribute("aria-pressed", "true"); mg.onclick = () => { magnet = !magnet; mg.setAttribute("aria-pressed", String(magnet)); }; bar.append(mg);
    for (const c of COLORS) { const b = el("button", "sw"); b.style.background = c; b.title = "Colour for new drawings and the selected one"; b.setAttribute("aria-label", `colour ${c}`); b.onclick = () => { color = c; const d = list.find(x => x.id === sel); if (d) { snap(); d.color = c; save(); H.redraw(); } }; bar.append(b); }
    const ub = el("button", null, "↶"); ub.title = "Undo (Ctrl+Z)"; ub.onclick = () => { key({ key: "z", ctrlKey: true }); H.redraw(); }; bar.append(ub);
    const db = el("button", null, "⌫"); db.title = "Delete the selected drawing (Delete)"; db.onclick = () => { key({ key: "Delete" }); H.redraw(); }; bar.append(db);
    const cb = el("button", null, "✕"); cb.title = "Remove every drawing on this symbol"; cb.onclick = () => { if (list.length && confirm(`Remove all ${list.length} drawings on ${H.sym()}?`)) { snap(); list = []; sel = null; save(); H.redraw(); } }; bar.append(cb);
    setTool("cursor");
    return { toolbar: bar, render, down, move, up, key, dbl, cursor };
  };
})();
