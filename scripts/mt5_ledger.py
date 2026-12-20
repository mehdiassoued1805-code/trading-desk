"""Read-only ledger of one MetaTrader 5 demo terminal, for the bot registry (scripts/lib/bots.js).

  py -3 scripts/mt5_ledger.py main [days]     the alerts' terminal (C:\\Program Files\\MetaTrader 5)
  py -3 scripts/mt5_ledger.py gold [days]     the gold robots' portable terminal (path in MT5_GOLD_PATH)
  py -3 scripts/mt5_ledger.py selftest        the deal grouping, no terminal needed

Prints one JSON object: the account, every open position and every trade closed in the last `days`
(default 45), each with the magic number of the robot that opened it. It never sends an order,
refuses a real account, and never starts a terminal that is closed (starting the gold terminal
would start its robots). Times are UTC seconds.
"""
import glob
import json
import os
import re
import subprocess
import sys
import time

TERMINALS = {"main": (r"C:\Program Files\MetaTrader 5\terminal64.exe", False),
             "gold": (os.environ.get("MT5_GOLD_PATH", ""), True)}
EXIT = {0: "hand (desktop)", 1: "hand (phone)", 2: "hand (web)", 3: "robot", 4: "stop loss", 5: "take profit", 6: "stop out"}  # DEAL_REASON_*


def out(**kw):
    print(json.dumps(kw))
    sys.exit(0)


def running(path):
    r = subprocess.run(["powershell", "-NoProfile", "-Command", "(Get-Process terminal64 -ErrorAction SilentlyContinue).Path"],
                       capture_output=True, text=True, timeout=30)
    return path.lower() in r.stdout.lower()


def trades(deals, off):
    """Closed trades from deal rows: the opening deal gives the robot (magic), side and time;
    the closing deals give the money. A trade whose opening deal is outside the window is left out."""
    by = {}
    for d in deals:
        by.setdefault(d["position_id"], []).append(d)
    res = []
    for pid, ds in by.items():
        ins = [d for d in ds if d["entry"] == 0]
        outs = [d for d in ds if d["entry"] in (1, 3)]
        if not ins or not outs:
            continue
        a, z = ins[0], max(outs, key=lambda d: d["time"])
        res.append({"ticket": pid, "symbol": a["symbol"], "magic": a["magic"], "side": 1 if a["type"] == 0 else -1, "volume": a["volume"],
                    "open": a["time"] - off, "close": z["time"] - off, "priceIn": a["price"], "priceOut": z["price"],
                    "profit": round(sum(d["profit"] + d["swap"] + d["commission"] for d in outs) + a["commission"], 2),
                    "comment": a["comment"], "closedBy": "hand" if z["magic"] == 0 and a["magic"] != 0 else "robot",
                    "exit": EXIT.get(z.get("reason"), "other")})
    return sorted(res, key=lambda t: t["close"])


STARTED = re.compile(r"MetaTrader 5 x64 build \d+ started")
JOURNAL = re.compile(r"expert (\S+) \(([^,]+),(\w+)\) (loaded successfully|removed)")


def stamp(fname, clock):
    """Local epoch seconds of a log line: the file is named by local date, the line holds the local time."""
    return int(time.mktime(time.strptime(os.path.basename(fname)[:8] + " " + clock[:8], "%Y%m%d %H:%M:%S")))


def experts(files, own):
    """Robots attached now, from the terminal journal (oldest file first): name, chart, since when, and the
    last line each robot printed itself (MQL5 logs), which is how it reports its own state."""
    on = {}
    for f, lines in files:
        for ln in lines:
            p = ln.split("\t")
            if len(p) >= 5 and STARTED.search(p[4]):
                on = {}  # a fresh start loads every robot again
            m = JOURNAL.search(p[-1]) if len(p) >= 5 else None
            if not m:
                continue
            key = (m[1], m[2], m[3])
            if m[4] == "removed":
                on.pop(key, None)
            else:
                on[key] = stamp(f, p[2])
    last = {}
    for f, lines in own:
        for ln in lines:
            p = ln.split("\t")
            if len(p) >= 5:
                last[p[3].split(" (")[0]] = {"at": stamp(f, p[2]), "say": p[4].strip()[:160]}
    return [{"name": k[0], "symbol": k[1], "tf": k[2], "since": t, "last": last.get(k[0])} for k, t in sorted(on.items())]


def logs(folder, n):
    """The newest n daily logs of a folder (UTF-16), oldest first, as (file, lines)."""
    fs = sorted(glob.glob(os.path.join(folder, "2*.log")))[-n:]
    res = []
    for f in fs:
        try:
            with open(f, encoding="utf-16", errors="replace") as h:
                res.append((f, h.read().splitlines()))
        except OSError:
            pass
    return res


def ledger(name, days):
    path, portable = TERMINALS[name]
    if not running(path):
        out(ok=False, terminal=name, reason="that MetaTrader is not open (it is never started from here)")
    import MetaTrader5 as mt5
    if not mt5.initialize(path, portable=portable):
        out(ok=False, terminal=name, reason=f"could not attach to MetaTrader: {mt5.last_error()[1]}")
    acc = mt5.account_info()
    if acc is None or acc.trade_mode != mt5.ACCOUNT_TRADE_MODE_DEMO:
        mt5.shutdown()
        out(ok=False, terminal=name, reason="refused: not a demo account")
    ticks = [t.time for n in ("BTCUSD", "XAUUSD", "XAUUSD.cnt", "XAUUSD.ecn") if mt5.symbol_info(n) and (t := mt5.symbol_info_tick(n)) and t.time]
    off = round((max(ticks) - time.time()) / 1800) * 1800 if ticks else 0  # the server clock's lead over UTC
    now = int(time.time()) + off
    deals = [d._asdict() for d in (mt5.history_deals_get(now - days * 86400, now + 3600) or [])]
    pos = [{"ticket": p.ticket, "symbol": p.symbol, "magic": p.magic, "side": 1 if p.type == 0 else -1, "volume": p.volume, "price": p.price_open,
            "sl": p.sl, "tp": p.tp, "profit": round(p.profit + p.swap, 2), "time": p.time - off, "comment": p.comment,
            "atStop": at_stop(p, mt5.symbol_info(p.symbol))} for p in (mt5.positions_get() or [])]
    info = mt5.terminal_info()
    mt5.shutdown()
    data = info.data_path if info else ""
    eas = experts(logs(os.path.join(data, "logs"), 7), logs(os.path.join(data, "MQL5", "Logs"), 1)) if data else []
    out(ok=True, terminal=name, login=acc.login, server=acc.server, balance=acc.balance, equity=acc.equity, currency=acc.currency,
        margin=acc.margin, marginFree=acc.margin_free, marginLevel=acc.margin_level, algo=bool(info and info.trade_allowed),
        offset=off, open=pos, closed=trades(deals, off), experts=eas)


def at_stop(p, si):
    """Money the position makes (negative: loses) from its entry to its stop; None without a stop."""
    if not p.sl or not si or not si.trade_tick_size:
        return None
    side = 1 if p.type == 0 else -1
    return round((p.sl - p.price_open) * side / si.trade_tick_size * si.trade_tick_value * p.volume, 2)


def selftest():
    d = lambda **k: {"position_id": 1, "symbol": "XAUUSD", "magic": 7, "type": 0, "volume": 0.1, "time": 100, "price": 2000.0,
                     "profit": 0.0, "swap": 0.0, "commission": 0.0, "comment": "x", "entry": 0, **k}
    t = trades([d(), d(entry=1, type=1, time=160, price=2010.0, profit=12.5, swap=-0.5, magic=0, reason=1)], 3600)
    assert len(t) == 1 and t[0]["profit"] == 12.0 and t[0]["magic"] == 7 and t[0]["side"] == 1 and t[0]["open"] == 100 - 3600
    assert t[0]["exit"] == "hand (phone)"
    assert t[0]["closedBy"] == "hand", "an exit deal with magic 0 was closed by hand or by phone"
    assert trades([d(entry=1)], 0) == [], "no opening deal in the window: left out"
    j = ["A	0	10:00:00.000	Experts	expert GoldTrend (XAUUSD.cnt,H1) loaded successfully",
         "B	0	10:05:00.000	Experts	expert GoldGrid (XAUUSD,M1) loaded successfully",
         "C	0	11:00:00.000	Experts	expert GoldGrid (XAUUSD,M1) removed"]
    own = ["D	0	12:00:00.000	GoldTrend (XAUUSD.cnt,H1)	GoldTrend: waiting for a breakout"]
    e = experts([("x/20261130.log", ["Z	0	09:00:00.000	Experts	expert GoldGrid (XAUUSD,H1) loaded successfully"]), ("x/20261201.log", ["S	0	09:59:00.000	Terminal	MetaTrader 5 x64 build 6328 started for MetaQuotes Ltd."] + j)],
                [("x/20261201.log", own)])
    assert [x["name"] for x in e] == ["GoldTrend"], "a removed robot, or one from before a restart, is no longer attached"
    assert e[0]["tf"] == "H1" and e[0]["last"]["say"] == "GoldTrend: waiting for a breakout"
    out(ok=True, selftest="passed")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "selftest":
        selftest()
    elif cmd in TERMINALS:
        ledger(cmd, int(sys.argv[2]) if len(sys.argv) > 2 else 45)
    else:
        out(ok=False, reason=__doc__.strip().splitlines()[0])
