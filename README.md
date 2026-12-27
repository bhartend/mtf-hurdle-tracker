# MTF Hurdle Tracker

A self-updating, single-page Bloomberg-style dark terminal for Indian equity swing traders using **Margin Trading Facility (MTF)** (e.g., Dhan MTF). Hosted on **GitHub Pages** with automated NSE price updates via **GitHub Actions + `yfinance`** — zero Google Sheets or external backend required.

## Project Structure

```text
mtf-hurdle-tracker/
├── index.html                        # Terminal UI, Share popover & modals
├── styles.css                        # High-contrast dark theme (cyan/amber accessible)
├── app.js                            # MTF math engine, Owner & ?share=view modes
├── data/
│   ├── positions.json                # Shared MTF holdings (source of truth)
│   └── prices.json                   # Auto-updated NSE LTPs + IST timestamp
├── scripts/
│   └── fetch_prices.py               # yfinance NSE price updater with retry/fallback
├── requirements.txt                  # Python dependencies (yfinance, pandas)
├── .github/
│   └── workflows/
│       └── update_prices.yml         # Scheduled NSE market-hours + EOD updater
└── README.md                         # Usage, workflow & GitHub Pages guide
```

## Two Seamless Modes

1. **Owner Mode** (`https://<user>.github.io/mtf-hurdle-tracker/`)
   - Loads `data/positions.json` as the baseline and `data/prices.json` for latest NSE LTPs.
   - Add, edit, or delete trades right in the browser (saved in `localStorage`).
   - When your local book diverges from the repo file, click **Export positions.json** to download a drop-in replacement for `data/positions.json`.
2. **Read-Only Share Mode** (`https://<user>.github.io/mtf-hurdle-tracker/?share=view`)
   - Loads straight from `data/positions.json` and `data/prices.json` (ignores local edits).
   - Hides all Edit/Delete/Add/Import/Export/Settings controls and displays a **LIVE SHARED VIEW** badge with the latest `lastUpdated` IST timestamp.
   - Click **Share Tracker** in the top header to copy the read-only link.

## Core MTF Calculations

All values use **two-decimal precision** with Indian numbering (`en-IN`) and recompute daily against today's calendar date:

- `Position Value = Quantity × Buy Price`
- `Funded Amount = Position Value − Own Margin`
- `Days Held = max(1, calendar days from Entry Date to Today)`
- `Daily Interest = Funded Amount × (Annual Rate / 100 / 365)`
- `Cumulative Interest = Daily Interest × Days Held`
- `Total Friction = Cumulative Interest + Brokerage & Taxes`
- `Gross P&L = (Quantity × LTP) − Position Value`
- `Net Real P&L = Gross P&L − Total Friction`
- `True Break-Even = (Position Value + Total Friction) / Quantity`
- `Net ROI (%) = (Net Real P&L / Own Margin) × 100`
- Status badge: **`CLEARING HURDLE`** (cyan/teal, Net P&L > ₹0.00) or **`BLEEDING INTEREST`** (amber/orange, Net P&L ≤ ₹0.00).

## Updating Shared Positions (`data/positions.json`)

Either:
- Edit trades in the browser (Owner Mode), click **Export positions.json**, and commit the downloaded file to `data/positions.json` on `main`.
- Or edit `data/positions.json` directly on GitHub.

Each entry follows:

```json
{
  "id": "pos-powergrid",
  "symbol": "POWERGRID",
  "entryDate": "2026-12-09",
  "quantity": 300,
  "buyPrice": 312.50,
  "ownMargin": 23437.50,
  "marginMode": "pct",
  "marginPercent": 25.00,
  "annualRate": 15.49,
  "charges": 265.00,
  "manualLtp": 328.40
}
```

## Automated NSE Price Updates (GitHub Actions)

`.github/workflows/update_prices.yml` runs `scripts/fetch_prices.py`:
- **Scheduled (Mon–Fri):** Every 30 minutes during NSE market hours from **09:15 IST (`03:45 UTC`)** to **15:45 IST (`10:15 UTC`)**, plus a final EOD run at **16:00 IST (`10:30 UTC`)**.
- **Manual Trigger:** Go to **Actions → Update NSE Prices → Run workflow**.
- Uses `yfinance` (appending `.NS` to NSE tickers unless ending in `.NS` or `.BO`) with retries and fallback. If any ticker fails, its previous price in `data/prices.json` is preserved.
- Auto-commits and pushes `data/prices.json` **only when price values change**.

## Run Locally

Because `app.js` fetches `./data/positions.json` and `./data/prices.json`, serve the folder over HTTP:

```bash
python3 -m http.server 8080
```

- Owner Mode: `http://localhost:8080/`
- Read-Only Share Mode: `http://localhost:8080/?share=view`

To test the Python price updater locally:

```bash
pip install -r requirements.txt
python scripts/fetch_prices.py
```

## Enable GitHub Pages

1. Go to your repository on GitHub: **Settings → Pages**.
2. Under **Build and deployment → Source**, select **Deploy from a branch**.
3. Choose branch **`main`** and folder **`/ (root)`**, then click **Save**.
4. Your tracker will be live at:
   - Owner Mode: `https://<your-username>.github.io/mtf-hurdle-tracker/`
   - Read-Only Share Link: `https://<your-username>.github.io/mtf-hurdle-tracker/?share=view`
