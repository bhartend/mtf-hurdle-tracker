# MTF Hurdle Tracker

A self-updating, single-page Bloomberg-style dark terminal for Indian equity swing traders using **Margin Trading Facility (MTF)** (e.g., Dhan MTF), featuring **Coin by Zerodha-style expandable tranche drawers**, **Newton-Raphson XIRR**, automated NSE price updates via **GitHub Actions + `yfinance`**, and a read-only `?share=view` link.

## Project Structure

```text
mtf-hurdle-tracker/
├── index.html                        # Terminal UI, 6-KPI bar, accordion table & modals
├── styles.css                        # Dark terminal theme + Coin-style expandable drawer
├── app.js                            # Tranche math, XIRR solver, Owner & ?share=view modes
├── data/
│   ├── positions.json                # Shared grouped-tranche MTF holdings
│   └── prices.json                   # Auto-updated NSE LTPs + IST timestamp
├── scripts/
│   └── fetch_prices.py               # yfinance NSE price updater with retry/fallback
├── requirements.txt                  # Python dependencies (yfinance, pandas)
├── .github/
│   └── workflows/
│       └── update_prices.yml         # Scheduled NSE market-hours + EOD updater
└── README.md                         # Usage, schema & GitHub Pages guide
```

## Key Features

- **Coin-style expandable stock rows**: One aggregated summary row per NSE symbol (total qty, tranche count, weighted avg buy price, live LTP, invested/own margin, funded/daily burn, friction/true break-even, net real P&L, hurdle status badge). Click any row to expand a sleek drawer with:
  - **Left summary sidebar**: Total Qty, Avg Buy Price, Weighted Avg Days Held, Own Margin, MTF Funded, Cumulative Interest, Brokerage + Taxes, Break-Even, and **Holding XIRR (Annualized Net Return %)** via Newton-Raphson.
  - **Right Transactions / Tranches table**: Every individual buy lot with Date, Days, Qty, Buy Price, Amount, Own Margin, Int. + Charges, Net P&L (₹ & %), and per-lot Edit/Delete controls (Owner Mode).
- **6-card top KPI strip**: Total Own Margin, Total MTF Borrowed, Daily Interest Burn, Cumulative Interest, Net Real P&L (₹ & % on margin), and **Portfolio XIRR (Ann.)**.
- **Owner Mode vs Read-Only Share Mode (`?share=view`)**:
  - Owner Mode (`/`): edits persist locally in `localStorage`; click **Export positions.json** to download the grouped schema ready for `data/positions.json`.
  - Share Mode (`?share=view`): loads strictly from `data/positions.json` and `data/prices.json`, hides all Edit/Delete/Add/Import/Export/Settings controls, and shows the **LIVE SHARED VIEW** badge + latest IST timestamp.
- **Backward compatibility**: Older flat position entries (without a `tranches` array) are automatically normalized into single-tranche holdings in memory on load or import.

## Data Schema (`data/positions.json`)

```json
[
  {
    "symbol": "POWERGRID",
    "interestRate": 15.49,
    "manualLtp": 267.80,
    "tranches": [
      {
        "id": "lot-pg-1",
        "date": "2026-11-18",
        "qty": 200,
        "buyPrice": 252.00,
        "ownMargin": 12600.00,
        "charges": 165.00
      }
    ]
  }
]
```

## Automated NSE Price Updates (GitHub Actions)

`.github/workflows/update_prices.yml` runs `scripts/fetch_prices.py`:
- **Scheduled (Mon–Fri):** Every 30 minutes from **09:15 IST (`03:45 UTC`)** to **15:45 IST (`10:15 UTC`)**, plus a final EOD run at **16:00 IST (`10:30 UTC`)**.
- **Manual Trigger:** **Actions → Update NSE Prices → Run workflow**.
- Preserves previous prices if a ticker fails and only commits `data/prices.json` when values change.

## Live URLs

- **Owner Mode:** `https://bhartend.github.io/mtf-hurdle-tracker/`
- **Read-Only Share Link:** `https://bhartend.github.io/mtf-hurdle-tracker/?share=view`

## Run Locally

```bash
python3 -m http.server 8080
```
