// node desktop/tool.js dev    run the app from this repository
// node desktop/tool.js dist   build TradingDesk.exe and its installer
// Electron and the build tools are installed in %LOCALAPPDATA%\TradingDesk-build, so
// a synced folder never has to sync them. The build output is in its dist\ folder.
const { execSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const HERE = __dirname, ROOT = path.join(HERE, "..");
const BUILD = path.join(process.env.LOCALAPPDATA, "TradingDesk-build");
fs.mkdirSync(BUILD, { recursive: true });
for (const f of ["package.json", "main.js", "icon.png"]) fs.copyFileSync(path.join(HERE, f), path.join(BUILD, f));
const EXE = path.join(BUILD, "node_modules", "electron", "dist", "electron.exe");
if (!fs.existsSync(path.join(BUILD, "node_modules", "electron-builder"))) execSync("npm install --no-audit --no-fund", { cwd: BUILD, stdio: "inherit" });
if (!fs.existsSync(EXE)) execSync("node node_modules/electron/install.js", { cwd: BUILD, stdio: "inherit" }); // npm can skip Electron's own download step

if (process.argv[2] === "dist") {
  // Only code ships. Books, price history, keys and logs stay on this PC.
  const E = path.join(BUILD, "engine");
  fs.rmSync(E, { recursive: true, force: true });
  for (const d of ["scripts", "src", "live", "app", "dist"]) fs.cpSync(path.join(ROOT, d), path.join(E, d), { recursive: true });
  execSync("npx electron-builder --win nsis", { cwd: BUILD, stdio: "inherit" });
} else {
  spawn(EXE, [HERE, ...process.argv.slice(3)], { detached: true, stdio: "ignore" }).unref();
}
