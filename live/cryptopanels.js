// What each Crypto module draws (live/crypto.js routes, scripts/lib/cryptoviews.js answers). Read-only.
(() => {
  const { el, nf, px, usd, signed, tUTC, dUTC, ago, panel, table, kpis, na, note, canvas, line, hbars, tip, C, setQ, go, S, bad } = CX, P = CX.panels;
  const q = (k, d) => S.q[S.m]?.[k] ?? d;
  const ctl = (root, label, opts, cur, key) => { const d = el("div", "ctl"); d.append(el("small", null, label)); for (const [v, t] of opts) { const b = el("button", null, t ?? v); b.setAttribute("aria-pressed", String(String(cur) === String(v))); b.onclick = () => setQ(key, v); d.append(b); } root.append(d); return d; };
  const side = m => el("span", m ? "down" : "up", m ? "▼ sell" : "▲ buy");
  const days = v => `${nf(v, 0)} d`;
  const hhmm = ms => tUTC(ms).slice(0, 5);
  const pctTxt = (v, dp = 2) => (bad(v) ? "—" : `${v >= 0 ? "+" : "−"}${nf(Math.abs(v), dp)}%`); // plain text (signed() returns an element)

  P.MKT = (d, root) => {
    const g = d.global, top = panel(root, "Whole market", "s12");
    if (g) kpis(top, [["Total market cap", usd(g.mcap)], ["24 h", signed(g.mcapChg)], ["24 h volume", usd(g.vol)], ["BTC dominance", `${nf(g.btcDom, 1)}%`], ["ETH dominance", `${nf(g.ethDom, 1)}%`]]); else note(top, "CoinGecko did not answer.", 1);
    const t = panel(root, "Most traded perpetuals", "s8", "Binance USD-M, by 24 h quote volume");
    table(t, [{ k: "Market", f: r => r.sym.replace("USDT", "") }, { k: "Last", r: 1, f: r => px(r.last) }, { k: "24 h", r: 1, f: r => signed(r.chg) }, { k: "Volume", r: 1, f: r => usd(r.qv) },
      { k: "Funding", r: 1, f: r => `${nf(r.funding * 100, 4)}% / ${r.hours} h` }, { k: "Annual", r: 1, f: r => signed(r.fundAnn, 1) }, { k: "Mark − index", r: 1, f: r => `${nf((r.mark / r.index - 1) * 1e4, 1)} bp` }], d.rows,
      { onRow: r => ["BTCUSDT", "ETHUSDT", "SOLUSDT"].includes(r.sym) && go("CHART", r.sym) });
    note(t, "Click BTC, ETH or SOL to chart it. Funding is shown per its own interval; the annual column is that rate x intervals a year, not a yield.");
    const f = panel(root, "Funding, annualised", "s4", "top 20 by volume");
    hbars(f, d.rows.slice(0, 20).map(r => ({ label: r.sym.replace("USDT", ""), v: r.fundAnn })), { fmt: v => `${nf(v, 1)}%` });
  };

  // CHART lives in live/cryptochart.js (drawings in live/cryptodraw.js).

  P.FLOW = (d, root) => {
    ctl(root, "Bar", [[1, "1 min"], [5, "5 min"], [15, "15 min"]], d.bar, "bar");
    const cov = d.coverage, k = panel(root, "Window", "s12", `since ${tUTC(cov.since)} UTC (trades are kept in memory from when the desk started)`), win = d.bars.reduce((s, b) => s + b.delta, 0);
    kpis(k, [["Net delta (window)", signed(win, 3, ` ${S.sym.replace("USDT", "")}`)], ["Last bar delta", signed(d.bars.at(-1)?.delta, 3, "")], ["POC", px(d.va.poc)], ["Value area", `${px(d.va.val)} – ${px(d.va.vah)}`], ["Unknown side", cov.unknownShare == null ? "—" : `${nf(cov.unknownShare * 100, 1)}%`], ["Missed trade ids", String(cov.missingTrades)], ["Gap minutes", String(cov.gapMinutes)], ["Stream", cov.ws]]);
    const fp = panel(root, "Footprint", "s9", "sell × buy at each price · Δ = bar delta · amber box = point of control · bold = diagonal imbalance (3:1)");
    footprint(fp, d);
    const pr = panel(root, "Volume profile", "s3", "buys and sells by price");
    profile(pr, d);
    const t = panel(root, "Time and sales", "s4");
    table(t, [{ k: "Time", f: r => tUTC(r.t) }, { k: "Price", r: 1, f: r => px(r.p) }, { k: "Size", r: 1, f: r => nf(r.q, 3) }, { k: "Side", f: r => side(r.m) }, { k: "USD", r: 1, f: r => usd(r.p * r.q) }], d.tape);
    const b = panel(root, "Large trades", "s4", `≥ ${usd(d.bigMin)}`);
    table(b, [{ k: "Time", f: r => tUTC(r.t) }, { k: "Price", r: 1, f: r => px(r.p) }, { k: "Side", f: r => side(r.m) }, { k: "USD", r: 1, f: r => usd(r.usd) }], d.big, { empty: "None since the stream started." });
    const a = panel(root, "Absorption candidates", "s4", "heavy one-sided delta, price moved the other way");
    table(a, [{ k: "Bar", f: r => tUTC(r.t) }, { k: "Delta", r: 1, f: r => signed(r.delta, 2, "") }, { k: "Price move", r: 1, f: r => signed(r.move, 2, "") }], d.absorption, { empty: "None in this window." });
    note(a, "A hypothesis, not proof of hidden orders. The desk's backtest of absorption entries on BTC (exp-of) lost money after fees.", 1);
  };
  // ATAS-style: boxed "sell × buy" cells, rows grouped to a readable size, bar delta on top, CVD below.
  function footprint(root, d) {
    const bars = d.bars.filter(b => b.rows.length); if (!bars.length) { note(root, "No trades yet."); return; }
    const W = root.clientWidth || 900, colW = Math.max(92, Math.min(140, (W - 70) / bars.length)), n = Math.max(1, Math.floor((W - 70) / colW)), raw = bars.slice(-n);
    const ps = raw.flatMap(b => b.rows.map(r => r.p)), span = (Math.max(...ps) - Math.min(...ps)) / d.step + 1, k = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000].find(x => span / x <= 28) || 1000, step = d.step * k;
    const vis = k === 1 ? raw : raw.map(b => CM.coarsenBar(b, step)), lo = Math.min(...vis.flatMap(b => b.rows.map(r => r.p))), hi = Math.max(...vis.flatMap(b => b.rows.map(r => r.p))), levels = Math.round((hi - lo) / step) + 1;
    const rowH = Math.max(15, Math.min(22, 460 / levels)), TOP = 22, H = TOP + levels * rowH + 30, { c, g, w } = canvas(root, H), Y = p => TOP + Math.round((hi - p) / step) * rowH;
    const max = Math.max(...vis.flatMap(b => b.rows.map(r => r.buy + r.sell + r.unknown)), 1e-9), q = v => (v === 0 ? "0" : v < 10 ? nf(v, 2) : v < 100 ? nf(v, 1) : nf(v, 0));
    g.font = "11px ui-monospace, Consolas, monospace";
    vis.forEach((b, i) => {
      const x = i * colW, cx = x + colW / 2, imb = new Map(b.imbalances.map(m => [`${m.p}|${m.side}`, 1]));
      for (const r of b.rows) {
        const y = Y(r.p), tot = r.buy + r.sell + r.unknown, a = 0.06 + 0.5 * tot / max;
        g.fillStyle = r.buy >= r.sell ? `rgba(79,209,160,${a})` : `rgba(229,85,95,${a})`; g.fillRect(x + 2, y, colW - 4, rowH - 1);
        g.strokeStyle = "rgba(255,255,255,.10)"; g.strokeRect(x + 2.5, y + 0.5, colW - 5, rowH - 2);
        g.textAlign = "right"; g.fillStyle = imb.has(`${r.p}|sell`) ? C.down : C.fg; g.font = `${imb.has(`${r.p}|sell`) ? "700 " : ""}11px ui-monospace, Consolas, monospace`; g.fillText(q(r.sell), cx - 6, y + rowH / 2 + 4);
        g.textAlign = "center"; g.fillStyle = C.faint; g.font = "11px ui-monospace, Consolas, monospace"; g.fillText("×", cx, y + rowH / 2 + 4);
        g.textAlign = "left"; g.fillStyle = imb.has(`${r.p}|buy`) ? C.up : C.fg; g.font = `${imb.has(`${r.p}|buy`) ? "700 " : ""}11px ui-monospace, Consolas, monospace`; g.fillText(q(r.buy), cx + 6, y + rowH / 2 + 4);
      }
      if (b.poc != null) { g.strokeStyle = C.accent; g.lineWidth = 1.5; g.strokeRect(x + 2.5, Y(b.poc) + 0.5, colW - 5, rowH - 2); g.lineWidth = 1; }
      g.textAlign = "center"; g.font = "600 12px Inter, sans-serif"; g.fillStyle = b.delta >= 0 ? C.up : C.down; g.fillText(`Δ ${b.delta >= 0 ? "+" : "−"}${q(Math.abs(b.delta))}`, cx, 14);
      g.font = "11px Inter, sans-serif"; g.fillStyle = C.faint; g.fillText(`vol ${q(b.buy + b.sell + b.unknown)}`, cx, H - 18);
      g.fillStyle = b.incomplete ? C.accent : C.muted; g.fillText(`${hhmm(b.t)}${b.incomplete ? " gap" : ""}`, cx, H - 5);
    });
    g.textAlign = "left"; g.font = "11px Inter, sans-serif"; g.fillStyle = C.faint; for (let p = hi, i = 0; p >= lo - 1e-9; p -= step, i++) if (rowH >= 14 || i % 2 === 0) g.fillText(px(p), w - 66, Y(p) + rowH / 2 + 4);
    c.onmousemove = e => { const r = c.getBoundingClientRect(), i = Math.floor((e.clientX - r.left) / colW), p = +(hi - Math.floor((e.clientY - r.top - TOP) / rowH) * step).toFixed(8), b = vis[i], row = b?.rows.find(x => Math.abs(x.p - p) < step / 2);
      tip(b ? `${dUTC(b.t)} UTC
${row ? `price ${px(row.p)}–${px(row.p + step)}
aggressive buys ${nf(row.buy, 4)}
aggressive sells ${nf(row.sell, 4)}
unknown side ${nf(row.unknown, 4)}` : "no trades at this price"}
bar delta ${nf(b.delta, 3)} · CVD ${nf(b.cvd, 3)}` : null, e); };
    c.onmouseleave = () => tip(null);
    line(root, [{ pts: d.bars.map(b => [b.t, b.cvd]), color: C.accent, label: "CVD" }], { h: 90, zero: true });
    note(root, `Rows grouped to ${px(step)} (${k} x the ${px(d.step)} tick bucket) so the numbers stay readable; bold = 3:1 diagonal imbalance. CVD restarts at the first bar shown. Gap bars (amber) were only partly seen (the stream was starting or down): their totals are incomplete, not quiet.`);
  }
  function profile(root, d) {
    const rows = [...d.profile].reverse(); if (!rows.length) return note(root, "No trades yet.");
    const rowH = Math.max(2, Math.min(12, 520 / rows.length)), { g, w } = canvas(root, rows.length * rowH + 4), m = Math.max(...rows.map(r => r.buy + r.sell + r.unknown));
    rows.forEach((r, i) => { const y = i * rowH + 2, s = (w - 60) / m; g.fillStyle = "rgba(229,85,95,.75)"; g.fillRect(0, y, r.sell * s, rowH - 1); g.fillStyle = "rgba(79,209,160,.75)"; g.fillRect(r.sell * s, y, r.buy * s, rowH - 1);
      if (r.p === d.va.poc) { g.strokeStyle = C.accent; g.strokeRect(0, y, w - 60, rowH - 1); } if (r.p === d.va.vah || r.p === d.va.val) { g.fillStyle = C.accent; g.fillRect(w - 58, y, 3, rowH - 1); }
      if (rowH >= 9 || i % Math.ceil(10 / rowH) === 0) { g.fillStyle = C.faint; g.fillText(px(r.p), w - 52, y + rowH); } });
  }

  P.LIQ = (d, root) => {
    ctl(root, "Window", [[5, "5 min"], [15, "15 min"], [30, "30 min"], [60, "60 min"]], q("minutes", 30), "minutes");
    if (d.stale) note(root, "The order book sample is older than 30 seconds: this venue is stale and nothing below is current.", 1);
    const k = panel(root, "Depth imbalance now", "s12", "(bids − asks) / (bids + asks), resting notional within each band of the mid");
    kpis(k, d.imb.map(x => [`±${x.bps} bp`, signed(x.imb == null ? null : x.imb * 100, 1), null]).concat(d.imb.slice(1, 2).map(x => ["bids / asks ±25 bp", `${usd(x.bid)} / ${usd(x.ask)}`])));
    const h = panel(root, "Order book heatmap", "s9", "resting liquidity by price every 10 s · line = mid · bubbles = traded notional (green buy-led, red sell-led)");
    heatmap(h, d);
    const wl = panel(root, "Wall candidates", "s3", "≥ 4x the median bucket in 60% of the last 10 min");
    table(wl, [{ k: "Price", r: 1, f: r => px(r.price) }, { k: "Avg", r: 1, f: r => usd(r.avgNotional) }, { k: "Seen", r: 1, f: r => `${nf(r.share * 100, 0)}%` }], d.walls, { empty: "No persistent walls." });
    note(wl, "Big resting orders can be pulled at any time; this list shows size and persistence, not intent.");
    const L = d.liq, lp = panel(root, "Liquidations (observed)", "s6", `since ${tUTC(L.since)} UTC`);
    kpis(lp, [["Longs liquidated 1 h", usd(L.h1.long), "down"], ["Shorts liquidated 1 h", usd(L.h1.short), "up"], ["Longs 24 h", usd(L.h24.long), "down"], ["Shorts 24 h", usd(L.h24.short), "up"], ["All coins 24 h", usd(L.all24.long + L.all24.short)]]);
    table(lp, [{ k: "Time", f: r => tUTC(r.t) }, { k: "Who", f: r => el("span", r.side === "long" ? "down" : "up", r.side === "long" ? "long liquidated" : "short liquidated") }, { k: "Price", r: 1, f: r => px(r.price) }, { k: "USD", r: 1, f: r => usd(r.usd) }], L.events, { cls: "scroll s", empty: "None for this coin since the stream started." });
    note(lp, L.note);
    const tp = panel(root, "Liquidations by coin, 24 h", "s6"); if (L.top.length) hbars(tp, L.top.map(([s, v]) => ({ label: s.replace("USDT", ""), v, color: C.accent })), { fmt: usd }); else note(tp, "None yet.");
    const ep = panel(root, "Estimated liquidation levels (model)", "s12", "where liquidations may sit if new open interest used typical leverage · price line = 15-minute close · dots = liquidations the desk saw · right = estimate now");
    CX.viz.liqEst(ep, S.sym);
  };
  function heatmap(root, d) {
    const snaps = d.snaps; if (snaps.length < 2) { note(root, "Collecting order book samples (one every 10 s)…"); return; }
    const mids = snaps.map(s => s.mid), lo = Math.min(...mids) * 0.996, hi = Math.max(...mids) * 1.004, step = d.step, H = 380, R = 70, LW = 100;
    const { c, g, w: W } = canvas(root, H + 18), w = W - LW, cw = (w - R) / snaps.length, rows = Math.ceil((hi - lo) / step), rh = H / rows, Y = p => (hi - p) / (hi - lo) * H;
    // Colour by the bucket's size against the 97th percentile of the window: navy (thin) -> blue -> teal -> green -> yellow -> orange (walls).
    const vals = snaps.flatMap(s => s.book.filter(([p]) => p >= lo && p <= hi).map(x => x[1])).sort((a, b) => a - b), top = vals[Math.floor(vals.length * 0.97)] || 1;
    g.fillStyle = "rgb(16,24,48)"; g.fillRect(0, 0, w - R, H);
    snaps.forEach((s, i) => { for (const [p, v] of s.book) { if (p < lo || p > hi) continue; g.fillStyle = CX.viz.bookmap(Math.sqrt(v / top)); g.fillRect(i * cw, Y(p + step), Math.ceil(cw) + 0.5, Math.max(1, rh)); } });
    g.strokeStyle = "#fff"; g.lineWidth = 1.2; g.beginPath(); snaps.forEach((s, i) => (i ? g.lineTo(i * cw + cw / 2, Y(s.mid)) : g.moveTo(cw / 2, Y(s.mid)))); g.stroke();
    const vmax = Math.max(...snaps.map(s => s.buy + s.sell), 1);
    snaps.forEach((s, i) => { if (!s.vwap || s.buy + s.sell <= 0) return; g.fillStyle = s.buy >= s.sell ? "rgba(79,209,160,.55)" : "rgba(229,85,95,.55)"; g.beginPath(); g.arc(i * cw + cw / 2, Y(s.vwap), 2 + 12 * Math.sqrt((s.buy + s.sell) / vmax), 0, 7); g.fill(); });
    const last = snaps.at(-1); CX.viz.ladder(g, W - LW, LW, last.book.filter(([p]) => p >= lo && p <= hi).map(([p, v]) => [p, v, p < last.mid ? "up" : "down"]), Y, "Book now");
    g.fillStyle = C.faint; for (let k = 0; k <= 6; k++) { const p = lo + (hi - lo) * k / 6; g.fillText(px(p), w - R + 4, Y(p) + 4); }
    g.fillText(`${tUTC(snaps[0].t)} UTC`, 2, H + 14); g.textAlign = "right"; g.fillText(`${tUTC(snaps.at(-1).t)} UTC`, w - R, H + 14); g.textAlign = "left";
    c.onmousemove = e => { const r = c.getBoundingClientRect(), i = Math.floor((e.clientX - r.left) / cw), s = snaps[i]; if (!s) return tip(null, e); const p = Math.floor((hi - (e.clientY - r.top) / H * (hi - lo)) / step) * step, b = s.book.find(x => Math.abs(x[0] - p) < step / 2);
      tip(`${tUTC(s.t)} UTC  (sampled every 10 s)\nprice ${px(p)}–${px(p + step)}\nresting ${b ? usd(b[1]) : "none in the 1000-level snapshot"}\nmid ${px(s.mid)} · bid ${px(s.bid)} · ask ${px(s.ask)}\ntraded since last sample: buys ${usd(s.buy)}, sells ${usd(s.sell)}\nvenue Binance USD-M perpetual`, e); };
    c.onmouseleave = () => tip(null);
  }

  P.WHALE = (d, root) => {
    const b = panel(root, "Large prints on Binance perpetuals", "s7", `≥ ${usd(d.bigMin)} · since ${tUTC(d.since)} UTC`);
    table(b, [{ k: "Time", f: r => tUTC(r.t) }, { k: "Side", f: r => side(r.m) }, { k: "Price", r: 1, f: r => px(r.p) }, { k: "Size", r: 1, f: r => nf(r.q, 3) }, { k: "USD", r: 1, f: r => usd(r.usd) }], d.big, { empty: "None since the stream started." });
    note(b, "Exchange trades, not wallets: one print can be many small orders matched at once.");
    const m = panel(root, "Bitcoin mempool, newest transactions", "s5");
    if (Array.isArray(d.mempool)) { if (d.fees) kpis(m, [["Next block fee", `${d.fees.fastestFee} sat/vB`], ["Within 30 min", `${d.fees.halfHourFee} sat/vB`], ["Within 1 h", `${d.fees.hourFee} sat/vB`]]);
      table(m, [{ k: "Transaction", f: r => { const a = el("a", null, `${r.txid.slice(0, 12)}…`); a.href = `https://mempool.space/tx/${r.txid}`; a.target = "_blank"; a.rel = "noopener noreferrer"; return a; } }, { k: "BTC", r: 1, f: r => nf(r.btc, 4) }, { k: "USD", r: 1, f: r => usd(r.usd) }, { k: "Fee", r: 1, f: r => `${nf(r.feeRate, 1)} sat/vB` }], d.mempool);
      note(m, "Unconfirmed transfers between unlabelled addresses. A transfer is not a trade."); }
    else note(m, d.mempool?.error ? `mempool.space did not answer: ${d.mempool.error}` : "On-chain view is for BTC only here.");
    na(panel(root, "Wallet labels and entity flows", "s12"), d.labels);
  };

  P.DERIV = (d, root) => {
    const v = panel(root, "Funding and open interest by venue", "s12");
    table(v, [{ k: "Venue", f: r => r.venue }, { k: "Funding", r: 1, f: r => `${nf(r.rate * 100, 4)}%` }, { k: "Every", r: 1, f: r => `${nf(r.hours, 0)} h` }, { k: "Annual", r: 1, f: r => signed(r.ann, 1) }, { k: "Mark", r: 1, f: r => px(r.mark) }, { k: "Index", r: 1, f: r => px(r.index) },
      { k: "Mark − index", r: 1, f: r => (r.mark && r.index ? `${nf((r.mark / r.index - 1) * 1e4, 1)} bp` : "—") }, { k: "Open interest", r: 1, f: r => usd(r.oiUsd) }, { k: "Next funding", r: 1, f: r => (r.next ? `${hhmm(r.next)} UTC` : "—") }], d.venues, { cls: "" });
    if (d.change) note(v, `Binance open interest over ${nf(d.change.hours, 0)} h: ${nf(d.change.coins, 2)}% in coins (contracts), ${nf(d.change.usd, 2)}% in dollars. The gap between the two is the price move, not new money.`);
    line(panel(root, "Binance open interest, 24 h", "s6"), [{ pts: d.oi, color: C.accent, label: "USD" }], { yfmt: usd });
    line(panel(root, "Binance funding, 90 days", "s6", "rate per 8 h"), [{ pts: d.funding.map(([t, r]) => [t, r * 100]), color: C.violet, label: "%" }], { yfmt: v2 => `${nf(v2, 4)}%`, xfmt: t => dUTC(t).slice(5, 10), zero: true });
    line(panel(root, "Long/short ratios, 24 h", "s6", "accounts vs top traders' positions: different measures"), [{ pts: d.accounts, color: C.blue, label: "accounts" }, { pts: d.topPos, color: C.accent, label: "top traders' positions" }]);
    line(panel(root, "Taker buy / sell volume, 24 h", "s6", "above 1 = aggressive buyers bigger"), [{ pts: d.taker, color: C.up, label: "ratio" }]);
    const t = panel(root, "Futures term structure (Deribit)", "s12", "dated futures against the index");
    if (d.term.length) { table(t, [{ k: "Contract", f: r => r.name }, { k: "Expiry", f: r => `${dUTC(r.expiry)} UTC` }, { k: "Days", r: 1, f: r => nf(r.days, 1) }, { k: "Mark", r: 1, f: r => px(r.mark) }, { k: "Index", r: 1, f: r => px(r.index) }, { k: "Basis", r: 1, f: r => signed(r.pct, 2) }, { k: "Annualised", r: 1, f: r => signed(r.annual, 1) }], d.term, { cls: "" });
      line(t, [{ pts: d.term.filter(r => r.days > 2).map(r => [r.days, r.annual]), color: C.accent, label: "annual basis %" }], { h: 120, xfmt: days, yfmt: v2 => `${nf(v2, 1)}%` }); }
    else note(t, "No dated futures for this coin on Deribit.");
    for (const n of d.notes) note(root, n);
  };

  P.OPT = (d, root) => {
    const e = d.term.find(t => t.exp === d.exp) || {}, k = panel(root, `${d.coin} options`, "s12", `expiry ${dUTC(d.exp)} UTC`);
    kpis(k, [["Forward", px(d.F)], ["ATM IV", e.atm == null ? "—" : `${nf(e.atm, 1)}%`], ["25Δ risk reversal", e.rr25 == null ? "—" : signed(e.rr25, 1, " vol")], ["Put/call OI", nf(e.pcr, 2)], ["Expected move (1σ)", e.move ? `±${px(e.move)}` : "—"], ["Realised vol 7/30/90 d", `${nf(d.rv.d7, 0)} / ${nf(d.rv.d30, 0)} / ${nf(d.rv.d90, 0)}%`],
      ["IV check (ours vs Deribit)", d.check ? `${nf(d.check.ours, 2)} / ${nf(d.check.deribit, 2)}` : "—"], ["Options without a bid", `${d.quality.noBid} of ${d.quality.options}`]]);
    const ex = el("div", "ctl"); ex.append(el("small", null, "Expiry")); for (const t of d.term.slice(0, 14)) { const b = el("button", null, dUTC(t.exp).slice(5, 10)); b.title = `${nf(t.days, 1)} days`; b.setAttribute("aria-pressed", String(t.exp === d.exp)); b.onclick = () => setQ("exp", t.exp); ex.append(b); } root.prepend(ex);
    const ts = panel(root, "ATM implied vol by expiry", "s6"); line(ts, [{ pts: d.term.filter(t => t.atm).map(t => [t.days, t.atm]), color: C.accent, label: "ATM IV %" }], { h: 150, xfmt: days, yfmt: v => `${nf(v, 0)}%` });
    line(ts, [{ pts: d.term.filter(t => t.rr25 != null).map(t => [t.days, t.rr25]), color: C.violet, label: "25Δ RR" }], { h: 90, xfmt: days, yfmt: v => nf(v, 1), zero: true });
    const sm = panel(root, "Smile", "s6", "mark IV by strike (Deribit)"), st = d.strikes.filter(s => Math.abs(s.K / d.F - 1) < 0.35);
    line(sm, [{ pts: st.filter(s => s.c?.iv).map(s => [s.K, s.c.iv]), color: C.up, label: "call IV" }, { pts: st.filter(s => s.p?.iv).map(s => [s.K, s.p.iv]), color: C.down, label: "put IV" }], { h: 150, xfmt: v => px(v), yfmt: v => `${nf(v, 0)}%` });
    line(sm, [{ pts: st.map(s => [s.K, s.c?.oi || 0]), color: C.up, label: "call OI" }, { pts: st.map(s => [s.K, s.p?.oi || 0]), color: C.down, label: "put OI" }], { h: 90, xfmt: v => px(v), yfmt: v => nf(v, 0) });
    if (d.surface) CX.viz.surface(panel(root, "Implied volatility surface", "s12", "mark IV by strike distance from the forward (x) and days to expiry (depth)"), d.surface);
    const ch = panel(root, "Chain", "s12", "prices in coin (Deribit quotes options in the underlying); faint = no bid or spread over 20%");
    const cell = (o, f, wide) => el("span", wide ? "faint" : null, o ? f(o) : "—");
    table(ch, [{ k: "Call bid", r: 1, f: s => cell(s.c, o => nf(o.bid, 4), s.wideC) }, { k: "Call ask", r: 1, f: s => cell(s.c, o => nf(o.ask, 4), s.wideC) }, { k: "IV", r: 1, f: s => cell(s.c, o => nf(o.iv, 1), s.wideC) }, { k: "Δ", r: 1, f: s => cell(s.c, o => nf(o.delta, 2), s.wideC) }, { k: "OI", r: 1, f: s => cell(s.c, o => nf(o.oi, 1)) },
      { k: "Strike", r: 1, f: s => el("b", Math.abs(s.K - d.F) / d.F < 0.02 ? "warn" : null, px(s.K)) },
      { k: "Put bid", r: 1, f: s => cell(s.p, o => nf(o.bid, 4), s.wideP) }, { k: "Put ask", r: 1, f: s => cell(s.p, o => nf(o.ask, 4), s.wideP) }, { k: "IV", r: 1, f: s => cell(s.p, o => nf(o.iv, 1), s.wideP) }, { k: "Δ", r: 1, f: s => cell(s.p, o => nf(o.delta, 2), s.wideP) }, { k: "OI", r: 1, f: s => cell(s.p, o => nf(o.oi, 1)) }], d.strikes);
    for (const n of d.notes) note(root, n);
  };

  P.RADAR = (d, root) => {
    const coin = S.sym.replace("USDT", ""), only = q("only", "all"), type = q("type", "all");
    ctl(root, "Show", [["all", "All crypto"], ["coin", `${coin} only`]], only, "only");
    ctl(root, "Type", [["all", "All"], ...["security", "ETF", "regulation", "listing", "supply", "macro", "news"].map(x => [x])], type, "type");
    const items = d.items.filter(x => (only === "all" || x.assets.includes(coin)) && (type === "all" || x.type === type)), p = panel(root, "Headlines", "s12", `${items.length} shown · newest first`);
    table(p, [{ k: "Published", f: r => (r.at ? `${dUTC(r.at).slice(5)} (${ago(r.at)})` : "—") }, { k: "Source", f: r => r.source + (r.reposts.length ? ` +${r.reposts.length}` : "") },
      { k: "Headline", w: 1, f: r => { const a = el("a", null, r.title); a.href = r.link; a.target = "_blank"; a.rel = "noopener noreferrer"; return a; } },
      { k: "Tags", f: r => { const s = el("span", "chips"); for (const t of [r.type, ...r.assets]) s.append(el("span", `t-${t}`, t)); return s; } }], items, { cls: "", empty: "No headline matches." });
    for (const e of d.errors) note(root, `A feed failed: ${e}`, 1);
    for (const n of d.notes) note(root, n);
  };

  P.CAP = (d, root) => {
    const T = d.stable.total, k = panel(root, "Stablecoin supply (USD-pegged)", "s12", "minted minus redeemed: a real flow");
    kpis(k, [["Total", usd(T.now)], ["1 day", el("span", T.now - T.d1 >= 0 ? "up" : "down", usd(T.now - T.d1))], ["7 days", el("span", T.now - T.d7 >= 0 ? "up" : "down", usd(T.now - T.d7))], ["30 days", el("span", T.now - T.d30 >= 0 ? "up" : "down", usd(T.now - T.d30))]]);
    const t = panel(root, "Largest stablecoins", "s7"), ch = (a, b) => (a && b ? signed((a / b - 1) * 100, 2) : "—");
    table(t, [{ k: "Coin", f: r => `${r.sym} · ${r.name}` }, { k: "Supply", r: 1, f: r => usd(r.now) }, { k: "1 d", r: 1, f: r => ch(r.now, r.d1) }, { k: "7 d", r: 1, f: r => ch(r.now, r.d7) }, { k: "30 d", r: 1, f: r => ch(r.now, r.d30) }], d.stable.top, { cls: "" });
    const sc = panel(root, "Stablecoins by chain", "s5"); hbars(sc, d.stableChains.map(c => ({ label: c.name, v: c.usd, color: C.blue })), { fmt: usd });
    const se = panel(root, "Sectors: market-cap change 24 h", "s6", "change, not flow: mostly price moves, not money in or out");
    hbars(se, [...d.sectors.up, ...d.sectors.down].sort((a, b) => b.usd - a.usd).map(c => ({ label: c.name, v: c.usd, text: `${c.usd < 0 ? "−" : "+"}${usd(Math.abs(c.usd))} (${pctTxt(c.chg, 1)})` })));
    const tv = panel(root, "Value locked by chain", "s6", "DefiLlama TVL"); hbars(tv, d.tvl.map(c => ({ label: c.name, v: c.tvl, color: C.violet })), { fmt: usd });
    const f = panel(root, "Protocol fees, 24 h", "s12", "fees paid by users (not the same as revenue to token holders)");
    table(f, [{ k: "Protocol", f: r => r.name }, { k: "Category", f: r => r.category || "—" }, { k: "24 h", r: 1, f: r => usd(r.d1) }, { k: "7 d", r: 1, f: r => usd(r.d7) }, { k: "Change 1 d", r: 1, f: r => signed(r.chg, 1) }], d.fees, { cls: "" });
    for (const n of d.notes) note(root, n);
  };

  P.FUND = (d, root) => {
    const s = d.supply, k = panel(root, `${d.name} (${d.sym})`, "s12");
    kpis(k, [["Circulating", nf(s.circulating, 0)], ["Total supply", nf(s.total, 0)], ["Max supply", s.max == null ? "unknown (no cap set)" : nf(s.max, 0)], ["Market cap", usd(d.mcap)], ["Fully diluted", usd(d.fdv)], ["All-time high", `${px(d.ath)} (${dUTC(Date.parse(d.athDate)).slice(0, 10)})`], ["From ATH", signed(d.athChg, 1)], ["Launched", d.genesis || "—"], ["Algorithm", d.algo || "—"]]);
    const a = panel(root, "About", "s8"); a.append(el("p", null, d.about || "—")); const ch = el("p", "chips"); for (const c of d.categories || []) ch.append(el("span", null, c)); a.append(ch);
    const l = panel(root, "Primary sources", "s4"); for (const [t, u] of [["Website", d.links.home], ["White paper", d.links.paper]]) if (u && /^https?:\/\//.test(u)) { const x = el("a", null, t); x.href = u; x.target = "_blank"; x.rel = "noopener noreferrer"; l.append(x, el("br")); }
    note(l, "Supply figures follow CoinGecko's method; other sources count differently.");
    na(panel(root, "Unlocks and vesting", "s12"), d.unlocks);
  };

  P.CAL = (d, root) => {
    const p = panel(root, "Coming up (next 30 days)", "s12", "all times UTC");
    table(p, [{ k: "When (UTC)", f: r => dUTC(r.at) }, { k: "In", f: r => { const h = (r.at - Date.now()) / 36e5; return h < 0 ? "now" : h < 48 ? `${nf(h, 1)} h` : `${nf(h / 24, 1)} d`; } }, { k: "What", f: r => r.what }, { k: "Detail", w: 1, f: r => r.detail }, { k: "Status", f: r => r.status }, { k: "Source", f: r => r.source }], d.events, { cls: "", empty: "Nothing scheduled." });
    if (d.unlocks) na(panel(root, "Token unlocks and listings", "s12"), d.unlocks);
  };

  P.MEM = (d, root) => {
    if (!d.neighbours?.length) { note(root, d.note || "Not enough history."); return; }
    const one = d.summary[1] || {}, med = k => CM.median(d.neighbours.map(x => x[k]).filter(Number.isFinite));
    CX.viz.hero(panel(root, "Historical match", "s12", "the past days most like the last full day, and what came next"), [
      [String(d.neighbours.length), "Similar days found", null, `out of ${nf(one.baseN, 0)} days of history`],
      [one.up == null ? "—" : `${nf(one.up * 100, 0)}%`, "Up the next day", one.up > one.baseUp ? "up" : "down", one.baseUp == null ? null : `all days: ${nf(one.baseUp * 100, 0)}%`],
      [pctTxt(med("r1")), "Median next-day return", med("r1") >= 0 ? "up" : "down"],
      [pctTxt(med("l1")), "Median next-day drawdown", "down", "next day's low vs the close"]]);
    const k = panel(root, `Today (${dUTC(d.day.t).slice(0, 10)}, last full day)`, "s12");
    kpis(k, d.names.map((n, i) => [n, nf(d.features[i], 2)]));
    const s = panel(root, "What happened next: the 20 most similar past days vs every day", "s12");
    table(s, [{ k: "Horizon", f: r => `${r.h} day${r.h > 1 ? "s" : ""}` }, { k: "Similar days: mean", r: 1, f: r => signed(r.mean, 2) }, { k: "Up", r: 1, f: r => `${nf(r.up * 100, 0)}%` }, { k: "All days: mean", r: 1, f: r => signed(r.baseMean, 2) }, { k: "Up", r: 1, f: r => `${nf(r.baseUp * 100, 0)}%` }, { k: "Days", r: 1, f: r => `${r.n} of ${r.baseN}` }],
      Object.entries(d.summary).map(([h, v]) => ({ h: +h, ...v })), { cls: "" });
    note(s, "20 days is a small sample: a gap from the all-days row this size is usually noise. Not a forecast.", 1);
    const n = panel(root, "The similar days", "s12");
    table(n, [{ k: "Day", f: r => dUTC(r.t).slice(0, 10) }, { k: "Distance", r: 1, f: r => nf(r.dist, 2) }, ...d.names.map((nm, i) => ({ k: nm, r: 1, f: r => nf(r.f[i], 2) })), { k: "Next day", r: 1, f: r => signed(r.r1, 2) }, { k: "Next 7 days", r: 1, f: r => signed(r.r7, 2) }], d.neighbours, { cls: "" });
    for (const x of d.notes) note(root, x);
  };

  P.REGIME = (d, root) => {
    const n = d.now, L = d.live, k = panel(root, "Now", "s12");
    kpis(k, [["Trend", n.trend], ["Volatility", n.vol], ["30-day realised vol", `${nf(n.vol30, 0)}%`], ...(L ? [["Forced liquidations (1 h)", L.forced ? `heavy: ${usd(L.liq1h)}` : usd(L.liq1h)], ["Book within ±25 bp", L.thin == null ? "—" : L.thin ? `thin: ${usd(L.depth25)}` : usd(L.depth25)]] : [])]); // the Futures page has no live liquidation or book feed
    const p = panel(root, "Regime history (daily)", "s12", "green band = trend up, red = trend down, none = range; bottom strip = volatility (amber high, blue low)");
    const days = d.days, H = 260, { c, g, w } = canvas(p, H + 30), lo = Math.min(...days.map(x => x.c)), hi = Math.max(...days.map(x => x.c)), cw = w / days.length, Y = v => 6 + (1 - (v - lo) / (hi - lo || 1)) * (H - 12);
    days.forEach((x, i) => { if (x.trend === "trend up" || x.trend === "trend down") { g.fillStyle = x.trend === "trend up" ? "rgba(79,209,160,.13)" : "rgba(229,85,95,.13)"; g.fillRect(i * cw, 0, Math.ceil(cw), H); } g.fillStyle = x.vol === "high vol" ? C.accent : x.vol === "low vol" ? C.blue : "rgba(255,255,255,.08)"; g.fillRect(i * cw, H + 4, Math.ceil(cw), 8); });
    g.strokeStyle = C.fg; g.lineWidth = 1.3; g.beginPath(); days.forEach((x, i) => (i ? g.lineTo(i * cw, Y(x.c)) : g.moveTo(0, Y(x.c)))); g.stroke();
    g.fillStyle = C.faint; g.fillText(dUTC(days[0].t).slice(0, 10), 2, H + 26); g.textAlign = "right"; g.fillText(dUTC(days.at(-1).t).slice(0, 10), w - 2, H + 26); g.textAlign = "left";
    c.onmousemove = e => { const r = c.getBoundingClientRect(), x = days[Math.floor((e.clientX - r.left) / cw)]; tip(x ? `${dUTC(x.t).slice(0, 10)}\nclose ${px(x.c)}\n${x.trend} · ${x.vol}\n30-day vol ${nf(x.vol30, 0)}%` : null, e); }; c.onmouseleave = () => tip(null);
    note(root, d.rules); note(root, d.compatible, 1);
  };

  P.XVEN = (d, root) => {
    const L = d.last; if (!L) { note(root, "The first cross-venue sample comes 30 s after the desk starts."); return; }
    const k = panel(root, "Reference", "s12", `sampled ${ago(L.t)}`);
    kpis(k, [["Spot reference (median mid, USD)", px(L.ref)], ["USDT in USD", nf(L.fx.USDT, 5)], ["USDC in USD", nf(L.fx.USDC, 5)], ["Best spot gap before fees", L.best ? `${nf(L.best.grossBps, 1)} bp` : "—"], ["After default taker fees", L.best ? signed(L.best.netBps, 1, " bp") : "—"], ["That route", L.best ? `buy ${L.best.buy} → sell ${L.best.sell}` : "—"]]);
    const t = panel(root, "Venues", "s12");
    table(t, [{ k: "Venue", f: r => r.venue }, { k: "Type", f: r => r.type }, { k: "Quote", f: r => r.quote }, { k: "Bid", r: 1, f: r => px(r.bid) }, { k: "Ask", r: 1, f: r => px(r.ask) }, { k: "Mid in USD", r: 1, f: r => px(r.midUsd) }, { k: "Spread", r: 1, f: r => (r.spreadBps == null ? "—" : `${nf(r.spreadBps, 2)} bp`) },
      { k: "vs spot ref", r: 1, f: r => (r.devBps == null ? "—" : signed(r.devBps, 2, " bp")) }, { k: "Quote age", r: 1, f: r => `${nf((L.t - r.at) / 1000, 1)} s` }, { k: "Taker fee", r: 1, f: r => `${nf((r.fee || 0) * 100, 3)}%` }, { k: "Status", f: r => el("span", r.out ? "warn" : "up", r.out || "used") }], L.rows, { cls: "" });
    const venues = [...new Set(d.history.flatMap(h => Object.keys(h.dev)))], col = [C.accent, C.blue, C.up, C.violet, C.down, "#fff", "#c9a"];
    line(panel(root, "Gap to the spot reference", "s12", "bp, every 30 s"), venues.map((v, i) => ({ pts: d.history.map(h => [h.t, h.dev[v] ?? null]), color: col[i % col.length], label: v })), { h: 200, zero: true, yfmt: v => `${nf(v, 1)} bp` });
    for (const n of d.notes) note(root, n);
  };

  P.LAB = (d, root) => {
    const st = d.stages || {}, tested = d.rows.filter(r => !r.missing && !r.interim).length, pass = d.rows.filter(r => r.promising && !r.interim).length;
    CX.viz.pipeline(panel(root, "Research pipeline", "s12", "crypto ideas, counted from the trial registry and the desk's results"), [
      [st.registered ?? "—", "Registered", "written down before any test"], [tested, "Backtested", "every trade after costs"], [pass, "Promising", "both halves above zero, newer t ≥ 2", pass ? "up" : "down"],
      [st.paper ?? "—", "Paper forward test", "running on the Terminal, no money"], [st.approved ?? 0, "Real money", "only with your yes"]]);
    const p = panel(root, "Crypto experiments the desk has run", "s12", "every trade after costs, older vs newer half");
    table(p, [{ k: "Trial", f: r => r.id }, { k: "Idea", w: 1, f: r => r.name }, { k: "Trades", r: 1, f: r => (r.missing ? "not run" : nf(r.n, 0)) }, { k: "Mean", r: 1, f: r => (r.missing ? "—" : signed(r.avg, 3, ` ${r.unit}`)) }, { k: "t", r: 1, f: r => nf(r.t, 2) }, { k: "Older half", r: 1, f: r => signed(r.olderAvg, 3, "") }, { k: "Newer half", r: 1, f: r => signed(r.newerAvg, 3, "") }, { k: "Verdict", f: r => (r.interim ? Object.assign(el("span", "warn", "collecting"), { title: `interim only; the verdict is judged on data up to ${r.interim}` }) : el("span", r.promising ? "up" : "down", r.promising ? "promising" : "did not pass")) }], d.rows, { cls: "" });
    note(p, d.bar); if (d.rows.some(r => r.interim)) note(p, `"Collecting" rows are interim: their trial is judged once, on data up to ${d.rows.find(r => r.interim).interim}. Looking earlier is not a verdict.`, 1); note(p, "New ideas are registered in data/registry/trials.jsonl before they run; a promising result earns a paper forward test, never real money.");
  };

  P.ORACLE = (d, root) => {
    const k = panel(root, "Baseline range (random walk)", "s12", `from the close of ${dUTC(d.asOf).slice(0, 10)}`);
    kpis(k, [["Last daily close", px(d.close)], ["30-day realised vol", `${nf(d.vol30, 0)}% a year`]]);
    table(k, [{ k: "Horizon", f: r => `${r.h} day${r.h > 1 ? "s" : ""}` }, { k: "Band", f: r => `${nf(r.nominal * 100, 0)}% (±${r.z}σ)` }, { k: "Low", r: 1, f: r => px(r.lo) }, { k: "High", r: 1, f: r => px(r.hi) }, { k: "Past 2 years: landed inside", r: 1, f: r => el("span", Math.abs(r.coverage - r.nominal) <= 0.05 ? "up" : "warn", `${nf(r.coverage * 100, 1)}%`) }, { k: "Days checked", r: 1, f: r => nf(r.n, 0) }], d.bands, { cls: "" });
    note(k, "Coverage near the band's nominal share means the range is calibrated; amber means it was too narrow or too wide in the past. It says nothing about up or down.");
    if (d.closes?.length) CX.viz.fan(panel(root, "Range fan, next 7 days", "s12", "last 30 daily closes · bands 68% and 90% from 30-day vol · dashed line = no drift assumed"), d);
    const dir = panel(root, "Direction: how often it went up, flat or down", "s12", "historical base rates for this market, past 2 years · not a prediction");
    if (d.base) { dir.append(el("small", "muted", "Next day (flat = within ±1%)")); CX.viz.rates(dir, d.base.d1, "1%"); dir.append(el("small", "muted", "Next 7 days (flat = within ±3%)")); CX.viz.rates(dir, d.base.d7, "3%"); }
    note(dir, "These are how past days turned out, not odds for tomorrow. No direction model has passed the desk's tests, so none is shown.", 1);
  };

  P.ALPHA = (d, root) => {
    const p = panel(root, "Research queue", "s12", "evaluated every minute this page is open, logged either way · score = how low funding is vs its own past (100 = lowest)");
    CX.viz.cards(p, d.rows);
    note(p, d.note, 1);
    note(p, "The same rule runs as the paper bot \"Low-funding long\" on the Terminal (month test, Dec 2026).");
  };
})();
