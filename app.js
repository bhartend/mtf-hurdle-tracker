/* ==========================================================================
   MTF Hurdle Tracker — Grouped Tranches Engine, XIRR & Coin-Style Accordion
   Pure vanilla ES6+, zero dependencies.
   Supports:
     - New grouped tranches schema + automatic legacy flat-entry conversion
     - Normal Mode (Owner): ./data/positions.json baseline + localStorage edits
     - Share Mode (?share=view): read-only view straight from repo JSON files
   ========================================================================== */

'use strict';

const STORAGE_KEYS = {
  positions: 'mtf_hurdle_positions_v2',
  settings: 'mtf_hurdle_settings_v2',
};

const DATA_URLS = {
  positions: './data/positions.json',
  prices: './data/prices.json',
};

const DEFAULT_RATE = 15.49;

const DEFAULT_SETTINGS = {
  defaultRate: DEFAULT_RATE,
  useLive: true,
};

const isShareMode = new URLSearchParams(window.location.search).get('share') === 'view';

/* ==========================================================================
   Formatters (Strict 2-decimal precision, Indian numbering system)
   ========================================================================== */

const inrFormatter = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const qtyFormatter = new Intl.NumberFormat('en-IN', {
  maximumFractionDigits: 0,
});

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function cleanZero(num) {
  return Math.abs(num) < 0.005 ? 0 : num;
}

function round2(num) {
  return Math.round((Number(num) || 0) * 100) / 100;
}

function formatINR(value) {
  const n = cleanZero(Number(value) || 0);
  const abs = inrFormatter.format(Math.abs(n));
  return n < 0 ? `-₹${abs}` : `₹${abs}`;
}

function formatSignedINR(value) {
  const n = cleanZero(Number(value) || 0);
  const abs = inrFormatter.format(Math.abs(n));
  if (n > 0) return `+₹${abs}`;
  if (n < 0) return `-₹${abs}`;
  return `₹0.00`;
}

function formatPrice(value) {
  const n = cleanZero(Number(value) || 0);
  return inrFormatter.format(n);
}

function formatPct(value) {
  const n = cleanZero(Number(value) || 0);
  return `${inrFormatter.format(n)}%`;
}

function formatSignedPct(value) {
  const n = cleanZero(Number(value) || 0);
  const abs = inrFormatter.format(Math.abs(n));
  if (n > 0) return `+${abs}%`;
  if (n < 0) return `-${abs}%`;
  return `0.00%`;
}

function formatXIRR(xirrResult) {
  if (!xirrResult || !Number.isFinite(xirrResult.pct)) {
    return { text: '—', title: 'Insufficient data to compute XIRR', tone: 'neutral' };
  }
  const pct = cleanZero(xirrResult.pct);
  if (xirrResult.wipedOut) {
    return { text: '-100.00%', title: 'Net equity <= ₹0.00 (margin wiped out)', tone: 'loss' };
  }
  if (pct > 999.99) {
    return {
      text: '>+999.99%',
      title: `Annualized XIRR: +${inrFormatter.format(pct)}% (short holding period amplifies compounding)`,
      tone: 'profit',
    };
  }
  if (pct < -99.99) {
    return {
      text: '-100.00%',
      title: `Annualized XIRR: ${inrFormatter.format(pct)}%`,
      tone: 'loss',
    };
  }
  return {
    text: formatSignedPct(pct),
    title: 'Annualized XIRR via Newton-Raphson across each tranche own-margin outflow and current net equity',
    tone: pct > 0 ? 'profit' : 'loss',
  };
}

/* ==========================================================================
   Location-Agnostic Calendar Date Utilities (zero DST / timezone drift)
   ========================================================================== */

function getTodayISO() {
  if (typeof Temporal !== 'undefined' && Temporal.Now?.plainDateISO) {
    return Temporal.Now.plainDateISO().toString();
  }
  const now = new Date();
  const y = String(now.getFullYear()).padStart(4, '0');
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isValidISODate(str) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(str || ''))) return false;
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function calendarDaysBetween(startISO, endISO) {
  if (!isValidISODate(startISO) || !isValidISODate(endISO)) return 1;
  if (typeof Temporal !== 'undefined' && Temporal.PlainDate) {
    const start = Temporal.PlainDate.from(startISO);
    const end = Temporal.PlainDate.from(endISO);
    return start.until(end, { largestUnit: 'day' }).days;
  }
  const [sy, sm, sd] = startISO.split('-').map(Number);
  const [ey, em, ed] = endISO.split('-').map(Number);
  const startMs = Date.UTC(sy, sm - 1, sd);
  const endMs = Date.UTC(ey, em - 1, ed);
  return Math.round((endMs - startMs) / 86_400_000);
}

function normalizeSymbol(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/^NSE:\s*/i, '')
    .replace(/^BSE:\s*/i, '')
    .replace(/\s+/g, '');
}

function makeLotId() {
  if (crypto?.randomUUID) return `lot-${crypto.randomUUID().slice(0, 8)}`;
  return `lot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

/* ==========================================================================
   Schema Normalization (New grouped tranches + Legacy flat compatibility)
   ========================================================================== */

function sanitizeTranche(raw, fallbackRate) {
  if (!raw || typeof raw !== 'object') return null;

  const todayISO = getTodayISO();
  const rawDate = raw.date ?? raw.entryDate;
  const date = isValidISODate(rawDate) ? rawDate : todayISO;

  const qty = Number(raw.qty ?? raw.quantity);
  const buyPrice = Number(raw.buyPrice);
  const ownMargin = Number(raw.ownMargin);
  const charges = raw.charges === undefined ? 0 : Number(raw.charges);

  if (!Number.isFinite(qty) || qty <= 0) return null;
  if (!Number.isFinite(buyPrice) || buyPrice <= 0) return null;
  if (!Number.isFinite(ownMargin) || ownMargin <= 0) return null;
  if (!Number.isFinite(charges) || charges < 0) return null;

  const posVal = qty * buyPrice;
  const clampedMargin = Math.min(ownMargin, posVal);

  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : makeLotId(),
    date,
    qty,
    buyPrice: round2(buyPrice),
    ownMargin: round2(clampedMargin),
    charges: round2(charges),
    // Carry optional legacy rate up to holding level if needed during migration
    _legacyRate: Number.isFinite(Number(raw.annualRate)) ? Number(raw.annualRate) : fallbackRate,
  };
}

function normalizeHoldings(rawInput) {
  const list = Array.isArray(rawInput)
    ? rawInput
    : (rawInput && Array.isArray(rawInput.positions) ? rawInput.positions : []);

  const bySymbol = new Map();

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const symbol = normalizeSymbol(item.symbol);
    if (!symbol) continue;

    const rawRate = item.interestRate ?? item.annualRate;
    const interestRate = Number.isFinite(Number(rawRate)) && Number(rawRate) >= 0 && Number(rawRate) <= 100
      ? round2(Number(rawRate))
      : DEFAULT_RATE;

    const rawManual = Number(item.manualLtp);
    const manualLtp = Number.isFinite(rawManual) && rawManual > 0 ? round2(rawManual) : null;

    const incomingTranches = Array.isArray(item.tranches)
      ? item.tranches.map((t) => sanitizeTranche(t, interestRate)).filter(Boolean)
      : [sanitizeTranche(item, interestRate)].filter(Boolean);

    if (incomingTranches.length === 0) continue;

    const cleanTranches = incomingTranches.map(({ _legacyRate, ...rest }) => rest);

    if (bySymbol.has(symbol)) {
      const existing = bySymbol.get(symbol);
      // Merge tranches while avoiding duplicate lot IDs
      const existingIds = new Set(existing.tranches.map((t) => t.id));
      for (const lot of cleanTranches) {
        if (existingIds.has(lot.id)) lot.id = makeLotId();
        existingIds.add(lot.id);
        existing.tranches.push(lot);
      }
      if (existing.manualLtp === null && manualLtp !== null) {
        existing.manualLtp = manualLtp;
      }
    } else {
      bySymbol.set(symbol, {
        symbol,
        interestRate,
        manualLtp,
        tranches: cleanTranches,
      });
    }
  }

  // Sort tranches chronologically inside each holding (oldest first, like Coin)
  const holdings = [...bySymbol.values()];
  for (const h of holdings) {
    h.tranches.sort((a, b) => collator.compare(a.date, b.date) || collator.compare(a.id, b.id));
  }
  return holdings;
}

function serializeHoldingsForExport(holdings) {
  return holdings.map((h) => {
    const out = {
      symbol: normalizeSymbol(h.symbol),
      interestRate: round2(h.interestRate),
    };
    if (Number.isFinite(h.manualLtp) && h.manualLtp > 0) {
      out.manualLtp = round2(h.manualLtp);
    }
    out.tranches = h.tranches.map((t) => ({
      id: t.id,
      date: t.date,
      qty: Number(t.qty),
      buyPrice: round2(t.buyPrice),
      ownMargin: round2(t.ownMargin),
      charges: round2(t.charges),
    }));
    return out;
  });
}

function holdingsSignature(holdings) {
  return JSON.stringify(serializeHoldingsForExport(holdings));
}

/* ==========================================================================
   Newton-Raphson XIRR Solver (leveraged MTF own-margin cash flows)
   Solves: terminalEquity - sum(outflow_i * (1 + r)^(daysHeld_i / 365)) = 0
   Strictly monotonic for r > -1 when terminalEquity > 0 and all daysHeld >= 1.
   ========================================================================== */

function computeXIRR(trancheFlows, terminalEquity) {
  if (!Array.isArray(trancheFlows) || trancheFlows.length === 0) {
    return { pct: NaN, wipedOut: false };
  }

  const totalOutflow = trancheFlows.reduce((acc, f) => acc + f.outflow, 0);
  if (totalOutflow <= 0) return { pct: NaN, wipedOut: false };

  if (terminalEquity <= 0) {
    return { pct: -100, wipedOut: true };
  }

  // Exact break-even check
  if (Math.abs(terminalEquity - totalOutflow) < 1e-6) {
    return { pct: 0, wipedOut: false };
  }

  const weightedYears = trancheFlows.reduce((acc, f) => acc + f.outflow * (f.daysHeld / 365), 0) / totalOutflow;
  if (weightedYears <= 0) return { pct: NaN, wipedOut: false };

  const fVal = (r) => {
    const base = 1 + r;
    let sum = 0;
    for (const flow of trancheFlows) {
      sum += flow.outflow * Math.pow(base, flow.daysHeld / 365);
    }
    return terminalEquity - sum;
  };

  const fDeriv = (r) => {
    const base = 1 + r;
    let sum = 0;
    for (const flow of trancheFlows) {
      const yrs = flow.daysHeld / 365;
      sum += flow.outflow * yrs * Math.pow(base, yrs - 1);
    }
    return -sum;
  };

  // Smart initial guess from weighted average holding duration
  const ratio = terminalEquity / totalOutflow;
  let guess = Math.pow(ratio, 1 / weightedYears) - 1;
  if (!Number.isFinite(guess) || guess <= -0.9999) guess = 0.1;
  guess = Math.min(guess, 100);

  let r = guess;
  for (let i = 0; i < 80; i++) {
    const val = fVal(r);
    if (Number.isFinite(val) && Math.abs(val) < 1e-6) {
      return { pct: r * 100, wipedOut: false };
    }
    const deriv = fDeriv(r);
    if (!Number.isFinite(deriv) || Math.abs(deriv) < 1e-12) break;

    const next = r - val / deriv;
    if (!Number.isFinite(next) || next <= -0.999999 || next > 1e9) break;
    if (Math.abs(next - r) < 1e-8) {
      return { pct: next * 100, wipedOut: false };
    }
    r = next;
  }

  // Safe bisection fallback (guaranteed convergence due to strict monotonicity)
  let low = -0.999999;
  let high = Math.max(1, guess * 2, 10);
  while (fVal(high) > 0 && high < 1e8) {
    high *= 2;
  }
  if (fVal(low) <= 0) return { pct: -99.99, wipedOut: false };
  if (fVal(high) > 0) return { pct: high * 100, wipedOut: false };

  for (let i = 0; i < 100; i++) {
    const mid = (low + high) / 2;
    const val = fVal(mid);
    if (Math.abs(val) < 1e-5 || (high - low) < 1e-9) {
      return { pct: mid * 100, wipedOut: false };
    }
    if (val > 0) low = mid;
    else high = mid;
  }

  return { pct: ((low + high) / 2) * 100, wipedOut: false };
}

/* ==========================================================================
   Core Holding & Portfolio Calculation Engine
   ========================================================================== */

function resolveHoldingLtp(holding, settings, livePrices) {
  const sym = normalizeSymbol(holding.symbol);
  if (settings.useLive && livePrices && Number.isFinite(livePrices[sym]) && livePrices[sym] > 0) {
    return { ltp: livePrices[sym], source: 'live' };
  }
  if (Number.isFinite(holding.manualLtp) && holding.manualLtp > 0) {
    return { ltp: holding.manualLtp, source: 'manual' };
  }
  // Fallback to latest tranche buyPrice if neither live nor manualLtp is set
  const lastLot = holding.tranches[holding.tranches.length - 1];
  return { ltp: lastLot ? lastLot.buyPrice : 0, source: 'manual' };
}

function computeHoldingMetrics(holding, todayISO, settings, livePrices) {
  const symbol = normalizeSymbol(holding.symbol);
  const interestRate = Math.max(0, Number(holding.interestRate) || 0);
  const { ltp, source } = resolveHoldingLtp(holding, settings, livePrices);

  let totalQty = 0;
  let totalInvested = 0;
  let totalOwnMargin = 0;
  let totalFunded = 0;
  let dailyInterest = 0;
  let cumulativeInterest = 0;
  let totalCharges = 0;
  let weightedDaysNum = 0;

  const trancheMetrics = [];
  const xirrFlows = [];

  for (const t of holding.tranches) {
    const qty = Math.max(0, Number(t.qty) || 0);
    const buyPrice = Math.max(0, Number(t.buyPrice) || 0);
    const positionValue = qty * buyPrice;
    const ownMargin = Math.min(Math.max(0, Number(t.ownMargin) || 0), positionValue);
    const fundedAmount = Math.max(0, positionValue - ownMargin);
    const marginPct = positionValue > 0 ? (ownMargin / positionValue) * 100 : 0;

    const daysHeld = Math.max(1, calendarDaysBetween(t.date, todayISO));
    const lotDailyInt = fundedAmount * (interestRate / 100 / 365);
    const lotCumInt = lotDailyInt * daysHeld;
    const charges = Math.max(0, Number(t.charges) || 0);
    const lotFriction = lotCumInt + charges;

    const currentValue = qty * ltp;
    const grossPnl = currentValue - positionValue;
    const netPnl = grossPnl - lotFriction;
    const netPnlPct = ownMargin > 0 ? (netPnl / ownMargin) * 100 : 0;
    const breakEvenPrice = qty > 0 ? (positionValue + lotFriction) / qty : 0;

    totalQty += qty;
    totalInvested += positionValue;
    totalOwnMargin += ownMargin;
    totalFunded += fundedAmount;
    dailyInterest += lotDailyInt;
    cumulativeInterest += lotCumInt;
    totalCharges += charges;
    weightedDaysNum += daysHeld * positionValue;

    xirrFlows.push({ outflow: ownMargin, daysHeld });

    trancheMetrics.push({
      id: t.id,
      date: t.date,
      daysHeld,
      qty,
      buyPrice,
      positionValue,
      ownMargin,
      marginPct,
      fundedAmount,
      dailyInterest: lotDailyInt,
      cumulativeInterest: lotCumInt,
      charges,
      totalFriction: lotFriction,
      currentValue,
      grossPnl,
      netPnl,
      netPnlPct,
      breakEvenPrice,
      isClearing: cleanZero(netPnl) > 0,
    });
  }

  const totalFriction = cumulativeInterest + totalCharges;
  const avgBuyPrice = totalQty > 0 ? totalInvested / totalQty : 0;
  const currentValue = totalQty * ltp;
  const grossPnl = currentValue - totalInvested;
  const netRealPnl = grossPnl - totalFriction;
  const netRoiPct = totalOwnMargin > 0 ? (netRealPnl / totalOwnMargin) * 100 : 0;
  const marginPct = totalInvested > 0 ? (totalOwnMargin / totalInvested) * 100 : 0;
  const leverage = totalOwnMargin > 0 ? totalInvested / totalOwnMargin : 0;
  const breakEvenPrice = totalQty > 0 ? (totalInvested + totalFriction) / totalQty : 0;
  const distanceToBePct = breakEvenPrice > 0 ? ((ltp - breakEvenPrice) / breakEvenPrice) * 100 : 0;
  const weightedAvgDays = totalInvested > 0 ? weightedDaysNum / totalInvested : 0;
  const isClearing = cleanZero(netRealPnl) > 0;
  const xirr = computeXIRR(xirrFlows, totalOwnMargin + netRealPnl);

  return {
    symbol,
    interestRate,
    manualLtp: holding.manualLtp,
    ltp,
    ltpSource: source,
    trancheCount: trancheMetrics.length,
    tranches: trancheMetrics,
    xirrFlows,
    totalQty,
    avgBuyPrice,
    totalInvested,
    totalOwnMargin,
    marginPct,
    totalFunded,
    leverage,
    weightedAvgDays,
    dailyInterest,
    cumulativeInterest,
    totalCharges,
    totalFriction,
    currentValue,
    grossPnl,
    netRealPnl,
    netRoiPct,
    breakEvenPrice,
    distanceToBePct,
    isClearing,
    statusLabel: isClearing ? 'CLEARING HURDLE' : 'BLEEDING INTEREST',
    statusSortKey: isClearing ? 'CLEARING' : 'BLEEDING',
    xirr,
  };
}

function computePortfolioSummary(holdingMetrics) {
  let totalTranches = 0;
  let ownMargin = 0;
  let funded = 0;
  let invested = 0;
  let dailyBurn = 0;
  let cumInterest = 0;
  let totalCharges = 0;
  let totalFriction = 0;
  let grossPnl = 0;
  let netPnl = 0;
  let weightedRateNum = 0;
  let weightedDaysNum = 0;
  let clearingCount = 0;
  let bleedingCount = 0;
  const allFlows = [];

  for (const h of holdingMetrics) {
    totalTranches += h.trancheCount;
    ownMargin += h.totalOwnMargin;
    funded += h.totalFunded;
    invested += h.totalInvested;
    dailyBurn += h.dailyInterest;
    cumInterest += h.cumulativeInterest;
    totalCharges += h.totalCharges;
    totalFriction += h.totalFriction;
    grossPnl += h.grossPnl;
    netPnl += h.netRealPnl;
    weightedRateNum += h.totalFunded * h.interestRate;
    weightedDaysNum += h.weightedAvgDays * h.totalInvested;
    allFlows.push(...h.xirrFlows);
    if (h.isClearing) clearingCount++;
    else bleedingCount++;
  }

  const netRoiPct = ownMargin > 0 ? (netPnl / ownMargin) * 100 : 0;
  const avgRate = funded > 0 ? weightedRateNum / funded : 0;
  const ownSharePct = invested > 0 ? (ownMargin / invested) * 100 : 0;
  const fundedSharePct = invested > 0 ? (funded / invested) * 100 : 0;
  const leverage = ownMargin > 0 ? invested / ownMargin : 0;
  const weightedAvgDays = invested > 0 ? weightedDaysNum / invested : 0;
  const xirr = computeXIRR(allFlows, ownMargin + netPnl);

  return {
    stockCount: holdingMetrics.length,
    totalTranches,
    ownMargin,
    funded,
    invested,
    dailyBurn,
    cumInterest,
    totalCharges,
    totalFriction,
    grossPnl,
    netPnl,
    netRoiPct,
    avgRate,
    ownSharePct,
    fundedSharePct,
    leverage,
    weightedAvgDays,
    clearingCount,
    bleedingCount,
    xirr,
  };
}

/* ==========================================================================
   Persistence Helpers
   ========================================================================== */

function safeReadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function safeWriteJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn('localStorage write failed:', err);
    showToast('Could not save to browser storage (quota or privacy mode).', 'loss');
  }
}

function sanitizeSettings(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS };
  const rate = Number(raw.defaultRate);
  return {
    defaultRate: Number.isFinite(rate) && rate >= 0 && rate <= 100 ? round2(rate) : DEFAULT_RATE,
    useLive: typeof raw.useLive === 'boolean' ? raw.useLive : true,
  };
}

function parsePriceMap(rawPrices) {
  const out = {};
  if (!rawPrices || typeof rawPrices !== 'object' || Array.isArray(rawPrices)) return out;
  for (const [key, val] of Object.entries(rawPrices)) {
    const sym = normalizeSymbol(key);
    const num = Number(val);
    if (sym && Number.isFinite(num) && num > 0) {
      out[sym] = round2(num);
    }
  }
  return out;
}

/* ==========================================================================
   Application State
   ========================================================================== */

const state = {
  todayISO: getTodayISO(),
  isShareMode,
  holdings: [],
  repoHoldings: [],
  repoLoaded: false,
  expandedSymbols: new Set(),
  settings: { ...DEFAULT_SETTINGS },
  livePrices: {},
  priceMeta: { lastUpdated: null, count: 0, error: null },
  filterStatus: 'all',
  searchQuery: '',
  sort: { colIndex: 0, type: 'text', direction: 'ascending' },
  marginMode: 'pct',
  refreshing: false,
};

function persistHoldings() {
  if (state.isShareMode) return;
  safeWriteJSON(STORAGE_KEYS.positions, serializeHoldingsForExport(state.holdings));
}

function persistSettings() {
  if (state.isShareMode) return;
  safeWriteJSON(STORAGE_KEYS.settings, state.settings);
}

function hasLocalOverrides() {
  if (state.isShareMode || !state.repoLoaded) return false;
  return holdingsSignature(state.holdings) !== holdingsSignature(state.repoHoldings);
}

/* ==========================================================================
   DOM References
   ========================================================================== */

const dom = {
  shareModeBadge: document.getElementById('share-mode-badge'),
  asOfDate: document.getElementById('as-of-date'),
  feedStatusChip: document.getElementById('feed-status-chip'),
  feedStatusText: document.getElementById('feed-status-text'),
  refreshBtn: document.getElementById('refresh-btn'),
  refreshBtnLabel: document.getElementById('refresh-btn-label'),
  shareBtn: document.getElementById('share-btn'),
  sharePopover: document.getElementById('share-popover'),
  shareUrlInput: document.getElementById('share-url-input'),
  shareUpdatedMeta: document.getElementById('share-updated-meta'),
  sharePreviewLink: document.getElementById('share-preview-link'),
  exportBtn: document.getElementById('export-btn'),
  importBtn: document.getElementById('import-btn'),
  importFileInput: document.getElementById('import-file-input'),
  settingsBtn: document.getElementById('settings-btn'),
  addPositionBtn: document.getElementById('add-position-btn'),
  footerModeNote: document.getElementById('footer-mode-note'),

  // KPIs
  kpiOwnMargin: document.getElementById('kpi-own-margin'),
  kpiOwnMarginSub: document.getElementById('kpi-own-margin-sub'),
  kpiFunded: document.getElementById('kpi-funded'),
  kpiFundedSub: document.getElementById('kpi-funded-sub'),
  kpiDailyBurn: document.getElementById('kpi-daily-burn'),
  kpiDailyBurnSub: document.getElementById('kpi-daily-burn-sub'),
  kpiCumInterest: document.getElementById('kpi-cum-interest'),
  kpiCumInterestSub: document.getElementById('kpi-cum-interest-sub'),
  kpiPnlCard: document.getElementById('kpi-pnl-card'),
  kpiNetPnl: document.getElementById('kpi-net-pnl'),
  kpiNetRoi: document.getElementById('kpi-net-roi'),
  kpiNetPnlSub: document.getElementById('kpi-net-pnl-sub'),
  kpiXirrCard: document.getElementById('kpi-xirr-card'),
  kpiXirr: document.getElementById('kpi-xirr'),
  kpiXirrSub: document.getElementById('kpi-xirr-sub'),

  // Meters
  meterCapitalLabel: document.getElementById('meter-capital-label'),
  meterOwnBar: document.getElementById('meter-own-bar'),
  meterFundedBar: document.getElementById('meter-funded-bar'),
  meterHurdleLabel: document.getElementById('meter-hurdle-label'),
  meterClearingBar: document.getElementById('meter-clearing-bar'),
  meterBleedingBar: document.getElementById('meter-bleeding-bar'),

  // Banners
  localEditsBanner: document.getElementById('local-edits-banner'),
  bannerExportBtn: document.getElementById('banner-export-btn'),
  bannerResetRepoBtn: document.getElementById('banner-reset-repo-btn'),
  syncBanner: document.getElementById('sync-banner'),
  syncBannerText: document.getElementById('sync-banner-text'),
  dismissSyncBannerBtn: document.getElementById('dismiss-sync-banner-btn'),

  // Toolbar & Table
  searchInput: document.getElementById('search-input'),
  filterPills: Array.from(document.querySelectorAll('.filter-pill')),
  countAll: document.getElementById('count-all'),
  countClearing: document.getElementById('count-clearing'),
  countBleeding: document.getElementById('count-bleeding'),
  toggleAllDrawersBtn: document.getElementById('toggle-all-drawers-btn'),
  visibleCountLabel: document.getElementById('visible-count-label'),
  sortStatus: document.getElementById('sort-status'),
  table: document.getElementById('positions-table'),
  tbody: document.getElementById('positions-tbody'),
  tfoot: document.getElementById('positions-tfoot'),
  emptyState: document.getElementById('empty-state'),
  emptyTitle: document.getElementById('empty-title'),
  emptySub: document.getElementById('empty-sub'),
  emptyAddBtn: document.getElementById('empty-add-btn'),
  emptyResetBtn: document.getElementById('empty-reset-btn'),

  // Position / Tranche Dialog
  positionDialog: document.getElementById('position-dialog'),
  positionDialogTitle: document.getElementById('position-dialog-title'),
  positionDialogSub: document.getElementById('position-dialog-sub'),
  positionForm: document.getElementById('position-form'),
  posOriginalSymbol: document.getElementById('pos-original-symbol'),
  posTrancheId: document.getElementById('pos-tranche-id'),
  posSymbol: document.getElementById('pos-symbol'),
  existingSymbolsList: document.getElementById('existing-symbols-list'),
  posSymbolModeHint: document.getElementById('pos-symbol-mode-hint'),
  posEntryDate: document.getElementById('pos-entry-date'),
  posQty: document.getElementById('pos-qty'),
  posBuyPrice: document.getElementById('pos-buy-price'),
  posMarginInput: document.getElementById('pos-margin-input'),
  marginModeInr: document.getElementById('margin-mode-inr'),
  marginModePct: document.getElementById('margin-mode-pct'),
  marginAffix: document.getElementById('margin-affix'),
  marginConvertedHint: document.getElementById('margin-converted-hint'),
  posRate: document.getElementById('pos-rate'),
  posCharges: document.getElementById('pos-charges'),
  posManualLtp: document.getElementById('pos-manual-ltp'),
  posFormError: document.getElementById('pos-form-error'),
  posSubmitBtn: document.getElementById('pos-submit-btn'),

  // Live Preview inside Modal
  previewStatusBadge: document.getElementById('preview-status-badge'),
  pvPosVal: document.getElementById('pv-pos-val'),
  pvFunded: document.getElementById('pv-funded'),
  pvDays: document.getElementById('pv-days'),
  pvDailyInt: document.getElementById('pv-daily-int'),
  pvCumInt: document.getElementById('pv-cum-int'),
  pvFriction: document.getElementById('pv-friction'),
  pvBreakEven: document.getElementById('pv-breakeven'),
  pvNetPnl: document.getElementById('pv-net-pnl'),

  // Settings Dialog
  settingsDialog: document.getElementById('settings-dialog'),
  settingsForm: document.getElementById('settings-form'),
  settingDefaultRate: document.getElementById('setting-default-rate'),
  settingUseLive: document.getElementById('setting-use-live'),
  settingsSyncStatus: document.getElementById('settings-sync-status'),
  settingsRefreshBtn: document.getElementById('settings-refresh-btn'),
  settingsExportBtn: document.getElementById('settings-export-btn'),
  settingsImportBtn: document.getElementById('settings-import-btn'),
  settingsResetRepoBtn: document.getElementById('settings-reset-repo-btn'),
  settingsClearAllBtn: document.getElementById('settings-clear-all-btn'),

  // Confirm Dialog
  confirmDialog: document.getElementById('confirm-dialog'),
  confirmTitle: document.getElementById('confirm-dialog-title'),
  confirmMessage: document.getElementById('confirm-dialog-message'),
  confirmOkBtn: document.getElementById('confirm-dialog-ok'),

  // Toast
  toastRegion: document.getElementById('toast-region'),
  toastLiveFallback: document.getElementById('toast-live-fallback'),
};

/* ==========================================================================
   Share URL Builder
   ========================================================================== */

function buildShareUrl() {
  const url = new URL(window.location.href);
  url.searchParams.set('share', 'view');
  url.hash = '';
  return url.toString();
}

function updateSharePopover() {
  const shareUrl = buildShareUrl();
  dom.shareUrlInput.value = shareUrl;
  dom.sharePreviewLink.href = shareUrl;
  dom.shareUpdatedMeta.textContent = state.priceMeta.lastUpdated
    ? `Prices: ${state.priceMeta.lastUpdated}`
    : 'Prices: awaiting feed';
}

/* ==========================================================================
   Fetch Shared Repo Files
   ========================================================================== */

async function fetchRepoJSON(basePath) {
  const res = await fetch(`${basePath}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${basePath} (HTTP ${res.status})`);
  }
  return res.json();
}

async function loadRepoData({ isInitial = false, notify = false } = {}) {
  state.refreshing = true;
  renderHeaderMeta();

  let positionsError = null;
  let pricesError = null;

  const [posResult, priceResult] = await Promise.allSettled([
    fetchRepoJSON(DATA_URLS.positions),
    fetchRepoJSON(DATA_URLS.prices),
  ]);

  if (posResult.status === 'fulfilled') {
    const raw = posResult.value;
    if (Array.isArray(raw) || Array.isArray(raw?.positions)) {
      state.repoHoldings = normalizeHoldings(raw);
      state.repoLoaded = true;
    } else {
      positionsError = 'data/positions.json must be a JSON array.';
    }
  } else {
    positionsError = posResult.reason?.message || 'Could not load data/positions.json.';
  }

  if (priceResult.status === 'fulfilled') {
    const raw = priceResult.value;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const prices = parsePriceMap(raw.prices);
      state.livePrices = prices;
      state.priceMeta = {
        lastUpdated: typeof raw.lastUpdated === 'string' && raw.lastUpdated.trim()
          ? raw.lastUpdated.trim()
          : null,
        count: Object.keys(prices).length,
        error: null,
      };
    } else {
      pricesError = 'data/prices.json returned unexpected format.';
    }
  } else {
    pricesError = priceResult.reason?.message || 'Could not load data/prices.json.';
    state.priceMeta.error = pricesError;
  }

  if (state.isShareMode) {
    if (!positionsError) {
      state.holdings = normalizeHoldings(serializeHoldingsForExport(state.repoHoldings));
    }
  } else if (isInitial) {
    const rawLocal = localStorage.getItem(STORAGE_KEYS.positions);
    if (rawLocal === null) {
      state.holdings = normalizeHoldings(serializeHoldingsForExport(state.repoHoldings));
    } else {
      try {
        state.holdings = normalizeHoldings(JSON.parse(rawLocal));
      } catch {
        state.holdings = normalizeHoldings(serializeHoldingsForExport(state.repoHoldings));
      }
    }
  } else if (!hasLocalOverrides() && !positionsError) {
    state.holdings = normalizeHoldings(serializeHoldingsForExport(state.repoHoldings));
  }

  state.refreshing = false;
  updateSharePopover();
  renderAll();
  renderSettingsSyncStatus();

  if (notify) {
    if (pricesError || positionsError) {
      showSyncBanner(`Feed refresh warning — ${[pricesError, positionsError].filter(Boolean).join(' · ')}`, 'error');
      showToast('Could not refresh repo JSON files.', 'loss');
    } else {
      const stamp = state.priceMeta.lastUpdated ? ` (${state.priceMeta.lastUpdated})` : '';
      showSyncBanner(`Loaded ${state.priceMeta.count} NSE quote(s) from data/prices.json${stamp}.`, 'success');
      showToast('Prices refreshed from repo feed.', 'profit');
    }
  } else if (isInitial && state.isShareMode && positionsError) {
    showSyncBanner(`Unable to load shared portfolio: ${positionsError}`, 'error');
  }
}

/* ==========================================================================
   Rendering Helpers
   ========================================================================== */

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function renderHeaderMeta() {
  dom.asOfDate.textContent = state.todayISO;
  dom.shareModeBadge.hidden = !state.isShareMode;

  if (state.isShareMode) {
    dom.footerModeNote.textContent = state.priceMeta.lastUpdated
      ? `Read-only shared view · Updated ${state.priceMeta.lastUpdated}`
      : 'Read-only shared view · GitHub Pages';
  } else {
    dom.footerModeNote.textContent = 'Owner mode · Edits saved locally, export positions.json to publish';
  }

  if (state.refreshing) {
    dom.feedStatusChip.dataset.state = 'syncing';
    dom.feedStatusText.textContent = 'LOADING FEED...';
    dom.refreshBtn.disabled = true;
    dom.refreshBtn.classList.add('is-spinning');
    dom.refreshBtnLabel.textContent = 'Refreshing...';
    return;
  }

  dom.refreshBtn.disabled = false;
  dom.refreshBtn.classList.remove('is-spinning');
  dom.refreshBtnLabel.textContent = 'Refresh Prices';

  if (!state.settings.useLive && !state.isShareMode) {
    dom.feedStatusChip.dataset.state = 'manual';
    dom.feedStatusText.textContent = 'MANUAL LTP';
  } else if (state.priceMeta.error && state.priceMeta.count === 0) {
    dom.feedStatusChip.dataset.state = 'error';
    dom.feedStatusText.textContent = 'FEED UNAVAILABLE';
  } else if (state.priceMeta.lastUpdated) {
    dom.feedStatusChip.dataset.state = 'live';
    dom.feedStatusText.textContent = `UPDATED ${state.priceMeta.lastUpdated}`;
  } else {
    dom.feedStatusChip.dataset.state = 'manual';
    dom.feedStatusText.textContent = 'MANUAL LTP';
  }
}

function renderSummary(s) {
  dom.kpiOwnMargin.textContent = formatINR(s.ownMargin);
  const stockWord = s.stockCount === 1 ? 'stock' : 'stocks';
  const lotWord = s.totalTranches === 1 ? 'tranche' : 'tranches';
  dom.kpiOwnMarginSub.textContent = `${s.stockCount} ${stockWord} · ${s.totalTranches} ${lotWord}`;

  dom.kpiFunded.textContent = formatINR(s.funded);
  dom.kpiFundedSub.textContent = `Avg ${formatPct(s.avgRate)} p.a. · ${inrFormatter.format(s.leverage)}x lev.`;

  dom.kpiDailyBurn.textContent = '';
  dom.kpiDailyBurn.append(formatINR(s.dailyBurn), createEl('span', 'kpi-unit', '/day'));
  dom.kpiDailyBurnSub.textContent = `${formatINR(s.dailyBurn * 30)} / 30 days est.`;

  dom.kpiCumInterest.textContent = formatINR(s.cumInterest);
  dom.kpiCumInterestSub.textContent = `Total friction: ${formatINR(s.totalFriction)}`;

  const hasData = s.stockCount > 0;
  const pnlTone = !hasData ? 'neutral' : cleanZero(s.netPnl) > 0 ? 'profit' : 'loss';
  dom.kpiPnlCard.dataset.tone = pnlTone;
  dom.kpiNetRoi.dataset.tone = pnlTone;
  dom.kpiNetPnl.textContent = hasData ? formatSignedINR(s.netPnl) : '₹0.00';
  dom.kpiNetPnl.classList.toggle('text-profit', pnlTone === 'profit');
  dom.kpiNetPnl.classList.toggle('text-loss', pnlTone === 'loss');
  dom.kpiNetRoi.textContent = hasData ? formatSignedPct(s.netRoiPct) : '0.00%';
  dom.kpiNetPnlSub.textContent = `Gross ${formatSignedINR(s.grossPnl)} · ${s.clearingCount}C / ${s.bleedingCount}B`;

  const xirrFmt = formatXIRR(s.xirr);
  dom.kpiXirrCard.dataset.tone = hasData ? xirrFmt.tone : 'neutral';
  dom.kpiXirr.textContent = hasData ? xirrFmt.text : '0.00%';
  dom.kpiXirr.title = xirrFmt.title;
  dom.kpiXirr.classList.toggle('text-profit', hasData && xirrFmt.tone === 'profit');
  dom.kpiXirr.classList.toggle('text-loss', hasData && xirrFmt.tone === 'loss');
  dom.kpiXirrSub.textContent = `Wtd avg ${inrFormatter.format(s.weightedAvgDays)} days held`;

  // Split meters
  dom.meterCapitalLabel.textContent = `Own ${formatPct(s.ownSharePct)} / MTF ${formatPct(s.fundedSharePct)}`;
  dom.meterOwnBar.style.inlineSize = `${s.ownSharePct.toFixed(2)}%`;
  dom.meterFundedBar.style.inlineSize = `${s.fundedSharePct.toFixed(2)}%`;

  const clearingPct = s.stockCount > 0 ? (s.clearingCount / s.stockCount) * 100 : 0;
  const bleedingPct = s.stockCount > 0 ? (s.bleedingCount / s.stockCount) * 100 : 0;
  dom.meterHurdleLabel.textContent = `${s.clearingCount} Clearing / ${s.bleedingCount} Bleeding`;
  dom.meterClearingBar.style.inlineSize = `${clearingPct.toFixed(2)}%`;
  dom.meterBleedingBar.style.inlineSize = `${bleedingPct.toFixed(2)}%`;
}

function buildDrawerContent(h) {
  const panel = createEl('div', 'drawer-panel');

  // Left Summary Sidebar
  const sidebar = createEl('aside', 'drawer-sidebar');
  sidebar.setAttribute('aria-label', `${h.symbol} summary`);

  const sideHead = createEl('div', 'drawer-side-head');
  sideHead.append(
    createEl('span', 'drawer-eyebrow', 'Holding Summary'),
    createEl('span', 'rate-chip', `${formatPct(h.interestRate)} p.a.`)
  );
  sidebar.append(sideHead);

  const dl = createEl('dl', 'drawer-stat-list');
  const addStat = (label, value, toneClass = '') => {
    const row = createEl('div', 'drawer-stat');
    row.append(createEl('dt', '', label));
    row.append(createEl('dd', toneClass, value));
    dl.append(row);
  };

  addStat('Total Qty', qtyFormatter.format(h.totalQty));
  addStat('Avg Buy Price', `₹${formatPrice(h.avgBuyPrice)}`);
  addStat('Wtd Avg Days', `${inrFormatter.format(h.weightedAvgDays)} d`);
  addStat('Own Margin', `${formatINR(h.totalOwnMargin)} (${formatPct(h.marginPct)})`);
  addStat('MTF Funded', formatINR(h.totalFunded));
  addStat('Cum. Interest', formatINR(h.cumulativeInterest), h.cumulativeInterest > 0 ? 'text-loss' : '');
  addStat('Brok. + Taxes', formatINR(h.totalCharges));
  addStat('True Break-Even', `₹${formatPrice(h.breakEvenPrice)}`);
  sidebar.append(dl);

  // XIRR highlight card
  const xirrFmt = formatXIRR(h.xirr);
  const xirrBox = createEl('div', 'drawer-xirr-box');
  xirrBox.dataset.tone = xirrFmt.tone;
  xirrBox.title = xirrFmt.title;
  const xirrLabel = createEl('div', 'drawer-xirr-label');
  xirrLabel.append(
    createEl('span', '', 'Holding XIRR'),
    createEl('span', '', 'Annualized net return')
  );
  const xirrVal = createEl('span', `drawer-xirr-val ${xirrFmt.tone === 'profit' ? 'text-profit' : xirrFmt.tone === 'loss' ? 'text-loss' : ''}`, xirrFmt.text);
  xirrBox.append(xirrLabel, xirrVal);
  sidebar.append(xirrBox);

  // Right Transactions / Tranches Sub-table
  const right = createEl('div', 'drawer-tranches');
  const rightHead = createEl('div', 'drawer-tranches-head');
  rightHead.append(createEl('span', 'drawer-eyebrow', `Transactions / Tranches (${h.trancheCount})`));

  const addTrancheBtn = createEl('button', 'btn btn-xs btn-secondary owner-only', '+ Add Tranche');
  addTrancheBtn.type = 'button';
  addTrancheBtn.dataset.action = 'add-tranche';
  addTrancheBtn.dataset.symbol = h.symbol;
  rightHead.append(addTrancheBtn);
  right.append(rightHead);

  const scroll = createEl('div', 'drawer-table-scroll');
  const subTable = createEl('table', 'tranche-table');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  const headers = [
    ['Date', 'col-left'],
    ['Days', 'col-num'],
    ['Qty', 'col-num'],
    ['Buy Price (₹)', 'col-num'],
    ['Amount (₹)', 'col-num'],
    ['Own Margin (₹)', 'col-num'],
    ['Int. + Charges (₹)', 'col-num'],
    ['Net P&L (₹)', 'col-num'],
    ['Net P&L %', 'col-num'],
    ['Actions', 'tranche-actions-col owner-only'],
  ];
  for (const [label, cls] of headers) {
    const th = createEl('th', cls, label);
    th.scope = 'col';
    headRow.append(th);
  }
  thead.append(headRow);
  subTable.append(thead);

  const subBody = document.createElement('tbody');
  for (const t of h.tranches) {
    const tr = document.createElement('tr');
    const netTone = t.isClearing ? 'text-profit' : 'text-loss';

    tr.append(createEl('td', 'col-left', t.date));
    tr.append(createEl('td', 'col-num', `${t.daysHeld} d`));
    tr.append(createEl('td', 'col-num', qtyFormatter.format(t.qty)));
    tr.append(createEl('td', 'col-num', formatPrice(t.buyPrice)));
    tr.append(createEl('td', 'col-num', formatINR(t.positionValue)));

    const tdMargin = createEl('td', 'col-num');
    tdMargin.append(createEl('span', 'cell-primary', formatINR(t.ownMargin)));
    tdMargin.append(createEl('span', 'cell-sub', formatPct(t.marginPct)));
    tr.append(tdMargin);

    const tdFriction = createEl('td', 'col-num text-loss');
    tdFriction.append(createEl('span', 'cell-primary', formatINR(t.totalFriction)));
    tdFriction.append(createEl('span', 'cell-sub', `I: ${formatINR(t.cumulativeInterest)} · C: ${formatINR(t.charges)}`));
    tr.append(tdFriction);

    tr.append(createEl('td', `col-num ${netTone}`, formatSignedINR(t.netPnl)));
    tr.append(createEl('td', `col-num ${netTone}`, formatSignedPct(t.netPnlPct)));

    const tdAct = createEl('td', 'tranche-actions-col owner-only');
    const wrap = createEl('div', 'row-actions');

    const editBtn = createEl('button', 'icon-btn');
    editBtn.type = 'button';
    editBtn.dataset.action = 'edit-tranche';
    editBtn.dataset.symbol = h.symbol;
    editBtn.dataset.lotId = t.id;
    editBtn.setAttribute('aria-label', `Edit ${h.symbol} tranche from ${t.date}`);
    editBtn.title = `Edit lot (${t.date})`;
    editBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M11.3 2.7a1.4 1.4 0 0 1 2 2L5.6 12.4 2.5 13l.6-3.1 8.2-7.2Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/></svg>';

    const delBtn = createEl('button', 'icon-btn icon-btn-danger');
    delBtn.type = 'button';
    delBtn.dataset.action = 'delete-tranche';
    delBtn.dataset.symbol = h.symbol;
    delBtn.dataset.lotId = t.id;
    delBtn.setAttribute('aria-label', `Delete ${h.symbol} tranche from ${t.date}`);
    delBtn.title = `Delete lot (${t.date})`;
    delBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 4.5h10M6.2 4.5V3a.8.8 0 0 1 .8-.8h2a.8.8 0 0 1 .8.8v1.5M4.5 4.5l.6 8.3a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    wrap.append(editBtn, delBtn);
    tdAct.append(wrap);
    tr.append(tdAct);

    subBody.append(tr);
  }

  subTable.append(subBody);
  scroll.append(subTable);
  right.append(scroll);
  panel.append(sidebar, right);
  return panel;
}

function buildHoldingRowPair(h) {
  const isExpanded = state.expandedSymbols.has(h.symbol);
  const drawerId = `drawer-${h.symbol.replace(/[^A-Z0-9_-]/g, '_')}`;

  // 1. Summary Row
  const tr = document.createElement('tr');
  tr.className = isExpanded ? 'summary-row is-expanded' : 'summary-row';
  tr.dataset.symbol = h.symbol;
  tr.dataset.pairKey = h.symbol;

  // Store raw numeric/text sort values on cells
  const thSym = createEl('th', 'cell-symbol');
  thSym.scope = 'row';
  thSym.dataset.value = h.symbol;

  const triggerWrap = createEl('div', 'symbol-trigger-wrap');
  const expandBtn = createEl('button', 'expand-btn');
  expandBtn.type = 'button';
  expandBtn.dataset.action = 'toggle-drawer';
  expandBtn.dataset.symbol = h.symbol;
  expandBtn.setAttribute('aria-expanded', String(isExpanded));
  expandBtn.setAttribute('aria-controls', drawerId);
  expandBtn.setAttribute('aria-label', `${isExpanded ? 'Collapse' : 'Expand'} ${h.symbol} tranches`);
  expandBtn.innerHTML = '<svg class="expand-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  const symMeta = createEl('div', 'symbol-meta');
  const symTop = createEl('div', 'symbol-row');
  symTop.append(createEl('span', 'symbol-name', h.symbol));
  const tag = createEl('span', h.ltpSource === 'live' ? 'src-tag is-live' : 'src-tag', h.ltpSource === 'live' ? 'LIVE' : 'MAN');
  tag.title = h.ltpSource === 'live' ? 'Price from data/prices.json (yfinance)' : 'Manual LTP fallback';
  symTop.append(tag);

  const lotLabel = h.trancheCount === 1 ? '1 tranche' : `${h.trancheCount} tranches`;
  symMeta.append(symTop, createEl('span', 'cell-sub mono', `${qtyFormatter.format(h.totalQty)} qty · ${lotLabel}`));
  triggerWrap.append(expandBtn, symMeta);
  thSym.append(triggerWrap);
  tr.append(thSym);

  const addCell = (rawVal, primary, sub = '', toneClass = '') => {
    const td = createEl('td', `col-num ${toneClass}`.trim());
    td.dataset.value = String(rawVal);
    td.append(createEl('span', 'cell-primary', primary));
    if (sub) td.append(createEl('span', 'cell-sub', sub));
    tr.append(td);
  };

  addCell(h.avgBuyPrice, formatPrice(h.avgBuyPrice), `Wtd avg · ${inrFormatter.format(h.weightedAvgDays)}d`);
  addCell(h.ltp, formatPrice(h.ltp), h.ltpSource === 'live' ? 'Repo feed' : 'Manual');
  addCell(h.totalInvested, formatINR(h.totalInvested), `Own: ${formatINR(h.totalOwnMargin)} (${formatPct(h.marginPct)})`);
  addCell(h.totalFunded, formatINR(h.totalFunded), `${formatINR(h.dailyInterest)}/day`, h.dailyInterest > 0 ? '' : '');
  addCell(h.totalFriction, formatINR(h.totalFriction), `BE ₹${formatPrice(h.breakEvenPrice)} (${formatSignedPct(h.distanceToBePct)})`, h.totalFriction > 0 ? 'text-loss' : '');

  const netTone = h.isClearing ? 'text-profit' : 'text-loss';
  addCell(h.netRealPnl, formatSignedINR(h.netRealPnl), `${formatSignedPct(h.netRoiPct)} on margin`, netTone);

  const tdStatus = createEl('td', 'col-left col-status');
  tdStatus.dataset.value = h.statusSortKey;
  const badge = createEl('span', `status-badge ${h.isClearing ? 'badge-profit' : 'badge-loss'}`);
  const dot = createEl('span', 'badge-dot');
  dot.setAttribute('aria-hidden', 'true');
  badge.append(dot, h.statusLabel);
  tdStatus.append(badge);
  tr.append(tdStatus);

  // 2. Coin-style expandable drawer row directly beneath
  const drawerTr = document.createElement('tr');
  drawerTr.id = drawerId;
  drawerTr.className = isExpanded ? 'drawer-row is-open' : 'drawer-row';
  drawerTr.dataset.drawerFor = h.symbol;
  if (!isExpanded) drawerTr.setAttribute('inert', '');

  const drawerTd = createEl('td', 'drawer-cell');
  drawerTd.colSpan = 8;
  const collapse = createEl('div', 'drawer-collapse');
  const inner = createEl('div', 'drawer-inner');
  inner.append(buildDrawerContent(h));
  collapse.append(inner);
  drawerTd.append(collapse);
  drawerTr.append(drawerTd);

  return [tr, drawerTr];
}

function renderFooterTotals(holdings) {
  dom.tfoot.innerHTML = '';
  if (holdings.length === 0) return;

  const s = computePortfolioSummary(holdings);
  const tr = document.createElement('tr');
  const th = createEl('th', '', `TOTAL (${s.stockCount} / ${s.totalTranches} lots)`);
  th.scope = 'row';
  tr.append(th);

  const netTone = cleanZero(s.netPnl) > 0 ? 'text-profit' : 'text-loss';
  tr.append(createEl('td', 'col-num', '—'));
  tr.append(createEl('td', 'col-num', '—'));
  tr.append(createEl('td', 'col-num', `${formatINR(s.invested)}`));
  tr.append(createEl('td', 'col-num', `${formatINR(s.funded)}`));
  tr.append(createEl('td', 'col-num text-loss', `${formatINR(s.totalFriction)}`));
  tr.append(createEl('td', `col-num ${netTone}`, `${formatSignedINR(s.netPnl)} (${formatSignedPct(s.netRoiPct)})`));
  tr.append(createEl('td', 'col-left', `${s.clearingCount}C / ${s.bleedingCount}B`));

  dom.tfoot.append(tr);
}

function sortHoldingObjects(holdings) {
  const { colIndex, type, direction } = state.sort;
  const factor = direction === 'ascending' ? 1 : -1;
  const getter = (h) => {
    switch (colIndex) {
      case 0: return h.symbol;
      case 1: return h.avgBuyPrice;
      case 2: return h.ltp;
      case 3: return h.totalInvested;
      case 4: return h.totalFunded;
      case 5: return h.totalFriction;
      case 6: return h.netRealPnl;
      case 7: return h.statusSortKey;
      default: return h.symbol;
    }
  };
  return [...holdings].sort((a, b) => {
    const va = getter(a);
    const vb = getter(b);
    if (type === 'number') return factor * (Number(va) - Number(vb));
    return factor * collator.compare(String(va), String(vb));
  });
}

function refreshExistingSymbolsDatalist() {
  const frag = document.createDocumentFragment();
  for (const h of state.holdings) {
    const opt = document.createElement('option');
    opt.value = h.symbol;
    frag.append(opt);
  }
  dom.existingSymbolsList.replaceChildren(frag);
}

function updateToggleAllButton(visibleSymbols) {
  if (visibleSymbols.length === 0) {
    dom.toggleAllDrawersBtn.disabled = true;
    dom.toggleAllDrawersBtn.textContent = 'Expand All';
    return;
  }
  dom.toggleAllDrawersBtn.disabled = false;
  const allOpen = visibleSymbols.every((sym) => state.expandedSymbols.has(sym));
  dom.toggleAllDrawersBtn.textContent = allOpen ? 'Collapse All' : 'Expand All';
}

function renderAll() {
  renderHeaderMeta();
  refreshExistingSymbolsDatalist();

  const effectiveSettings = state.isShareMode ? { ...state.settings, useLive: true } : state.settings;
  const allMetrics = state.holdings.map((h) =>
    computeHoldingMetrics(h, state.todayISO, effectiveSettings, state.livePrices)
  );
  const summary = computePortfolioSummary(allMetrics);
  renderSummary(summary);

  dom.localEditsBanner.hidden = !hasLocalOverrides();

  dom.countAll.textContent = String(allMetrics.length);
  dom.countClearing.textContent = String(summary.clearingCount);
  dom.countBleeding.textContent = String(summary.bleedingCount);

  for (const pill of dom.filterPills) {
    const active = pill.dataset.filter === state.filterStatus;
    pill.classList.toggle('is-active', active);
    pill.setAttribute('aria-pressed', String(active));
  }

  const q = state.searchQuery.trim().toUpperCase();
  const filtered = allMetrics.filter((h) => {
    if (state.filterStatus === 'clearing' && !h.isClearing) return false;
    if (state.filterStatus === 'bleeding' && h.isClearing) return false;
    if (q && !h.symbol.includes(q)) return false;
    return true;
  });

  const sorted = sortHoldingObjects(filtered);
  dom.visibleCountLabel.textContent = `Showing ${sorted.length} of ${allMetrics.length}`;
  updateToggleAllButton(sorted.map((h) => h.symbol));

  const frag = document.createDocumentFragment();
  for (const h of sorted) {
    const [summaryRow, drawerRow] = buildHoldingRowPair(h);
    frag.append(summaryRow, drawerRow);
  }
  dom.tbody.replaceChildren(frag);
  renderFooterTotals(sorted);

  if (allMetrics.length === 0) {
    dom.emptyState.hidden = false;
    dom.emptyTitle.textContent = state.isShareMode
      ? 'No shared MTF holdings published'
      : 'No MTF holdings tracked yet';
    dom.emptySub.textContent = state.isShareMode
      ? 'The repository file data/positions.json is currently empty.'
      : 'Add your first NSE Margin Trading Facility trade or reload baseline holdings from data/positions.json.';
    dom.emptyAddBtn.hidden = false;
    dom.emptyResetBtn.hidden = !state.repoLoaded || state.repoHoldings.length === 0;
  } else if (sorted.length === 0) {
    dom.emptyState.hidden = false;
    dom.emptyTitle.textContent = 'No holdings match current filters';
    dom.emptySub.textContent = 'Clear the symbol filter or switch back to "All" to view active MTF stocks.';
    dom.emptyAddBtn.hidden = true;
    dom.emptyResetBtn.hidden = true;
  } else {
    dom.emptyState.hidden = true;
  }
}

/* ==========================================================================
   Accordion Expand / Collapse (in-place CSS animation, zero re-render jank)
   ========================================================================== */

function toggleHoldingDrawer(symbol) {
  const sym = normalizeSymbol(symbol);
  if (!sym) return;

  const willOpen = !state.expandedSymbols.has(sym);
  if (willOpen) state.expandedSymbols.add(sym);
  else state.expandedSymbols.delete(sym);

  const summaryRow = dom.tbody.querySelector(`tr.summary-row[data-symbol="${CSS.escape(sym)}"]`);
  const drawerRow = dom.tbody.querySelector(`tr.drawer-row[data-drawer-for="${CSS.escape(sym)}"]`);

  if (summaryRow) {
    summaryRow.classList.toggle('is-expanded', willOpen);
    const btn = summaryRow.querySelector('button[data-action="toggle-drawer"]');
    if (btn) {
      btn.setAttribute('aria-expanded', String(willOpen));
      btn.setAttribute('aria-label', `${willOpen ? 'Collapse' : 'Expand'} ${sym} tranches`);
    }
  }
  if (drawerRow) {
    drawerRow.classList.toggle('is-open', willOpen);
    if (willOpen) drawerRow.removeAttribute('inert');
    else drawerRow.setAttribute('inert', '');
  }

  const visibleSymbols = [...dom.tbody.querySelectorAll('tr.summary-row')].map((r) => r.dataset.symbol);
  updateToggleAllButton(visibleSymbols);
  dom.sortStatus.textContent = `${sym} tranches ${willOpen ? 'expanded' : 'collapsed'}`;
}

dom.toggleAllDrawersBtn.addEventListener('click', () => {
  const visibleRows = [...dom.tbody.querySelectorAll('tr.summary-row')];
  if (visibleRows.length === 0) return;
  const visibleSymbols = visibleRows.map((r) => r.dataset.symbol);
  const allOpen = visibleSymbols.every((sym) => state.expandedSymbols.has(sym));

  for (const sym of visibleSymbols) {
    if (allOpen) state.expandedSymbols.delete(sym);
    else state.expandedSymbols.add(sym);
  }
  renderAll();
  dom.sortStatus.textContent = allOpen ? 'All tranche drawers collapsed' : 'All tranche drawers expanded';
});

/* ==========================================================================
   Sortable Table (moves summary + drawer row pairs together without rebuilding)
   ========================================================================== */

function handleTableSort(button) {
  const th = button.closest('th');
  if (!th) return;

  const colIndex = th.cellIndex;
  const type = th.dataset.type || 'text';
  const direction = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';

  for (const header of dom.table.tHead.rows[0].cells) {
    header.removeAttribute('aria-sort');
  }
  th.setAttribute('aria-sort', direction);
  state.sort = { colIndex, type, direction };

  const factor = direction === 'ascending' ? 1 : -1;
  const summaryRows = [...dom.tbody.querySelectorAll('tr.summary-row')];
  const decorated = summaryRows.map((row) => {
    const drawer = dom.tbody.querySelector(`tr.drawer-row[data-drawer-for="${CSS.escape(row.dataset.symbol)}"]`);
    const cell = row.cells[colIndex];
    const raw = cell?.dataset.value ?? cell?.textContent.trim() ?? '';
    return { row, drawer, raw };
  });

  decorated.sort((a, b) => {
    if (type === 'number') return factor * (Number(a.raw) - Number(b.raw));
    return factor * collator.compare(String(a.raw), String(b.raw));
  });

  const canMoveBefore = typeof dom.tbody.moveBefore === 'function';
  for (const item of decorated) {
    if (canMoveBefore) {
      dom.tbody.moveBefore(item.row, null);
      if (item.drawer) dom.tbody.moveBefore(item.drawer, null);
    } else {
      dom.tbody.appendChild(item.row);
      if (item.drawer) dom.tbody.appendChild(item.drawer);
    }
  }

  dom.sortStatus.textContent = `Sorted by ${button.textContent.trim()}, ${direction}, ${decorated.length} holdings`;
}

dom.table.addEventListener('command', (event) => {
  if (event.command === '--sort') handleTableSort(event.source);
});

if (!('commandForElement' in HTMLButtonElement.prototype)) {
  for (const button of dom.table.tHead.querySelectorAll('button[command="--sort"]')) {
    button.addEventListener('click', () => handleTableSort(button));
  }
}

/* ==========================================================================
   Dialog & Popover Helpers + Fallbacks
   ========================================================================== */

let supportsDisplayTransition;
function canTransitionDisplay() {
  if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
  if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransition;
}

function supportsTopLayerExit() {
  return window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay();
}

async function closeModalSmooth(dialog) {
  if (!dialog.open) return;
  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 400)),
      ]);
    }
    if (!dialog.hasAttribute('data-closing')) return;
    dialog.removeAttribute('data-closing');
  }
  dialog.close();
}

if (!('commandForElement' in HTMLButtonElement.prototype)) {
  document.addEventListener('click', (event) => {
    const btn = event.target.closest('button[command][commandfor]');
    if (!btn) return;
    const cmd = btn.getAttribute('command');
    const target = document.getElementById(btn.getAttribute('commandfor'));
    if (!target) return;
    if (cmd === 'show-modal' && target instanceof HTMLDialogElement && !target.open) {
      target.showModal();
    } else if (cmd === 'close' && target instanceof HTMLDialogElement && target.open) {
      closeModalSmooth(target);
    } else if (cmd === 'toggle-popover' && typeof target.togglePopover === 'function') {
      target.togglePopover();
    }
  });
}

if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
  dom.shareBtn.addEventListener('click', () => {
    dom.sharePopover.classList.toggle(':popover-open');
    updateSharePopover();
  });
}

dom.shareBtn.addEventListener('click', updateSharePopover);
dom.sharePopover.addEventListener('beforetoggle', (e) => {
  if (e.newState === 'open') updateSharePopover();
});

if (!('closedBy' in HTMLDialogElement.prototype)) {
  const isOutsideDialog = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = isOutsideDialog(e, dialog);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && isOutsideDialog(e, dialog)) closeModalSmooth(dialog);
      pressedOutside = false;
    });
  }
}

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeModalSmooth(dialog);
  });
}

/* ==========================================================================
   Confirmation Dialog
   ========================================================================== */

let confirmResolve = null;

function askConfirm({ title, message, confirmLabel = 'Delete' }) {
  dom.confirmTitle.textContent = title;
  dom.confirmMessage.textContent = message;
  dom.confirmOkBtn.textContent = confirmLabel;
  dom.confirmDialog.returnValue = '';
  dom.confirmDialog.showModal();
  return new Promise((resolve) => {
    confirmResolve = resolve;
  });
}

dom.confirmDialog.addEventListener('close', () => {
  const confirmed = dom.confirmDialog.returnValue === 'confirm';
  dom.confirmDialog.returnValue = '';
  if (confirmResolve) {
    const fn = confirmResolve;
    confirmResolve = null;
    fn(confirmed);
  }
});

/* ==========================================================================
   Add Position / Add Tranche / Edit Tranche Modal Logic
   ========================================================================== */

function setMarginMode(mode, convertCurrentValue = true) {
  const prevMode = state.marginMode;
  state.marginMode = mode === 'pct' ? 'pct' : 'inr';

  dom.marginModeInr.classList.toggle('is-active', state.marginMode === 'inr');
  dom.marginModeInr.setAttribute('aria-pressed', String(state.marginMode === 'inr'));
  dom.marginModePct.classList.toggle('is-active', state.marginMode === 'pct');
  dom.marginModePct.setAttribute('aria-pressed', String(state.marginMode === 'pct'));

  dom.marginAffix.textContent = state.marginMode === 'pct' ? '%' : '₹';
  dom.posMarginInput.placeholder = state.marginMode === 'pct' ? '25.00' : '25000.00';

  if (state.marginMode === 'pct') dom.posMarginInput.max = '100';
  else dom.posMarginInput.removeAttribute('max');

  if (convertCurrentValue && prevMode !== state.marginMode) {
    const qty = Number(dom.posQty.value) || 0;
    const buy = Number(dom.posBuyPrice.value) || 0;
    const posVal = qty * buy;
    const currentVal = Number(dom.posMarginInput.value);

    if (posVal > 0 && Number.isFinite(currentVal) && currentVal > 0) {
      if (state.marginMode === 'pct') {
        dom.posMarginInput.value = Math.min(100, (currentVal / posVal) * 100).toFixed(2);
      } else {
        dom.posMarginInput.value = ((Math.min(100, currentVal) / 100) * posVal).toFixed(2);
      }
    }
  }

  updatePositionPreview();
}

function getOwnMarginFromForm(posValue) {
  const raw = Number(dom.posMarginInput.value);
  if (!Number.isFinite(raw) || raw <= 0) return { ownMargin: NaN, pct: NaN };
  if (state.marginMode === 'pct') {
    if (posValue <= 0) return { ownMargin: NaN, pct: raw };
    return { ownMargin: (raw / 100) * posValue, pct: raw };
  }
  return { ownMargin: raw, pct: posValue > 0 ? (raw / posValue) * 100 : NaN };
}

function updateSymbolModeHint() {
  const isEditing = Boolean(dom.posTrancheId.value);
  const sym = normalizeSymbol(dom.posSymbol.value);
  if (isEditing) {
    dom.posSymbolModeHint.textContent = `Editing lot inside ${sym}.`;
    dom.posSymbolModeHint.classList.add('is-append');
    return;
  }
  if (!sym) {
    dom.posSymbolModeHint.textContent = 'Enter a new NSE ticker or pick an existing one to add a tranche.';
    dom.posSymbolModeHint.classList.remove('is-append');
    return;
  }
  const existing = state.holdings.find((h) => h.symbol === sym);
  if (existing) {
    const lotWord = existing.tranches.length === 1 ? 'tranche' : 'tranches';
    dom.posSymbolModeHint.textContent = `Appending new tranche to existing ${sym} (${existing.tranches.length} ${lotWord}).`;
    dom.posSymbolModeHint.classList.add('is-append');
    dom.posSubmitBtn.textContent = `Add Tranche to ${sym}`;
  } else {
    dom.posSymbolModeHint.textContent = `Creating new holding for ${sym}.`;
    dom.posSymbolModeHint.classList.remove('is-append');
    dom.posSubmitBtn.textContent = 'Add Position';
  }
}

function syncFieldsWhenExistingSymbolPicked() {
  if (dom.posTrancheId.value) return;
  const sym = normalizeSymbol(dom.posSymbol.value);
  const existing = state.holdings.find((h) => h.symbol === sym);
  if (existing) {
    dom.posRate.value = existing.interestRate.toFixed(2);
    if (existing.manualLtp) dom.posManualLtp.value = existing.manualLtp.toFixed(2);
  }
  updateSymbolModeHint();
}

function updatePositionPreview() {
  const qty = Number(dom.posQty.value) || 0;
  const buy = Number(dom.posBuyPrice.value) || 0;
  const posVal = qty * buy;
  const { ownMargin, pct } = getOwnMarginFromForm(posVal);

  if (posVal > 0 && Number.isFinite(ownMargin) && ownMargin > 0) {
    if (ownMargin > posVal) {
      dom.marginConvertedHint.textContent = `Exceeds tranche value (${formatINR(posVal)}). Reduce own margin.`;
      dom.marginConvertedHint.classList.add('text-loss');
    } else {
      dom.marginConvertedHint.classList.remove('text-loss');
      const funded = posVal - ownMargin;
      dom.marginConvertedHint.textContent = state.marginMode === 'pct'
        ? `${formatPct(pct)} of ${formatINR(posVal)} = ${formatINR(ownMargin)} · Funded: ${formatINR(funded)}`
        : `${formatPct(pct)} of ${formatINR(posVal)} · Funded: ${formatINR(funded)}`;
    }
  } else {
    dom.marginConvertedHint.classList.remove('text-loss');
    dom.marginConvertedHint.textContent = 'Enter Quantity & Buy Price to see margin % / funded split.';
  }

  const sym = normalizeSymbol(dom.posSymbol.value);
  const liveRef = state.settings.useLive && Number.isFinite(state.livePrices[sym]) && state.livePrices[sym] > 0
    ? state.livePrices[sym]
    : null;
  const manualInput = Number(dom.posManualLtp.value);
  const evalLtp = liveRef ?? (manualInput > 0 ? manualInput : buy);
  const annualRate = Number(dom.posRate.value);
  const charges = Number(dom.posCharges.value) || 0;
  const date = dom.posEntryDate.value || state.todayISO;

  if (qty <= 0 || buy <= 0 || !Number.isFinite(ownMargin) || ownMargin <= 0 || ownMargin > posVal) {
    dom.pvPosVal.textContent = formatINR(posVal);
    dom.pvFunded.textContent = '₹0.00';
    dom.pvDays.textContent = `${Math.max(1, calendarDaysBetween(date, state.todayISO))} d`;
    dom.pvDailyInt.textContent = '₹0.00';
    dom.pvCumInt.textContent = '₹0.00';
    dom.pvFriction.textContent = '₹0.00';
    dom.pvBreakEven.textContent = '₹0.00';
    dom.pvNetPnl.textContent = '₹0.00 (0.00%)';
    dom.pvNetPnl.className = 'preview-v';
    dom.previewStatusBadge.className = 'status-badge badge-neutral';
    dom.previewStatusBadge.textContent = 'WAITING INPUT';
    return;
  }

  const previewHolding = computeHoldingMetrics(
    {
      symbol: sym || 'PREVIEW',
      interestRate: Number.isFinite(annualRate) && annualRate >= 0 ? annualRate : DEFAULT_RATE,
      manualLtp: evalLtp > 0 ? evalLtp : buy,
      tranches: [{ id: 'preview', date, qty, buyPrice: buy, ownMargin, charges: charges >= 0 ? charges : 0 }],
    },
    state.todayISO,
    { useLive: false },
    {}
  );
  const m = previewHolding.tranches[0];

  dom.pvPosVal.textContent = formatINR(m.positionValue);
  dom.pvFunded.textContent = formatINR(m.fundedAmount);
  dom.pvDays.textContent = `${m.daysHeld} d`;
  dom.pvDailyInt.textContent = formatINR(m.dailyInterest);
  dom.pvCumInt.textContent = formatINR(m.cumulativeInterest);
  dom.pvFriction.textContent = formatINR(m.totalFriction);
  dom.pvBreakEven.textContent = `₹${formatPrice(m.breakEvenPrice)}`;
  dom.pvNetPnl.textContent = `${formatSignedINR(m.netPnl)} (${formatSignedPct(m.netPnlPct)})`;
  dom.pvNetPnl.className = `preview-v ${m.isClearing ? 'text-profit' : 'text-loss'}`;
  dom.previewStatusBadge.className = `status-badge ${m.isClearing ? 'badge-profit' : 'badge-loss'}`;
  dom.previewStatusBadge.textContent = m.isClearing ? 'CLEARING HURDLE' : 'BLEEDING INTEREST';
}

function openAddModal(presetSymbol = '') {
  if (state.isShareMode) return;
  dom.posFormError.hidden = true;
  dom.positionForm.reset();
  dom.posOriginalSymbol.value = '';
  dom.posTrancheId.value = '';
  dom.posSymbol.readOnly = false;
  dom.posEntryDate.value = state.todayISO;
  dom.posCharges.value = '0.00';

  const sym = normalizeSymbol(presetSymbol);
  const existing = sym ? state.holdings.find((h) => h.symbol === sym) : null;

  if (existing) {
    dom.positionDialogTitle.textContent = `Add Tranche · ${existing.symbol}`;
    dom.positionDialogSub.textContent = `Append a new buy lot under ${existing.symbol} (${existing.tranches.length} existing).`;
    dom.posSymbol.value = existing.symbol;
    dom.posRate.value = existing.interestRate.toFixed(2);
    dom.posManualLtp.value = existing.manualLtp ? existing.manualLtp.toFixed(2) : '';
  } else {
    dom.positionDialogTitle.textContent = 'Add Position / Tranche';
    dom.positionDialogSub.textContent = 'Create a new stock holding or append a buy tranche to an existing symbol.';
    dom.posSymbol.value = sym;
    dom.posRate.value = state.settings.defaultRate.toFixed(2);
    dom.posManualLtp.value = '';
  }

  setMarginMode('pct', false);
  dom.posMarginInput.value = '25.00';
  updateSymbolModeHint();
  updatePositionPreview();
  dom.positionDialog.showModal();
  if (existing) dom.posQty.focus();
}

function openEditTrancheModal(symbol, lotId) {
  if (state.isShareMode) return;
  const holding = state.holdings.find((h) => h.symbol === symbol);
  const lot = holding?.tranches.find((t) => t.id === lotId);
  if (!holding || !lot) return;

  dom.posFormError.hidden = true;
  dom.positionForm.reset();
  dom.posOriginalSymbol.value = holding.symbol;
  dom.posTrancheId.value = lot.id;
  dom.posSymbol.value = holding.symbol;
  dom.posSymbol.readOnly = true;

  dom.positionDialogTitle.textContent = `Edit Tranche · ${holding.symbol}`;
  dom.positionDialogSub.textContent = `Updating lot from ${lot.date}. Rate & manual LTP apply to all ${holding.symbol} tranches.`;
  dom.posSubmitBtn.textContent = 'Save Changes';

  dom.posEntryDate.value = lot.date;
  dom.posQty.value = String(lot.qty);
  dom.posBuyPrice.value = lot.buyPrice.toFixed(2);
  dom.posRate.value = holding.interestRate.toFixed(2);
  dom.posCharges.value = lot.charges.toFixed(2);
  dom.posManualLtp.value = holding.manualLtp ? holding.manualLtp.toFixed(2) : '';

  setMarginMode('inr', false);
  dom.posMarginInput.value = lot.ownMargin.toFixed(2);
  updateSymbolModeHint();
  updatePositionPreview();
  dom.positionDialog.showModal();
}

function showFormError(msg) {
  dom.posFormError.textContent = msg;
  dom.posFormError.hidden = false;
}

dom.positionForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (state.isShareMode) return;
  dom.posFormError.hidden = true;

  const symbol = normalizeSymbol(dom.posSymbol.value);
  const date = dom.posEntryDate.value;
  const qty = Number(dom.posQty.value);
  const buyPrice = Number(dom.posBuyPrice.value);
  const interestRate = Number(dom.posRate.value);
  const charges = Number(dom.posCharges.value);
  const rawManual = dom.posManualLtp.value.trim();
  const manualLtp = rawManual === '' ? null : Number(rawManual);

  if (!symbol || !/^[A-Z0-9&._-]{1,20}$/.test(symbol)) {
    showFormError('Enter a valid NSE stock symbol (e.g. POWERGRID, CAMS, M&M).');
    dom.posSymbol.focus();
    return;
  }
  if (!isValidISODate(date)) {
    showFormError('Select a valid Tranche Buy Date.');
    dom.posEntryDate.focus();
    return;
  }
  if (!Number.isFinite(qty) || qty <= 0) {
    showFormError('Quantity must be greater than 0.');
    dom.posQty.focus();
    return;
  }
  if (!Number.isFinite(buyPrice) || buyPrice <= 0) {
    showFormError('Buy Price must be greater than ₹0.00.');
    dom.posBuyPrice.focus();
    return;
  }

  const posVal = qty * buyPrice;
  const { ownMargin } = getOwnMarginFromForm(posVal);
  if (!Number.isFinite(ownMargin) || ownMargin <= 0) {
    showFormError('Own Margin must be greater than 0.');
    dom.posMarginInput.focus();
    return;
  }
  if (ownMargin > posVal + 0.005) {
    showFormError(`Own Margin cannot exceed Tranche Amount (${formatINR(posVal)}).`);
    dom.posMarginInput.focus();
    return;
  }
  if (!Number.isFinite(interestRate) || interestRate < 0 || interestRate > 100) {
    showFormError('Annual MTF Rate must be between 0% and 100%.');
    dom.posRate.focus();
    return;
  }
  if (!Number.isFinite(charges) || charges < 0) {
    showFormError('Brokerage + Taxes/Charges cannot be negative.');
    dom.posCharges.focus();
    return;
  }
  if (manualLtp !== null && (!Number.isFinite(manualLtp) || manualLtp <= 0)) {
    showFormError('Manual LTP Override must be positive (or leave blank to use live feed).');
    dom.posManualLtp.focus();
    return;
  }

  const lotId = dom.posTrancheId.value || makeLotId();
  const tranchePayload = {
    id: lotId,
    date,
    qty,
    buyPrice: round2(buyPrice),
    ownMargin: round2(Math.min(ownMargin, posVal)),
    charges: round2(charges),
  };

  let holding = state.holdings.find((h) => h.symbol === symbol);
  const isEditing = Boolean(dom.posTrancheId.value);
  let toastMsg;

  if (holding) {
    holding.interestRate = round2(interestRate);
    if (manualLtp !== null) holding.manualLtp = round2(manualLtp);

    if (isEditing) {
      const idx = holding.tranches.findIndex((t) => t.id === lotId);
      if (idx !== -1) holding.tranches[idx] = tranchePayload;
      toastMsg = `Updated tranche for ${symbol}.`;
    } else {
      holding.tranches.push(tranchePayload);
      toastMsg = `Added tranche to ${symbol} (${holding.tranches.length} lots total).`;
    }
    holding.tranches.sort((a, b) => collator.compare(a.date, b.date) || collator.compare(a.id, b.id));
  } else {
    state.holdings.push({
      symbol,
      interestRate: round2(interestRate),
      manualLtp: manualLtp !== null ? round2(manualLtp) : round2(buyPrice),
      tranches: [tranchePayload],
    });
    toastMsg = `Added new holding ${symbol}.`;
  }

  // Auto-expand the affected stock drawer so the user immediately sees the new/edited tranche
  state.expandedSymbols.add(symbol);

  persistHoldings();
  renderAll();
  closeModalSmooth(dom.positionDialog);
  showToast(toastMsg, 'profit');
});

for (const input of [dom.posSymbol, dom.posEntryDate, dom.posQty, dom.posBuyPrice, dom.posMarginInput, dom.posRate, dom.posCharges, dom.posManualLtp]) {
  input.addEventListener('input', updatePositionPreview);
}
dom.posSymbol.addEventListener('input', updateSymbolModeHint);
dom.posSymbol.addEventListener('change', syncFieldsWhenExistingSymbolPicked);
dom.posSymbol.addEventListener('blur', () => {
  dom.posSymbol.value = normalizeSymbol(dom.posSymbol.value);
  syncFieldsWhenExistingSymbolPicked();
});
dom.marginModeInr.addEventListener('click', () => setMarginMode('inr', true));
dom.marginModePct.addEventListener('click', () => setMarginMode('pct', true));

/* ==========================================================================
   Settings Modal
   ========================================================================== */

function populateSettingsModal() {
  dom.settingDefaultRate.value = state.settings.defaultRate.toFixed(2);
  dom.settingUseLive.checked = state.settings.useLive;
  renderSettingsSyncStatus();
}

function renderSettingsSyncStatus() {
  const box = dom.settingsSyncStatus;
  if (state.refreshing) {
    box.dataset.tone = 'neutral';
    box.textContent = 'Refreshing data/positions.json and data/prices.json...';
    return;
  }
  if (state.priceMeta.error && state.priceMeta.count === 0) {
    box.dataset.tone = 'loss';
    box.textContent = `Price feed unavailable (${state.priceMeta.error}). Showing Manual LTP fallback.`;
    return;
  }
  if (state.priceMeta.lastUpdated) {
    box.dataset.tone = 'profit';
    box.textContent = `data/prices.json · Last updated ${state.priceMeta.lastUpdated} · ${state.priceMeta.count} quote(s) available.`;
    return;
  }
  box.dataset.tone = 'neutral';
  box.textContent = 'No automated prices loaded yet. Run the GitHub Actions workflow to populate data/prices.json.';
}

function showSyncBanner(message, tone = 'success') {
  dom.syncBanner.hidden = false;
  dom.syncBanner.className = `banner ${tone === 'error' ? 'banner-error' : 'banner-success'}`;
  dom.syncBannerText.textContent = message;
}

dom.settingsBtn.addEventListener('click', populateSettingsModal);
dom.settingsRefreshBtn.addEventListener('click', () => loadRepoData({ notify: true }));

dom.settingsForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const rate = Number(dom.settingDefaultRate.value);
  state.settings = {
    defaultRate: Number.isFinite(rate) && rate >= 0 && rate <= 100 ? round2(rate) : DEFAULT_RATE,
    useLive: dom.settingUseLive.checked,
  };
  persistSettings();
  renderAll();
  closeModalSmooth(dom.settingsDialog);
  showToast('Settings saved.', 'profit');
});

/* ==========================================================================
   Copy Button (Invoker Commands + Clipboard API + fallbacks)
   ========================================================================== */

const copyTimers = new WeakMap();
let lastCopyMessage = '';

function legacyCopy(text) {
  const previousFocus = document.activeElement;
  const field = Object.assign(document.createElement('textarea'), { value: text });
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

function reportCopy(button, ok) {
  const tip = button.nextElementSibling;
  clearTimeout(copyTimers.get(button));
  button.removeAttribute('data-copied');
  button.removeAttribute('data-failed');
  let message = ok ? 'Copied' : 'Copy failed';
  if (message === lastCopyMessage) message += '\u00A0';
  lastCopyMessage = message;
  if (tip) tip.textContent = '';
  void button.offsetWidth;
  button.setAttribute(ok ? 'data-copied' : 'data-failed', '');
  requestAnimationFrame(() => {
    if (tip) tip.textContent = message;
  });
  copyTimers.set(button, setTimeout(() => {
    button.removeAttribute('data-copied');
    button.removeAttribute('data-failed');
    if (tip) tip.textContent = '';
  }, 2000));
}

async function copyTargetText(button, target) {
  if (!button || !target) return;
  const text = target.matches('input, textarea') ? target.value : target.innerText.trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    reportCopy(button, true);
  } catch {
    if (legacyCopy(text)) reportCopy(button, true);
    else reportCopy(button, false);
  }
}

if ('CommandEvent' in window) {
  document.addEventListener('command', (event) => {
    if (event.command === '--copy') copyTargetText(event.source, event.target);
  }, true);
} else {
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented) return;
    const button = event.target.closest('button[command="--copy"]');
    if (!button) return;
    const target = document.getElementById(button.getAttribute('commandfor'));
    if (target) copyTargetText(button, target);
  });
}

/* ==========================================================================
   Export / Import positions.json & Reset to Repo
   ========================================================================== */

function exportPositionsJson() {
  const payload = serializeHoldingsForExport(state.holdings);
  const blob = new Blob([JSON.stringify(payload, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'positions.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  const lotCount = payload.reduce((acc, h) => acc + h.tranches.length, 0);
  showToast(`Exported ${payload.length} holding(s) / ${lotCount} tranche(s) as positions.json.`, 'profit');
}

async function handleImportFile(file) {
  if (!file || state.isShareMode) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const rawList = Array.isArray(parsed) ? parsed : parsed?.positions;
    if (!Array.isArray(rawList)) {
      throw new Error('JSON must be a holdings array (grouped tranches or legacy flat format).');
    }

    const cleaned = normalizeHoldings(rawList);
    if (rawList.length > 0 && cleaned.length === 0) {
      throw new Error('No valid MTF holdings or tranches found in file.');
    }

    const lotCount = cleaned.reduce((acc, h) => acc + h.tranches.length, 0);
    if (state.holdings.length > 0) {
      const ok = await askConfirm({
        title: 'Import positions.json?',
        message: `Replace your current ${state.holdings.length} holding(s) with ${cleaned.length} holding(s) (${lotCount} tranches) from "${file.name}"?`,
        confirmLabel: 'Replace Book',
      });
      if (!ok) return;
    }

    state.holdings = cleaned;
    persistHoldings();
    renderAll();
    if (dom.settingsDialog.open) populateSettingsModal();
    showToast(`Imported ${cleaned.length} holding(s) / ${lotCount} tranche(s).`, 'profit');
  } catch (err) {
    showToast(`Import failed: ${err?.message || 'Invalid JSON file.'}`, 'loss');
  } finally {
    dom.importFileInput.value = '';
  }
}

async function resetToRepoPositions() {
  if (state.isShareMode || !state.repoLoaded) {
    showToast('Repo data/positions.json is not available yet.', 'loss');
    return;
  }
  const repoLots = state.repoHoldings.reduce((acc, h) => acc + h.tranches.length, 0);
  const ok = await askConfirm({
    title: 'Reset to repo positions.json?',
    message: `Discard local browser edits and reload ${state.repoHoldings.length} holding(s) (${repoLots} tranches) from data/positions.json?`,
    confirmLabel: 'Reset Book',
  });
  if (!ok) return;
  state.holdings = normalizeHoldings(serializeHoldingsForExport(state.repoHoldings));
  try {
    localStorage.removeItem(STORAGE_KEYS.positions);
  } catch {
    // ignore storage errors
  }
  renderAll();
  showToast('Reset to repository data/positions.json.', 'profit');
}

/* ==========================================================================
   Toast Notifications
   ========================================================================== */

const queuedToasts = [];

function showToast(message, tone = 'neutral') {
  if (document.querySelector('dialog[open]')) {
    queuedToasts.push({ message, tone });
    return;
  }

  const toast = createEl('div', 'toast-item');
  toast.dataset.tone = tone;
  const textSpan = createEl('span', '', message);
  const closeBtn = createEl('button', 'toast-close', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Dismiss notification');

  toast.append(textSpan, closeBtn);
  dom.toastRegion.append(toast);

  if (typeof document.ariaNotify === 'function') {
    document.ariaNotify(message);
  } else {
    dom.toastLiveFallback.textContent = '';
    requestAnimationFrame(() => {
      dom.toastLiveFallback.textContent = message;
    });
  }

  let timer = null;
  const dismiss = () => {
    clearTimeout(timer);
    toast.remove();
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (toast.contains(document.activeElement)) {
        schedule();
        return;
      }
      dismiss();
    }, 4500);
  };

  closeBtn.addEventListener('click', dismiss);
  toast.addEventListener('pointerenter', () => clearTimeout(timer));
  toast.addEventListener('pointerleave', schedule);
  toast.addEventListener('focusin', () => clearTimeout(timer));
  toast.addEventListener('focusout', schedule);

  while (dom.toastRegion.children.length > 3) {
    dom.toastRegion.firstElementChild.remove();
  }
  schedule();
}

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('close', () => {
    if (!document.querySelector('dialog[open]') && queuedToasts.length > 0) {
      while (queuedToasts.length > 0) {
        const next = queuedToasts.shift();
        showToast(next.message, next.tone);
      }
    }
  });
}

/* ==========================================================================
   Event Wiring
   ========================================================================== */

dom.refreshBtn.addEventListener('click', () => loadRepoData({ notify: true }));
dom.addPositionBtn.addEventListener('click', () => openAddModal(''));
dom.emptyAddBtn.addEventListener('click', () => openAddModal(''));
dom.emptyResetBtn.addEventListener('click', resetToRepoPositions);
dom.exportBtn.addEventListener('click', exportPositionsJson);
dom.bannerExportBtn.addEventListener('click', exportPositionsJson);
dom.settingsExportBtn.addEventListener('click', exportPositionsJson);
dom.bannerResetRepoBtn.addEventListener('click', resetToRepoPositions);
dom.settingsResetRepoBtn.addEventListener('click', resetToRepoPositions);
dom.importBtn.addEventListener('click', () => dom.importFileInput.click());
dom.settingsImportBtn.addEventListener('click', () => dom.importFileInput.click());
dom.importFileInput.addEventListener('change', (e) => handleImportFile(e.target.files?.[0]));
dom.dismissSyncBannerBtn.addEventListener('click', () => { dom.syncBanner.hidden = true; });

dom.settingsClearAllBtn.addEventListener('click', async () => {
  if (state.isShareMode) return;
  if (state.holdings.length === 0) {
    showToast('No holdings to clear.', 'neutral');
    return;
  }
  const ok = await askConfirm({
    title: 'Clear all holdings?',
    message: `Remove all ${state.holdings.length} holding(s) from your local browser book? You can always reset back to data/positions.json.`,
    confirmLabel: 'Clear All',
  });
  if (!ok) return;
  state.holdings = [];
  state.expandedSymbols.clear();
  persistHoldings();
  renderAll();
  showToast('Local holdings cleared.', 'neutral');
});

// Delegated clicks for row expand/collapse & per-tranche actions
dom.tbody.addEventListener('click', async (event) => {
  const actionBtn = event.target.closest('button[data-action]');
  if (actionBtn) {
    const { action, symbol, lotId } = actionBtn.dataset;
    if (action === 'toggle-drawer') {
      toggleHoldingDrawer(symbol);
      return;
    }
    if (state.isShareMode) return;

    if (action === 'add-tranche') {
      openAddModal(symbol);
      return;
    }
    if (action === 'edit-tranche') {
      openEditTrancheModal(symbol, lotId);
      return;
    }
    if (action === 'delete-tranche') {
      const holding = state.holdings.find((h) => h.symbol === symbol);
      const lot = holding?.tranches.find((t) => t.id === lotId);
      if (!holding || !lot) return;

      const isLast = holding.tranches.length === 1;
      const ok = await askConfirm({
        title: isLast ? `Delete final tranche & remove ${symbol}?` : `Delete ${symbol} tranche?`,
        message: isLast
          ? `Remove the last lot (${qtyFormatter.format(lot.qty)} shares bought ${lot.date}) and remove ${symbol} from your MTF book?`
          : `Remove ${qtyFormatter.format(lot.qty)} shares bought on ${lot.date} at ₹${formatPrice(lot.buyPrice)} from ${symbol}?`,
        confirmLabel: 'Delete Tranche',
      });
      if (!ok) return;

      holding.tranches = holding.tranches.filter((t) => t.id !== lotId);
      if (holding.tranches.length === 0) {
        state.holdings = state.holdings.filter((h) => h.symbol !== symbol);
        state.expandedSymbols.delete(symbol);
      }
      persistHoldings();
      renderAll();
      showToast(isLast ? `Removed ${symbol}.` : `Deleted ${symbol} tranche (${lot.date}).`, 'neutral');
      return;
    }
  }

  // Clicking anywhere on a summary row toggles its drawer
  const summaryRow = event.target.closest('tr.summary-row');
  if (summaryRow && summaryRow.dataset.symbol) {
    toggleHoldingDrawer(summaryRow.dataset.symbol);
  }
});

dom.searchInput.addEventListener('input', (event) => {
  state.searchQuery = event.target.value;
  renderAll();
});

for (const pill of dom.filterPills) {
  pill.addEventListener('click', () => {
    state.filterStatus = pill.dataset.filter || 'all';
    renderAll();
  });
}

setInterval(() => {
  const nowISO = getTodayISO();
  if (nowISO !== state.todayISO) {
    state.todayISO = nowISO;
    renderAll();
  }
}, 60_000);

/* ==========================================================================
   Bootstrap
   ========================================================================== */

function init() {
  if (state.isShareMode) {
    document.body.classList.add('is-share-mode');
  } else {
    state.settings = sanitizeSettings(safeReadJSON(STORAGE_KEYS.settings, DEFAULT_SETTINGS));
  }

  updateSharePopover();
  renderAll();
  loadRepoData({ isInitial: true, notify: false });
}

init();
