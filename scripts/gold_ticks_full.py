# Read only: every tick of the demo broker's ECN gold, for experiment s (GoldScalper).
#   py -3 scripts/gold_ticks_full.py [days]   writes %LOCALAPPDATA%\trading-desk-ticks\XAUUSD.ecn\<day>.bin
# One file a whole broker day: rows of time in ms since that day's start (uint32), bid, ask (float32). Days already there are kept.
import os, sys, datetime as d
import numpy as np, MetaTrader5 as mt5
SYM = "XAUUSD.ecn"
DIR = os.path.join(os.environ["LOCALAPPDATA"], "trading-desk-ticks", SYM)
os.makedirs(DIR, exist_ok=True)
assert mt5.initialize(os.environ["MT5_GOLD_PATH"], portable=True), mt5.last_error()
a = mt5.account_info(); assert a.login == int(os.environ["MT5_GOLD_LOGIN"]) and a.trade_mode == mt5.ACCOUNT_TRADE_MODE_DEMO, "wrong account"
today = d.datetime.now(d.timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
for k in range(1, (int(sys.argv[1]) if len(sys.argv) > 1 else 80) + 1):
    s = today - d.timedelta(days=k); out = os.path.join(DIR, f"{s.date()}.bin")
    if s.weekday() >= 5 or os.path.exists(out): continue
    t = mt5.copy_ticks_range(SYM, s, s + d.timedelta(days=1) - d.timedelta(milliseconds=1), mt5.COPY_TICKS_INFO)
    if t is None or not len(t): print(s.date(), "none", mt5.last_error(), flush=True); continue
    t = t[(t["bid"] > 0) & (t["ask"] >= t["bid"])]
    np.rec.fromarrays([t["time_msc"] - int(s.timestamp() * 1000), t["bid"], t["ask"]], dtype=[("t", "<u4"), ("b", "<f4"), ("a", "<f4")]).tofile(out)
    print(s.date(), len(t), "spread %.3f" % float((t["ask"] - t["bid"]).mean()), flush=True)
mt5.shutdown()
