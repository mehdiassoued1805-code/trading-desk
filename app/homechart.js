// Home price chart with five looks: candles, Heikin-Ashi, OHLC bars, line, area.
// Bars are [label, open, high, low, close, volume]; plotted by index.
(function () {
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  const heikinAshi = bars => {
    const out = [];
    bars.forEach((b, i) => {
      const c = (b[1] + b[2] + b[3] + b[4]) / 4, o = i ? (out[i - 1][1] + out[i - 1][4]) / 2 : (b[1] + b[4]) / 2;
      out.push([b[0], o, Math.max(b[2], o, c), Math.min(b[3], o, c), c, b[5]]);
    });
    return out;
  };

  window.drawPriceChart = (canvas, { bars: raw, type = "candles", reveal = 1, readout, height = 300 }) => {
    const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = height;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); canvas.style.height = h + "px";
    const ctx = canvas.getContext("2d"); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    const muted = css("--muted"), line = css("--line"), up = css("--up"), down = css("--down"), acc = css("--accent"), font = css("--mono");
    ctx.font = `11px ${font}`;
    if (!raw?.length) { ctx.fillStyle = muted; ctx.fillText("Waiting for prices…", 12, 24); return; }
    const bars = type === "heikin" ? heikinAshi(raw) : raw;
    const padL = 6, padR = 70, padT = 10, padB = 22;
    const lo0 = Math.min(...bars.map(b => b[3])), hi0 = Math.max(...bars.map(b => b[2])), pad = (hi0 - lo0) * 0.06 || 1;
    const lo = lo0 - pad, hi = hi0 + pad, cw = (w - padL - padR) / bars.length;
    const x = i => padL + (i + 0.5) * cw, y = v => padT + (hi - v) / (hi - lo) * (h - padT - padB);
    const raw10 = (hi - lo) / 5, mag = 10 ** Math.floor(Math.log10(raw10)), step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(s => s >= raw10);
    const dec = step < 0.01 ? 4 : step < 1 ? 2 : step < 10 ? 1 : 0;
    ctx.strokeStyle = line; ctx.fillStyle = muted;
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) { ctx.beginPath(); ctx.moveTo(padL, y(v) + .5); ctx.lineTo(w - padR, y(v) + .5); ctx.stroke(); ctx.fillText(v.toFixed(dec), w - padR + 6, y(v) + 4); }
    const every = Math.max(1, Math.round(bars.length / 6));
    for (let i = 0; i < bars.length; i += every) ctx.fillText(String(bars[i][0]), x(i) - 16, h - 6);

    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, padL + (w - padL - padR) * Math.max(0, Math.min(1, reveal)), h); ctx.clip();
    if (type === "line" || type === "area") {
      const last = bars.at(-1)[4] >= bars[0][4] ? up : down;
      ctx.beginPath(); bars.forEach((b, i) => (i ? ctx.lineTo(x(i), y(b[4])) : ctx.moveTo(x(i), y(b[4]))));
      ctx.strokeStyle = type === "line" ? acc : last; ctx.lineWidth = 2; ctx.stroke();
      if (type === "area") {
        ctx.lineTo(x(bars.length - 1), h - padB); ctx.lineTo(x(0), h - padB); ctx.closePath();
        const g = ctx.createLinearGradient(0, padT, 0, h - padB); g.addColorStop(0, last); g.addColorStop(1, "transparent");
        ctx.globalAlpha = 0.28; ctx.fillStyle = g; ctx.fill(); ctx.globalAlpha = 1;
      }
    } else {
      bars.forEach((b, i) => {
        const c = b[4] >= b[1] ? up : down; ctx.strokeStyle = c; ctx.fillStyle = c; ctx.lineWidth = type === "ohlc" ? 1.4 : 1;
        ctx.beginPath(); ctx.moveTo(x(i), y(b[2])); ctx.lineTo(x(i), y(b[3])); ctx.stroke();
        if (type === "ohlc") {
          const t = Math.max(2, cw * 0.35);
          ctx.beginPath(); ctx.moveTo(x(i) - t, y(b[1])); ctx.lineTo(x(i), y(b[1])); ctx.moveTo(x(i), y(b[4])); ctx.lineTo(x(i) + t, y(b[4])); ctx.stroke();
        } else ctx.fillRect(x(i) - Math.max(1, cw * .32), y(Math.max(b[1], b[4])), Math.max(2, cw * .64), Math.max(1, Math.abs(y(b[1]) - y(b[4]))));
      });
    }
    ctx.restore();
    // Last price tag on the axis.
    const lp = raw.at(-1)[4];
    ctx.fillStyle = acc; ctx.fillRect(w - padR + 2, y(lp) - 8, padR - 4, 16);
    ctx.fillStyle = css("--bg"); ctx.fillText(lp.toFixed(dec), w - padR + 6, y(lp) + 4);
    canvas._p = { bars: raw, x, cw, padL };
    if (!canvas._hov) {
      canvas._hov = true;
      canvas.addEventListener("mousemove", e => {
        const p = canvas._p, r = canvas.getBoundingClientRect(), b = p.bars[Math.floor((e.clientX - r.left - p.padL) / p.cw)];
        if (b && readout) readout.textContent = `${b[0]}  O ${b[1]}  H ${b[2]}  L ${b[3]}  C ${b[4]}`;
      });
    }
  };
})();
