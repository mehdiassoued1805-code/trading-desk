// Canvas charts for Trading Desk: candles with VWAP and trade levels,
// the session equity curve, and daily P&L across saved sessions.
(function () {
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const fmtT = m => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const toMin = s => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };

  function setup(canvas) {
    const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.height / (canvas._dpr || 1);
    canvas._dpr = dpr; canvas._h = canvas._h || h;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(canvas._h * dpr);
    canvas.style.height = canvas._h + "px";
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, canvas._h);
    return { ctx, w, h: canvas._h };
  }
  function niceTicks(lo, hi, n) {
    const span = hi - lo || 1, raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(s => s >= raw);
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
    return out;
  }
  function hover(canvas, onMove) {
    if (canvas._hover) return;
    canvas._hover = true;
    canvas.addEventListener("mousemove", e => { const r = canvas.getBoundingClientRect(); onMove(e.clientX - r.left); });
    canvas.addEventListener("mouseleave", () => onMove(null));
  }

  // Candles for one ticker's session up to the current bar.
  // The newest bar part-way through forming: progress 0 = just opened, 1 = closed.
  const growBar = (b, p) => {
    const c = b[1] + (b[4] - b[1]) * p;
    return [b[0], b[1], Math.max(b[1], c, b[1] + (b[2] - b[1]) * p), Math.min(b[1], c, b[1] - (b[1] - b[3]) * p), c, b[5] * p];
  };

  window.drawCandles = (canvas, { bars: real, vwap: realV, trades = [], open = [], readout, progress = 1 }) => {
    const p = Math.max(0, Math.min(1, progress));
    const bars = p < 1 && real?.length ? real.slice(0, -1).concat([growBar(real.at(-1), p)]) : real;
    const vwap = p < 1 && realV?.length > 1 ? realV.slice(0, -1).concat([realV.at(-2) + (realV.at(-1) - realV.at(-2)) * p]) : realV;
    const { ctx, w, h } = setup(canvas);
    const font = css("--mono"), muted = css("--muted"), line = css("--line");
    ctx.font = `11px ${font}`;
    if (!bars?.length) { ctx.fillStyle = muted; ctx.fillText("No bars yet: start the replay.", 12, 24); return; }
    const padL = 8, padR = 62, padT = 10, padB = 22;
    const first = 570, last = 955, slots = (last - first) / 5 + 1;
    const levels = [];
    trades.forEach(t => levels.push(t.stop, t.target1, t.target2, t.entry));
    open.forEach(p => levels.push(p.stop, p.target1, p.target2, p.entry));
    // Scale on the real bars so the axis holds still while the last bar grows.
    const lo = Math.min(...real.map(b => b[3]), ...realV, ...levels.filter(Number.isFinite));
    const hi = Math.max(...real.map(b => b[2]), ...realV, ...levels.filter(Number.isFinite));
    const pad = (hi - lo) * 0.06 || 1, yLo = lo - pad, yHi = hi + pad;
    const cw = (w - padL - padR) / slots;
    const x = m => padL + ((m - first) / 5 + 0.5) * cw;
    const y = p => padT + (yHi - p) / (yHi - yLo) * (h - padT - padB);
    ctx.strokeStyle = line; ctx.fillStyle = muted; ctx.lineWidth = 1;
    for (const v of niceTicks(yLo, yHi, 6)) {
      ctx.beginPath(); ctx.moveTo(padL, y(v) + .5); ctx.lineTo(w - padR, y(v) + .5); ctx.stroke();
      ctx.fillText(v.toFixed(2), w - padR + 6, y(v) + 4);
    }
    for (let m = 600; m <= 960; m += 60) { ctx.fillText(fmtT(m), x(m) - 15, h - 6); }
    const up = css("--up"), down = css("--down"), acc = css("--accent");
    for (const b of bars) {
      const c = b[4] >= b[1] ? up : down, bx = x(b[0]);
      ctx.strokeStyle = c; ctx.fillStyle = c;
      ctx.beginPath(); ctx.moveTo(bx, y(b[2])); ctx.lineTo(bx, y(b[3])); ctx.stroke();
      const top = y(Math.max(b[1], b[4])), bh = Math.max(1, Math.abs(y(b[1]) - y(b[4])));
      ctx.fillRect(bx - Math.max(1, cw * 0.32), top, Math.max(2, cw * 0.64), bh);
    }
    ctx.strokeStyle = acc; ctx.lineWidth = 1.6; ctx.beginPath();
    bars.forEach((b, i) => (i ? ctx.lineTo(x(b[0]), y(vwap[i])) : ctx.moveTo(x(b[0]), y(vwap[i])))); ctx.stroke();
    const lastM = bars.at(-1)[0];
    const levelLine = (p, m0, m1, color) => {
      ctx.strokeStyle = color; ctx.setLineDash([4, 3]); ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(x(m0), y(p)); ctx.lineTo(x(m1), y(p)); ctx.stroke(); ctx.setLineDash([]);
    };
    const marker = (m, p, kind, color) => {
      const px = x(m), py = y(p); ctx.fillStyle = color; ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath();
      if (kind === "x") { ctx.moveTo(px - 4, py - 4); ctx.lineTo(px + 4, py + 4); ctx.moveTo(px + 4, py - 4); ctx.lineTo(px - 4, py + 4); ctx.stroke(); return; }
      const s = kind === "up" ? 1 : -1; ctx.moveTo(px, py); ctx.lineTo(px - 5, py + 9 * s); ctx.lineTo(px + 5, py + 9 * s); ctx.closePath(); ctx.fill();
    };
    // Plain BUY / SELL tags with the time, so "who did what, when" reads at a glance.
    const tag = (m, p, text, color, below) => {
      ctx.font = `600 10.5px ${font}`; const tw = ctx.measureText(text).width + 8, px = Math.min(Math.max(x(m) - tw / 2, padL), w - padR - tw);
      const py = below ? y(p) + 14 : y(p) - 26;
      ctx.fillStyle = color; ctx.globalAlpha = 0.9; ctx.fillRect(px, py, tw, 14); ctx.globalAlpha = 1;
      ctx.fillStyle = css("--bg"); ctx.fillText(text, px + 4, py + 10.5); ctx.font = `11px ${font}`;
    };
    for (const t of trades) {
      const m0 = toMin(t.entryTime), m1 = Math.min(toMin(t.exitTime), lastM), long = t.side === "long";
      levelLine(t.stop, m0, m1, down); levelLine(t.target1, m0, m1, up); levelLine(t.target2, m0, m1, up);
      marker(m0, t.entry, long ? "up" : "down", acc);
      tag(m0, t.entry, `${long ? "BUY" : "SELL"} ${t.entryLabel || t.entryTime}`, acc, long);
      if (toMin(t.exitTime) <= lastM) {
        marker(toMin(t.exitTime), t.exitAvg, "x", t.pnl >= 0 ? up : down);
        tag(toMin(t.exitTime), t.exitAvg, `${long ? "SELL" : "BUY"} ${t.exitLabel || t.exitTime}`, t.pnl >= 0 ? up : down, !long);
      }
    }
    for (const p of open) {
      const m0 = toMin(p.entryTime), long = p.side === "long";
      levelLine(p.stop, m0, lastM, down); levelLine(p.target1, m0, lastM, up); levelLine(p.target2, m0, lastM, up);
      marker(m0, p.entry, long ? "up" : "down", acc);
      tag(m0, p.entry, `${long ? "BUY" : "SELL"} ${p.entryLabel || p.entryTime}`, acc, long);
    }
    hover(canvas, px => {
      const cur = canvas._bars; if (!readout) return;
      if (px == null || !cur) { readout.textContent = "Hover the chart for a bar's prices."; return; }
      const m = first + Math.floor((px - padL) / cw) * 5, b = cur.bars.find(z => z[0] === m);
      readout.textContent = b ? `${fmtT(m)} ET  O ${b[1]}  H ${b[2]}  L ${b[3]}  C ${b[4]}  Vol ${b[5].toLocaleString()}  VWAP ${cur.vwap[cur.bars.indexOf(b)].toFixed(2)}` : "";
    });
    canvas._bars = { bars: real, vwap: realV };
  };

  // Line chart of equity through the session.
  window.drawEquity = (canvas, realCurve, start, readout, progress = 1) => {
    const { ctx, w, h } = setup(canvas);
    const p = Math.max(0, Math.min(1, progress));
    // The newest point slides in from the previous one; x stays on the bar grid.
    const curve = p < 1 && realCurve?.length > 1
      ? realCurve.slice(0, -1).concat([{ ...realCurve.at(-1), equity: realCurve.at(-2).equity + (realCurve.at(-1).equity - realCurve.at(-2).equity) * p, _frac: p }])
      : realCurve;
    const muted = css("--muted"), line = css("--line"), font = css("--mono");
    ctx.font = `11px ${font}`;
    if (!curve?.length) { ctx.fillStyle = muted; ctx.fillText("No session yet.", 12, 24); return; }
    const vals = realCurve.map(q => q.equity).concat(start);
    const lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo) * 0.1 || 50;
    const padL = 6, padR = 70, padT = 8, padB = 20, n = 78;
    const x = i => padL + i / (n - 1) * (w - padL - padR);
    const y = v => padT + (hi + pad - v) / (hi - lo + 2 * pad) * (h - padT - padB);
    ctx.strokeStyle = line; ctx.fillStyle = muted;
    for (const v of niceTicks(lo - pad, hi + pad, 4)) {
      ctx.beginPath(); ctx.moveTo(padL, y(v) + .5); ctx.lineTo(w - padR, y(v) + .5); ctx.stroke();
      ctx.fillText(Math.round(v).toLocaleString(), w - padR + 6, y(v) + 4);
    }
    ctx.setLineDash([3, 3]); ctx.strokeStyle = muted; ctx.beginPath(); ctx.moveTo(padL, y(start)); ctx.lineTo(w - padR, y(start)); ctx.stroke(); ctx.setLineDash([]);
    const endUp = curve.at(-1).equity >= start, col = css(endUp ? "--up" : "--down");
    const xi = i => (curve[i]._frac != null ? x(i - 1 + curve[i]._frac) : x(i));
    ctx.beginPath(); curve.forEach((q, i) => (i ? ctx.lineTo(xi(i), y(q.equity)) : ctx.moveTo(xi(i), y(q.equity))));
    ctx.strokeStyle = col; ctx.lineWidth = 1.8; ctx.stroke();
    ctx.lineTo(xi(curve.length - 1), y(start)); ctx.lineTo(x(0), y(start)); ctx.closePath();
    ctx.globalAlpha = 0.12; ctx.fillStyle = col; ctx.fill(); ctx.globalAlpha = 1;
    const li = curve.length - 1; ctx.fillStyle = col; ctx.beginPath(); ctx.arc(xi(li), y(curve[li].equity), 3, 0, 7); ctx.fill();
    if (p < 1) { ctx.globalAlpha = 0.35 * (1 - p); ctx.beginPath(); ctx.arc(xi(li), y(curve[li].equity), 3 + 7 * p, 0, 7); ctx.fill(); ctx.globalAlpha = 1; }
    ctx.fillStyle = muted; ["10:00", "12:00", "14:00"].forEach(t => { const i = (toMin(t) - 575) / 5; ctx.fillText(t, x(i) - 15, h - 5); });
    canvas._curve = { curve: realCurve, start, x, padL, w, padR };
    hover(canvas, px => {
      const c = canvas._curve; if (!readout) return;
      if (px == null || !c) { readout.textContent = " "; return; }
      const i = Math.round((px - c.padL) / (c.w - c.padL - c.padR) * 77), p = c.curve[i];
      readout.textContent = p ? `${p.time} ET  equity ${p.equity.toLocaleString()}  (${(p.equity - c.start >= 0 ? "+" : "")}${(p.equity - c.start).toFixed(2)})` : " ";
    });
  };

  // Bars of net P&L per saved session, oldest to newest.
  window.drawDaily = (canvas, sessions, readout) => {
    const { ctx, w, h } = setup(canvas);
    const muted = css("--muted"), line = css("--line"), font = css("--mono");
    ctx.font = `11px ${font}`;
    if (!sessions.length) { ctx.fillStyle = muted; ctx.fillText("No saved sessions yet.", 12, 24); return; }
    const vals = sessions.map(s => s.pnl), m = Math.max(1, ...vals.map(Math.abs)) * 1.15;
    const padL = 6, padR = 62, padT = 8, padB = 20;
    const bw = (w - padL - padR) / sessions.length, y = v => padT + (m - v) / (2 * m) * (h - padT - padB);
    ctx.strokeStyle = line; ctx.fillStyle = muted;
    for (const v of niceTicks(-m, m, 4)) {
      ctx.beginPath(); ctx.moveTo(padL, y(v) + .5); ctx.lineTo(w - padR, y(v) + .5); ctx.stroke();
      ctx.fillText(Math.round(v).toLocaleString(), w - padR + 6, y(v) + 4);
    }
    sessions.forEach((s, i) => {
      ctx.fillStyle = css(s.pnl >= 0 ? "--up" : "--down");
      const x0 = padL + i * bw + bw * 0.18, top = Math.min(y(0), y(s.pnl));
      ctx.fillRect(x0, top, Math.max(2, bw * 0.64), Math.max(1, Math.abs(y(s.pnl) - y(0))));
    });
    ctx.fillStyle = muted; ctx.fillText(sessions[0].date.slice(5), padL, h - 5);
    if (sessions.length > 1) ctx.fillText(sessions.at(-1).date.slice(5), w - padR - 36, h - 5);
    canvas._sess = { sessions, bw, padL };
    hover(canvas, px => {
      const c = canvas._sess; if (!readout) return;
      if (px == null || !c) { readout.textContent = " "; return; }
      const s = c.sessions[Math.floor((px - c.padL) / c.bw)];
      readout.textContent = s ? `${s.date}  ${s.trades} trades  P&L ${s.pnl >= 0 ? "+" : ""}${s.pnl.toFixed(2)}` : " ";
    });
  };
})();
