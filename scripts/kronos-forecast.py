"""Kronos daily-bar forecast for a few tickers, plus an honest walk-forward check.

  python kronos-forecast.py                      # tickers from trader/watchlist.json hits
  python kronos-forecast.py AAPL NVDA --days 5   # forecast the next 5 sessions
  python kronos-forecast.py AAPL --backtest 30   # direction hit rate over the last 30 windows

Writes trading-desk/data/kronos/forecast.json or backtest.json for vault-notes.js.
Run with the Kronos venv: %LOCALAPPDATA%\\kronos-venv\\Scripts\\python.exe
Data: Yahoo v8 chart, daily bars, free and delayed. A forecast is a model output, not advice.
"""
import argparse, datetime, json, sys, urllib.request
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "vendor" / "Kronos"))
from model import Kronos, KronosTokenizer, KronosPredictor  # noqa: E402

COLS = ["open", "high", "low", "close", "volume"]


def fetch_daily(sym):
    for host in ("query2", "query1"):
        url = f"https://{host}.finance.yahoo.com/v8/finance/chart/{sym}?range=2y&interval=1d"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            r = json.load(urllib.request.urlopen(req, timeout=20))["chart"]["result"][0]
            break
        except Exception as e:  # try the other host
            err = e
    else:
        raise RuntimeError(f"{sym}: Yahoo fetch failed ({err})")
    q = r["indicators"]["quote"][0]
    df = pd.DataFrame({c: q[c] for c in COLS})
    df["timestamps"] = pd.to_datetime(r["timestamp"], unit="s").normalize()
    return df.dropna().reset_index(drop=True)


def paths(pred, df, x_ts, y_ts, n):
    """n sampled forecast paths -> array (n, horizon) of closes."""
    out = pred.predict_batch([df] * n, [x_ts] * n, [y_ts] * n, pred_len=len(y_ts),
                             T=1.0, top_p=0.9, sample_count=1, verbose=False)
    return np.array([o["close"].to_numpy() for o in out])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("symbols", nargs="*")
    ap.add_argument("--days", type=int, default=5)
    ap.add_argument("--lookback", type=int, default=400)
    ap.add_argument("--samples", type=int, default=30)
    ap.add_argument("--backtest", type=int, default=0, help="walk-forward windows to score")
    ap.add_argument("--model", default="NeoQuasar/Kronos-small")
    a = ap.parse_args()

    syms = a.symbols
    if not syms:
        wl = json.loads((ROOT / "trader" / "watchlist.json").read_text())
        syms = [h["symbol"] for h in wl["hits"]]
    if not syms:
        sys.exit("No symbols given and no hits in trader/watchlist.json.")

    tok = KronosTokenizer.from_pretrained("NeoQuasar/Kronos-Tokenizer-base")
    pred = KronosPredictor(Kronos.from_pretrained(a.model), tok, max_context=512)
    print(f"Model {a.model}, lookback {a.lookback} daily bars, {a.samples} paths, horizon {a.days} sessions.")

    rows = []
    for sym in syms:
        df = fetch_daily(sym)
        if len(df) < a.lookback + a.days + a.backtest:
            print(f"{sym}: only {len(df)} bars, skipped"); continue

        if a.backtest:
            hits, n = 0, 0
            for k in range(a.backtest, 0, -1):  # windows ending k*days bars before the last bar
                end = len(df) - k * a.days
                x = df.iloc[end - a.lookback:end]
                y = df.iloc[end:end + a.days]
                p = np.median(paths(pred, x[COLS], x["timestamps"], y["timestamps"], 10)[:, -1])
                last = x["close"].iloc[-1]
                hits += (p > last) == (y["close"].iloc[-1] > last); n += 1
            up = (df["close"].diff(a.days).iloc[-a.backtest * a.days::a.days] > 0).mean()
            print(f"{sym}: direction right {hits}/{n} ({hits/n:.0%}) over {n} non-overlapping "
                  f"{a.days}-session windows; 'always up' would be {up:.0%}.")
            rows.append({"symbol": sym, "right": int(hits), "windows": n, "always_up": round(float(up), 2)})
            continue

        x = df.iloc[-a.lookback:]
        # shortcut: business days ignore NYSE holidays; fine for a 1-2 week horizon
        y_ts = pd.Series(pd.bdate_range(x["timestamps"].iloc[-1], periods=a.days + 1)[1:])
        P = paths(pred, x[COLS], x["timestamps"], y_ts, a.samples)
        last, end = x["close"].iloc[-1], P[:, -1]
        lo, med, hi = np.percentile(end, [10, 50, 90])
        print(f"{sym}: last close {last:.2f} ({x['timestamps'].iloc[-1]:%Y-%m-%d}) -> "
              f"{y_ts.iloc[-1]:%Y-%m-%d} median {med:.2f} ({med/last-1:+.1%}), "
              f"10-90% band {lo:.2f} to {hi:.2f}, {np.mean(end > last):.0%} of paths above last close")
        rows.append({"symbol": sym, "last": round(float(last), 2), "last_date": f"{x['timestamps'].iloc[-1]:%Y-%m-%d}",
                     "target_date": f"{y_ts.iloc[-1]:%Y-%m-%d}", "median": round(float(med), 2),
                     "p10": round(float(lo), 2), "p90": round(float(hi), 2), "up_share": round(float(np.mean(end > last)), 2)})

    out = ROOT / "trading-desk" / "data" / "kronos" / ("backtest.json" if a.backtest else "forecast.json")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"created_at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
                               "model": a.model, "lookback": a.lookback, "horizon": a.days,
                               "samples": 10 if a.backtest else a.samples, "rows": rows}, indent=2))
    print(f"Wrote {out.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
