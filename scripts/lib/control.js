// Local control for the desktop app: pause new entries, resume, stop the engine.
// The engine enforces these; the app only asks. A request must carry the token from
// data/live/control.token, a file only this Windows user's programs can read, so a web
// page or another PC cannot press the buttons. Every use is written to audit.jsonl.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { writeJson, readJson, appendLine } = require("./store");

const DIR = path.join(__dirname, "..", "..", "data", "live");
const TOKEN = path.join(DIR, "control.token"), STATE = path.join(DIR, "control.json"), AUDIT = path.join(DIR, "audit.jsonl");

function token() {
  try { const t = fs.readFileSync(TOKEN, "utf8").trim(); if (t.length >= 32) return t; } catch { /* first use */ }
  const t = crypto.randomBytes(32).toString("hex");
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(TOKEN, t);
  return t;
}

const matches = (given, real) => {
  const a = Buffer.from(String(given || "")), b = Buffer.from(real);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const authorized = req => req.method === "POST" && matches(req.headers["x-td-token"], token());

const state = () => { try { return { paused: false, stopped: false, ...readJson(STATE).value }; } catch { return { paused: false, stopped: false }; } };
function set(patch, action, by = "desktop app") {
  const s = { ...state(), ...patch, at: new Date().toISOString() };
  writeJson(STATE, s, 1);
  appendLine(AUDIT, { at: s.at, action, by });
  return s;
}

module.exports = { token, matches, authorized, state, set };
