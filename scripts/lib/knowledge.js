// Everything the "Talk to AIs" page can show a model about the project, searchable: every note in the Obsidian vault
// (agents/, not .obsidian/), the project docs and reports, what each script and engine file does (its header comment),
// and the desk's memory (standing findings, every registered trial, the bots' lessons, papers, ideas, council motions;
// scripts/lib/recall.js). Notes are cut into passages at headings (tables keep their header row), ranked with
// recall.js's BM25 and a little extra for recent dated notes, and anything that looks like a key, token or password
// is blanked before a passage can leave the machine.
//   build({ root, vault }) -> { search(query, { limit, chars }) -> [{ source, title, text, score }], overview, size, at }
//   get({ root, vault }) -> the same, rebuilt at most every 10 minutes
const fs = require("node:fs");
const path = require("node:path");
const recall = require("./recall");
const ROOT = path.join(__dirname, "..", "..");
const VAULT = process.env.VAULT_DIR || path.join(ROOT, "vault");

// Keys, tokens and passwords, blanked. shortcut: pattern-based, catches the usual key shapes, not every possible secret.
const SECRET = [/\b(sk|pk|rk|gsk|xai|ghp|gho|github_pat|hf|glpat)[-_][A-Za-z0-9_-]{16,}/g, /\bAIza[0-9A-Za-z_-]{30,}/g, /\b[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}\b/g,
  /\b(api[_-]?key|token|secret|password|passwd|pwd)\b\s*[:=]\s*["']?[^\s"'|,]{6,}/gi, /\bbearer\s+[A-Za-z0-9._~+/-]{16,}/gi, /\b[A-Fa-f0-9]{40,}\b/g, /\b[A-Za-z0-9+/]{48,}={0,2}/g];
const redact = s => SECRET.reduce((t, re) => t.replace(re, m => (/^(api|token|secret|pass|pwd)/i.test(m) ? m.replace(/([:=\s]+["']?)\S+$/, "$1[hidden]") : "[hidden]")), s);
const clean = s => s.replace(/<[^>]+>/g, "").replace(/!\[\[[^\]]*\]\]/g, "").replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2").replace(/\[\[([^\]]+)\]\]/g, "$1");

// A report page as plain text with its headings kept as Markdown headings, so it is cut like a note.
const fromHtml = h => h.replace(/<(style|script|svg)[\s\S]*?<\/\1>/gi, "").replace(/<h([1-4])[^>]*>/gi, (m, n) => "\n" + "#".repeat(+n) + " ").replace(/<\/h[1-4]>/gi, "\n")
  .replace(/<(br|p|li|tr|div)[^>]*>/gi, "\n").replace(/<\/t[dh]>/gi, " | ").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&rsquo;/g, "'").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n");

function walk(dir, ok, out = []) {
  let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of list) { const p = path.join(dir, e.name); if (e.isDirectory()) { if (!e.name.startsWith(".") && e.name !== "node_modules") walk(p, ok, out); } else if (ok(e.name)) out.push(p); }
  return out;
}

// A note as passages of about `size` characters, cut at headings; a table cut in two repeats its header row.
function passages(text, size = 1400) {
  const out = []; let cur = [], len = 0, head = "", tableHead = null;
  const flush = () => { const t = cur.join("\n").trim(); if (t) out.push({ heading: head, text: t }); cur = []; len = 0; };
  const lines = text.replace(/\r/g, "").replace(/^---\n[\s\S]*?\n---\n/, "").split("\n");
  lines.forEach((l, i) => {
    if (/^#{1,6}\s/.test(l)) { flush(); head = l.replace(/^#+\s*/, ""); tableHead = null; }
    if (/^\|[\s:|-]+\|\s*$/.test(l) && i > 0) tableHead = `${lines[i - 1]}\n${l}`;
    else if (!l.startsWith("|")) tableHead = tableHead && l.trim() ? null : tableHead;
    if (len + l.length > size && cur.length) { flush(); if (tableHead && l.startsWith("|")) { cur.push(tableHead); len = tableHead.length; } }
    cur.push(l); len += l.length + 1;
  });
  flush();
  return out;
}

const header = src => { const m = src.match(/^(?:#!.*\n)?((?:\s*\/\/.*\n)+)/); return m ? m[1].replace(/^\s*\/\/ ?/gm, "").trim() : ""; };

function build({ root = ROOT, vault = VAULT } = {}) {
  const docs = [], now = Date.now();
  // The vault, note by note.
  for (const f of walk(vault, n => n.endsWith(".md"))) {
    const rel = path.relative(vault, f).replace(/\\/g, "/"), note = rel.replace(/\.md$/, "");
    let src = "", mt = ""; try { src = fs.readFileSync(f, "utf8"); mt = fs.statSync(f).mtime.toISOString().slice(0, 16).replace("T", " "); } catch { continue; }
    const date = rel.match(/(\d{4}-\d{2}-\d{2})/), age = date ? (now - Date.parse(date[1])) / 864e5 : null;
    for (const p of passages(clean(src))) docs.push({ kind: "vault", source: `vault: ${note}, last written ${mt} UTC`, note, title: `${note}${p.heading ? ` › ${p.heading}` : ""}`, text: p.text, boost: age == null ? 1.1 : 1 + 0.4 * Math.max(0, 1 - age / 30) });
  }
  // The project's own documents.
  const docFiles = [path.join(root, "README.md"), ...walk(path.join(root, "docs"), n => n.endsWith(".md")), ...walk(path.join(root, "reports"), n => /\.(md|html)$/.test(n))];
  for (const f of docFiles) { let src = ""; try { src = fs.readFileSync(f, "utf8"); } catch { continue; } if (f.endsWith(".html")) src = fromHtml(src); const name = path.relative(path.join(root, ".."), f).replace(/\\/g, "/");
    for (const p of passages(clean(src))) docs.push({ kind: "doc", source: `doc: ${name}`, title: `${name}${p.heading ? ` › ${p.heading}` : ""}`, text: p.text, boost: 1.2 }); }
  // What each part of the code does, from its header comment.
  for (const dir of ["scripts", "scripts/lib", "src", "app", "live"]) for (const f of walk(path.join(root, dir), n => n.endsWith(".js") || n.endsWith(".py") || n.endsWith(".mq5")).filter(f => path.dirname(f) === path.join(root, dir))) {
    let src = ""; try { src = fs.readFileSync(f, "utf8").slice(0, 6000); } catch { continue; }
    const h = header(src) || (src.match(/^"""([\s\S]*?)"""/)?.[1] || "").trim(), name = `trading-desk/${dir}/${path.basename(f)}`;
    if (h) docs.push({ kind: "code", source: `code: ${name}`, title: name, text: `${name}: ${h}`.slice(0, 1800), boost: 1 });
  }
  // The desk's memory: findings, trials, lessons, papers, ideas, council.
  for (const d of recall.corpus(root)) docs.push({ kind: d.kind, source: `${d.kind}: ${d.source}`, title: d.title, text: `${d.title}${d.outcome ? ` (${d.outcome})` : ""}. ${d.text}`.slice(0, 1500), boost: d.kind === "finding" ? 1.5 : 1 });
  for (const d of docs) d.text = redact(d.text);

  const idx = recall.index(docs.map(d => ({ ...d, text: `${d.title} ${d.text}` })));
  // The best passages for a question, at most `chars` characters, at most two from one note so one huge table cannot crowd out the rest.
  function search(query, { limit = 10, chars = 9000 } = {}) {
    const hits = idx.search(query, { limit: 200, min: 1 }).map(h => ({ ...h, score: h.score * (h.boost || 1) })).sort((a, b) => b.score - a.score);
    const out = [], per = {}; let used = 0;
    for (const h of hits) {
      // two passages a note or a doc, three trial rows a question
      const key = h.note || (h.kind === "doc" ? h.source : h.title);
      if ((per[key] = (per[key] || 0) + 1) > 2 || (h.kind === "trial" && (per[" trials"] = (per[" trials"] || 0) + 1) > 3)) continue;
      const doc = docs.find(d => d.source === h.source && d.title === h.title && `${d.title} ${d.text}` === h.text) || h, text = doc.text.length > 1800 ? `${doc.text.slice(0, 1800)} …` : doc.text;
      if (used + text.length > chars) continue;
      out.push({ source: doc.source, note: doc.note || null, title: doc.title, text, score: +h.score.toFixed(2) }); used += text.length;
      if (out.length >= limit) break;
    }
    return out;
  }
  const hub = docs.filter(d => d.note === "Trading Desk/Trading Desk").map(d => d.text).join("\n\n").slice(0, 2500);
  const notes = new Set(docs.filter(d => d.note).map(d => d.note));
  return { search, overview: hub, size: docs.length, notes: notes.size, at: now };
}

let cache = null;
const get = (o = {}) => (cache && Date.now() - cache.at < 600000 ? cache : (cache = build(o)));

module.exports = { build, get, passages, redact, clean, VAULT };
