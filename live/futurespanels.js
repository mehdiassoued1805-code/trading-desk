// The Futures page's own panels (live/futures.html): the board, sessions and key levels, CFTC positions, the contract curve,
// volatility and the research lab. CHART, CAL, MEM, REGIME and ORACLE are the Crypto page's (cryptochart.js, cryptopanels.js)
// on /futures.json data. Read-only.
(() => {
  const { el, nf, px, signed, dUTC, ago, panel, table, kpis, note, canvas, line, C, go, S, bad } = CX, P = CX.panels;
  const pts = v => (bad(v) ? "—" : `${v >= 0 ? "+" : "−"}${px(Math.abs(v))}`);
  const pctTxt = (v, dp = 2) => (bad(v) ? "—" : `${v >= 0 ? "+" : "−"}${nf(Math.abs(v), dp)}%`);
  const k0 = v => (bad(v) ? "—" : Math.round(v).toLocaleString("en-US"));
  const sk = s => s.replace("=F", "");
  // A small line of the day's prices for a table cell.
  function spark(series, chg) {
    const c = el("canvas"); c.width = 90; c.height = 20; c.style.cssText = "width:90px;height:20px;display:block"; const g = c.getContext("2d"), v = series.map(p => p[1]);
    if (v.length > 1) { const lo = Math.min(...v), hi = Math.max(...v); g.strokeStyle = chg >= 0 ? C.up : C.down; g.lineWidth = 1.2; g.beginPath(); v.forEach((y, i) => g[i ? "lineTo" : "moveTo"](i / (v.length - 1) * 88 + 1, 18 - (y - lo) / (hi - lo || 1) * 16)); g.stroke(); }
    return c;
  }
  const meter = f => { const m = el("div", "meter"); m.style.width = "70px"; const i = el("i"); i.style.width = `${bad(f) ? 0 : Math.round(f * 100)}%`; m.append(i); m.title = bad(f) ? "" : `${nf(f * 100, 0)}% of the way from the day's low to its high`; return m; };
  const clockTxt = c => (c ? (c.open ? `open · ${c.part}` : c.part) : "—");

  P.MKT = (d, root) => {
    const ok = d.rows.filter(r => !r.missing), up = ok.filter(r => r.chg > 0).length, best = ok.reduce((a, r) => (r.chg > a.chg ? r : a), ok[0]), worst = ok.reduce((a, r) => (r.chg < a.chg ? r : a), ok[0]);
    CX.viz.hero(panel(root, "Board", "s12", `New York ${d.clock?.nyTime || "—"}`), [[clockTxt(d.clock), "CME Globex", d.clock?.open ? "up" : "muted", "regular hours, holidays not known"], [`${up} / ${ok.length}`, "Markets up", up * 2 >= ok.length ? "up" : "down", "on the prior session's close"],
      [best ? `${sk(best.sym)} ${pctTxt(best.chg)}` : "—", "Best", "up", best?.name], [worst ? `${sk(worst.sym)} ${pctTxt(worst.chg)}` : "—", "Worst", "down", worst?.name]]);
    for (const sec of [...new Set(d.rows.map(r => r.sector))]) {
      const rows = d.rows.filter(r => r.sector === sec), p = panel(root, sec, "s6");
      table(p, [{ k: "Market", f: r => el("b", null, sk(r.sym)) }, { k: "Name", f: r => r.name }, { k: "Last", r: 1, f: r => (r.missing ? "no price" : px(r.last)) }, { k: "Change", r: 1, f: r => signed(r.chg) },
        { k: "Day range", f: r => meter(r.pos) }, { k: "Today", f: r => (r.pts ? spark(r.pts, r.chg) : "") }, { k: "Last price", r: 1, f: r => (r.at ? ago(r.at) : "—") }], rows, { cls: "", onRow: r => go("CHART", r.sym) });
    }
    for (const n of d.notes) note(root, n);
    note(root, "Click a market to chart it. Yahoo's futures prices can run 10 minutes or more behind the exchange.", 1);
  };

  P.SESS = (d, root) => {
    if (!d.cur) { note(root, d.note || "No session data."); return; }
    const c = d.cur, last = c.last, gap = d.gap;
    kpis(panel(root, `Session ${c.key}`, "s12", `opened 18:00 New York the evening before · ${clockTxt(d.clock)}`), [["Last", px(last)], ["Session open", px(c.open)], ["Change on the open", signed((last / c.open - 1) * 100)], ["Session VWAP", px(c.vwap)],
      ["Last vs VWAP", el("span", last >= c.vwap ? "up" : "down", last >= c.vwap ? "above" : "below")], ["High / low", `${px(c.h)} / ${px(c.l)}`],
      ["09:30 gap", gap ? el("span", gap.pts >= 0 ? "up" : "down", `${pts(gap.pts)} (${pctTxt(gap.pct)})${gap.filled ? " · filled" : ""}`) : "before 09:30"]]);
    // Ladder: every level above and below the last price, nearest first in each direction.
    const lv = [...d.levels.map(x => ({ ...x })), { p: c.vwap, label: "VWAP", kind: "vwap" }, { p: last, label: "LAST", kind: "last" }].filter(x => Number.isFinite(x.p)).sort((a, b) => b.p - a.p);
    const lad = panel(root, "Key levels", "s5", "the old Chart Analysis lines");
    table(lad, [{ k: "Level", f: r => el(r.kind === "last" ? "b" : "span", r.kind === "last" ? "warn" : null, r.label) }, { k: "Price", r: 1, f: r => px(r.p) }, { k: "From last", r: 1, f: r => (r.kind === "last" ? "" : el("span", r.p >= last ? "up" : "down", `${pts(r.p - last)} (${pctTxt((r.p / last - 1) * 100)})`)) }], lv, { cls: "" });
    note(lad, "PD = prior session; settle≈ its last price before the halt. ON = tonight's Asia + London range. OR30 = 09:30-10:00 New York, IB = 09:30-10:30 (shown once complete). pPOC/pVAH/pVAL = the prior session's volume profile (approx.).");
    const ch = panel(root, "This session", "s7", "5-minute closes · dashed: prior day high/low, overnight high/low");
    const L = k => d.levels.find(x => x.label === k)?.p, flat = (v, color, label) => (Number.isFinite(v) && d.bars.length ? [{ pts: [[d.bars[0][0], v], [d.bars.at(-1)[0], v]], color, label, dash: [4, 4], width: 1 }] : []);
    line(ch, [{ pts: d.bars, color: C.fg, label: "close" }, ...flat(L("PDH"), C.muted, "PDH"), ...flat(L("PDL"), C.muted, "PDL"), ...flat(L("ONH"), C.blue, "ONH"), ...flat(L("ONL"), C.blue, "ONL"), ...flat(c.vwap, C.accent, "VWAP")], { h: 240, yfmt: px, xfmt: t => dUTC(t).slice(11) + " UTC" });
    const parts = panel(root, "Session parts", "s5");
    table(parts, [{ k: "Part", f: r => r[0] }, { k: "New York time", f: r => r[1] }, { k: "High", r: 1, f: r => px(r[2]?.h) }, { k: "Low", r: 1, f: r => px(r[2]?.l) }, { k: "Range", r: 1, f: r => (r[2] ? px(r[2].h - r[2].l) : "—") }],
      [["Asia", "18:00-03:00", c.asia], ["London", "03:00-09:30", c.london], ["New York", "09:30-16:00", c.rth], ["Opening range", "09:30-10:00", c.or30], ["Initial balance", "09:30-10:30", c.ib]], { cls: "" });
    const s = d.stats, st = panel(root, "After the initial balance", "s7", `the last ${s.n} finished sessions (Yahoo keeps about a month of 5-minute bars)`);
    if (s.n) {
      CX.viz.hero(st, [[`${nf(s.up / s.n * 100, 0)}%`, "Broke above only", "up"], [`${nf(s.down / s.n * 100, 0)}%`, "Broke below only", "down"], [`${nf(s.both / s.n * 100, 0)}%`, "Both sides", null], [`${nf(s.none / s.n * 100, 0)}%`, "Stayed inside", "muted"]]);
      kpis(st, [["Median IB range", px(s.ibMedian)], ["Median 09:30-16:00 range", px(s.rthMedian)], ["Today's IB range", c.ib?.done ? px(c.ib.h - c.ib.l) : "not complete"]]);
      note(st, `${s.n} sessions is a small sample: these are counts, not odds. The desk's own opening-range and session tests did not pass (see LAB).`, 1);
    } else note(st, "No finished session with a full 09:30-16:00 yet.");
    const h = panel(root, "Recent sessions", "s12");
    table(h, [{ k: "Session", f: r => r.key }, { k: "Open", r: 1, f: r => px(r.open) }, { k: "High", r: 1, f: r => px(r.h) }, { k: "Low", r: 1, f: r => px(r.l) }, { k: "Settle≈", r: 1, f: r => px(r.last) }, { k: "Range", r: 1, f: r => px(r.h - r.l) },
      { k: "Overnight range", r: 1, f: r => (r.on ? px(r.on.h - r.on.l) : "—") }, { k: "IB range", r: 1, f: r => (r.ib ? px(r.ib.h - r.ib.l) : "—") }, { k: "VWAP", r: 1, f: r => px(r.vwap) }, { k: "POC", r: 1, f: r => px(r.va?.poc) }], d.history, { cls: "" });
    for (const n of d.notes) note(root, n);
  };

  P.POS = (d, root) => {
    const spec = d.groups.find(g => g.spec);
    CX.viz.hero(panel(root, `Commitments of Traders · ${sk(S.sym)}`, "s12", `positions on ${d.date} · open interest ${k0(d.oi)} contracts`), [
      [k0(spec.net), `${d.specName}: net`, spec.net >= 0 ? "up" : "down", "long minus short contracts"], [signed(spec.chg, 0, "").textContent, "Change in a week", spec.chg >= 0 ? "up" : "down"],
      [d.index == null ? "—" : `${nf(d.index * 100, 0)}`, "COT index (3 years)", d.index > 0.8 ? "up" : d.index < 0.2 ? "down" : null, "0 = most short, 100 = most long since 3 years"], [d.stale ? "stale" : ago(Date.parse(d.date)), "Report age", d.stale ? "down" : null, "Tuesday data, out Friday"]]);
    const t = panel(root, "Every group", "s12");
    table(t, [{ k: "Group", f: r => el(r.spec ? "b" : "span", null, r.name) }, { k: "Long", r: 1, f: r => k0(r.long) }, { k: "Short", r: 1, f: r => k0(r.short) }, { k: "Net", r: 1, f: r => el("span", r.net >= 0 ? "up" : "down", k0(r.net)) },
      { k: "Net, week change", r: 1, f: r => signed(r.chg, 0, "") }, { k: "Share of open interest", r: 1, f: r => `${nf(r.share, 1)}%` }], d.groups, { cls: "" });
    line(panel(root, `${d.specName}: net position`, "s6", "contracts, weekly, 3 years"), [{ pts: d.history.map(h => [h.t, h.net]), color: C.accent, label: "net" }], { h: 200, zero: true, yfmt: k0, xfmt: t => dUTC(t).slice(0, 10) });
    line(panel(root, "Open interest", "s6", "contracts, weekly"), [{ pts: d.history.map(h => [h.t, h.oi]), color: C.blue, label: "open interest" }], { h: 200, yfmt: k0, xfmt: t => dUTC(t).slice(0, 10) });
    for (const n of d.notes) note(root, n, /stopped/.test(n));
  };

  P.TERM = (d, root) => {
    const f = d.rows[0];
    kpis(panel(root, "Curve", "s12", "contract months, nearest first"), [["Shape", d.shape || "one month only"], ["First month", `${f.code} ${px(f.last)}`], ["Last shown", `${d.rows.at(-1).code} ${px(d.rows.at(-1).last)}`], ["Months with a price", String(d.rows.length)]]);
    const codes = d.rows.map(r => r.code);
    line(panel(root, "Price by contract month", "s6"), [{ pts: d.rows.map((r, i) => [i, r.last]), color: C.accent, label: "last" }], { h: 220, yfmt: px, xfmt: i => codes[Math.round(i)] || "" });
    const t = panel(root, "Months", "s6");
    table(t, [{ k: "Contract", f: r => r.sym }, { k: "Month", f: r => r.code }, { k: "Last", r: 1, f: r => px(r.last) }, { k: "Change", r: 1, f: r => signed(r.chg) }, { k: "vs first", r: 1, f: r => (r === f ? "" : pts(r.spread)) }, { k: "Annualised", r: 1, f: r => (r.annual == null ? "" : signed(r.annual)) }, { k: "Last trade", r: 1, f: r => ago(r.at) }], d.rows, { cls: "" });
    if (d.rolls) { const r = panel(root, "Quarterly expiries and rolls", "s12"); table(r, [{ k: "Contract", f: x => x.code }, { k: "Roll (volume moves)", f: x => dUTC(x.roll).slice(0, 10) }, { k: "Expiry", f: x => dUTC(x.expiry).slice(0, 10) }, { k: "In", r: 1, f: x => `${nf((x.expiry - Date.now()) / 864e5, 0)} d` }], d.rolls, { cls: "" }); note(r, "Around the roll the most traded month changes: Yahoo's continuous price (=F) can jump then."); }
    for (const n of d.notes) note(root, n);
  };

  P.VOL = (d, root) => {
    const m = d.mine, vix = d.rows.find(r => r.sym === "^VIX");
    CX.viz.hero(panel(root, "Volatility", "s12"), [[px(vix?.last), "VIX", vix?.chg > 0 ? "down" : "up", `${pctTxt(vix?.chg)} on the prior close`], [d.ratioNow == null ? "—" : nf(d.ratioNow, 2), "VIX / VIX3M", d.ratioNow > 1 ? "down" : "up", d.term],
      [m.move ? `±${px(m.move)}` : "—", `${sk(m.sym)} expected 1-day move`, null, m.iv ? `from ${m.iv} ${px(m.ivNow)}` : "no implied-vol index for this market"], [`${nf(m.rv20, 1)}%`, `${sk(m.sym)} realised vol, 20 sessions`, null, m.moveRv ? `±${px(m.moveRv)} a day at that pace` : null]]);
    const t = panel(root, "Volatility indices", "s5");
    table(t, [{ k: "Index", f: r => r.sym }, { k: "Measures", f: r => r.what }, { k: "Last", r: 1, f: r => (r.missing ? "no price" : nf(r.last, 2)) }, { k: "Change", r: 1, f: r => signed(r.chg) }, { k: "As of", r: 1, f: r => (r.at ? ago(r.at) : "—") }], d.rows, { cls: "" });
    line(panel(root, "VIX / VIX3M, one year", "s7", "above 1 = inverted (short-term fear above long-term)"), [{ pts: d.ratio, color: C.accent, label: "ratio" }, { pts: d.ratio.length ? [[d.ratio[0][0], 1], [d.ratio.at(-1)[0], 1]] : [], color: C.muted, label: "1.0", dash: [4, 4] }], { h: 200, yfmt: v => nf(v, 2), xfmt: t => dUTC(t).slice(0, 10) });
    line(panel(root, `${sk(m.sym)}: realised vs implied`, "s12", "20-session realised vol, annualised; dashed = the implied index today"), [{ pts: m.rvSeries, color: C.blue, label: "realised" }, ...(m.ivNow && m.rvSeries.length ? [{ pts: [[m.rvSeries[0][0], m.ivNow], [m.rvSeries.at(-1)[0], m.ivNow]], color: C.accent, label: `${m.iv} now`, dash: [4, 4] }] : [])], { h: 200, yfmt: v => `${nf(v, 0)}%`, xfmt: t => dUTC(t).slice(0, 10) });
    for (const n of d.notes) note(root, n);
  };

  P.LAB = (d, root) => {
    const s = d.stages;
    CX.viz.pipeline(panel(root, "Research pipeline", "s12", "futures, index and gold ideas, counted from the trial registry"), [[s.registered, "Registered", "written down before any test"], [s.tested, "Backtested", "a result was recorded"],
      [s.passed, "Promising", "both halves above zero, newer t ≥ 2", s.passed ? "up" : "down"], [s.demo ?? "—", "Paper or demo bots", "running one of these trials"], [s.approved, "Real money", "only with your yes"]]);
    const t = panel(root, "Experiment families", "s12", "click a family with promising results to list them");
    const box = el("div");
    table(t, [{ k: "Family", f: r => r.id }, { k: "Idea", w: 1, f: r => r.name }, { k: "Trials", r: 1, f: r => r.n }, { k: "Tested", r: 1, f: r => r.done }, { k: "Promising", r: 1, f: r => el("span", r.passed.length ? "up" : "faint", String(r.passed.length)) }], d.rows,
      { cls: "", onRow: r => { box.replaceChildren(); if (!r.passed.length) return; const p = el("div"); p.append(el("h3", null, `${r.id}: promising cells`)); table(p, [{ k: "Trial", f: x => x.id }, { k: "Trades", r: 1, f: x => k0(x.n) }, { k: "Mean", r: 1, f: x => nf(x.avg, 3) }, { k: "t", r: 1, f: x => nf(x.t, 2) }], r.passed, { cls: "" }); box.append(p); } });
    t.append(box); note(t, d.bar); for (const n of d.notes) note(t, n);
  };
})();
