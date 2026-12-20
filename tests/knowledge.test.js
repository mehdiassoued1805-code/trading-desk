const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const K = require("../scripts/lib/knowledge");

test("Knowledge: keys, tokens and passwords are blanked before a passage leaves", () => {
  const s = K.redact("groq gsk_abcdefghijklmnopqrstuvwxyz123456 and AIzaSyA1234567890abcdefghijklmnopqrstu, api_key = hunter2secret, password: correcthorse ok");
  assert.ok(!/gsk_abc|AIzaSy|hunter2|correcthorse/.test(s), s);
  assert.match(s, /groq \[hidden\]/); assert.match(s, /api_key = \[hidden\]/);
  assert.equal(K.redact("Chainlink short at 7.013, stop 7.677, 27 trades"), "Chainlink short at 7.013, stop 7.677, 27 trades");
});

test("Knowledge: a note is cut at headings, and a long table repeats its header row", () => {
  const rows = Array.from({ length: 60 }, (_, i) => `| ${i} | row number ${i} of the table |`).join("\n");
  const p = K.passages(`---\ntype: x\n---\n# One\nintro\n## Table\n| A | B |\n|---|---|\n${rows}\n## Two\nend`, 400);
  assert.equal(p[0].heading, "One"); assert.ok(!p.some(x => /type: x/.test(x.text)), "frontmatter dropped");
  const t = p.filter(x => x.heading === "Table");
  assert.ok(t.length > 2 && t.slice(1).every(x => x.text.startsWith("| A | B |\n|---|---|")));
  assert.equal(p.at(-1).heading, "Two");
});

test("Knowledge: the search finds a vault note by what is in it and names the note", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kn-")), vault = path.join(root, "vault");
  fs.mkdirSync(path.join(vault, "Bots"), { recursive: true }); fs.mkdirSync(path.join(vault, ".obsidian"));
  fs.writeFileSync(path.join(vault, "Bots", "Copy Bot.md"), "# Copy Bot\nDeleted on Dec 3 as a loser: it copied whales late.");
  fs.writeFileSync(path.join(vault, "Other.md"), "# Other\nNothing about that here.");
  fs.writeFileSync(path.join(vault, ".obsidian", "secret.md"), "# Copy Bot whales settings");
  const k = K.build({ root, vault }), hits = k.search("why was the copy bot deleted");
  assert.equal(hits[0].note, "Bots/Copy Bot"); assert.ok(!hits.some(h => /obsidian/.test(h.source)));
});
