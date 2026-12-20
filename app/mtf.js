// Top-down (multi-timeframe) read for the Real-time ticker: the same structure
// analysis as the chart, run on 1D, 1h, 15m, 5m and 1m. The usual method reads the
// trend high and times the entry low, taking only signals that agree with the
// higher timeframes. This panel only shows whether they agree; it never picks a trade.
(function () {
  const TFS = [["1D", "1d", "Bias"], ["1h", "1h", "Trend"], ["15m", "15m", "Setup"], ["5m", "5m", "Entry"], ["1m", "1m", "Trigger"]];
  const $ = id => document.getElementById(id);
  let shown = null, rows = null, at = 0, busy = false;

  async function load(sym) {
    busy = true;
    const out = await Promise.all(TFS.map(async ([label, iv, role]) => {
      try {
        const q = await (await fetch(`../${TDSessions.list.hyperliquid.symbols.includes(sym) ? "hl-bars" : "yahoo-bars"}.json?symbol=${encodeURIComponent(sym)}&interval=${iv}`, { cache: "no-store" })).json();
        if (q.error || !q.bars?.length) return { label, role, err: q.error || "no bars" };
        const bars = q.bars.slice(-300).map(b => [0, b[1], b[2], b[3], b[4], b[5]]);
        const s = TD.structure(bars), I = TD.indicators(bars, { rollingVwap: 78 }), i = bars.length - 1, b = s.breaks.at(-1);
        return { label, role, trend: s.trend, last: b ? `${b.kind} ${b.dir > 0 ? "up" : "down"} at ${TD.fmtPx(b.price)}` : "no break yet",
          ema: I.ema20[i] == null ? null : bars[i][4] >= I.ema20[i], rsi: I.rsi[i] };
      } catch (e) { return { label, role, err: e.message }; }
    }));
    busy = false;
    if (sym !== current()) return;
    rows = out; at = Date.now(); paint(sym);
  }
  const current = () => ($("asrc-rt")?.checked ? $("a-rt-symbol")?.value || null : null);

  function paint(sym) {
    const box = $("a-mtf"); if (!box) return;
    const el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
    if (!sym) { box.replaceChildren(el("p", "empty", "Switch the source to Real time to read every timeframe of a ticker.")); return; }
    if (!rows) { box.replaceChildren(el("p", "empty", `Reading ${sym} on 1D, 1h, 15m, 5m and 1m…`)); return; }
    const word = t => (t > 0 ? "Up" : t < 0 ? "Down" : "Unclear");
    const tbl = el("table"), head = el("tr");
    ["Timeframe", "Role", "Structure", "Last break", "Close vs EMA 20", "RSI 14"].forEach(h => head.append(el("th", null, h)));
    const body = el("tbody");
    for (const r of rows) {
      const tr = el("tr");
      tr.append(el("td", "mono", r.label), el("td", null, r.role));
      if (r.err) { const td = el("td", "empty", `No data: ${r.err}`); td.colSpan = 4; tr.append(td); }
      else tr.append(el("td", null), el("td", null, r.last), el("td", r.ema == null ? "" : r.ema ? "pos" : "neg", r.ema == null ? "—" : r.ema ? "above" : "below"), el("td", "mono", r.rsi == null ? "—" : TD.r2(r.rsi)));
      if (!r.err) tr.children[2].append(el("span", `pill ${r.trend > 0 ? "ok" : r.trend < 0 ? "bad" : "idle"}`, word(r.trend)));
      body.append(tr);
    }
    tbl.append(el("thead", null), body); tbl.firstChild.append(head);
    // Agreement of the trend, setup and entry timeframes (1h, 15m, 5m), with the daily bias beside it.
    const core = rows.filter(r => ["1h", "15m", "5m"].includes(r.label) && !r.err).map(r => r.trend);
    const all = (core.length === 3 && core.every(t => t === core[0]) && core[0] !== 0) ? core[0] : 0, day = rows[0].trend;
    const verdict = all ? `1h, 15m and 5m agree: structure ${word(all).toLowerCase()}${day === all ? ", and the daily bias agrees too" : day ? ", against the daily bias" : ""}.`
      : "1h, 15m and 5m disagree: the top-down method treats this as no clear direction.";
    const wrap = el("div", "tbl-wrap"); wrap.append(tbl);
    box.replaceChildren(el("p", `verdict${all ? " changed" : ""}`, verdict), wrap,
      el("p", "hint", `Structure is the direction of each timeframe's last break of structure (BOS or CHoCH), the same rule as the chart. Read ${new Date(at).toLocaleTimeString()}, refreshed every minute. A read, not a recommendation.`));
  }

  // Follow the Real-time ticker; refetch on a change and every minute.
  setInterval(() => {
    const sym = current();
    if (sym !== shown) { shown = sym; rows = null; paint(sym); if (sym) load(sym); }
    else if (sym && !busy && Date.now() - at > 60000) load(sym);
  }, 1500);
})();
