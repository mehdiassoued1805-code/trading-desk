// Safe local storage. Writes go to a temp file and are renamed into place, so a
// crash or a reader in another process never sees half a file. The previous copy
// stays beside it as <file>.bak, which readJson falls back to.
const fs = require("node:fs");
const path = require("node:path");

function writeJson(file, value, pretty = 0) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(value, null, pretty);
  JSON.parse(text); // refuse to replace a good file with something unreadable
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
  fs.renameSync(tmp, file);
}

// Returns { value, recovered }. Throws only when neither copy can be read.
function readJson(file) {
  try { return { value: JSON.parse(fs.readFileSync(file, "utf8")), recovered: false }; }
  catch (first) {
    if (!fs.existsSync(`${file}.bak`)) throw first;
    return { value: JSON.parse(fs.readFileSync(`${file}.bak`, "utf8")), recovered: true };
  }
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

// One writer at a time across processes. A lock whose process is gone, or older
// than maxAgeMs, belongs to a crashed run and is taken over.
function withLock(file, fn, { maxAgeMs = 15 * 60 * 1000 } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    const owner = Number(fs.readFileSync(file, "utf8"));
    if (Date.now() - fs.statSync(file).mtimeMs > maxAgeMs || !alive(owner)) fs.unlinkSync(file);
  } catch { /* no lock yet */ }
  let fd;
  try { fd = fs.openSync(file, "wx"); }
  catch { return { skipped: true }; }
  try {
    fs.writeSync(fd, String(process.pid));
    return { skipped: false, result: fn() };
  } finally {
    fs.closeSync(fd);
    try { fs.unlinkSync(file); } catch { /* already gone */ }
  }
}

function appendLine(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(obj) + "\n");
}

module.exports = { writeJson, readJson, withLock, appendLine };
