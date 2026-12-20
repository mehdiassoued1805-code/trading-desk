// The Crypto page's shell: status bar, module tabs, command box, polling and the small drawing kit the panels use
// (live/cryptopanels.js fills CX.panels). Reads /crypto.json only; nothing here can trade. The Futures page reuses it:
// live/futures.html sets window.PAGE (its data path, modules, symbols) before loading this file.
(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const bad = v => v == null || Number.isNaN(v) || !Number.isFinite(v);
  const nf = (v, d = 2) => (bad(v) ? "—" : Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
  const px = v => (bad(v) ? "—" : v >= 100 ? nf(v, 2) : v >= 1 ? nf(v, 3) : Number(v).toPrecision(4));
  const usd = v => { if (bad(v)) return "—"; const a = Math.abs(v), s = v < 0 ? "−" : ""; return a >= 1e12 ? `${s}$${nf(a / 1e12, 2)}T` : a >= 1e9 ? `${s}$${nf(a / 1e9, 2)}B` : a >= 1e6 ? `${s}$${nf(a / 1e6, 1)}M` : a >= 1e3 ? `${s}$${nf(a / 1e3, 1)}K` : `${s}$${nf(a, 0)}`; };
  const signed = (v, d = 2, unit = "%") => { const s = el("span", bad(v) ? "muted" : v > 0 ? "up" : v < 0 ? "down" : "muted", bad(v) ? "—" : `${v > 0 ? "▲ +" : v < 0 ? "▼ −" : ""}${nf(Math.abs(v), d)}${unit}`); return s; };
  const pad = n => String(n).padStart(2, "0");
  const tUTC = ms => { if (!ms) return "—"; const d = new Date(ms); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`; };
  const dUTC = ms => (ms ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") : "—");
  const ago = ms => { if (!ms) return "never"; const s = Math.round((Date.now() - ms) / 1000); return s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; };

  // ---- building blocks ----------------------------------------------------------------------------------
  function panel(root, title, span = "", right = "") { const p = el("section", `p ${span}`), h = el("h2", null, title); if (right) h.append(el("span", null, right)); p.append(h); root.append(p); return p; }
  function table(parent, cols, rows, { onRow, cls = "scroll", empty = "Nothing yet." } = {}) {
    const box = el("div", cls); box.dataset.keep = "1";
    if (!rows.length) { box.append(el("p", "note", empty)); parent.append(box); return box; }
    const t = el("table"), hr = el("tr");
    for (const c of cols) hr.append(el("th", c.r ? "r" : null, c.k));
    const body = el("tbody");
    for (const r of rows) {
      const tr = el("tr", onRow ? "click" : null);
      if (onRow) { tr.tabIndex = 0; tr.onclick = () => onRow(r); tr.onkeydown = e => { if (e.key === "Enter") onRow(r); }; }
      for (const c of cols) { const v = c.f(r), td = el("td", [c.r ? "r" : "", c.w ? "wrap" : "", c.c ? c.c(r) : ""].join(" ").trim() || null); if (v instanceof Node) td.append(v); else td.textContent = v ?? "—"; tr.append(td); }
      body.append(tr);
    }
    const th = el("thead"); th.append(hr); t.append(th, body); box.append(t); parent.append(box); return box;
  }
  function kpis(parent, items) { const k = el("div", "kpis"); for (const [label, v, cls] of items) { const d = el("div"), s = el("span", cls || null); if (v instanceof Node) s.append(v); else s.textContent = v ?? "—"; d.append(el("label", null, label), s); k.append(d); } parent.append(k); return k; }
  function na(parent, o) { const d = el("div", "na"); d.append(el("b", null, "Unavailable"), document.createTextNode(`${o.why} `)); if (o.needs) d.append(el("span", "faint", `Needs: ${o.needs}.`)); parent.append(d); return d; }
  const note = (parent, text, u) => parent.append(el("p", `note${u ? " u" : ""}`, text));
  function canvas(parent, h) { const c = el("canvas", "c"); c.style.height = `${h}px`; parent.append(c); const dpr = devicePixelRatio || 1, w = c.clientWidth || parent.clientWidth || 600; c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); const g = c.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.font = "11px Inter, sans-serif"; return { c, g, w, h }; }
  const tipEl = $("tip");
  const tip = (text, e) => { if (!text) { tipEl.style.display = "none"; return; } tipEl.textContent = text; tipEl.style.display = "block"; tipEl.style.left = `${Math.min(innerWidth - tipEl.offsetWidth - 8, e.clientX + 14)}px`; tipEl.style.top = `${e.clientY + 14}px`; };
  const C = { up: "#4fd1a0", down: "#e5555f", accent: "#e9a23b", fg: "#ecebe6", muted: "#9c9ea3", faint: "#5f6268", line: "rgba(255,255,255,.08)", violet: "#a99be0", blue: "#6aa8ff" };
  // Line chart: series [{ pts: [[x, y]], color, label, dash }]; x in ms unless opts.xfmt says otherwise. Hover shows every series at the nearest x.
  function line(parent, series, { h = 160, yfmt = v => nf(v, 2), xfmt = tUTC, zero = false, ymin, ymax } = {}) {
    const { c, g, w } = canvas(parent, h), all = series.flatMap(s => s.pts.filter(p => !bad(p[1])));
    if (!all.length) { g.fillStyle = C.faint; g.fillText("no data", 10, 20); return c; }
    const x0 = Math.min(...all.map(p => p[0])), x1 = Math.max(...all.map(p => p[0])); let y0 = ymin ?? Math.min(...all.map(p => p[1])), y1 = ymax ?? Math.max(...all.map(p => p[1]));
    if (zero) { y0 = Math.min(y0, 0); y1 = Math.max(y1, 0); } if (y0 === y1) { y0 -= 1; y1 += 1; }
    const L = 6, R = 62, T = 8, B = 16, X = x => L + (x - x0) / (x1 - x0 || 1) * (w - L - R), Y = y => T + (1 - (y - y0) / (y1 - y0)) * (h - T - B);
    g.strokeStyle = C.line; g.fillStyle = C.faint; g.textAlign = "left";
    for (let i = 0; i <= 4; i++) { const v = y0 + (y1 - y0) * i / 4, y = Y(v); g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke(); g.fillText(yfmt(v), w - R + 4, y + 4); }
    if (zero && y0 < 0 && y1 > 0) { g.strokeStyle = "rgba(255,255,255,.25)"; g.beginPath(); g.moveTo(L, Y(0)); g.lineTo(w - R, Y(0)); g.stroke(); }
    g.fillText(xfmt(x0), L, h - 3); g.textAlign = "right"; g.fillText(xfmt(x1), w - R, h - 3);
    for (const s of series) { g.strokeStyle = s.color || C.accent; g.lineWidth = s.width || 1.4; g.setLineDash(s.dash || []); g.beginPath(); let on = false; for (const [x, y] of s.pts) { if (bad(y)) { on = false; continue; } on ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y)); on = true; } g.stroke(); g.setLineDash([]); }
    c.onmousemove = e => { const r = c.getBoundingClientRect(), xv = x0 + (e.clientX - r.left - L) / (w - L - R) * (x1 - x0); tip([xfmt(xv), ...series.map(s => { const p = s.pts.reduce((b, q) => (Math.abs(q[0] - xv) < Math.abs(b[0] - xv) ? q : b), s.pts[0]); return p ? `${s.label || ""} ${yfmt(p[1])}` : ""; })].join("\n"), e); };
    c.onmouseleave = () => tip(null);
    return c;
  }
  // Horizontal bars: items [{ label, v, color, text }], zero in the middle when values have both signs.
  function hbars(parent, items, { fmt = v => nf(v, 2), rowH = 18 } = {}) {
    const h = items.length * rowH + 6, { g, w } = canvas(parent, h), m = Math.max(...items.map(i => Math.abs(i.v)), 1e-12), both = items.some(i => i.v < 0) && items.some(i => i.v > 0);
    const LW = 150, RW = 80, z = both ? LW + (w - LW - RW) / 2 : LW, span = both ? (w - LW - RW) / 2 : w - LW - RW;
    items.forEach((it, i) => { const y = 3 + i * rowH; g.fillStyle = C.muted; g.textAlign = "left"; g.fillText(it.label.slice(0, 24), 4, y + 12); const len = Math.abs(it.v) / m * span; g.fillStyle = it.color || (it.v >= 0 ? C.up : C.down); g.fillRect(it.v >= 0 ? z : z - len, y + 3, Math.max(1, len), rowH - 7); g.fillStyle = C.fg; g.textAlign = "right"; g.fillText(it.text || fmt(it.v), w - 4, y + 12); });
  }

  // ---- modules, state, routing -------------------------------------------------------------------------
  const PG = { api: "/crypto.json", key: "td.crypto.v1", def: "BTCUSDT", short: s => s.replace("USDT", ""), fresh: 60000, sym: { BTC: "BTCUSDT", ETH: "ETHUSDT", SOL: "SOLUSDT" }, mods: [["MKT", "Market overview", 30], ["CHART", "Charts", 10], ["FLOW", "Footprint and tape", 3], ["LIQ", "Book heatmap and liquidations", 5], ["WHALE", "Big prints and on-chain", 10], ["DERIV", "Perpetuals and futures", 30],
    ["OPT", "Options and volatility", 60], ["RADAR", "News and narratives", 120], ["CAP", "Capital flows", 300], ["FUND", "Fundamentals", 600], ["CAL", "Catalyst calendar", 120], ["MEM", "Similar past days", 600],
    ["REGIME", "Market regime", 120], ["XVEN", "Cross-venue prices", 15], ["LAB", "Research lab", 300], ["ORACLE", "Forecast baseline", 600], ["ALPHA", "Research queue", 60]], ...window.PAGE };
  const MODS = PG.mods, SYM = PG.sym;
  const DESK = ["AGENT", "EXEC", "RISK"]; // live on the Terminal itself (agents' work queue, Risk Manager)
  const saved = (() => { try { return JSON.parse(localStorage.getItem(PG.key) || "{}"); } catch { return {}; } })();
  const S = { m: "MKT", sym: PG.def, q: saved.q || {}, data: null, at: 0, token: 0, timer: null };
  const save = () => { try { localStorage.setItem(PG.key, JSON.stringify({ q: S.q, m: S.m, sym: S.sym })); } catch {} };
  function fromHash() { const [m, sym] = location.hash.slice(1).split("/"); if (MODS.some(x => x[0] === m)) S.m = m; else if (saved.m) S.m = saved.m; if (Object.values(SYM).includes(sym)) S.sym = sym; else if (saved.sym) S.sym = saved.sym; }
  function go(m = S.m, sym = S.sym) {
    if (DESK.includes(m)) { if (top !== window) top.location.hash = "terminal"; else location.href = "/terminal"; return; }
    S.m = m; S.sym = sym; save(); history.replaceState(null, "", `#${m}/${sym}`); $("sym").value = sym;
    for (const b of $("tabs").children) if (b.dataset.m === m) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    S.data = null; $("main").replaceChildren(el("p", "muted", "Loading…")); load();
  }
  const setQ = (k, v) => { (S.q[S.m] ||= {})[k] = v; save(); load(); };
  async function load() {
    clearTimeout(S.timer); const tok = ++S.token, m = S.m, sym = S.sym, q = new URLSearchParams({ m, sym, ...(S.q[m] || {}) });
    try { const r = await fetch(`${PG.api}?${q}`); const d = await r.json(); if (tok !== S.token) return; S.data = d; S.at = Date.now(); render(); }
    catch (e) { if (tok !== S.token) return; $("main").replaceChildren(el("p", "err", `The desk did not answer: ${e.message}. Is the live desk running?`)); }
    finally { if (tok === S.token) S.timer = setTimeout(() => (document.hidden ? (S.timer = setTimeout(load, 5000)) : load()), (MODS.find(x => x[0] === m)?.[2] || 30) * 1000); }
  }
  function render() {
    const main = $("main"), keep = [...main.querySelectorAll("[data-keep]")].map(x => x.scrollTop), d = S.data, mod = MODS.find(x => x[0] === S.m);
    const head = el("div", "head"), h1 = el("h1"); h1.append(el("small", null, S.m), document.createTextNode(`${mod[1]} · ${PG.short(S.sym)}`)); head.append(h1);
    if (d?.asOf) head.append(el("span", "meta", `as of ${dUTC(d.asOf)} UTC (${ago(d.asOf)})`));
    if (d?.sources) head.append(el("span", "meta", `source: ${d.sources.join(" · ")}`));
    // A module that keeps its own state (the chart: zoom, drawings) takes the new data in place instead of being rebuilt.
    if (d && !d.error && !d.unavailable && CX.live?.[S.m]?.update(d)) { main.firstChild?.replaceWith(head); return; }
    const body = el("div", "grid");
    main.replaceChildren(head, body); // attached first, so canvases can measure their width
    if (d?.error) body.append(el("p", "err p", `This module failed: ${d.error}. The rest of the page still works.`));
    else if (d?.unavailable) na(body, d);
    else try { CX.panels[S.m](d, body, S); } catch (e) { body.append(el("p", "err p", `Drawing failed: ${e.message}`)); console.error(e); }
    main.querySelectorAll("[data-keep]").forEach((x, i) => { if (keep[i]) x.scrollTop = keep[i]; });
  }

  // ---- status bar ------------------------------------------------------------------------------------------
  async function status() {
    try {
      const d = await (await fetch(`${PG.api}?m=STATUS`)).json(), T = $("ticks"); T.replaceChildren();
      for (const p of d.prices || []) { const t = el("div", "tick"), fresh = Date.now() - p.at < PG.fresh; t.append(el("small", null, PG.short(p.sym)), el("b", fresh ? null : "faint", px(p.last)), signed(p.chg)); if (!fresh) t.title = `stale: last tick ${ago(p.at)}`; T.append(t); }
      if (d.global) { const t = el("div", "tick"); t.append(el("small", null, "MCAP"), el("b", null, usd(d.global.mcap)), signed(d.global.mcapChg), el("small", null, `BTC.D ${nf(d.global.btcDom, 1)}%`)); T.append(t); }
      if (d.clock) { const t = el("div", "tick"); t.append(el("small", null, "CME"), el("b", d.clock.open ? "up" : "faint", d.clock.open ? `open · ${d.clock.part}` : d.clock.part), el("small", null, `NY ${d.clock.nyTime}`)); t.title = "CME Globex regular hours in New York time; exchange holidays are not known here"; T.append(t); }
      const H = $("health"); H.replaceChildren();
      if (d.ws) { const ws = el("i", d.ws.state === "live" ? "ok" : d.ws.state === "connecting" ? "stale" : "bad"); ws.title = `Binance trade/liquidation stream: ${d.ws.state}${d.ws.since ? `, since ${tUTC(d.ws.since)} UTC` : ""}${d.ws.reconnects ? `, ${d.ws.reconnects} reconnects` : ""}`; H.append(el("small", "faint", "feeds"), ws); } else H.append(el("small", "faint", "feeds"));
      for (const [k, v] of Object.entries(d.health || {})) { const i = el("i", !v.ok ? "bad" : Date.now() - v.at > 180000 ? "stale" : "ok"); i.title = `${k}: ${v.ok ? `ok ${v.ms} ms` : v.error}, ${ago(v.at)}`; H.append(i); }
    } catch { $("health").replaceChildren(el("span", "err", "desk offline")); }
  }

  // ---- boot ---------------------------------------------------------------------------------------------
  window.CX = { page: PG, el, nf, px, usd, signed, tUTC, dUTC, ago, panel, table, kpis, na, note, canvas, line, hbars, tip, C, setQ, go, S, bad };
  CX.panels = {};
  addEventListener("load", () => {
    if (window.Space) Space.start($("sky"));
    $("tabs").replaceChildren(...MODS.map(([m, t]) => { const b = el("button", null, m); b.dataset.m = m; b.title = t; b.onclick = () => go(m); return b; }), (() => { const b = el("button", null, "AGENT · RISK"); b.title = "The agents' work queue and the Risk Manager are on the Terminal tab"; b.onclick = () => go("AGENT"); return b; })());
    $("cmds").replaceChildren(...[...MODS.map(x => x[0]), ...DESK].map(m => { const o = el("option"); o.value = m; o.label = MODS.find(x => x[0] === m)?.[1] || "on the Terminal"; return o; }));
    $("sym").onchange = () => go(S.m, $("sym").value);
    $("cmd").onkeydown = e => {
      if (e.key === "Escape") { e.target.value = ""; e.target.blur(); return; }
      if (e.key !== "Enter") return;
      const w = e.target.value.trim().toUpperCase().split(/\s+/), m = w.find(x => MODS.some(y => y[0] === x) || DESK.includes(x)), s = w.find(x => SYM[x] || Object.values(SYM).includes(x));
      if (!m && !s) { e.target.value = ""; e.target.placeholder = "unknown command"; return; }
      e.target.value = ""; e.target.blur(); go(m || S.m, s ? SYM[s] || s : S.sym);
    };
    addEventListener("keydown", e => { if (e.key === "/" && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); $("cmd").focus(); } });
    addEventListener("hashchange", () => { fromHash(); go(); });
    setInterval(() => { $("utc").textContent = tUTC(Date.now()); }, 1000);
    fromHash(); go(); status(); setInterval(() => { if (!document.hidden) status(); }, 5000);
  });
})();
