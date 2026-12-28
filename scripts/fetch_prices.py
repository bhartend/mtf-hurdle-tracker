"""Fetch latest NSE equity prices in batches via yfinance for MTF Hurdle Tracker.

Decouples live prices from data/positions.json by fetching the full universe in
data/nse_symbols.json (plus any extra tickers in data/positions.json), retrying
missed tickers in smaller batches, preserving prior prices on transient lookup
failures, and writing a compact minified data/prices.json with an IST timestamp.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd
import yfinance as yf

ROOT = Path(__file__).resolve().parent.parent
SYMBOLS_FILE = ROOT / "data" / "nse_symbols.json"
POSITIONS_FILE = ROOT / "data" / "positions.json"
PRICES_FILE = ROOT / "data" / "prices.json"
IST = ZoneInfo("Asia/Kolkata")
BATCH_SIZE = 200
RETRY_BATCH_SIZE = 50


def normalize_symbol(raw: object) -> str:
    text = str(raw or "").strip().upper()
    for prefix in ("NSE:", "BSE:"):
        if text.startswith(prefix):
            text = text[len(prefix):].strip()
    return "".join(text.split())


def to_yahoo_ticker(symbol: str) -> str:
    if symbol.endswith(".NS") or symbol.endswith(".BO"):
        return symbol
    return f"{symbol}.NS"


def load_symbols(nse_path: Path, positions_path: Path) -> list[str]:
    symbols: set[str] = set()

    if nse_path.exists():
        try:
            raw_nse = json.loads(nse_path.read_text(encoding="utf-8"))
            if isinstance(raw_nse, list):
                for entry in raw_nse:
                    if isinstance(entry, dict):
                        sym = normalize_symbol(entry.get("symbol"))
                    else:
                        sym = normalize_symbol(entry)
                    if sym:
                        symbols.add(sym)
        except Exception as exc:
            print(f"[warn] Could not read {nse_path.name}: {exc}", file=sys.stderr)
    else:
        print(f"[warn] NSE symbols file not found: {nse_path}", file=sys.stderr)

    if positions_path.exists():
        try:
            data = json.loads(positions_path.read_text(encoding="utf-8"))
            raw_positions = data if isinstance(data, list) else data.get("positions", [])
            if isinstance(raw_positions, list):
                for entry in raw_positions:
                    if isinstance(entry, dict):
                        sym = normalize_symbol(entry.get("symbol"))
                        if sym:
                            symbols.add(sym)
        except Exception as exc:
            print(f"[warn] Could not read {positions_path.name}: {exc}", file=sys.stderr)

    return sorted(symbols)


def load_previous_prices(path: Path) -> tuple[str | None, dict[str, float]]:
    if not path.exists():
        return None, {}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        print(f"[warn] Could not parse existing {path.name}: {exc}", file=sys.stderr)
        return None, {}

    if not isinstance(payload, dict):
        return None, {}

    last_updated = payload.get("lastUpdated")
    raw_prices = payload.get("prices", {})
    cleaned: dict[str, float] = {}
    if isinstance(raw_prices, dict):
        for k, v in raw_prices.items():
            sym = normalize_symbol(k)
            try:
                num = float(v)
            except (TypeError, ValueError):
                continue
            if sym and math.isfinite(num) and num > 0:
                cleaned[sym] = round(num, 2)
    return (str(last_updated) if last_updated else None), cleaned


def extract_last_close_from_series(series) -> float | None:
    if series is None or getattr(series, "empty", True):
        return None
    clean = series.dropna()
    if clean.empty:
        return None
    try:
        val = float(clean.iloc[-1])
    except (TypeError, ValueError):
        return None
    if math.isfinite(val) and val > 0:
        return round(val, 2)
    return None


def chunked(items: list[str], size: int) -> list[list[str]]:
    return [items[i:i + size] for i in range(0, len(items), size)]


def fetch_batch(symbols: list[str]) -> dict[str, float]:
    if not symbols:
        return {}
    yahoo_map = {sym: to_yahoo_ticker(sym) for sym in symbols}
    tickers = list(yahoo_map.values())

    try:
        df = yf.download(
            tickers=tickers,
            period="5d",
            interval="1d",
            group_by="ticker",
            threads=True,
            progress=False,
            auto_adjust=False,
        )
    except Exception as exc:
        print(f"[warn] Batch download failed ({len(symbols)} tickers): {exc}", file=sys.stderr)
        return {}

    if df is None or getattr(df, "empty", True):
        return {}

    found: dict[str, float] = {}
    is_multi = isinstance(df.columns, pd.MultiIndex)

    if is_multi:
        level0 = set(df.columns.get_level_values(0))
        level1 = set(df.columns.get_level_values(1))
        for sym, ysym in yahoo_map.items():
            series = None
            if ysym in level0:
                sub = df[ysym]
                if "Close" in sub.columns:
                    series = sub["Close"]
            elif "Close" in level0 and ysym in level1:
                series = df["Close"][ysym]
            price = extract_last_close_from_series(series)
            if price is not None:
                found[sym] = price
    elif len(symbols) == 1 and "Close" in df.columns:
        price = extract_last_close_from_series(df["Close"])
        if price is not None:
            found[symbols[0]] = price

    return found


def current_ist_timestamp() -> str:
    return datetime.now(IST).strftime("%Y-%m-%d %H:%M IST")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Update compact data/prices.json from yfinance for the full NSE universe."
    )
    parser.add_argument(
        "--force-timestamp",
        action="store_true",
        help="Write updated IST timestamp even if no price values changed.",
    )
    args = parser.parse_args()

    symbols = load_symbols(SYMBOLS_FILE, POSITIONS_FILE)
    prev_updated, prev_prices = load_previous_prices(PRICES_FILE)

    if not symbols:
        print("[warn] No symbols found in nse_symbols.json or positions.json. Keeping existing prices.json.")
        return 0

    print(f"[info] Fetching {len(symbols)} NSE symbol(s) in batches of {BATCH_SIZE} at {current_ist_timestamp()}...")
    fetched: dict[str, float] = {}
    batches = chunked(symbols, BATCH_SIZE)
    for idx, batch in enumerate(batches, start=1):
        batch_prices = fetch_batch(batch)
        fetched.update(batch_prices)
        print(f"  [batch {idx:>2}/{len(batches)}] {len(batch_prices):>3}/{len(batch)} quoted")
        if idx < len(batches):
            time.sleep(0.5)

    # Retry tickers that returned no data in pass 1 using smaller batches
    missed = [sym for sym in symbols if sym not in fetched]
    if missed:
        print(f"[info] Retrying {len(missed)} unquoted symbol(s) in batches of {RETRY_BATCH_SIZE}...")
        time.sleep(1.5)
        for batch in chunked(missed, RETRY_BATCH_SIZE):
            fetched.update(fetch_batch(batch))

    updated_prices: dict[str, float] = {}
    preserved_count = 0
    missing_count = 0

    for sym in symbols:
        if sym in fetched:
            updated_prices[sym] = fetched[sym]
        elif sym in prev_prices:
            updated_prices[sym] = round(prev_prices[sym], 2)
            preserved_count += 1
        else:
            missing_count += 1

    # Retain any extra previously-stored symbols not in nse_symbols.json
    for sym, price in prev_prices.items():
        if sym not in updated_prices:
            updated_prices[sym] = round(price, 2)

    ordered_prices = {k: updated_prices[k] for k in sorted(updated_prices)}
    print(
        f"[summary] total={len(ordered_prices)}, fetched={len(fetched)}, "
        f"preserved={preserved_count}, missing={missing_count}"
    )

    if len(fetched) == 0 and prev_prices:
        print("[warn] Zero quotes fetched this run; preserving existing data/prices.json.", file=sys.stderr)
        return 0

    prices_changed = ordered_prices != prev_prices
    if not prices_changed and prev_updated and not args.force_timestamp:
        print("[info] Prices unchanged; leaving data/prices.json untouched.")
        return 0

    payload = {
        "lastUpdated": current_ist_timestamp(),
        "prices": ordered_prices,
    }
    PRICES_FILE.parent.mkdir(parents=True, exist_ok=True)
    # Compact minified JSON keeps ~2,400 NSE quotes around ~45 KB (~14 KB gzipped)
    compact = json.dumps(payload, separators=(",", ":")) + "\n"
    PRICES_FILE.write_text(compact, encoding="utf-8")
    display_path = PRICES_FILE.relative_to(ROOT) if PRICES_FILE.is_relative_to(ROOT) else PRICES_FILE
    print(f"[info] Wrote {display_path} ({len(compact)} bytes, lastUpdated={payload['lastUpdated']}).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
