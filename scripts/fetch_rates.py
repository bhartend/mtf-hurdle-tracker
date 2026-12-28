"""Check Dhan's live MTF flat-slab interest rate table and update data/rates.json.

Fetches https://dhan.co/margin-trading-facility/, extracts the slab table
("Amount Funded by Dhan" / "Interest Rate (p.a.)"), compares paid slabs against
the latest entry in data/rates.json:
  - Always updates `lastChecked` (IST timestamp) when a valid table is parsed.
  - Appends a NEW entry to `history` (with today's IST date as `effectiveFrom`)
    ONLY when slab rates or thresholds actually changed.
  - Preserves any leading promotional micro-slab (e.g. maxFunded <= 500 at 0.00%)
    from the previous entry if the live table begins at the main retail slab.
  - Leaves data/rates.json completely untouched on network or parse errors.
"""

from __future__ import annotations

import json
import re
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import requests
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parent.parent
RATES_FILE = ROOT / "data" / "rates.json"
DHAN_URL = "https://dhan.co/margin-trading-facility/"
IST = ZoneInfo("Asia/Kolkata")
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
}


def now_ist() -> datetime:
    return datetime.now(IST)


def format_ist_timestamp(dt: datetime | None = None) -> str:
    return (dt or now_ist()).strftime("%Y-%m-%d %H:%M IST")


def format_ist_date(dt: datetime | None = None) -> str:
    return (dt or now_ist()).strftime("%Y-%m-%d")


def parse_inr_amount(text: str) -> int | None:
    """Extract upper bound numeric INR value from a slab range string."""
    cleaned = text.replace(",", "").strip()
    # Look for "to ₹ 1000000" / "upto ₹ 500000"
    nums = re.findall(r"(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)", cleaned, flags=re.IGNORECASE)
    if not nums:
        return None
    # Upper bound is the last number in the cell
    val = float(nums[-1])
    if val <= 0:
        return None
    return int(round(val))


def parse_percentage(text: str) -> float | None:
    match = re.search(r"(\d+(?:\.\d+)?)\s*%", text)
    if not match:
        return None
    val = float(match.group(1))
    if 0 <= val <= 100:
        return round(val, 2)
    return None


def parse_dhan_slabs(html: str) -> list[dict]:
    """Parse Dhan's MTF slab table into normalized slab dicts."""
    soup = BeautifulSoup(html, "html.parser")
    candidates: list[list[dict]] = []

    for table in soup.find_all("table"):
        table_text = table.get_text(" ", strip=True).lower()
        if "amount funded" not in table_text or "interest rate" not in table_text:
            continue

        rows = table.find_all("tr")
        parsed_rows: list[tuple[str, int | None, float]] = []

        for tr in rows:
            cells = [c.get_text(" ", strip=True) for c in tr.find_all(["th", "td"])]
            if len(cells) < 2:
                continue
            joined = " ".join(cells).lower()
            if "interest rate" in joined and "amount funded" in joined:
                continue

            # Expected shapes:
            #   ["1", "Upto ₹ 5,00,000", "12.49%"]
            #   ["₹ 5,00,000.01 to ₹ 10,00,000", "13.49%"]
            amount_cell = None
            rate_cell = None
            for cell in cells:
                if "%" in cell and rate_cell is None:
                    rate_cell = cell
                elif ("₹" in cell or "upto" in cell.lower() or "above" in cell.lower() or "to" in cell.lower()) and amount_cell is None:
                    if re.search(r"\d", cell):
                        amount_cell = cell

            if not amount_cell or not rate_cell:
                continue

            annual_rate = parse_percentage(rate_cell)
            if annual_rate is None:
                continue

            is_open_ended = bool(re.search(r"\b(above|over|more\s+than)\b|\+", amount_cell, flags=re.IGNORECASE))
            upper = None if is_open_ended else parse_inr_amount(amount_cell)
            if not is_open_ended and upper is None:
                continue

            parsed_rows.append((amount_cell, upper, annual_rate))

        if len(parsed_rows) >= 2:
            # Treat highest tier (>= 1 Cr, e.g. 5 Cr cap on marketing page) as open-ended `null`
            slabs: list[dict] = []
            for idx, (_raw, upper, annual_rate) in enumerate(parsed_rows):
                max_funded = None if (idx == len(parsed_rows) - 1 and (upper is None or upper >= 10_000_000)) else upper
                slabs.append({
                    "maxFunded": max_funded,
                    "annualRate": round(annual_rate, 2),
                    "dailyRate": round(annual_rate / 365.0, 4),
                })
            candidates.append(slabs)

    if candidates:
        # Prefer the table with strictly ascending maxFunded (excluding final None)
        for slabs in candidates:
            bounds = [s["maxFunded"] for s in slabs if s["maxFunded"] is not None]
            if bounds == sorted(bounds) and len(set(bounds)) == len(bounds):
                return slabs
        return candidates[0]

    # Secondary regex fallback over plain visible text
    plain = soup.get_text(" ", strip=True)
    fallback_pattern = re.compile(
        r"(?:upto|up\s+to)?\s*₹?\s*([\d,]+(?:\.\d+)?)\s*(?:to\s*₹?\s*([\d,]+(?:\.\d+)?))?\s*(\d+\.\d{1,2})\s*%",
        flags=re.IGNORECASE,
    )
    hits: list[dict] = []
    for m in fallback_pattern.finditer(plain):
        lo_str, hi_str, rate_str = m.groups()
        bound_str = hi_str or lo_str
        bound = int(round(float(bound_str.replace(",", ""))))
        rate = round(float(rate_str), 2)
        if bound >= 100000 and 5.0 <= rate <= 30.0:
            hits.append({
                "maxFunded": bound,
                "annualRate": rate,
                "dailyRate": round(rate / 365.0, 4),
            })

    # Deduplicate by bound preserving order
    dedup: dict[int, dict] = {}
    for s in hits:
        if s["maxFunded"] not in dedup:
            dedup[s["maxFunded"]] = s
    ordered = sorted(dedup.values(), key=lambda x: x["maxFunded"])
    if len(ordered) >= 3:
        if ordered[-1]["maxFunded"] >= 10_000_000:
            ordered[-1]["maxFunded"] = None
        return ordered

    return []


def canonical_paid_slabs(slabs: list[dict]) -> list[tuple[int | None, float]]:
    """Compare slabs ignoring any optional <= 500 promotional micro-slab."""
    return [
        (s.get("maxFunded"), round(float(s.get("annualRate", 0)), 2))
        for s in slabs
        if s.get("maxFunded") is None or s["maxFunded"] > 500
    ]


def merge_with_promo_slab(new_slabs: list[dict], prev_slabs: list[dict]) -> list[dict]:
    """Preserve existing micro-slab (<= 500) and dailyRate rounding conventions when unchanged."""
    merged: list[dict] = []
    has_micro = any(s.get("maxFunded") is not None and s["maxFunded"] <= 500 for s in new_slabs)
    if not has_micro:
        for ps in prev_slabs:
            if ps.get("maxFunded") is not None and ps["maxFunded"] <= 500:
                merged.append(dict(ps))
    for ns in new_slabs:
        merged.append({
            "maxFunded": ns["maxFunded"],
            "annualRate": round(float(ns["annualRate"]), 2),
            "dailyRate": round(float(ns["dailyRate"]), 4),
        })
    return merged


def fetch_html(url: str) -> str:
    resp = requests.get(url, headers=HEADERS, timeout=20)
    resp.raise_for_status()
    return resp.text


def main() -> int:
    if not RATES_FILE.exists():
        print(f"[warn] {RATES_FILE} not found; aborting without changes.", file=sys.stderr)
        return 0

    try:
        rates_data = json.loads(RATES_FILE.read_text(encoding="utf-8"))
    except Exception as exc:
        print(f"[warn] Could not parse {RATES_FILE}: {exc}. Leaving untouched.", file=sys.stderr)
        return 0

    dhan = rates_data.get("dhan")
    if not isinstance(dhan, dict) or not isinstance(dhan.get("history"), list) or not dhan["history"]:
        print("[warn] Invalid dhan history structure in rates.json. Leaving untouched.", file=sys.stderr)
        return 0

    try:
        html = fetch_html(DHAN_URL)
    except Exception as exc:
        print(f"[warn] Failed to fetch {DHAN_URL}: {exc}. Leaving rates.json untouched.", file=sys.stderr)
        return 0

    fetched_slabs = parse_dhan_slabs(html)
    if len(fetched_slabs) < 2:
        print("[warn] Could not reliably parse Dhan MTF slab table (layout may have changed). Leaving rates.json untouched.", file=sys.stderr)
        return 0

    latest_entry = sorted(dhan["history"], key=lambda e: str(e.get("effectiveFrom", "")))[-1]
    prev_slabs = latest_entry.get("slabs", [])

    changed = canonical_paid_slabs(fetched_slabs) != canonical_paid_slabs(prev_slabs)
    checked_ts = format_ist_timestamp()
    today_date = format_ist_date()

    dhan["lastChecked"] = checked_ts
    if changed:
        new_slabs = merge_with_promo_slab(fetched_slabs, prev_slabs)
        # Replace if an entry for today already exists; otherwise append
        dhan["history"] = [e for e in dhan["history"] if e.get("effectiveFrom") != today_date]
        dhan["history"].append({
            "effectiveFrom": today_date,
            "slabs": new_slabs,
        })
        dhan["history"].sort(key=lambda e: str(e.get("effectiveFrom", "")))
        print(f"[info] Dhan MTF slab change detected! Appended effectiveFrom={today_date}: {new_slabs}")
    else:
        print(f"[info] Dhan MTF slabs unchanged ({len(fetched_slabs)} paid slabs verified). Refreshed lastChecked={checked_ts}.")

    RATES_FILE.write_text(json.dumps(rates_data, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
