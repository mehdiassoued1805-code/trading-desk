// Experiment m: the gold grid robot closed the way the user closed it by hand on Nov 24: the full
// size (a $3 move is all the money), out as soon as the whole round is green by 10% (or 20%) of the
// money; with no stop, as by hand, or cut at a 30% loss. Data and rules as in experiment l.
//   node scripts/experiments.js m
// The four hand-made closes that prompted it (+$138.62 on $100) all came while gold rose 6 dollars in
// twelve minutes, so they are not used as evidence here.
const fs = require("node:fs");
const path = require("node:path");
const E = require("./experiments");
const Q = require("./experiment-quick");
const FILE = path.join(__dirname, "..", "data", "futures", "GC_1m.json");
// The live robot's eight buys take 40 seconds, less than one bar: here they are one buy at the bar's open.
const BASE = { start: 100, spread: 0.24, wipe: 3, buys: 1, goal: 1e9 };
const VARIANTS = [[0.1, 1], [0.2, 1], [0.1, 0.3], [0.2, 0.3]].flatMap(([target, stop]) => [1, -1].map(side => ({ id: `${side > 0 ? "buy" : "sell"}|green by ${target * 100}%, ${stop === 1 ? "no stop" : `stop ${stop * 100}%`}`, rules: { ...BASE, target, stop, side }, minutes: 1e9 })));

E.EXPERIMENTS.m = {
  name: "The gold robot closed by hand: out when the whole round is green",
  hypothesis: "Closing the full-size round as soon as it is green by 10% or 20% of the money, as the user did by hand, makes the average round positive after the spread.",
  rule: "One-minute GC=F bars, each day from $100, rounds one after the other. A round buys the full size (a $3 move with all of it open is the balance) at the bar's open and closes at a profit of 10% (or 20%) of the balance; with no stop it runs until that or a wipe, with the 30% stop it is cut there. No new round that day after a 10% loss. Spread $0.24 an ounce. Bought and, mirrored, sold. The path inside a bar is taken both ways.",
  metric: "Average round as a share of the balance, with the day as the independent unit (bootstrap 95% interval).",
  threshold: "Pass only if the interval is above 0 with the bad end of each bar first.",
  trials: () => VARIANTS.map(v => v.id),
  run(trials) {
    if (!fs.existsSync(FILE)) return { skipped: "no one-minute gold bars: run node scripts/experiment-grid.js --fetch first" };
    return Q.run(trials, JSON.parse(fs.readFileSync(FILE, "utf8")).bars, VARIANTS);
  },
};
module.exports = { VARIANTS };
