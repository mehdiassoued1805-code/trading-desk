// Pictures for the guide. Each <figure data-pic="name"> gets a small chart drawn
// from example prices. Indicators and structure (swings, BOS/CHoCH, zones, FVG)
// are computed by the desk's own engine (TD.indicators, TD.structure), so every
// picture shows exactly what the real chart would draw on those prices.
(function () {
  const W = 320, H = 170, K = { up: "#5aebaa", down: "#ff8a7e", acc: "#46e1e1", warn: "#f2c56b", vi: "#b9a3ff", mut: "#9fc6cf", fg: "#eaf3f7", grid: "rgba(160,220,235,.10)" };
  const a = (c, x) => { const v = parseInt(c.slice(1), 16); return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${x})`; };
  let seed = 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  // Bars along straight lines between key points [[index, price], ...], with seeded noise.
  function gen(keys, { s = 3, noise = 0.25, wick = 0.3, vol = 1000, spikes = {} } = {}) {
    seed = s; const n = keys.at(-1)[0] + 1, out = []; let prev = keys[0][1];
    for (let i = 0; i < n; i++) {
      const k = Math.max(1, keys.findIndex(p => p[0] >= i)), [i0, p0] = keys[k - 1], [i1, p1] = keys[k];
      const base = i1 === i0 ? p1 : p0 + (p1 - p0) * (i - i0) / (i1 - i0), c = base + (rnd() - 0.5) * noise * 2, o = prev;
      out.push([570 + 5 * i, o, Math.max(o, c) + rnd() * wick, Math.min(o, c) - rnd() * wick, c, Math.round(vol * (0.5 + rnd()) * (spikes[i] || 1))]);
      prev = c;
    }
    return out;
  }
  const t = (x, y, s, c = K.mut, anchor = "start", w = 400) => `<text x="${x}" y="${y}" fill="${c}" font-size="10.5" font-weight="${w}" text-anchor="${anchor}">${s}</text>`;

  // One chart: o.type candles|ha|ohlc|line|area|none, o.lines, o.boxes, o.hl, o.marks, o.segs, o.arrows, o.sub, o.struct.
  function draw(bars, o = {}) {
    const n = bars.length, sub = o.sub, ph = sub ? 108 : 146, x0 = 8, x1 = W - 38, cw = (x1 - x0) / n, X = i => x0 + (i + 0.5) * cw;
    const S = o.struct ? TD.structure(bars, { k: o.k || 2 }) : null;
    const ext = [...(o.hl || []).map(h => h.p), ...(o.boxes || []).flatMap(b => [b.lo, b.hi]), ...(o.extra || [])];
    let lo = Math.min(...bars.map(b => b[3]), ...ext), hi = Math.max(...bars.map(b => b[2]), ...ext); const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    const Y = p => 8 + (hi - p) / (hi - lo) * (ph - 8), P = [];
    for (let g = 1; g < 4; g++) P.push(`<line x1="${x0}" x2="${x1}" y1="${8 + g * (ph - 8) / 4}" y2="${8 + g * (ph - 8) / 4}" stroke="${K.grid}"/>`);
    const box = (i0, i1, l, h, c, label, al = 0.18) => P.push(`<rect x="${X(i0) - cw / 2}" y="${Y(h)}" width="${X(i1) - X(i0) + cw}" height="${Math.max(1, Y(l) - Y(h))}" fill="${a(c, al)}" stroke="${a(c, 0.8)}" stroke-dasharray="${o.solidBoxes ? "" : "3 2"}"/>` + (label ? t(X(i0) - cw / 2 + 3, Y(h) + 10, label, c, "start", 600) : ""));
    if (S && o.struct.zones) for (const z of S.zones) box(z.from, n - 1, z.lo, z.hi, z.kind === "demand" ? K.up : K.down, z.kind === "demand" ? "Demand" : "Supply");
    if (S && o.struct.fvg) for (const g of S.gaps) box(g.from, n - 1, g.lo, g.hi, K.vi, g.dir > 0 ? "FVG ↑" : "FVG ↓");
    for (const b of o.boxes || []) box(b.i0, b.i1, b.lo, b.hi, b.c, b.label, b.al);
    for (const h of o.hl || []) P.push(`<line x1="${x0}" x2="${x1}" y1="${Y(h.p)}" y2="${Y(h.p)}" stroke="${h.c || K.mut}" stroke-dasharray="${h.dash || "5 3"}"/>` + t(x1 + 3, Y(h.p) + 3, h.label, h.c || K.mut, "start", 600));
    const shown = o.type === "ha" ? TD.heikinAshi(bars) : bars;
    if (o.type === "line" || o.type === "area") {
      const d = bars.map((b, i) => `${i ? "L" : "M"}${X(i)} ${Y(b[4])}`).join(" ");
      if (o.type === "area") P.push(`<path d="${d} L${X(n - 1)} ${ph} L${X(0)} ${ph}Z" fill="${a(K.acc, 0.18)}"/>`);
      P.push(`<path d="${d}" fill="none" stroke="${K.acc}" stroke-width="1.8"/>`);
    } else if (o.type !== "none") shown.forEach((b, i) => {
      const c = b[4] >= b[1] ? K.up : K.down, bw = Math.max(1.5, cw * 0.62);
      P.push(`<line x1="${X(i)}" x2="${X(i)}" y1="${Y(b[2])}" y2="${Y(b[3])}" stroke="${c}"/>`);
      if (o.type === "ohlc") P.push(`<path d="M${X(i) - bw / 2} ${Y(b[1])}H${X(i)}M${X(i)} ${Y(b[4])}H${X(i) + bw / 2}" stroke="${c}" stroke-width="1.4"/>`);
      else P.push(`<rect x="${X(i) - bw / 2}" y="${Y(Math.max(b[1], b[4]))}" width="${bw}" height="${Math.max(1, Math.abs(Y(b[1]) - Y(b[4])))}" fill="${(o.dim || []).includes(i) ? a(c, 0.35) : c}"/>`);
    });
    for (const l of o.lines || []) { const d = l.v.map((v, i) => (v == null ? "" : `${i && l.v[i - 1] != null ? "L" : "M"}${X(i)} ${Y(v)}`)).join(" "); P.push(`<path d="${d}" fill="none" stroke="${l.c}" stroke-width="${l.w || 1.5}" stroke-dasharray="${l.dash || ""}"/>`); }
    if (S && o.struct.bos) for (const b of S.breaks) { const c = b.dir > 0 ? K.up : K.down; P.push(`<line x1="${X(b.from)}" x2="${X(b.i)}" y1="${Y(b.price)}" y2="${Y(b.price)}" stroke="${c}" stroke-dasharray="${b.kind === "CHoCH" ? "2 2" : ""}"/>` + t((X(b.from) + X(b.i)) / 2, Y(b.price) + (b.dir > 0 ? -3 : 10), b.kind, c, "middle", 600)); }
    if (S && o.struct.swings) for (const s of S.swings) { const c = /HH|HL/.test(s.label) ? K.up : /LH|LL/.test(s.label) ? K.down : K.mut, hiS = s.type === "high"; P.push(`<circle cx="${X(s.i)}" cy="${Y(s.price) + (hiS ? -4 : 4)}" r="2" fill="${c}"/>` + t(X(s.i), Y(s.price) + (hiS ? -8 : 15), s.label, c, "middle", 600)); }
    for (const s of o.segs || []) P.push(`<line x1="${X(s.i0)}" x2="${X(s.i1)}" y1="${Y(s.p)}" y2="${Y(s.p)}" stroke="${s.c}" stroke-dasharray="${s.dash || ""}" stroke-width="1.3"/>` + (s.t ? t((X(s.i0) + X(s.i1)) / 2, Y(s.p) - 3, s.t, s.c, "middle", 600) : ""));
    for (const m of o.marks || []) P.push((m.dot === false ? "" : `<circle cx="${X(m.i)}" cy="${Y(m.p)}" r="2.5" fill="${m.c || K.fg}"/>`) + t(X(m.i) + (m.dx || 0), Y(m.p) + (m.pos === "b" ? 13 : -6), m.t, m.c || K.fg, m.anchor || "middle", 600));
    for (const r of o.arrows || []) { const y = Y(r.p), d = r.dir > 0 ? 1 : -1; P.push(`<path d="M${X(r.i)} ${y + d * 3}l-4 ${d * 8}h8z" fill="${r.c || K.acc}"/>` + (r.t ? t(X(r.i), y + d * 20 + (d > 0 ? 0 : 4), r.t, r.c || K.acc, "middle", 600) : "")); }
    if (sub) {
      const top = ph + 10, sh = H - top - 4, I = o.I || TD.indicators(bars);
      P.push(`<line x1="${x0}" x2="${x1}" y1="${top - 4}" y2="${top - 4}" stroke="${K.grid}"/>`);
      const lineIn = (v, l, h, c) => { const yy = x => top + (h - x) / (h - l) * sh; return `<path d="${v.map((x, i) => (x == null ? "" : `${i && v[i - 1] != null ? "L" : "M"}${X(i)} ${yy(x)}`)).join(" ")}" fill="none" stroke="${c}" stroke-width="1.3"/>`; };
      if (sub === "vol") { const m = Math.max(...bars.map(b => b[5])); bars.forEach((b, i) => { const hh = b[5] / m * sh; P.push(`<rect x="${X(i) - cw * 0.3}" y="${top + sh - hh}" width="${cw * 0.6}" height="${hh}" fill="${(o.hot || []).includes(i) ? K.warn : a(b[4] >= b[1] ? K.up : K.down, 0.45)}"/>`); }); }
      if (sub === "rsi") { const yy = x => top + (100 - x) / 100 * sh; P.push(`<rect x="${x0}" y="${yy(70)}" width="${x1 - x0}" height="${yy(30) - yy(70)}" fill="${a(K.acc, 0.06)}"/>`, ...[30, 70].map(v => `<line x1="${x0}" x2="${x1}" y1="${yy(v)}" y2="${yy(v)}" stroke="${K.mut}" stroke-dasharray="3 3"/>` + t(x1 + 3, yy(v) + 3, v)), lineIn(I.rsi, 0, 100, K.acc)); }
      if (sub === "macd") { const v = I.macdHist.concat(I.macd, I.macdSignal).filter(Number.isFinite), m = Math.max(...v.map(Math.abs)), yy = x => top + (m - x) / (2 * m) * sh; I.macdHist.forEach((x, i) => P.push(`<rect x="${X(i) - cw * 0.3}" y="${Math.min(yy(0), yy(x))}" width="${cw * 0.6}" height="${Math.abs(yy(x) - yy(0))}" fill="${a(x >= 0 ? K.up : K.down, 0.5)}"/>`)); P.push(lineIn(I.macd, -m, m, K.acc), lineIn(I.macdSignal, -m, m, K.warn)); }
      if (sub === "adx") { P.push(lineIn(I.adx, 0, 60, K.fg), `<line x1="${x0}" x2="${x1}" y1="${top + (60 - 25) / 60 * sh}" y2="${top + (60 - 25) / 60 * sh}" stroke="${K.mut}" stroke-dasharray="3 3"/>` + t(x1 + 3, top + (60 - 25) / 60 * sh + 3, "25")); }
      if (sub === "atr") { const v = I.atr.filter(Number.isFinite), m = Math.max(...v) * 1.1; P.push(lineIn(I.atr, 0, m, K.warn)); }
      P.push(t(x0 + 2, top + 9, o.subLabel || { vol: "Volume", rsi: "RSI 14", macd: "MACD", adx: "ADX 14", atr: "ATR 14" }[sub]));
    }
    for (const nt of o.notes || []) P.push(t(nt.x, nt.y, nt.t, nt.c || K.mut, nt.anchor || "start", 600));
    return `<svg viewBox="0 0 ${W} ${H}" role="img">${P.join("")}</svg>`;
  }

  // Example price paths.
  const UP = gen([[0, 100], [10, 104], [15, 102.6], [26, 106.5], [31, 105.2], [44, 109.5]], { s: 5 });
  const DOWN = gen([[0, 110], [10, 106], [15, 107.4], [26, 103.5], [31, 104.8], [44, 100.5]], { s: 7 });
  const RANGE = gen([[0, 100], [8, 102], [16, 100], [24, 102], [32, 100.2], [44, 101.6]], { s: 9 });
  const TURN = gen([[0, 100], [10, 104], [14, 102.8], [22, 106], [27, 104], [31, 105.2], [40, 100.5], [44, 101.5]], { s: 11 });
  const FAST = gen([[0, 100], [14, 101], [15, 101.4], [16, 103.6], [17, 104.2], [30, 104.6], [36, 103.2], [44, 104]], { s: 13, noise: 0.15 });
  const SQZ = gen([[0, 100], [8, 103], [12, 100.5], [30, 101], [34, 101.2], [38, 104], [44, 105.5]], { s: 17, noise: 0.18 });
  const ind = b => TD.indicators(b);

  const PICS = {
    candle: () => `<svg viewBox="0 0 ${W} ${H}" role="img"><line x1="110" x2="110" y1="18" y2="152" stroke="${K.up}" stroke-width="2"/><rect x="90" y="48" width="40" height="70" fill="${K.up}"/><line x1="230" x2="230" y1="28" y2="148" stroke="${K.down}" stroke-width="2"/><rect x="210" y="52" width="40" height="58" fill="${K.down}"/>${t(138, 22, "high")}${t(138, 52, "close", K.fg)}${t(138, 120, "open", K.fg)}${t(138, 155, "low")}${t(258, 32, "high")}${t(258, 56, "open", K.fg)}${t(258, 112, "close", K.fg)}${t(258, 150, "low")}${t(110, 168, "green: closed up", K.up, "middle")}${t(230, 168, "red: closed down", K.down, "middle")}</svg>`,
    heikin: () => draw(TURN, { type: "ha" }), ohlc: () => draw(TURN.slice(0, 26), { type: "ohlc" }), line: () => draw(TURN, { type: "line" }), area: () => draw(TURN, { type: "area" }),
    timeframe: () => { const big = []; for (let i = 0; i < UP.length; i += 3) { const g = UP.slice(i, i + 3); big.push([g[0][0], g[0][1], Math.max(...g.map(b => b[2])), Math.min(...g.map(b => b[3])), g.at(-1)[4], 0]); } return draw(big, { notes: [{ x: 10, y: 160, t: "the same 45 five-minute bars as 15 fifteen-minute bars" }] }); },
    fivesec: () => draw(gen([[0, 100], [30, 102], [44, 101.2]], { s: 21, noise: 0.08, wick: 0.06 }), { dim: [...Array(30).keys()], segs: [{ i0: 30, i1: 30, p: 101.9, c: K.acc }], notes: [{ x: 10, y: 160, t: "faded: today as 1-minute bars" }, { x: 210, y: 160, t: "5-second bars →", c: K.acc }] }),
    volume: () => draw(FAST, { sub: "vol", hot: [16] }), session: () => draw(gen([[0, 100], [20, 101.5], [44, 101]], { s: 23 }), { segs: [{ i0: 0, i1: 0, p: 100, c: K.acc }], notes: [{ x: 10, y: 160, t: "09:30 open" }, { x: 272, y: 160, t: "16:00", anchor: "end" }] }),
    vwap: () => draw(UP, { lines: [{ v: ind(UP).vwap, c: K.acc, w: 2 }], notes: [{ x: 10, y: 160, t: "VWAP", c: K.acc }] }),
    ema9: () => draw(TURN, { lines: [{ v: ind(TURN).ema9, c: K.warn, w: 2 }], notes: [{ x: 10, y: 160, t: "EMA 9 follows price closely", c: K.warn }] }),
    ema20: () => draw(TURN, { lines: [{ v: ind(TURN).ema9, c: a(K.warn, 0.4) }, { v: ind(TURN).ema20, c: K.vi, w: 2 }], notes: [{ x: 10, y: 160, t: "EMA 20: slower, smoother", c: K.vi }] }),
    bollinger: () => { const I = ind(SQZ); return draw(SQZ, { lines: [{ v: I.bbUp, c: K.mut, dash: "3 3" }, { v: I.bbMid, c: a(K.mut, 0.5) }, { v: I.bbLo, c: K.mut, dash: "3 3" }], notes: [{ x: 120, y: 160, t: "squeeze, then breakout", c: K.warn }] }); },
    rsi: () => draw(TURN, { sub: "rsi" }), macd: () => draw(TURN, { sub: "macd" }), atr: () => draw(SQZ, { sub: "atr" }),
    adx: () => draw(gen([[0, 100], [18, 101], [44, 108]], { s: 29 }), { sub: "adx", notes: [{ x: 10, y: 12, t: "flat then trending: ADX rises above 25" }] }),
    relvol: () => draw(FAST, { sub: "vol", hot: [15, 16, 17], subLabel: "Volume vs usual (gold: 2x and more)" }),
    volz: () => draw(RANGE, { sub: "vol", hot: [24], subLabel: "Volume (gold: z-score above 2.5)" }),
    swing: () => draw(TURN, { struct: { swings: true } }), hhhl: () => draw(UP, { struct: { swings: true } }), lhll: () => draw(DOWN, { struct: { swings: true } }),
    bos: () => draw(UP, { struct: { bos: true, swings: true } }), choch: () => draw(TURN, { struct: { bos: true } }),
    demand: () => draw(UP, { struct: { zones: true } }), supply: () => draw(DOWN, { struct: { zones: true } }), fvg: () => draw(FAST, { struct: { fvg: true } }),
    liquidity: () => draw(gen([[0, 100], [6, 102], [12, 100.6], [18, 102], [24, 100.8], [30, 102], [44, 101]], { s: 31, noise: 0.12 }), { hl: [{ p: 102.3, label: "stops", c: K.warn }], notes: [{ x: 10, y: 160, t: "equal highs: stop orders sit just above" }] }),
    sweep: () => { const b = gen([[0, 101], [10, 102], [18, 101], [26, 102], [28, 102.9], [29, 101.8], [44, 99.5]], { s: 37, noise: 0.12 }); return draw(b, { hl: [{ p: 102.25, label: "high", c: K.mut }], marks: [{ i: 28, p: b[28][2], t: "sweep", c: K.warn }] }); },
    pd: () => { const b = gen([[0, 101], [10, 103], [20, 100], [24, 101.5], [34, 103.6], [44, 104]], { s: 41 }); return draw(b, { dim: [...Array(24).keys()], hl: [{ p: 103.3, label: "PDH" }, { p: 99.8, label: "PDL" }, { p: 101.2, label: "PDC", dash: "2 3" }], notes: [{ x: 10, y: 160, t: "yesterday (faded) → today" }] }); },
    or: () => { const b = gen([[0, 100], [3, 101], [20, 100.6], [24, 102.4], [44, 103.5]], { s: 43 }); const hi = Math.max(...b.slice(0, 3).map(x => x[2])), lo = Math.min(...b.slice(0, 3).map(x => x[3])); return draw(b, { boxes: [{ i0: 0, i1: 2, lo, hi, c: K.acc, label: "first 15 min" }], hl: [{ p: hi, label: "OR high", c: K.acc }, { p: lo, label: "OR low", c: K.acc }] }); },
    dayhl: () => { const b = TURN; return draw(b, { hl: [{ p: Math.max(...b.map(x => x[2])), label: "Day high", c: K.up, dash: "1 3" }, { p: Math.min(...b.map(x => x[3])), label: "Day low", c: K.down, dash: "1 3" }] }); },
    sr: () => draw(RANGE, { hl: [{ p: 102.3, label: "resistance", c: K.down }, { p: 99.8, label: "support", c: K.up }] }),
  };

  // A trade drawn on a picture: green box entry→target, red box entry→stop.
  const trade = (b, i0, i1, entry, stop, target, extra = {}) => draw(b, { ...extra, boxes: [{ i0, i1, lo: Math.min(entry, target), hi: Math.max(entry, target), c: K.up, al: 0.2 }, { i0, i1, lo: Math.min(entry, stop), hi: Math.max(entry, stop), c: K.down, al: 0.2 }, ...(extra.boxes || [])], solidBoxes: true, segs: [{ i0, i1, p: entry, c: K.fg }, ...(extra.segs || [])] });
  Object.assign(PICS, {
    s_crabel: () => { const b = gen([[0, 100], [6, 100.6], [9, 101.6], [30, 103.8], [44, 104.5]], { s: 51 }); return trade(b, 9, 30, 101.6, 100, 104.8, { hl: [{ p: 100, label: "open" }, { p: 101.5, label: "+stretch", c: K.acc }] }); },
    s_vwap: () => { const I = ind(UP); return trade(UP, 16, 30, UP[16][4], UP[16][4] - 1.1, UP[16][4] + 2.2, { lines: [{ v: I.vwap, c: K.acc, w: 2 }] }); },
    s_abcd: () => { const b = gen([[0, 100], [10, 104], [16, 102.2], [22, 104.4], [36, 106.5], [44, 106.3]], { s: 53 }); return trade(b, 22, 36, 104.2, 102, 106.4, { marks: [{ i: 0, p: 99.7, t: "A", pos: "b", c: K.acc }, { i: 10, p: 104.3, t: "B", c: K.acc }, { i: 16, p: 101.9, t: "C", pos: "b", c: K.acc }, { i: 22, p: 104.6, t: "D", c: K.acc }] }); },
    s_turtle: () => { const b = gen([[0, 101], [6, 99.4], [20, 101.5], [26, 99.8], [27, 98.9], [28, 100.2], [44, 102.4]], { s: 57, noise: 0.15 }); return trade(b, 28, 40, 100.2, 98.7, 103.2, { hl: [{ p: 99.3, label: "20-bar low" }], marks: [{ i: 27, p: b[27][3], t: "new low fails", pos: "b", c: K.warn }] }); },
    s_grail: () => { const b = gen([[0, 100], [20, 106], [26, 104.4], [28, 105], [44, 108.5]], { s: 59 }); const I = ind(b); return trade(b, 28, 42, 105.2, 104, 107.6, { lines: [{ v: I.ema20, c: K.vi, w: 2 }], notes: [{ x: 10, y: 160, t: "strong trend, dip to EMA 20", c: K.vi }] }); },
    s_micro: () => { const b = gen([[0, 100], [18, 104], [20, 103.3], [21, 103.6], [34, 106], [44, 106.3]], { s: 61 }); return trade(b, 21, 34, 104.1, 103.1, 106.1, { marks: [{ i: 18, p: b[18][2], t: "high of day", c: K.warn }] }); },
    s_tjr: () => { const b = gen([[0, 102], [8, 101], [14, 102], [20, 101.2], [21, 100.4], [22, 101.3], [24, 103], [28, 102], [44, 104.5]], { s: 63, noise: 0.12 }); return trade(b, 28, 42, 102.1, 100.3, 104.8, { hl: [{ p: 100.8, label: "low" }], marks: [{ i: 21, p: b[21][3], t: "sweep", pos: "b", c: K.warn }], struct: { fvg: true }, k: 2 }); },
    signal: () => draw(UP.slice(0, 30), { arrows: [{ i: 26, p: UP[26][3], dir: 1, t: "signal" }] }),
    entry: () => trade(UP, 26, 40, UP[26][4], UP[26][4] - 1.1, UP[26][4] + 2.2, { marks: [{ i: 26, p: UP[26][4], t: "entry", pos: "b" }] }),
    stop: () => trade(TURN, 26, 31, 104.6, 103.4, 107, { marks: [{ i: 31, p: 103.4, t: "stopped out", pos: "b", c: K.down }] }),
    target: () => trade(UP, 26, 40, 105.2, 104.1, 107.4, { marks: [{ i: 40, p: 107.4, t: "target hit", c: K.up }] }),
    r: () => trade(RANGE, 10, 38, 101, 100, 103, { notes: [{ x: 10, y: 30, t: "2R reward", c: K.up }, { x: 10, y: 150, t: "1R risk", c: K.down }] }),
    rr: () => trade(RANGE, 10, 38, 101, 100.5, 102.5, { notes: [{ x: 10, y: 160, t: "target 3x as far as the stop: 3R" }] }),
    tradebox: () => trade(UP, 16, 34, UP[16][4], UP[16][4] - 1.1, UP[16][4] + 2.2, { marks: [{ i: 34, p: UP[16][4] + 2.2, t: "exit", c: K.up }] }),
    flat: () => draw(gen([[0, 100], [40, 102], [44, 102.2]], { s: 67 }), { segs: [{ i0: 43, i1: 43, p: 102, c: K.warn }], notes: [{ x: 300, y: 160, t: "15:55 all closed", c: K.warn, anchor: "end" }] }),
    longshort: () => draw(TURN, { arrows: [{ i: 14, p: TURN[14][3], dir: 1, t: "BUY (long)", c: K.up }, { i: 28, p: TURN[28][2], dir: -1, t: "SELL (short)", c: K.down }] }),
    breakout: () => PICS.or(), gap: () => draw(gen([[0, 100], [14, 101], [15, 103.5], [44, 104]], { s: 71 }), { dim: [...Array(15).keys()], notes: [{ x: 110, y: 160, t: "opens far from yesterday's close", c: K.warn }] }),
    pullback: () => draw(UP, { arrows: [{ i: 15, p: UP[15][3], dir: 1, t: "pullback" }] }),
    counter: () => draw(DOWN, { struct: { swings: true }, arrows: [{ i: 31, p: DOWN[31][3], dir: 1, t: "buy against the trend", c: K.warn }] }),
    drawdown: () => { const b = gen([[0, 100], [15, 106], [30, 101], [44, 104]], { s: 73, noise: 0.15 }); return draw(b, { type: "area", segs: [{ i0: 15, i1: 30, p: 106.2, c: K.down, dash: "3 2", t: "drawdown" }] }); },
    trend_tf: () => draw(UP, { struct: { swings: true, bos: true }, lines: [{ v: ind(UP).ema20, c: K.vi }] }),
  });
  // Checks: eight dots, filled where passed. Limits: a simple bar or count.
  const dots = (hard, soft, label) => `<svg viewBox="0 0 ${W} 70" role="img">${[0, 1, 2, 3].map(i => `<circle cx="${30 + i * 32}" cy="28" r="11" fill="${i < hard ? K.up : "none"}" stroke="${K.up}"/>`).join("")}${[0, 1, 2, 3].map(i => `<circle cx="${170 + i * 32}" cy="28" r="11" fill="${i < soft ? K.acc : "none"}" stroke="${K.acc}"/>`).join("")}${t(30, 60, "hard checks")}${t(170, 60, "soft checks")}${t(310, 64, label, K.fg, "end", 600)}</svg>`;
  Object.assign(PICS, {
    gradeA: () => dots(4, 3, "Grade A"), gradeB: () => dots(4, 2, "Grade B"), gradeC: () => dots(3, 2, "Grade C"),
    hard: () => dots(4, 0, "all four must pass"), soft: () => dots(4, 2, "count toward A or B"),
    l_risk: () => `<svg viewBox="0 0 ${W} 70" role="img"><rect x="10" y="20" width="300" height="20" rx="4" fill="${a(K.acc, 0.12)}" stroke="${K.acc}"/><rect x="10" y="20" width="6" height="20" fill="${K.down}"/>${t(10, 58, "€50 account")}${t(20, 15, "max loss per trade: 1% = €0.50", K.down, "start", 600)}</svg>`,
    l_daily: () => draw(gen([[0, 100], [20, 99], [32, 97.2], [44, 97.1]], { s: 79, noise: 0.1 }), { type: "line", hl: [{ p: 97, label: "−3%", c: K.down }], notes: [{ x: 10, y: 160, t: "trading stops for the day at −3%" }] }),
    l_open: () => `<svg viewBox="0 0 ${W} 70" role="img">${[0, 1, 2].map(i => `<rect x="${12 + i * 74}" y="14" width="64" height="30" rx="6" fill="${a(K.acc, 0.15)}" stroke="${K.acc}"/>` + t(44 + i * 74, 34, `trade ${i + 1}`, K.fg, "middle", 600)).join("")}<rect x="234" y="14" width="64" height="30" rx="6" fill="none" stroke="${K.down}" stroke-dasharray="4 3"/>${t(266, 34, "4th: no", K.down, "middle", 600)}${t(12, 62, "at most 3 open at once, 2 in one group")}</svg>`,
    l_streak: () => `<svg viewBox="0 0 ${W} 70" role="img">${[0, 1, 2].map(i => `<circle cx="${30 + i * 40}" cy="28" r="12" fill="${a(K.down, 0.25)}" stroke="${K.down}"/>` + t(30 + i * 40, 32, "−1R", K.down, "middle", 600)).join("")}${t(150, 32, "→ stop for the day", K.fg, "start", 600)}${t(10, 62, "three losses in a row")}</svg>`,
    l_fresh: () => `<svg viewBox="0 0 ${W} 70" role="img"><circle cx="40" cy="32" r="22" fill="none" stroke="${K.acc}" stroke-width="2"/><path d="M40 32V16M40 32l10 6" stroke="${K.acc}" stroke-width="2"/>${t(80, 28, "data older than 30 minutes", K.fg, "start", 600)}${t(80, 46, "or market closed: no new trade", K.mut)}</svg>`,
    topdown: () => { const f = (b, y, l) => draw(b, { struct: { swings: true } }).replace("<svg", `<svg x="0" y="${y}" width="${W}" height="56"`) + t(6, y + 12, l, K.fg, "start", 600); return `<svg viewBox="0 0 ${W} 172" role="img">${f(UP, 0, "1h · trend up")}${f(TURN.slice(0, 30), 58, "15m · setup")}${f(UP.slice(20), 116, "5m · entry")}</svg>`; },
  });

  for (const fig of document.querySelectorAll("figure[data-pic]")) {
    const make = PICS[fig.dataset.pic];
    if (!make) continue;
    try { fig.insertAdjacentHTML("afterbegin", make()); } catch (e) { console.warn("guide picture", fig.dataset.pic, e); }
  }
})();
