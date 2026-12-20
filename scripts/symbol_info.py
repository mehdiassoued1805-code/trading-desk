"""Read-only: the main demo terminal's stock CFDs with their overnight swap, for experiment ad.
  py -3 scripts/symbol_info.py        prints {"ok", "symbols": {name: {group, swap_mode, swap_long, point, contract}}}
Never trades and refuses a real account like the bridge does."""
import json
import MetaTrader5 as mt5

if not mt5.initialize(r"C:\Program Files\MetaTrader 5\terminal64.exe"):
    print(json.dumps({"ok": False, "reason": f"MetaTrader 5 did not start: {mt5.last_error()}"})); raise SystemExit
acc = mt5.account_info()
if acc is None or acc.trade_mode != mt5.ACCOUNT_TRADE_MODE_DEMO:
    print(json.dumps({"ok": False, "reason": "refused: not a demo account"})); raise SystemExit
out = {}
for s in mt5.symbols_get() or []:
    group = s.path.split("\\")[0]
    if group in ("US Stocks", "EU Stocks"):
        out[s.name] = {"group": group, "swap_mode": s.swap_mode, "swap_long": s.swap_long, "point": s.point, "contract": s.trade_contract_size}
print(json.dumps({"ok": True, "symbols": out}))
