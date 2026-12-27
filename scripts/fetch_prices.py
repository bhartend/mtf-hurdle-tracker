"""Fetch latest NSE equity prices for MTF Hurdle Tracker via yfinance.

Reads unique stock symbols from data/positions.json, queries Yahoo Finance
(appending `.NS` unless the symbol already ends with `.NS` or `.BO`),
preserves prior prices if an individual ticker lookup fails, and writes
two-decimal prices with an IST timestamp to data/prices.json.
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

import yfinance as yf

ROOT = Path(__file__).resolve().parent.parent
POSITIONS_FILE = ROOT / "data" / "positions.json"
PRICES_FILE = ROOT / "data" / "prices.json"
IST = ZoneInfo("Asia/Kolkata")
MAX_RETRIES = 2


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


def load_symbols(path: Path) -> list[str]:
    if not path.exists():
        raise FileNotFoundError(f"Positions file not found: {path}")

    data = json.loads(path.read_text(encoding="utf-8"))
    raw_positions = data if isinstance(data, list) else data.get("positions", [])
    if not isinstance(raw_positions, list):
        raise ValueError("data/positions.json must contain a JSON array or {'positions': [...]}")

    seen: set[str] = set()
    symbols: list[str] = []
    for entry in raw_positions:
        if not isinstance(entry, dict):
            continue
        sym = normalize_symbol(entry.get("symbol"))
        if sym and sym not in seen:
            seen.add(sym)
            symbols.append(sym)
    return symbols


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


def extract_last_close(frame) -> float | None:
    if frame is None or getattr(frame, "empty", True):
        return None
    if "Close" not in frame.columns:
        return None
    series = frame["Close"].dropna()
    if series.empty:
        return None
    val = float(series.iloc[-1])
    if math.isfinite(val) and val > 0:
        return round(val, 2)
    return None


def fetch_single_price(yahoo_symbol: str) -> float | None:
    for attempt in range(1, MAX_RETRIES + 2):
        # Primary method: yf.Ticker().history(period="5d") (compatible with yfinance 0.2.x and 1.x)
        try:
            hist = yf.Ticker(yahoo_symbol).history(period="5d")
            price = extract_last_close(hist)
            if price is not None:
                return price
        except Exception as exc:
            print(f"[warn] {yahoo_symbol} Ticker.history attempt {attempt} failed: {exc}", file=sys.stderr)

        # Fallback method: yf.download(..., multi_level_index=False)
        try:
            try:
                dl = yf.download(
                    yahoo_symbol,
                    period="5d",
                    multi_level_index=False,
                    progress=False,
                    auto_adjust=False,
                )
            except TypeError:
                dl = yf.download(
                    yahoo_symbol,
                    period="5d",
                    progress=False,
                    auto_adjust=False,
                )
            price = extract_last_close(dl)
            if price is not None:
                return price
        except Exception as exc:
            print(f"[warn] {yahoo_symbol} yf.download attempt {attempt} failed: {exc}", file=sys.stderr)

        if attempt <= MAX_RETRIES:
            time.sleep(1.5 * attempt)

    return None


def current_ist_timestamp() -> str:
    return datetime.now(IST).strftime("%Y-%m-%d %H:%M IST")


def main() -> int:
    parser = argparse.ArgumentParser(description="Update data/prices.json from yfinance for NSE MTF holdings.")
    parser.add_argument(
        "--force-timestamp",
        action="store_true",
        help="Write updated IST timestamp even if no price values changed.",
    )
    args = parser.parse_args()

    symbols = load_symbols(POSITIONS_FILE)
    prev_updated, prev_prices = load_previous_prices(PRICES_FILE)

    if not symbols:
        print("[info] No symbols found in data/positions.json. Keeping existing prices.json.")
        return 0

    updated_prices: dict[str, float] = {}
    fetched_count = 0
    preserved_count = 0
    missing_count = 0

    print(f"[info] Fetching {len(symbols)} symbol(s) at {current_ist_timestamp()}...")
    for sym in symbols:
        yahoo_sym = to_yahoo_ticker(sym)
        price = fetch_single_price(yahoo_sym)
        if price is not None:
            updated_prices[sym] = price
            fetched_count += 1
            prev = prev_prices.get(sym)
            delta = f" (was {prev:.2f})" if prev is not None and prev != price else ""
            print(f"  [ok]   {sym:<14} ({yahoo_sym}) -> {price:.2f}{delta}")
        elif sym in prev_prices:
            updated_prices[sym] = round(prev_prices[sym], 2)
            preserved_count += 1
            print(f"  [keep] {sym:<14} ({yahoo_sym}) -> preserved {prev_prices[sym]:.2f}", file=sys.stderr)
        else:
            missing_count += 1
            print(f"  [miss] {sym:<14} ({yahoo_sym}) -> no price available (skipped)", file=sys.stderr)

    print(f"[summary] fetched={fetched_count}, preserved={preserved_count}, missing={missing_count}")

    prices_changed = updated_prices != prev_prices
    if not prices_changed and prev_updated and not args.force_timestamp:
        print("[info] Prices unchanged; leaving data/prices.json untouched.")
        return 0

    payload = {
        "lastUpdated": current_ist_timestamp(),
        "prices": updated_prices,
    }
    PRICES_FILE.parent.mkdir(parents=True, exist_ok=True)
    PRICES_FILE.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    display_path = PRICES_FILE.relative_to(ROOT) if PRICES_FILE.is_relative_to(ROOT) else PRICES_FILE
    print(f"[info] Wrote {display_path} (lastUpdated={payload['lastUpdated']}).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
