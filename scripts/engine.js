// The engine: runs the live desk, the Copy Bot and the alerts with no window, and restarts
// each one 30 seconds after a crash. It replaces the VBS loops, with no fixed paths.
//   node scripts/engine.js
// A child that exits with code 0 found its port taken (already running) or was stopped
// by the user, so it is not restarted. When nothing is left to run, this process ends.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const control = require("./lib/control");

const ROOT = path.join(__dirname, "..");
const RESTART_MS = 30000;
const JOBS = [
  { name: "desk", script: "scripts/live.js", log: "data/live.log" },
  { name: "copy", script: "scripts/copy-desk.js", log: "data/copy.log" }, // the paper Copy Bot and its phone page, port 8125
  { name: "alerts", script: "scripts/alerts.js", log: "data/alerts.log" }, // new strategy setups to Telegram, every 5 minutes
];
const kids = new Map();

const restart = (code, stopped) => code !== 0 && !stopped;
const say = text => console.log(`${new Date().toLocaleString()} ${text}`);

function start(job) {
  if (control.state().stopped) return;
  const file = path.join(ROOT, job.log);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // A log held open by another program must not stop the job: it runs without one.
  let out = "ignore";
  try { out = fs.openSync(file, "a"); } catch (e) { say(`${job.name}: log is in use by another program, running without it (${e.code})`); }
  const child = spawn(process.execPath, [job.script], { cwd: ROOT, stdio: ["ignore", out, out], windowsHide: true });
  if (out !== "ignore") fs.closeSync(out);
  kids.set(job.name, child);
  say(`${job.name} started, pid ${child.pid}`);
  child.on("error", e => say(`${job.name} could not start: ${e.message}`));
  child.on("exit", code => {
    kids.delete(job.name);
    say(`${job.name} exited with code ${code}${restart(code, control.state().stopped) ? ", restarting in 30 seconds" : ""}`);
    if (restart(code, control.state().stopped)) setTimeout(() => start(job), RESTART_MS);
  });
}

if (require.main === module) {
  control.set({ stopped: false }, "engine start", "engine");
  say(`Engine supervisor started, pid ${process.pid}`);
  JOBS.forEach(start);
  // "Stop engine" reaches the desk; this passes it on to everything else.
  setInterval(() => { if (control.state().stopped) for (const k of kids.values()) k.kill(); }, 3000).unref();
}

module.exports = { restart };
