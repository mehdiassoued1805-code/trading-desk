// Bigger pictures for the Crypto modules, after the AXON visual reference book (Dec 5): estimated liquidation map, implied-vol
// surface, forecast fan with base rates, research pipeline, headline numbers and scanner cards. Real data only; the book's own
// numbers were illustrative. live/cryptopanels.js calls these through CX.viz. Read-only.
(() => {
  const { el, nf, px, usd, tUTC, dUTC, canvas, note, tip, C, bad } = CX;
  const lerp = (stops, a) => { a = Math.max(0, Math.min(1, a)); const k = a * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(k)), f = k - i; return stops[i].map((x, j) => Math.round(x + (stops[i + 1][j] - x) * f)); };
  const VIRIDIS = [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]];
  const BOOKMAP = [[16, 24, 48], [28, 84, 150], [38, 178, 186], [160, 222, 140], [255, 226, 110], [255, 128, 60]];
  const viridis = a => `rgb(${lerp(VIRIDIS, a)})`, bookmap = a => `rgb(${lerp(BOOKMAP, a)})`;
  const pct = (xs, q) => { const s = xs.filter(x => x > 0).sort((a, b) => a - b); return s[Math.floor((s.length - 1) * q)] || 1; };

  // Headline numbers, big (MEM): items [[value, label, cls, sub]]
  function hero(root, items) { const h = el("div", "hero"); for (const [v, label, cls, sub] of items) { const d = el("div"); d.append(el("b", cls || null, v), el("span", null, label)); if (sub) d.append(el("small", null, sub)); h.append(d); } root.append(h); return h; }

  // Side ladder: depth by price next to a heatmap. rows [[price, value, side]] side "up" (green) or "down" (red).
  function ladder(g, x0, w, rows, Y, title) {
    const m = Math.max(...rows.map(r => r[1]), 1); g.fillStyle = C.muted; g.font = "600 11px Inter, sans-serif"; g.fillText(title, x0 + 4, 12); g.font = "11px Inter, sans-serif";
    for (const [p, v, s] of rows) { const y = Y(p); g.fillStyle = s === "up" ? "rgba(79,209,160,.85)" : "rgba(229,85,95,.85)"; g.fillRect(x0 + 2, y - 1.5, Math.max(1, v / m * (w - 6)), 3); }
  }

  // ---- estimated liquidation map (LIQ) ----
  const EST = {};
  async function liqEst(root, sym) {
    const box = el("div"); root.append(box);
    const draw = e => { box.replaceChildren(); if (e.error) return note(box, `The estimate failed: ${e.error}`, 1); estMap(box, e); };
    // One request a minute per coin, shared by the 5-second LIQ refreshes (they rebuild the page).
    if (!EST[sym] || Date.now() - EST[sym].at > 60000) EST[sym] = { at: Date.now(), p: fetch(`/crypto.json?m=LIQEST&sym=${sym}`).then(r => r.json()).catch(e => ({ error: e.message })) };
    note(box, "Building the estimate from 3 days of 15-minute open interest…");
    const d = await EST[sym].p; if (box.isConnected) draw(d);
  }
  function estMap(root, e) {
    const below = e.now.long.filter(([p]) => p >= e.last * 0.98).reduce((s, x) => s + x[1], 0), above = e.now.short.filter(([p]) => p <= e.last * 1.02).reduce((s, x) => s + x[1], 0);
    const big = rows => rows.reduce((b, x) => (x[1] > (b?.[1] ?? -1) ? x : b), null), bl = big(e.now.long), bs = big(e.now.short);
    const day = e.bars.length - 96, hit24 = e.cols.slice(Math.max(0, day)).reduce((s, c) => s + c[1], 0), obs24 = e.observed.filter(o => o[0] >= (e.bars[Math.max(0, day)]?.[0] ?? 0)).reduce((s, o) => s + o[2], 0);
    CX.kpis(root, [["Est. long liquidations within 2% below", usd(below), "up"], ["Est. short liquidations within 2% above", usd(above), "down"], ["Biggest band below", bl ? `${px(bl[0])} · ${usd(bl[1])}` : "—"], ["Biggest band above", bs ? `${px(bs[0])} · ${usd(bs[1])}` : "—"], ["Model: liquidated 24 h", usd(hit24)], ["Seen by the desk (since start, 24 h max)", usd(obs24)]]);
    const H = 360, LW = 110, R = 70, { c, g, w } = canvas(root, H + 20), PW = w - LW - R, n = e.cols.length, cw = PW / n, cs = e.bars.map(b => b[3]), lo = Math.max(e.last * 0.85, Math.min(e.last * 0.94, Math.min(...cs) * 0.99)), hi = Math.min(e.last * 1.15, Math.max(e.last * 1.06, Math.max(...cs) * 1.01)), Y = p => (hi - p) / (hi - lo) * H, rh = Math.max(1, e.step / (hi - lo) * H);
    g.fillStyle = "#170f24"; g.fillRect(0, 0, PW, H);
    const top = pct(e.cols.flatMap(col => col[2].map(x => x[1])), 0.97);
    e.cols.forEach((col, i) => { for (const [p, v] of col[2]) { if (p < lo || p > hi) continue; g.fillStyle = viridis(Math.sqrt(v / top)); g.fillRect(i * cw, Y(p + e.step), Math.ceil(cw) + 0.5, rh); } });
    g.strokeStyle = "#f5ecd0"; g.lineWidth = 1.3; g.beginPath(); e.bars.forEach((b, i) => (i ? g.lineTo(i * cw + cw / 2, Y(b[3])) : g.moveTo(cw / 2, Y(b[3])))); g.stroke(); g.lineWidth = 1;
    const t0 = e.bars[0][0], ms = (e.bars[1]?.[0] - t0) || 9e5, omax = Math.max(...e.observed.map(o => o[2]), 1);
    for (const [t, p, u, side] of e.observed) { if (p < lo || p > hi) continue; g.fillStyle = side === "long" ? "rgba(229,85,95,.9)" : "rgba(79,209,160,.9)"; g.strokeStyle = "#000"; g.beginPath(); g.arc((t - t0) / ms * cw, Y(p), 2.5 + 7 * Math.sqrt(u / omax), 0, 7); g.fill(); g.stroke(); }
    g.fillStyle = "rgba(0,0,0,.55)"; g.fillRect(8, 8, 196, 18); g.fillStyle = "#fff"; g.font = "600 11px Inter, sans-serif"; g.fillText("ESTIMATED CONCENTRATION", 14, 21); g.font = "11px Inter, sans-serif";
    ladder(g, PW + 4, LW - 8, [...e.now.short.map(([p, v]) => [p, v, "down"]), ...e.now.long.map(([p, v]) => [p, v, "up"])].filter(([p]) => p >= lo && p <= hi), Y, "Estimate now");
    g.strokeStyle = "rgba(255,255,255,.35)"; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(PW + 4, Y(e.last)); g.lineTo(PW + LW, Y(e.last)); g.stroke(); g.setLineDash([]);
    g.fillStyle = C.faint; for (let k = 0; k <= 6; k++) { const p = lo + (hi - lo) * k / 6; g.fillText(px(p), w - R + 4, Y(p) + 4); }
    g.fillText(`${dUTC(t0).slice(5)} UTC`, 2, H + 14); g.textAlign = "right"; g.fillText(`${dUTC(e.bars.at(-1)[0]).slice(5)} UTC`, PW, H + 14); g.textAlign = "left";
    c.onmousemove = ev => { const r = c.getBoundingClientRect(), x = ev.clientX - r.left, i = Math.floor(x / cw), col = e.cols[i]; if (!col || x > PW) return tip(null); const p = Math.floor((hi - (ev.clientY - r.top) / H * (hi - lo)) / e.step) * e.step, cell = col[2].find(z => Math.abs(z[0] - p) < e.step / 2);
      tip(`${dUTC(col[0])} UTC (15-minute bar)\nprice ${px(p)}–${px(p + e.step)}\nestimated open liquidation notional ${cell ? usd(cell[1]) : "none"}\nmodel: liquidated in this bar ${usd(col[1])}\nclose ${px(e.bars[i][3])}\nAn estimate from open interest and assumed leverage, not known orders.`, ev); };
    c.onmouseleave = () => tip(null);
    for (const t of e.notes) note(root, t, /^ESTIMATED/.test(t));
  }

  // ---- implied volatility surface (OPT): drag to turn it ----
  let AZ = -0.85;
  function surface(root, s) {
    const rows = s.rows.filter(r => r.iv.some(v => v != null)); if (rows.length < 2) return note(root, "Not enough expiries with quotes to draw a surface.");
    const all = rows.flatMap(r => r.iv).filter(v => v != null), z0 = Math.min(...all), z1 = Math.max(...all), H = 400, { c, g, w } = canvas(root, H), EL = 0.5;
    const P = (i, j, v) => { const x = (i / (s.grid.length - 1) - 0.5) * 2, y = (j / (rows.length - 1) - 0.5) * 2, z = (v - z0) / (z1 - z0 || 1), xr = x * Math.cos(AZ) - y * Math.sin(AZ), yr = x * Math.sin(AZ) + y * Math.cos(AZ), k = Math.min(w, H * 1.6) * 0.3; return [w / 2 + xr * k, H * 0.58 + (yr * Math.sin(EL) - (z * 1.1 - 0.35) * Math.cos(EL)) * k, yr]; };
    function draw() {
      g.clearRect(0, 0, w, H); g.font = "11px Inter, sans-serif"; const quads = [];
      for (let j = 0; j < rows.length - 1; j++) for (let i = 0; i < s.grid.length - 1; i++) { const v = [rows[j].iv[i], rows[j].iv[i + 1], rows[j + 1].iv[i + 1], rows[j + 1].iv[i]]; if (v.some(x => x == null)) continue; const pts = [P(i, j, v[0]), P(i + 1, j, v[1]), P(i + 1, j + 1, v[2]), P(i, j + 1, v[3])]; quads.push({ pts, v: (v[0] + v[1] + v[2] + v[3]) / 4, d: pts.reduce((a, p) => a + p[2], 0) }); }
      quads.sort((a, b) => a.d - b.d);
      for (const q of quads) { g.beginPath(); q.pts.forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fillStyle = viridis((q.v - z0) / (z1 - z0 || 1)); g.fill(); g.strokeStyle = "rgba(10,12,20,.55)"; g.stroke(); }
      g.fillStyle = C.muted; const mi = [0, 4, 8, 12, 16].filter(i => i < s.grid.length);
      for (const i of mi) { const [x, y] = P(i, rows.length - 1, z0); g.fillText(`${s.grid[i] > 0 ? "+" : ""}${nf(s.grid[i] * 100, 0)}%`, x - 12, y + 18); }
      for (let j = 0; j < rows.length; j += Math.max(1, Math.ceil(rows.length / 6))) { const [x, y] = P(s.grid.length - 1, j, z0); g.fillText(`${nf(rows[j].days, 0)} d`, x + 8, y + 4); }
      g.fillStyle = C.fg; g.fillText("strike vs forward →", 8, H - 26); g.fillText("days to expiry ↗", 8, H - 12);
      for (let k = 0; k <= 4; k++) { g.fillStyle = viridis(k / 4); g.fillRect(w - 120 + k * 22, 10, 22, 8); } g.fillStyle = C.muted; g.fillText(`IV ${nf(z0, 0)}%`, w - 120, 32); g.textAlign = "right"; g.fillText(`${nf(z1, 0)}%`, w - 10, 32); g.textAlign = "left";
    }
    draw(); let drag = null;
    c.onpointerdown = e => { drag = { x: e.clientX, az: AZ }; c.setPointerCapture(e.pointerId); }; c.onpointermove = e => { if (drag) { AZ = drag.az + (e.clientX - drag.x) / 160; draw(); } }; c.onpointerup = () => { drag = null; }; c.style.cursor = "grab"; c.style.touchAction = "none";
    note(root, "Deribit mark IV of out-of-the-money options, read off at fixed distances from each expiry's forward; gaps where no strike is listed (nothing extrapolated). Drag sideways to turn it.");
  }

  // ---- forecast fan and base rates (ORACLE) ----
  function rates(root, r, label) {
    if (!r) return; const bar = el("div", "rates"), lab = el("div", "rateslab");
    for (const [k, cls, t] of [["up", "up", `Up more than ${label}`], ["flat", "muted", `Within ±${label}`], ["down", "down", `Down more than ${label}`]]) { const s = el("i", `r-${k}`); s.style.flexGrow = String(r[k]); bar.append(s); lab.append(el("span", cls, `${t}: ${nf(r[k] * 100, 0)}%`)); }
    root.append(lab, bar);
  }
  function fan(root, d) {
    const hist = d.closes.slice(-30), last = d.close, sd = d.vol30 / 100 / Math.sqrt(365), t1 = hist.at(-1)[0], H = 260, R = 70, { g, w } = canvas(root, H + 18), PW = w - R;
    const t0 = hist[0][0], tE = t1 + 7 * 864e5, X = t => (t - t0) / (tE - t0) * PW, band = (h, z) => [last * Math.exp(-z * sd * Math.sqrt(h)), last * Math.exp(z * sd * Math.sqrt(h))];
    const ys = [...hist.map(x => x[1]), ...band(7, 1.645)], lo = Math.min(...ys) * 0.99, hi = Math.max(...ys) * 1.01, Y = p => 6 + (hi - p) / (hi - lo) * (H - 12);
    g.strokeStyle = C.line; g.fillStyle = C.faint; for (let k = 0; k <= 5; k++) { const p = lo + (hi - lo) * k / 5; g.beginPath(); g.moveTo(0, Y(p)); g.lineTo(PW, Y(p)); g.stroke(); g.fillText(px(p), PW + 4, Y(p) + 4); }
    for (const [z, a] of [[1.645, 0.16], [1, 0.28]]) { g.fillStyle = `rgba(79,209,160,${a})`; g.beginPath(); for (let h = 0; h <= 7; h += 0.25) g.lineTo(X(t1 + h * 864e5), Y(band(h, z)[1])); for (let h = 7; h >= 0; h -= 0.25) g.lineTo(X(t1 + h * 864e5), Y(band(h, z)[0])); g.closePath(); g.fill(); }
    g.strokeStyle = C.up; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(X(t1), Y(last)); g.lineTo(X(tE), Y(last)); g.stroke();
    g.strokeStyle = "rgba(255,255,255,.4)"; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(X(t1), 0); g.lineTo(X(t1), H); g.stroke(); g.setLineDash([]);
    g.strokeStyle = C.fg; g.lineWidth = 1.6; g.beginPath(); hist.forEach(([t, c2], i) => (i ? g.lineTo(X(t), Y(c2)) : g.moveTo(X(t), Y(c2)))); g.stroke(); g.lineWidth = 1;
    g.fillStyle = C.faint; g.fillText(dUTC(t0).slice(0, 10), 2, H + 14); g.textAlign = "center"; g.fillText("last close", X(t1), H + 14); g.textAlign = "right"; g.fillText("+7 days", PW, H + 14); g.textAlign = "left";
    g.fillStyle = "rgba(0,0,0,.5)"; g.fillRect(6, 6, 250, 38); [[1, "68%"], [1.645, "90%"]].forEach(([z, t], k) => { const [a, b] = band(7, z); g.fillStyle = C.fg; g.fillText(`${t} band at +7 days: ${px(a)} – ${px(b)}`, 12, 21 + k * 16); });
  }

  // ---- research pipeline (LAB) ----
  function pipeline(root, steps) {
    const box = el("div", "pipe");
    steps.forEach(([n, title, sub, cls], i) => { const s = el("div", "step"); s.append(el("b", null, String(i + 1).padStart(2, "0")), el("strong", cls || null, String(n)), el("span", null, title), el("small", null, sub)); box.append(s); if (i < steps.length - 1) box.append(el("i", null, "→")); });
    root.append(box);
  }

  // ---- scanner cards (ALPHA) ----
  function cards(root, rows) {
    const box = el("div", "cards");
    for (const r of rows) {
      const score = r.pct == null ? null : Math.round((1 - r.pct) * 100), c2 = el("div", "card"), left = el("div"), mid = el("div"), right = el("div", "r");
      left.append(el("b", null, r.sym.replace("USDT", "")));
      mid.append(el("span", null, "Low-funding long (exp-au, did not pass)"), el("small", null, `${r.why.join("; ") || "all gates pass"}${r.expires ? ` · expires ${dUTC(r.expires)} UTC` : ""}`));
      const bar = el("div", "meter"), fill = el("i"); fill.style.width = `${score ?? 0}%`; bar.append(fill); mid.append(bar);
      right.append(el("strong", null, score == null ? "—" : `${score}/100`), el("span", r.status === "candidate" ? "warn" : "muted", r.status));
      c2.append(left, mid, right); box.append(c2);
    }
    root.append(box);
  }

  CX.viz = { hero, ladder, liqEst, surface, fan, rates, pipeline, cards, viridis, bookmap, pct };
})();
