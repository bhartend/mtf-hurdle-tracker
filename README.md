# MTF Hurdle Tracker

A self-updating, single-page Bloomberg-style dark terminal for Indian equity swing traders using **Margin Trading Facility (MTF)**, featuring **Dhan dynamic flat-slab interest history**, **Coin by Zerodha-style expandable tranche drawers**, **Newton-Raphson XIRR**, automated NSE price & broker rate checks via **GitHub Actions**, and a read-only `?share=view` link.

## Project Structure

```text
mtf-hurdle-tracker/
├── index.html                        # Terminal UI, 6-KPI bar, accordion table & modals
├── styles.css                        # Dark terminal theme + Coin-style expandable drawer
├── app.js                            # Day-by-day slab engine, XIRR, Owner & ?share=view modes
├── data/
│   ├── positions.json                # Shared portfolio (platform + grouped tranches)
│   ├── prices.json                   # Auto-updated NSE LTPs + IST timestamp
│   ├── rates.json                    # Date-stamped broker flat-slab rate history
│   └── nse_symbols.json              # Official NSE EQ ticker/name list for live autocomplete
├── scripts/
│   ├── fetch_prices.py               # yfinance NSE price updater with retry/fallback
│   └── fetch_rates.py                # Daily Dhan MTF slab checker (appends history on change)
├── requirements.txt                  # Python deps (yfinance, pandas, requests, beautifulsoup4)
├── .github/
│   └── workflows/
│       ├── update_prices.yml         # Scheduled NSE market-hours + EOD price updater
│       └── update_rates.yml          # Daily Dhan MTF slab checker workflow
└── README.md                         # Usage, schema & GitHub Pages guide
```

## Key Features

- **Dynamic Platform-Based MTF Interest (`data/rates.json`)**:
  - Defaults to **Dhan (Auto Flat Slab)**, with per-holding/global switch to **Custom / Manual Rate**.
  - Dhan slabs are applied **flat** across the entire active funded balance (e.g., crossing ₹5,00,000 steps the whole balance from `12.49%` to `13.49%`).
  - Cumulative interest accrues **day by day across `effectiveFrom` dates** so future broker rate changes never distort past accrued interest.
  - Settings modal shows the active slab table, `lastChecked` IST timestamp, history log, and a manual **Override / Add Rate Change** editor (+ **Export rates.json**).
- **100% Pledge-Collateral Support (`₹0 / 0%` Own Cash Margin)**: Enter `0` or `0%` when funding entirely via pledged shares. Interest computes on 100% of position value, `PLEDGE` tags appear on margin cells, ROI falls back to Position Value (%), and XIRR displays `N/A (0% Cash)` with zero `NaN`/`Infinity` values.
- **Live NSE Stock Symbol Autocomplete (`data/nse_symbols.json`)**: Search 2,400+ official NSE EQ equities by symbol or company name (e.g., typing `deepak` suggests `DEEPAKNTR — Deepak Nitrite Limited`) with full keyboard navigation (`ArrowUp`/`ArrowDown`/`Enter`/`Escape`).
- **Coin-Style Expandable Stock Rows**: Aggregated summary per NSE symbol with smooth drawer displaying a **Holding Summary** sidebar (Qty, Avg Buy, Wtd Avg Days, Own Margin, MTF Funded, Cum. Interest, Charges, Break-Even, **Holding XIRR**) and a **Transactions / Tranches** sub-table (per-lot Days, Int. + Charges with historical rate splits, Net P&L ₹/%, Edit/Delete).
- **Owner Mode vs Read-Only Share Mode (`?share=view`)**:
  - Owner Mode (`/`): local edits saved in `localStorage`; click **Export positions.json** to publish updates to GitHub.
  - Share Mode (`?share=view`): strictly reads `data/positions.json`, `data/prices.json`, and `data/rates.json`; hides all mutation controls and displays **LIVE SHARED VIEW**.

## Automated GitHub Actions Workflows

- **`update_prices.yml`**: Runs `scripts/fetch_prices.py` every 30 min Mon–Fri (**09:15–15:45 IST**) + **16:00 IST** EOD (and manually via `workflow_dispatch`).
- **`update_rates.yml`**: Runs `scripts/fetch_rates.py` daily at **08:30 IST (`03:00 UTC`)** (and manually via `workflow_dispatch`) to check `https://dhan.co/margin-trading-facility/`. Refreshes `lastChecked` and appends a new `history` entry only if slab rates actually change; leaves `data/rates.json` untouched on parse/network failures.

## Live Links

- **Owner Mode:** `https://bhartend.github.io/mtf-hurdle-tracker/`
- **Read-Only Share Link:** `https://bhartend.github.io/mtf-hurdle-tracker/?share=view`
