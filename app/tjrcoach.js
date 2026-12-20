// TJR analyser on My Practice: reads the practice chart (up to the replay cut) with TJR's model as the Dec 3
// clip says it (src/tjr.js, opts.clip): key levels, the sweep, the turn (BOS, inverse FVG or 79% Fibonacci), the
// entry zone (FVG, 50%, order block, breaker) and the candle that pushes out of it. It ticks each step, says what
// the next one needs and how far price is, draws the levels and zones, and can fill the practice ticket. It never
// places an order. Experiment an (data/shadow/exp-an.json) is its record on six years of S&P 500 and Nasdaq.
(function () {
  const TD = window.TD, el = window.TDApp.el, f = TD.fmtPx;
  const WINDOWS = { open: { label: "Cash open 09:30-12:00 NY", w: [570, 720] }, kill: { label: "03:00-11:00 NY", w: [180, 660] }, any: { label: "Any time", w: null } };
  const S = { on: true, win: "open", test: null };
  fetch("exp-an.json", { cache: "no-store" }).then(r => (r.ok ? r.json() : null)).then(j => { S.test = j; }).catch(() => {});

  // Hourly bars from the chart's own bars, for hourly and 4-hour swing levels.
  const hourly = exec => { const out = []; for (const b of exec) { const k = Math.floor(b[0] / 3600) * 3600, z = out.at(-1);
    if (z && z[0] === k) { z[2] = Math.max(z[2], b[2]); z[3] = Math.min(z[3], b[3]); z[4] = b[4]; } else out.push([k, b[1], b[2], b[3], b[4]]); } return out; };

  // d: the practice chart's data (bars [minute, o, h, l, c, v], ts UTC seconds); tfMin: the chart's minutes a bar.
  function read(d, tfMin) {
    if (!S.on || !d?.bars?.length || !(tfMin >= 1 && tfMin <= 15)) return { off: !S.on, unfit: S.on && d?.bars?.length > 0 };
    const exec = d.bars.map((b, i) => [d.ts[i], b[1], b[2], b[3], b[4], b[5] || 0, 0]);
    const r = TD.tjr(exec, hourly(exec), 3600, { clip: true, window: WINDOWS[S.win].w, killzone: false });
    const n = exec.length, at = t => d.ts.findLastIndex(x => x <= t), price = exec[n - 1][4];
    const z = r.setup?.zones || [], since = r.setup ? at(r.setup.t) : n - 1;
    const levels = r.levels.map(l => ({ price: l.price, label: `TJR ${l.label}`, tone: l.side > 0 ? "up" : "down", dash: [4, 3] }))
      .concat(r.setup ? [{ price: r.setup.extreme, label: "TJR stop (sweep wick)", tone: "down" }] : [], r.pos ? [{ price: r.pos.target, label: "TJR target", tone: "up" }] : []);
    const szones = z.map(x => ({ i0: since, i1: n - 1, lo: Math.min(x.lo, x.hi), hi: x.lo === x.hi ? x.hi + (x.hi * 2e-5) : x.hi, kind: "pivot", label: `TJR ${x.label}` }));
    const done = r.trades.filter(t => t.t >= d.ts[0]), win = done.filter(t => t.r > 0).length, avg = done.length ? done.reduce((s, t) => s + t.r, 0) / done.length : 0;
    return { r, price, levels, szones, done, win, avg, last: r.events.at(-1) };
  }

  // The four steps, each done / now / waiting, with what the next one needs.
  function steps(x) {
    const r = x.r, s = r.setup, side = s?.side, dir = side > 0 ? "long" : "short", px = x.price, gap = p => `${f(p)} (${f(Math.abs(p - px))} away)`;
    const above = r.levels.filter(l => l.side > 0).sort((a, b) => a.price - b.price)[0], below = r.levels.filter(l => l.side < 0).sort((a, b) => b.price - a.price)[0];
    const lv = [`${r.levels.length} untouched key level${r.levels.length === 1 ? "" : "s"}`, above && `nearest above: ${above.label} ${gap(above.price)}`, below && `below: ${below.label} ${gap(below.price)}`].filter(Boolean).join(" · ");
    const out = [["1 · Key levels", r.levels.length ? "ok" : "idle", lv || "No untouched level on these bars yet."]];
    if (r.pos) {
      const p = r.pos;
      return out.concat([["2 · Sweep", "ok", `Swept ${p.level}.`], ["3 · Turn", "ok", `${p.shift}.`], ["4 · Entry", "ok", `In a ${p.side > 0 ? "long" : "short"} since ${f(p.entry)} (${p.zone}): stop ${f(p.stop)}, target ${f(p.target)}. The analyser waits for this to end before the next setup.`]]);
    }
    if (!s) return out.concat([["2 · Sweep", "idle", `Waiting for price to trade through a level and close back inside, ${{ open: "between 09:30 and 12:00 New York", kill: "between 03:00 and 11:00 New York", any: "at any time" }[S.win]}.`], ["3 · Turn", "idle", "After a sweep."], ["4 · Entry", "idle", "After the turn."]]);
    const ifvg = s.ifvg ? (side > 0 ? s.ifvg.hi : s.ifvg.lo) : null, fib = s.extreme + 0.79 * (s.ref - s.extreme);
    out.push(["2 · Sweep", "ok", `Swept ${s.level} at ${f(s.levelPrice)}: look for a ${dir}. The wick ${f(s.extreme)} is the stop; a close beyond it cancels.`]);
    if (s.stage === "sweep") return out.concat([["3 · Turn", "now", `Needs a candle closing ${side > 0 ? "above" : "below"} one of: ${[ifvg != null && `the inverse gap ${gap(ifvg)}`, `79% of the leg ${gap(fib)}`, `the leg's ${side > 0 ? "high" : "low"} (break of structure) ${gap(s.ref)}`].filter(Boolean).join(", ")}, within 12 candles.`], ["4 · Entry", "idle", "After the turn."]]);
    out.push(["3 · Turn", "ok", `${s.shift || "BOS"}.`]);
    const zs = (s.zones || []).map(z => `${z.label} ${z.lo === z.hi ? f(z.lo) : `${f(z.lo)}-${f(z.hi)}`}`).join(", ");
    return out.concat([["4 · Entry", x.last?.kind === "confirm" ? "ok" : "now", x.last?.kind === "confirm" ? `Entry now: the last candle traded into a zone and closed back out. ${dir[0].toUpperCase() + dir.slice(1)} at the next open, stop ${f(s.extreme)}.`
      : s.stage === "bos" ? "The zones are drawn once the candle after the turn closes." : `Wait for price to pull back into ${zs || "a zone"}, then a candle closing back out ${side > 0 ? "above" : "below"} it.`]]);
  }

  // box: the panel; x: read(); use({ side, stop, target }) fills the practice ticket.
  function paint(box, x, use) {
    const chips = (items, on, set) => el("div", { class: "chips" }, ...items.map(([k, label]) => el("button", { class: "chip", type: "button", "aria-pressed": String(on(k)), onclick: () => { set(k); window.TDPractice?.redraw(); } }, label)));
    const head = el("div", { class: "controls" }, chips([[true, "Analyser on"], [false, "Off"]], k => S.on === k, k => { S.on = k; }),
      el("div", { class: "field" }, el("span", { text: "Sweeps counted" }), chips(Object.entries(WINDOWS).map(([k, w]) => [k, w.label]), k => S.win === k, k => { S.win = k; })));
    if (!x || x.off) return box.replaceChildren(head, el("p", { class: "empty", text: "The TJR analyser is off." }));
    if (x.unfit || !x.r) return box.replaceChildren(head, el("p", { class: "empty", text: "Open a 1, 5 or 15-minute chart: TJR's turn and entry are read on a low timeframe (ES=F, NQ=F or SPY/QQQ are his markets)." }));
    const row = ([a, tone, text]) => el("div", { class: "read-row" }, el("span", { class: `pill ${tone === "now" ? "info" : tone}`, text: a }), el("span", { text }));
    const s = x.r.setup, ready = x.last?.kind === "confirm" && s, risk = s ? (x.price - s.extreme) * s.side : 0;
    // TJR's target: the nearest untouched level on the trade's side at least 1R away, else 2R (as src/tjr.js trades it).
    const pool = s ? x.r.levels.filter(l => l.side === s.side && (l.price - x.price) * s.side >= risk).sort((a, b) => (a.price - b.price) * s.side)[0] : null, target = s ? pool?.price ?? x.price + 2 * risk * s.side : null;
    const T = S.test?.cells?.[`exp-an|turn BOS/IFVG/79%|zone FVG/EQ/OB/breaker|${S.win === "kill" ? "03-11 NY" : "cash open 09:30-12 NY"}`];
    box.replaceChildren(head, ...steps(x).map(row),
      ready ? el("div", { class: "controls" }, el("button", { class: "btn primary", type: "button", onclick: () => use({ side: s.side, stop: s.extreme, target }) }, `Use this setup: ${s.side > 0 ? "buy" : "sell short"}, stop ${f(s.extreme)}, target ${f(target)}`),
        el("span", { class: "hint", text: pool ? `Target: ${pool.label}, the nearest untouched level at least 1R away.` : "No untouched level 1R away: the target is 2R." })) : "",
      el("p", { class: "hint", text: `On these ${x.r.events.length ? "bars" : "bars (no step yet)"} the analyser would have taken ${x.done.length} trade${x.done.length === 1 ? "" : "s"}${x.done.length ? `: ${x.win} won, average ${x.avg >= 0 ? "+" : "−"}${Math.abs(x.avg).toFixed(2)}R before costs` : ""}.` }),
      el("p", { class: "notice", text: T ? `Tested (experiment an) on S&P 500 and Nasdaq 5-minute bars, July 2020 to Dec 2026: ${T.all.n} trades, ${T.all.win}% won, ${T.all.avg >= 0 ? "+" : "−"}${Math.abs(T.all.avg).toFixed(2)}R a trade after the spread; older half ${T.older.avg}R, newer ${T.newer.avg}R. It did not pass: practise it to learn the steps, not because it is known to win.` : "Not a tested edge: TJR's model did not pass any of the desk's tests. Practise it to learn the steps." }));
  }

  window.TDTjr = { read, paint, state: S };
})();
