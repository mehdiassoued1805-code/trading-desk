# Read only: the gold demo's tick history (last quote of each second) and bars, for experiments o, p and q.
#   py -3 scripts/gold_ticks.py [days] [symbol]     writes data/futures/<symbol>_1s.bin: rows of server time (uint32), bid, ask (float32)
#   py -3 scripts/gold_ticks.py bars                writes data/futures/XAUUSD_M15.json: [time, open, high, low, close] rows
#   py -3 scripts/gold_ticks.py old                 writes data/futures/XAUUSD_H1_old.json: 1-hour bars before Nov 20, 2023
import json, os, sys, datetime as d
import numpy as np, MetaTrader5 as mt5
DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "futures")
assert mt5.initialize(os.environ["MT5_GOLD_PATH"], portable=True), mt5.last_error()
a = mt5.account_info(); assert a.login == int(os.environ["MT5_GOLD_LOGIN"]) and a.trade_mode == mt5.ACCOUNT_TRADE_MODE_DEMO, "wrong account"
today = d.datetime.now(d.timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
if sys.argv[1:] in (["bars"], ["old"]):
    old, by = sys.argv[1] == "old", {}
    end = d.datetime(2023, 11, 20, tzinfo=d.timezone.utc) if old else today
    for k in range(5100 if old else 1100, 0, -10): # whole days only, in pieces: one long request hangs
        s = end - d.timedelta(days=k)
        b = mt5.copy_rates_range("XAUUSD", mt5.TIMEFRAME_H1 if old else mt5.TIMEFRAME_M15, s, min(end, s + d.timedelta(days=10)) - d.timedelta(seconds=1))
        for x in b if b is not None else []: by[int(x["time"])] = [int(x["time"])] + [round(float(x[c]), 2) for c in ("open", "high", "low", "close")]
    s = mt5.symbol_info("XAUUSD"); mt5.shutdown()
    json.dump({"symbol": "XAUUSD", "swapLong": s.swap_long, "swapShort": s.swap_short, "swapMode": s.swap_mode, "bars": [by[t] for t in sorted(by)]}, open(os.path.join(DIR, "XAUUSD_H1_old.json" if old else "XAUUSD_M15.json"), "w"))
    t = sorted(by); print(len(t), "bars", d.datetime.fromtimestamp(t[0], d.timezone.utc), d.datetime.fromtimestamp(t[-1], d.timezone.utc), "swap", s.swap_long, s.swap_short, "mode", s.swap_mode)
    sys.exit()
days, sym, rows = int(sys.argv[1]) if len(sys.argv) > 1 else 60, sys.argv[2] if len(sys.argv) > 2 else "XAUUSD", []
for k in range(days, 0, -1): # whole days only
    s = today - d.timedelta(days=k)
    t = mt5.copy_ticks_range(sym, s, s + d.timedelta(days=1) - d.timedelta(milliseconds=1), mt5.COPY_TICKS_INFO)
    if t is None or not len(t): continue
    t = t[(t["bid"] > 0) & (t["ask"] >= t["bid"])]
    last = np.append(t["time"][1:] != t["time"][:-1], True)
    rows.append(np.rec.fromarrays([t["time"][last], t["bid"][last], t["ask"][last]], dtype=[("t", "<u4"), ("b", "<f4"), ("a", "<f4")]))
    print(s.date(), len(t), int(last.sum()), "spread %.3f" % float((t["ask"] - t["bid"]).mean()), flush=True)
mt5.shutdown()
np.concatenate(rows).tofile(os.path.join(DIR, f"{sym}_1s.bin"))
