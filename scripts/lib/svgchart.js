// Small SVG charts for the Obsidian vault. Obsidian shows .svg files embedded with
// ![[file.svg]] without any plugin. Colors follow the vault's trading-desk theme.
const C = { fg: "#dde5ee", muted: "#8494a7", line: "#223040", panel: "#11171f", up: "#3fbf8f", down: "#ef6a5e", accent: "#5ab8f0" };
const SERIES = ["#5ab8f0", "#b496f0", "#f0b45a", "#3fbf8f", "#ef6a5e", "#5ae0e0", "#f07ab4", "#a7c957", "#dde5ee"];
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmt = v => `${v < 0 ? "−" : v > 0 ? "+" : ""}${Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 2 })}`;
const text = (x, y, s, o = {}) => `<text x="${x}" y="${y}" fill="${o.fill || C.muted}" font-size="${o.size || 12}" text-anchor="${o.anchor || "start"}"${o.bold ? ' font-weight="600"' : ""}>${esc(s)}</text>`;
function frame(w, h, title, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="Segoe UI, Inter, sans-serif">` +
    `<rect width="${w}" height="${h}" rx="12" fill="${C.panel}" stroke="${C.line}"/>${text(18, 28, title, { fill: C.fg, size: 15, bold: true })}${body}</svg>\n`;
}

// Horizontal bars around zero: rows [{label, value, note?}], unit like "€" or "$".
function bars(title, rows, unit, { signed = true } = {}) {
  const w = 760, rowH = 30, top = 48, h = top + rows.length * rowH + 18, x0 = 190;
  // Leave room on the right for the longest value text (about 6.6 px a character at 12 px).
  const x1 = w - 30 - Math.max(80, ...rows.map(r => (String(Math.round(r.value)).length + 4 + unit.length + (r.note ? r.note.length + 3 : 0)) * 6.6));
  const max = Math.max(1e-9, ...rows.map(r => Math.abs(r.value))), zero = rows.some(r => r.value < 0) && rows.some(r => r.value > 0) ? (x0 + x1) / 2 : rows.some(r => r.value < 0) ? x1 : x0;
  const span = zero === (x0 + x1) / 2 ? (x1 - x0) / 2 : x1 - x0;
  let b = `<line x1="${zero}" y1="${top - 6}" x2="${zero}" y2="${h - 12}" stroke="${C.line}"/>`;
  rows.forEach((r, i) => {
    const y = top + i * rowH, len = Math.abs(r.value) / max * span, x = r.value >= 0 ? zero : zero - len;
    const col = r.color || (signed ? (r.value >= 0 ? C.up : C.down) : C.accent), shown = signed ? fmt(r.value) : r.value.toLocaleString("en-US");
    b += text(18, y + 17, r.label, { fill: C.fg }) + `<rect x="${x}" y="${y + 5}" width="${Math.max(1, len)}" height="${rowH - 12}" rx="4" fill="${col}" opacity=".9"/>` +
      text(w - 18, y + 17, `${shown}${unit ? ` ${unit}` : ""}${r.note ? ` · ${r.note}` : ""}`, { anchor: "end", fill: col });
  });
  return frame(w, h, title, b);
}

// Lines over time: series [{name, points: [[x, y]]}], x and y numbers; xLabel(x) for ticks.
function lines(title, series, { xLabel = String, unit = "", zeroLine = false, signed = zeroLine, ticks = 5 } = {}) {
  const w = 760, h = 300, L = 70, R = w - 20, T = 50, B = h - 34, rowsOfLegend = series.length > 1 ? Math.ceil(series.length / 4) : 0;
  const num = v => signed ? fmt(v) : v.toLocaleString("en-US", { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 2 });
  const pts = series.flatMap(s => s.points);
  if (!pts.length) return null;
  let [xa, xb] = [Math.min(...pts.map(p => p[0])), Math.max(...pts.map(p => p[0]))], [ya, yb] = [Math.min(...pts.map(p => p[1])), Math.max(...pts.map(p => p[1]))];
  if (zeroLine) { ya = Math.min(ya, 0); yb = Math.max(yb, 0); }
  if (xa === xb) xb = xa + 1; if (ya === yb) { ya -= 1; yb += 1; }
  const pad = (yb - ya) * 0.08; ya -= pad; yb += pad;
  const X = x => L + (x - xa) / (xb - xa) * (R - L), Y = y => B - (y - ya) / (yb - ya) * (B - T);
  let b = "";
  for (let k = 0; k <= 4; k++) { const v = ya + (yb - ya) * k / 4; b += `<line x1="${L}" y1="${Y(v)}" x2="${R}" y2="${Y(v)}" stroke="${C.line}" stroke-dasharray="${k ? "3 4" : ""}"/>` + text(L - 8, Y(v) + 4, `${num(v)}${unit}`, { anchor: "end", size: 11 }); }
  if (zeroLine) b += `<line x1="${L}" y1="${Y(0)}" x2="${R}" y2="${Y(0)}" stroke="${C.muted}" opacity=".5"/>`;
  const n = Math.max(1, Math.min(ticks, Math.round(xb - xa) || 1));
  for (let k = 0; k <= n; k++) { const x = xa + (xb - xa) * k / n; b += text(X(x), B + 18, xLabel(x), { anchor: k === 0 ? "start" : k === n ? "end" : "middle", size: 11 }); }
  series.forEach((s, i) => {
    const col = s.color || SERIES[i % SERIES.length], d = s.points.map((p, j) => `${j ? "L" : "M"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join("");
    b += `<path d="${d}" fill="none" stroke="${col}" stroke-width="2.2" stroke-linejoin="round"/>`;
    for (const m of s.marks || []) b += `<circle cx="${X(m[0])}" cy="${Y(m[1])}" r="4.5" fill="${m[2] || col}" stroke="${C.panel}" stroke-width="1.5"/>`;
    if (series.length > 1) { const lx = L + (i % 4) * 170, ly = h + 12 + Math.floor(i / 4) * 18; b += `<rect x="${lx}" y="${ly - 9}" width="12" height="4" rx="2" fill="${col}"/>` + text(lx + 18, ly - 3, s.name, { size: 11, fill: C.fg }); }
  });
  return frame(w, h + rowsOfLegend * 18 + (rowsOfLegend ? 6 : 0), title, b);
}

// Trades as bars from entry to exit: rows [{label, from, to, value}] in minutes after the open.
function timeline(title, rows, { end = 390, unit = "€" } = {}) {
  const w = 760, rowH = 26, top = 56, h = top + rows.length * rowH + 34, L = 150, R = w - 90;
  const X = m => L + Math.min(end, Math.max(0, m)) / end * (R - L);
  let b = "";
  for (let m = 0; m <= end; m += 60) b += `<line x1="${X(m)}" y1="${top - 8}" x2="${X(m)}" y2="${h - 28}" stroke="${C.line}" stroke-dasharray="3 4"/>` + text(X(m), h - 12, `+${m / 60}h`, { anchor: "middle", size: 11 });
  rows.forEach((r, i) => {
    const y = top + i * rowH, col = r.value >= 0 ? C.up : C.down;
    b += text(18, y + 15, r.label, { fill: C.fg, size: 12 }) + `<rect x="${X(r.from)}" y="${y + 4}" width="${Math.max(3, X(r.to) - X(r.from))}" height="${rowH - 10}" rx="4" fill="${col}" opacity=".85"/>` +
      text(w - 18, y + 15, `${fmt(r.value)} ${unit}`, { anchor: "end", fill: col, size: 12 });
  });
  return frame(w, h, title, b);
}

module.exports = { bars, lines, timeline, fmt };
