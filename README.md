# MTF Hurdle Tracker

A single-page, high-contrast dark terminal tracker built for Indian equity swing traders using **Margin Trading Facility (MTF)** (such as Dhan MTF). It tracks exact daily interest burn, cumulative friction costs, true break-even prices, and live NSE LTP sync via Google Sheets.

## Project Structure

```text
mtf-hurdle-tracker/
├── index.html            # Semantic terminal layout, modals & toolbar
├── styles.css            # High-contrast Bloomberg-style theme (cyan/amber accessible)
├── app.js                # Calculations, localStorage persistence & live LTP sync
├── apps-script/
│   └── Code.gs           # Ready-to-paste Google Apps Script for GOOGLEFINANCE JSON
└── README.md             # Setup & GitHub Pages deployment guide
```

## Features

- **Accessible dark terminal palette**: Cyan/teal (`CLEARING HURDLE`) and amber/orange (`BLEEDING INTEREST`) — zero red/green reliance.
- **Two-decimal precision**: All prices, percentages, and INR values rendered with tabular monospace alignment (`en-IN` grouping).
- **Local persistence & backup**: Positions and settings saved in `localStorage`, with one-click **Export / Import JSON** backup.
- **Flexible margin input**: Enter **Own Margin** as either **₹ Amount** or **% of Position Value** with live conversion and trade preview.
- **Daily hurdle recalculation**: Automatically recomputed against today's local calendar date (with timezone-safe date math):
  - `Position Value = Quantity × Buy Price`
  - `Funded Amount = Position Value − Own Margin`
  - `Days Held = max(1, calendar days from Entry Date to Today)`
  - `Daily Interest = Funded Amount × (Annual Rate / 100 / 365)`
  - `Cumulative MTF Interest = Daily Interest × Days Held`
  - `Total Friction = Cumulative MTF Interest + Brokerage & Taxes`
  - `Gross P&L = (Quantity × LTP) − Position Value`
  - `Net Real P&L = Gross P&L − Total Friction`
  - `True Break-Even = (Position Value + Total Friction) / Quantity`
  - `Net Return on Own Margin (%) = (Net Real P&L / Own Margin) × 100`
- **Live Price Sync**: Optional Google Apps Script endpoint returning `{ "SYMBOL": price }` with auto-sync on page load and automatic **Manual LTP** fallback per symbol.

## Run Locally

No build step or dependencies required. Open `index.html` directly, or serve it locally:

```bash
python3 -m http.server 8080
```

Then visit `http://localhost:8080`.

## Google Sheets Live LTP Setup (`apps-script/Code.gs`)

1. Create a new Google Sheet.
2. Put headers in row 1: `A1 = Symbol`, `B1 = LTP`.
3. Add your NSE stock symbols in Column A starting at `A2` (e.g. `POWERGRID`, `CAMS`, `RELIANCE`).
4. Paste this formula in `B2` and drag it down:
   ```excel
   =IF(A2="","",GOOGLEFINANCE("NSE:"&A2))
   ```
   *(Tip: After pasting `Code.gs`, you can also run `setupSheet()` once from the Apps Script editor to populate headers, sample tickers, and formulas automatically.)*
5. Open **Extensions → Apps Script**, replace the default code with [`apps-script/Code.gs`](./apps-script/Code.gs), and save.
6. Click **Deploy → New deployment**:
   - Type: **Web app**
   - Execute as: **Me**
   - Who has access: **Anyone**
7. Authorize access and copy the generated `/exec` Web App URL.
8. Open **MTF Hurdle Tracker → Settings**, paste the URL into **Google Apps Script JSON URL**, and click **Save & Sync Now**.

> **Note:** Prices fetched from `GOOGLEFINANCE` for NSE equities may be delayed by up to ~15–20 minutes. If a symbol is missing or the feed fails, the tracker automatically keeps your **Manual LTP** override for that row.

## Deploy to GitHub Pages

1. Create a new repository on GitHub (e.g. `mtf-hurdle-tracker`).
2. Push this local repository to GitHub:
   ```bash
   git remote add origin https://github.com/<your-username>/mtf-hurdle-tracker.git
   git branch -M main
   git push -u origin main
   ```
3. On GitHub, go to **Settings → Pages**.
4. Under **Build and deployment → Source**, choose **Deploy from a branch**.
5. Select branch **`main`** and folder **`/ (root)`**, then click **Save**.
6. Your tracker will be live at `https://<your-username>.github.io/mtf-hurdle-tracker/` within a minute.
   *(Your positions stay private in your browser's `localStorage` — nothing is committed to the repo or sent to any third party.)*
