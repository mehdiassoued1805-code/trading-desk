"""MetaTrader 5 demo bridge for the phone alerts (scripts/alerts.js).

Attaches to the MetaTrader 5 terminal already open and logged in on this PC (it never sees a
password) and places one market order with its stop and target. It refuses any account that is
not a demo account, every time, before anything else.

  py -3 scripts/mt5_bridge.py check                 account, demo or not, and which markets map
  py -3 scripts/mt5_bridge.py order '<json>'        {"sym", "side": 1|-1, "stopPct", "targetPct", "riskPct", "comment"}
  py -3 scripts/mt5_bridge.py selftest              the symbol matching and sizing, no terminal needed

Prints one JSON object. Needs the MetaTrader5 package (py -3 -m pip install MetaTrader5).
"""
import calendar
import json
import os
import math
import re
import sys
import time

MAGIC = 20261123  # marks the desk's 5-minute alert orders, so it never stacks a second one on a market
TREND_MAGIC = 20261124  # the 1-hour trend follower's forward test (experiment j), kept apart from the alerts
RSI2_MAGIC = 20261127   # Connors RSI(2) forward test on index CFDs (experiment w); 25-26 are the gold robots
IBS_MAGIC = 20261130    # IBS forward test (scripts/lib/ibslive.js, experiment al)
LIQ_MAGIC = 20261205    # liquidation sweep forward test on BTC/ETH (scripts/lib/liqsweeplive.js, experiment av)
DESK_MAGICS = (MAGIC, TREND_MAGIC, RSI2_MAGIC, IBS_MAGIC, LIQ_MAGIC)
MAX_PER_DAY = 5  # new trades a bot may open in one broker day (the user, Dec 4, 2026)
# Hyperliquid market -> the names brokers usually give the same thing (first match wins).
CANDIDATES = {
    "xyz:SP500": ["US500", "SPX500", "SP500", "US500CASH", "SPX"], "xyz:XYZ100": ["NAS100", "US100", "USTEC", "NDX100", "NQ100"],
    "xyz:JP225": ["JP225", "JPN225", "NIKKEI225", "JAP225"], "xyz:GOLD": ["XAUUSD", "GOLD"], "xyz:SILVER": ["XAGUSD", "SILVER"],
    "xyz:PLATINUM": ["XPTUSD", "PLATINUM"], "xyz:COPPER": ["COPPER", "XCUUSD"], "xyz:CL": ["USOIL", "WTI", "XTIUSD", "USOUSD", "CRUDEOIL"],
    "xyz:BRENTOIL": ["UKOIL", "BRENT", "XBRUSD", "UKOUSD"], "xyz:NATGAS": ["NATGAS", "XNGUSD", "NGAS"], "xyz:EUR": ["EURUSD"],
    "xyz:JPY": ["USDJPY"],  # Hyperliquid quotes it as yen per dollar (about 159), like USDJPY
    "BTC": ["BTCUSD"], "ETH": ["ETHUSD"], "SOL": ["SOLUSD"], "xyz:TSM": ["TSM"], "xyz:ASML": ["ASML"],
}


def norm(name):
    return re.sub(r"[^A-Z0-9]", "", name.upper())


def match(sym, broker_names):
    """The broker's name for a Hyperliquid market: an exact match first, else the candidate
    plus a short broker suffix (XAUUSDm, US500.cash, TSM.US). None when the broker has none.
    A name the broker itself uses (XAUUSD, DE40.c) is taken as it is."""
    if sym in broker_names:
        return sym
    names = {norm(n): n for n in broker_names}
    for c in CANDIDATES.get(sym, []):
        if c in names:
            return names[c]
    for c in CANDIDATES.get(sym, []):
        hits = sorted((k for k in names if k.startswith(c) and len(k) - len(c) <= 4), key=len)
        if hits:
            return names[hits[0]]
    return None


def lots_for(risk_money, stop_dist, tick_size, tick_value, step, vmin, vmax):
    """Lots that lose about risk_money at the stop, rounded down to the broker's step.
    0 when even the smallest lot would lose more than 1.5 times the risk."""
    loss_per_lot = stop_dist / tick_size * tick_value
    if loss_per_lot <= 0:
        return 0.0
    lots = math.floor(risk_money / loss_per_lot / step + 1e-9) * step
    if lots < vmin:
        return vmin if vmin * loss_per_lot <= 1.5 * risk_money else 0.0
    return round(min(lots, vmax), 8)


def out(**kw):
    print(json.dumps(kw))
    sys.exit(0)


def connect():
    try:
        import MetaTrader5 as mt5
    except ImportError:
        out(ok=False, reason="the MetaTrader5 Python package is not installed (py -3 -m pip install MetaTrader5)")
    # This terminal by name: the gold grid demo runs in a MetaTrader of its own, and must never be taken for this one.
    if not mt5.initialize(r"C:\Program Files\MetaTrader 5\terminal64.exe"):
        out(ok=False, reason=f"MetaTrader 5 is not open and logged in on this PC ({mt5.last_error()[1]})")
    acc = mt5.account_info()
    if acc is None:
        out(ok=False, reason="MetaTrader 5 is open but not logged in to an account")
    if acc.trade_mode != mt5.ACCOUNT_TRADE_MODE_DEMO:
        mt5.shutdown()
        out(ok=False, reason="refused: this MetaTrader account is not a demo account. The desk only trades demo accounts.")
    return mt5, acc


def check():
    mt5, acc = connect()
    names = [s.name for s in (mt5.symbols_get() or [])]
    out(ok=True, demo=True, server=acc.server, balance=acc.balance, currency=acc.currency, leverage=acc.leverage,
        markets={k: match(k, names) for k in CANDIDATES})


HALT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "risk", "halt.json")


def halted(doc, now):
    """The Risk Manager's halt (scripts/lib/deskrisk.js via live.js) while it is in force: its reason, else None."""
    if not doc or not doc.get("on"):
        return None
    until = doc.get("until", "")
    try:
        end = calendar.timegm(time.strptime(until[:19], "%Y-%m-%dT%H:%M:%S"))  # until is UTC
    except ValueError:
        return None
    return doc.get("why", "risk halt") if now < end else None


def entries_today(deals, magic, now):
    """How many trades this magic opened in the broker's day of now (server time, as deal times are)."""
    day0 = now // 86400 * 86400
    return sum(1 for d in deals if d.entry == 0 and d.magic == magic and d.time >= day0)  # 0: DEAL_ENTRY_IN


def order(req):
    try:
        with open(HALT, encoding="utf-8") as h:
            why = halted(json.load(h), time.time())
    except (OSError, ValueError):
        why = None
    if why:
        out(ok=False, reason=f"Risk Manager halt: {why}")
    side, stop_pct, target_pct = int(req["side"]), float(req["stopPct"]), float(req["targetPct"])
    risk_pct = min(float(req.get("riskPct", 1)), 2.0)  # never more than 2% of the demo balance on one trade
    magic = int(req.get("magic", MAGIC))
    if side not in (1, -1) or not (0 < stop_pct < 0.2) or not (0 <= target_pct < 0.5) or magic not in DESK_MAGICS:  # targetPct 0: no target
        out(ok=False, reason="bad order request")
    mt5, acc = connect()
    name = match(req["sym"], [s.name for s in (mt5.symbols_get() or [])])
    if not name:
        out(ok=False, reason=f"{acc.server} has no market matching {req['sym']}")
    mt5.symbol_select(name, True)
    # Several markets at once, and one trade per method on each market, but never more than max_open desk trades.
    comment, max_open = str(req.get("comment", "desk alert"))[:31], int(req.get("maxOpen", 10))
    mine = [p for p in (mt5.positions_get() or []) if p.magic == magic]
    if any(p.symbol == name and p.comment and comment.startswith(p.comment) for p in mine):
        out(ok=False, reason=f"already holding a {comment} trade on {name}")
    if len(mine) >= max_open:
        out(ok=False, reason=f"already {len(mine)} desk trades open, the limit is {max_open}")
    info = mt5.symbol_info(name)
    if info is None or info.trade_mode == mt5.SYMBOL_TRADE_MODE_DISABLED:
        out(ok=False, reason=f"{name} cannot be traded now")
    # A market just added to the terminal's list has no price for a moment (0.0): wait for a real one.
    for _ in range(30):
        tick = mt5.symbol_info_tick(name)
        if tick and tick.bid > 0 and tick.ask > 0:
            break
        time.sleep(0.1)
    else:
        out(ok=False, reason=f"no live price for {name} (market closed?)")
    day0 = tick.time // 86400 * 86400
    if entries_today(mt5.history_deals_get(day0, day0 + 2 * 86400) or [], magic, tick.time) >= MAX_PER_DAY:
        out(ok=False, reason=f"this bot already opened {MAX_PER_DAY} trades today, its daily limit")
    price = tick.ask if side > 0 else tick.bid
    min_dist = (info.trade_stops_level + 1) * info.point + (tick.ask - tick.bid)  # the broker measures a stop from the other side of the spread
    if price * stop_pct < 3 * (tick.ask - tick.bid):
        out(ok=False, reason=f"{name}'s stop is closer than 3 spreads: the spread alone would cost over a third of the risk")
    if min_dist > 2 * price * stop_pct:
        out(ok=False, reason=f"{name}'s minimum stop distance is over twice the method's stop")
    stop_dist = max(price * stop_pct, min_dist)
    sl, tp = round(price - side * stop_dist, info.digits), (round(price + side * price * target_pct, info.digits) if target_pct else 0.0)
    tick_value = getattr(info, "trade_tick_value_loss", 0) or info.trade_tick_value
    lots = lots_for(acc.balance * risk_pct / 100, stop_dist, info.trade_tick_size, tick_value, info.volume_step, info.volume_min, info.volume_max)
    if not lots:
        out(ok=False, reason=f"the smallest {name} lot risks too much for {risk_pct}% of the balance with this stop")
    # One trade never ties up more than 30% of the free margin (some contracts, like TenTrade's "Ethereum",
    # need 20 times the margin of a similar one), so the other markets can still trade: smaller, never refused for size alone.
    order_type = mt5.ORDER_TYPE_BUY if side > 0 else mt5.ORDER_TYPE_SELL
    margin = mt5.order_calc_margin(order_type, name, 1.0, price) or 0
    if margin > 0:
        fit = math.floor(acc.margin_free * 0.3 / margin / info.volume_step + 1e-9) * info.volume_step
        if fit < info.volume_min:
            out(ok=False, reason=f"not enough free margin for {name}: one lot needs {margin:.0f} {acc.currency}, {acc.margin_free:.0f} is free")
        lots = round(min(lots, fit), 8)
    filling =mt5.ORDER_FILLING_FOK if info.filling_mode & 1 else mt5.ORDER_FILLING_IOC if info.filling_mode & 2 else mt5.ORDER_FILLING_RETURN
    r = mt5.order_send({"action": mt5.TRADE_ACTION_DEAL, "symbol": name, "volume": lots, "type": order_type,
                        "price": price, "sl": sl, "tp": tp, "deviation": 20, "magic": magic, "comment": comment,
                        "type_time": mt5.ORDER_TIME_GTC, "type_filling": filling})
    mt5.shutdown()
    if r is not None and r.retcode == mt5.TRADE_RETCODE_CLIENT_DISABLES_AT:
        out(ok=False, reason="Algo Trading is off in MetaTrader 5: click the Algo Trading button in its toolbar so it turns green")
    if r is None or r.retcode != mt5.TRADE_RETCODE_DONE:
        out(ok=False, reason=f"{name} order rejected: {r.comment if r else mt5.last_error()[1]} ({r.retcode if r else '-'})")
    out(ok=True, symbol=name, lots=r.volume, price=r.price or price, sl=sl, tp=tp, ticket=r.order, server=acc.server)


def bars(req):
    """5-minute bars from the broker for Hyperliquid market names, times in UTC seconds:
    {"syms": [...], "count": N}. Markets the broker lacks are left out."""
    mt5, acc = connect()
    names, count, found, ticks = [s.name for s in (mt5.symbols_get() or [])], min(int(req.get("count", 1500)), 1000000), {}, []  # Max bars in chart is Unlimited since Nov 30; the terminal still returns only what it holds
    for sym in req["syms"]:
        name = match(sym, names)
        if not name or not mt5.symbol_select(name, True):
            continue
        tf = {"M1": mt5.TIMEFRAME_M1, "M5": mt5.TIMEFRAME_M5, "M15": mt5.TIMEFRAME_M15, "M30": mt5.TIMEFRAME_M30, "H1": mt5.TIMEFRAME_H1, "H4": mt5.TIMEFRAME_H4, "D1": mt5.TIMEFRAME_D1}[req.get("tf", "M5")]
        r = mt5.copy_rates_from_pos(name, tf, 0, count)
        if r is None or not len(r):
            continue
        t = mt5.symbol_info_tick(name)
        if t and t.time:
            ticks.append(t.time)
        point = mt5.symbol_info(name).point  # the 7th column is the bar's spread in price, the cost of a round trip
        found[sym] = {"name": name, "bars": [[int(x["time"]), float(x["open"]), float(x["high"]), float(x["low"]), float(x["close"]), float(x["tick_volume"]), float(x["spread"]) * point] for x in r]}
    common = mt5.terminal_info().commondata_path
    mt5.shutdown()
    # Bar times are the broker server's clock. The newest tick (BTC trades all week) shows its offset from UTC.
    off = round((max(ticks) - time.time()) / 1800) * 1800 if ticks else 0
    for v in found.values():
        for b in v["bars"]:
            b[0] -= off
    out(ok=True, server=acc.server, offset=off, common=common, markets=found)


def offset_of(mt5, names):
    """Seconds the broker server's clock runs ahead of UTC, from the newest tick (BTC trades all week)."""
    ticks = [t.time for n in names if mt5.symbol_select(n, True) and (t := mt5.symbol_info_tick(n)) and t.time]
    return round((max(ticks) - time.time()) / 1800) * 1800 if ticks else 0


def positions(req):
    """One magic's open trades and those closed in the last 60 days, times in UTC: {"magic"}."""
    mt5, acc = connect()
    magic, mine = int(req.get("magic", MAGIC)), [p for p in (mt5.positions_get() or []) if p.magic == int(req.get("magic", MAGIC))]
    off = offset_of(mt5, ["BTCUSD"] + [p.symbol for p in mine])
    now = int(time.time()) + off
    deals = mt5.history_deals_get(now - 60 * 86400, now + 3600) or []
    ins = {d.position_id for d in deals if d.magic == magic and d.entry == 0}
    mt5.shutdown()
    out(ok=True, open=[{"ticket": p.ticket, "symbol": p.symbol, "side": 1 if p.type == 0 else -1, "price": p.price_open, "sl": p.sl, "time": p.time - off, "profit": p.profit} for p in mine],
        closed=[{"ticket": d.position_id, "symbol": d.symbol, "profit": round(d.profit + d.swap + d.commission, 2), "price": d.price, "time": d.time - off} for d in deals if d.entry == 1 and d.position_id in ins])


def trail(req):
    """Moves stops, {"magic", "stops": {ticket: sl}}: only ever tighter. A stop the price has already crossed
    closes the trade at the market, as the tested rule exits on the first bar that touches it."""
    mt5, acc = connect()
    magic, res = int(req.get("magic", TREND_MAGIC)), {}
    for ticket, sl in req["stops"].items():
        p = next(iter(mt5.positions_get(ticket=int(ticket)) or []), None)
        if not p or p.magic != magic:
            res[ticket] = "not open"
            continue
        info, tick, side = mt5.symbol_info(p.symbol), mt5.symbol_info_tick(p.symbol), 1 if p.type == 0 else -1
        sl, now = round(float(sl), info.digits), tick.bid if side > 0 else tick.ask
        if p.sl and (sl - p.sl) * side <= 0:
            res[ticket] = "not tighter"
        elif (now - sl) * side <= 0:
            filling = mt5.ORDER_FILLING_FOK if info.filling_mode & 1 else mt5.ORDER_FILLING_IOC if info.filling_mode & 2 else mt5.ORDER_FILLING_RETURN
            r = mt5.order_send({"action": mt5.TRADE_ACTION_DEAL, "symbol": p.symbol, "volume": p.volume, "position": p.ticket, "price": now, "deviation": 20, "magic": magic,
                                "type": mt5.ORDER_TYPE_SELL if side > 0 else mt5.ORDER_TYPE_BUY, "comment": "trailing stop crossed", "type_time": mt5.ORDER_TIME_GTC, "type_filling": filling})
            res[ticket] = "closed" if r and r.retcode == mt5.TRADE_RETCODE_DONE else f"close rejected: {r.comment if r else mt5.last_error()[1]}"
        elif (now - sl) * side <= (info.trade_stops_level + 1) * info.point:
            res[ticket] = "too close to the price for the broker"
        else:
            r = mt5.order_send({"action": mt5.TRADE_ACTION_SLTP, "position": p.ticket, "symbol": p.symbol, "sl": sl, "tp": p.tp, "magic": magic})
            res[ticket] = "moved" if r and r.retcode == mt5.TRADE_RETCODE_DONE else f"rejected: {r.comment if r else mt5.last_error()[1]}"
    mt5.shutdown()
    out(ok=True, results=res)


def close(req):
    """Closes trades at the market, {"magic", "tickets": [...]}: only that magic's, on a demo account."""
    mt5, acc = connect()
    magic, res = int(req["magic"]), {}
    if magic not in DESK_MAGICS:
        out(ok=False, reason="not a desk magic")
    for ticket in req["tickets"]:
        p = next(iter(mt5.positions_get(ticket=int(ticket)) or []), None)
        if not p or p.magic != magic:
            res[str(ticket)] = "not open"
            continue
        info, tick, side = mt5.symbol_info(p.symbol), mt5.symbol_info_tick(p.symbol), 1 if p.type == 0 else -1
        if not tick or tick.bid <= 0:
            res[str(ticket)] = "no live price (market closed?)"
            continue
        filling = mt5.ORDER_FILLING_FOK if info.filling_mode & 1 else mt5.ORDER_FILLING_IOC if info.filling_mode & 2 else mt5.ORDER_FILLING_RETURN
        r = mt5.order_send({"action": mt5.TRADE_ACTION_DEAL, "symbol": p.symbol, "volume": p.volume, "position": p.ticket, "price": tick.bid if side > 0 else tick.ask, "deviation": 20,
                            "magic": magic, "type": mt5.ORDER_TYPE_SELL if side > 0 else mt5.ORDER_TYPE_BUY, "comment": "desk rule exit", "type_time": mt5.ORDER_TIME_GTC, "type_filling": filling})
        res[str(ticket)] = f"closed at {r.price}" if r and r.retcode == mt5.TRADE_RETCODE_DONE else f"rejected: {r.comment if r else mt5.last_error()[1]}"
    mt5.shutdown()
    out(ok=True, results=res)


def install():
    """Copies mt5/TradingDesk.mq5 (indicator) and mt5/TradingDeskCharts.mq5 (chart opener) into this
    terminal's MQL5 folder and compiles them with its MetaEditor. Neither of them trades."""
    import os, shutil, subprocess
    mt5, acc = connect()
    t = mt5.terminal_info()
    mt5.shutdown()
    src, res = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "mt5"), {}
    for f, sub in (("TradingDesk.mq5", "Indicators"), ("TradingDeskCharts.mq5", "Experts"), ("VwapBands.mq5", "Indicators"), ("HourlyBreakout.mq5", "Experts")):
        dst = os.path.join(t.data_path, "MQL5", sub, f)
        ex5, log = dst[:-4] + ".ex5", dst[:-4] + ".log"
        shutil.copyfile(os.path.join(src, f), dst)
        if os.path.exists(ex5):
            os.remove(ex5)  # so a failed compile cannot leave an old version looking current
        subprocess.run([os.path.join(t.path, "metaeditor64.exe"), f"/compile:{dst}", f"/log:{log}"], timeout=120)
        text = open(log, encoding="utf-16", errors="replace").read() if os.path.exists(log) else "no log"
        res[f] = {"compiled": os.path.exists(ex5), "log": [l.strip() for l in text.splitlines() if re.search(r"error|warning|result", l, re.I)][-10:]}
    out(ok=all(r["compiled"] for r in res.values()), files=res)


def selftest():
    assert match("xyz:GOLD", ["EURUSD", "XAUUSDm", "GOLD.x"]) == "XAUUSDm", "a short suffix is fine"
    assert match("DE40.c", ["DE40.c", "DE40.ecn"]) == "DE40.c", "a broker name is taken as it is"
    assert match("xyz:SP500", ["US500.cash", "US30"]) == "US500.cash"
    assert match("xyz:TSM", ["TSM.US", "TSMC.US"]) == "TSM.US"
    assert match("xyz:SKHX", ["XAUUSD"]) is None and match("xyz:EUR", ["EURUSDFUTURE2026"]) is None
    # 1% of 10,000 with a 2.00 stop on 0.01-tick, 1-per-tick lots: 100 / 200 per lot = 0.5 lots.
    assert lots_for(100, 2.0, 0.01, 1.0, 0.01, 0.01, 50) == 0.5
    assert lots_for(100, 2.0, 0.01, 1.0, 1.0, 1.0, 50) == 0.0, "1 lot would lose 200, twice the risk"
    assert lots_for(100, 2.0, 0.01, 1.0, 1.0, 0.6, 50) == 0.6, "the minimum lot, at 1.2 times the risk, is allowed"
    assert halted({"on": True, "why": "x", "until": "2999-01-01T00:00:00.000Z"}, time.time()) == "x"
    assert halted({"on": True, "why": "x", "until": "2000-01-01T00:00:00.000Z"}, time.time()) is None, "an old halt has expired"
    assert halted({"on": False}, time.time()) is None and halted(None, time.time()) is None
    from types import SimpleNamespace as D
    day = [D(entry=0, magic=TREND_MAGIC, time=86400 * 10 + h) for h in (5, 6, 7)] + [D(entry=1, magic=TREND_MAGIC, time=86400 * 10 + 8), D(entry=0, magic=TREND_MAGIC, time=86400 * 9), D(entry=0, magic=RSI2_MAGIC, time=86400 * 10)]
    assert entries_today(day, TREND_MAGIC, 86400 * 10 + 100) == 3, "only today's entries of this magic count"
    out(ok=True, selftest="passed")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "check":
        check()
    elif cmd == "order" and len(sys.argv) > 2:
        order(json.loads(sys.argv[2]))
    elif cmd == "bars" and len(sys.argv) > 2:
        bars(json.loads(sys.argv[2]))
    elif cmd == "positions":
        positions(json.loads(sys.argv[2]) if len(sys.argv) > 2 else {})
    elif cmd == "trail" and len(sys.argv) > 2:
        trail(json.loads(sys.argv[2]))
    elif cmd == "close" and len(sys.argv) > 2:
        close(json.loads(sys.argv[2]))
    elif cmd == "install":
        install()
    elif cmd == "selftest":
        selftest()
    else:
        out(ok=False, reason=__doc__.strip().splitlines()[0])
