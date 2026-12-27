/* ==========================================================================
   MTF Hurdle Tracker — Client-Side State, Math Engine & Shared Repo Sync
   Pure vanilla ES6+, zero dependencies.
   Supports:
     - Normal Mode (Owner): loads ./data/positions.json baseline + localStorage edits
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

function makeId() {
  if (crypto?.randomUUID) return crypto.randomUUID();
  return `pos_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

/* ==========================================================================
   Core Calculation Engine
   ========================================================================== */

function resolvePositionLtp(pos, settings, livePrices) {
  const sym = normalizeSymbol(pos.symbol);
  if (settings.useLive && livePrices && Number.isFinite(livePrices[sym]) && livePrices[sym] > 0) {
    return { ltp: livePrices[sym], source: 'live' };
  }
  return { ltp: Number(pos.manualLtp) || 0, source: 'manual' };
}

function computePositionMetrics(pos, todayISO, settings, livePrices) {
  const qty = Math.max(0, Number(pos.quantity) || 0);
  const buyPrice = Math.max(0, Number(pos.buyPrice) || 0);
  const positionValue = qty * buyPrice;

  const rawMargin = Math.max(0, Number(pos.ownMargin) || 0);
  const ownMargin = Math.min(rawMargin, positionValue);
  const fundedAmount = Math.max(0, positionValue - ownMargin);
  const marginPct = positionValue > 0 ? (ownMargin / positionValue) * 100 : 0;
  const leverage = ownMargin > 0 ? positionValue / ownMargin : 0;

  const annualRate = Math.max(0, Number(pos.annualRate) || 0);
  const charges = Math.max(0, Number(pos.charges) || 0);

  const rawDays = calendarDaysBetween(pos.entryDate, todayISO);
  const daysHeld = Math.max(1, rawDays);

  const dailyInterest = fundedAmount * (annualRate / 100 / 365);
  const cumulativeInterest = dailyInterest * daysHeld;
  const totalFriction = cumulativeInterest + charges;

  const { ltp, source } = resolvePositionLtp(pos, settings, livePrices);
  const currentValue = qty * ltp;
  const grossPnl = currentValue - positionValue;
  const netRealPnl = grossPnl - totalFriction;
  const breakEvenPrice = qty > 0 ? (positionValue + totalFriction) / qty : 0;
  const netRoiPct = ownMargin > 0 ? (netRealPnl / ownMargin) * 100 : 0;

  const distanceToBePct = breakEvenPrice > 0 ? ((ltp - breakEvenPrice) / breakEvenPrice) * 100 : 0;
  const dailyBeCreep = qty > 0 ? dailyInterest / qty : 0;
  const isClearing = cleanZero(netRealPnl) > 0;

  return {
    id: pos.id,
    symbol: normalizeSymbol(pos.symbol),
    entryDate: pos.entryDate,
    quantity: qty,
    buyPrice,
    ownMargin,
    marginPct,
    leverage,
    positionValue,
    fundedAmount,
    annualRate,
    charges,
    daysHeld,
    dailyInterest,
    cumulativeInterest,
    totalFriction,
    ltp,
    ltpSource: source,
    currentValue,
    grossPnl,
    netRealPnl,
    breakEvenPrice,
    netRoiPct,
    distanceToBePct,
    dailyBeCreep,
    isClearing,
    statusLabel: isClearing ? 'CLEARING HURDLE' : 'BLEEDING INTEREST',
    statusSortKey: isClearing ? 'CLEARING' : 'BLEEDING',
  };
}

function computePortfolioSummary(rows) {
  let ownMargin = 0;
  let funded = 0;
  let posValue = 0;
  let dailyBurn = 0;
  let cumInterest = 0;
  let totalCharges = 0;
  let totalFriction = 0;
  let grossPnl = 0;
  let netPnl = 0;
  let weightedRateNum = 0;
  let clearingCount = 0;
  let bleedingCount = 0;

  for (const r of rows) {
    ownMargin += r.ownMargin;
    funded += r.fundedAmount;
    posValue += r.positionValue;
    dailyBurn += r.dailyInterest;
    cumInterest += r.cumulativeInterest;
    totalCharges += r.charges;
    totalFriction += r.totalFriction;
    grossPnl += r.grossPnl;
    netPnl += r.netRealPnl;
    weightedRateNum += r.fundedAmount * r.annualRate;
    if (r.isClearing) clearingCount++;
    else bleedingCount++;
  }

  const netRoiPct = ownMargin > 0 ? (netPnl / ownMargin) * 100 : 0;
  const avgRate = funded > 0 ? weightedRateNum / funded : 0;
  const ownSharePct = posValue > 0 ? (ownMargin / posValue) * 100 : 0;
  const fundedSharePct = posValue > 0 ? (funded / posValue) * 100 : 0;
  const leverage = ownMargin > 0 ? posValue / ownMargin : 0;

  return {
    count: rows.length,
    ownMargin,
    funded,
    posValue,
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
    clearingCount,
    bleedingCount,
  };
}

/* ==========================================================================
   Persistence & Sanitization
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

function sanitizePosition(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const symbol = normalizeSymbol(raw.symbol);
  if (!symbol) return null;

  const todayISO = getTodayISO();
  const entryDate = isValidISODate(raw.entryDate) ? raw.entryDate : todayISO;
  const quantity = Number(raw.quantity);
  const buyPrice = Number(raw.buyPrice);
  const ownMargin = Number(raw.ownMargin);
  const annualRate = raw.annualRate === undefined ? DEFAULT_RATE : Number(raw.annualRate);
  const charges = raw.charges === undefined ? 0 : Number(raw.charges);
  const manualLtp = Number(raw.manualLtp ?? buyPrice);

  if (!Number.isFinite(quantity) || quantity <= 0) return null;
  if (!Number.isFinite(buyPrice) || buyPrice <= 0) return null;
  if (!Number.isFinite(ownMargin) || ownMargin <= 0) return null;
  if (!Number.isFinite(annualRate) || annualRate < 0) return null;
  if (!Number.isFinite(charges) || charges < 0) return null;
  if (!Number.isFinite(manualLtp) || manualLtp <= 0) return null;

  const posVal = quantity * buyPrice;
  const clampedMargin = Math.min(ownMargin, posVal);
  const marginMode = raw.marginMode === 'pct' ? 'pct' : 'inr';
  const marginPercent = Number.isFinite(Number(raw.marginPercent))
    ? Math.min(100, Math.max(0.01, Number(raw.marginPercent)))
    : (posVal > 0 ? (clampedMargin / posVal) * 100 : 25);

  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : makeId(),
    symbol,
    entryDate,
    quantity,
    buyPrice: Math.round(buyPrice * 100) / 100,
    ownMargin: Math.round(clampedMargin * 100) / 100,
    marginMode,
    marginPercent: Math.round(marginPercent * 100) / 100,
    annualRate: Math.round(annualRate * 100) / 100,
    charges: Math.round(charges * 100) / 100,
    manualLtp: Math.round(manualLtp * 100) / 100,
  };
}

function sanitizeSettings(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS };
  const rate = Number(raw.defaultRate);
  return {
    defaultRate: Number.isFinite(rate) && rate >= 0 && rate <= 100 ? Math.round(rate * 100) / 100 : DEFAULT_RATE,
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
      out[sym] = Math.round(num * 100) / 100;
    }
  }
  return out;
}

function positionsSignature(list) {
  return JSON.stringify(
    list.map((p) => ({
      symbol: normalizeSymbol(p.symbol),
      entryDate: p.entryDate,
      quantity: Number(p.quantity),
      buyPrice: Math.round(Number(p.buyPrice) * 100) / 100,
      ownMargin: Math.round(Number(p.ownMargin) * 100) / 100,
      annualRate: Math.round(Number(p.annualRate) * 100) / 100,
      charges: Math.round(Number(p.charges) * 100) / 100,
      manualLtp: Math.round(Number(p.manualLtp) * 100) / 100,
    }))
  );
}

/* ==========================================================================
   Application State
   ========================================================================== */

const state = {
  todayISO: getTodayISO(),
  isShareMode,
  positions: [],
  repoPositions: [],
  repoLoaded: false,
  settings: { ...DEFAULT_SETTINGS },
  livePrices: {},
  priceMeta: { lastUpdated: null, count: 0, error: null },
  filterStatus: 'all', // 'all' | 'clearing' | 'bleeding'
  searchQuery: '',
  sort: { colIndex: 0, type: 'text', direction: 'ascending' },
  marginMode: 'inr',
  refreshing: false,
};

function persistPositions() {
  if (state.isShareMode) return;
  safeWriteJSON(STORAGE_KEYS.positions, state.positions);
}

function persistSettings() {
  if (state.isShareMode) return;
  safeWriteJSON(STORAGE_KEYS.settings, state.settings);
}

function hasLocalOverrides() {
  if (state.isShareMode || !state.repoLoaded) return false;
  return positionsSignature(state.positions) !== positionsSignature(state.repoPositions);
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

  // Position Dialog
  positionDialog: document.getElementById('position-dialog'),
  positionDialogTitle: document.getElementById('position-dialog-title'),
  positionForm: document.getElementById('position-form'),
  posId: document.getElementById('pos-id'),
  posSymbol: document.getElementById('pos-symbol'),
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

  // Live Preview inside Position Dialog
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
   Fetch Shared Repo Files (data/positions.json & data/prices.json)
   ========================================================================== */

async function fetchRepoJSON(basePath) {
  const bust = `${basePath}?t=${Date.now()}`;
  const res = await fetch(bust, { cache: 'no-store' });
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
    const list = Array.isArray(raw) ? raw : raw?.positions;
    if (Array.isArray(list)) {
      state.repoPositions = list.map(sanitizePosition).filter(Boolean);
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

  // Decide which positions to display
  if (state.isShareMode) {
    if (!positionsError) {
      state.positions = state.repoPositions.map((p) => ({ ...p }));
    }
  } else if (isInitial) {
    const rawLocal = localStorage.getItem(STORAGE_KEYS.positions);
    if (rawLocal === null) {
      state.positions = state.repoPositions.map((p) => ({ ...p }));
    } else {
      try {
        const parsed = JSON.parse(rawLocal);
        state.positions = Array.isArray(parsed) ? parsed.map(sanitizePosition).filter(Boolean) : [];
      } catch {
        state.positions = state.repoPositions.map((p) => ({ ...p }));
      }
    }
  } else if (!hasLocalOverrides() && !positionsError) {
    // No local divergence -> keep synced with repo baseline
    state.positions = state.repoPositions.map((p) => ({ ...p }));
  }

  state.refreshing = false;
  updateSharePopover();
  renderAll();
  renderSettingsSyncStatus();

  if (notify) {
    if (pricesError || positionsError) {
      const detail = [pricesError, positionsError].filter(Boolean).join(' · ');
      showSyncBanner(`Feed refresh warning — ${detail}`, 'error');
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
   Rendering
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

function renderSummary(summary) {
  dom.kpiOwnMargin.textContent = formatINR(summary.ownMargin);
  dom.kpiOwnMarginSub.textContent = `${summary.count} ${summary.count === 1 ? 'position' : 'positions'} · ${formatPct(summary.ownSharePct)} equity`;

  dom.kpiFunded.textContent = formatINR(summary.funded);
  dom.kpiFundedSub.textContent = `Avg ${formatPct(summary.avgRate)} p.a. · ${inrFormatter.format(summary.leverage)}x lev.`;

  dom.kpiDailyBurn.textContent = '';
  dom.kpiDailyBurn.append(formatINR(summary.dailyBurn));
  dom.kpiDailyBurn.append(createEl('span', 'kpi-unit', '/day'));
  dom.kpiDailyBurnSub.textContent = `${formatINR(summary.dailyBurn * 30)} / 30 days est.`;

  dom.kpiCumInterest.textContent = formatINR(summary.cumInterest);
  dom.kpiCumInterestSub.textContent = `Total friction: ${formatINR(summary.totalFriction)}`;

  const hasPositions = summary.count > 0;
  const tone = !hasPositions ? 'neutral' : cleanZero(summary.netPnl) > 0 ? 'profit' : 'loss';
  dom.kpiPnlCard.dataset.tone = tone;
  dom.kpiNetRoi.dataset.tone = tone;

  dom.kpiNetPnl.textContent = hasPositions ? formatSignedINR(summary.netPnl) : '₹0.00';
  dom.kpiNetPnl.classList.toggle('text-profit', tone === 'profit');
  dom.kpiNetPnl.classList.toggle('text-loss', tone === 'loss');

  dom.kpiNetRoi.textContent = hasPositions ? formatSignedPct(summary.netRoiPct) : '0.00%';
  dom.kpiNetPnlSub.textContent = `Gross ${formatSignedINR(summary.grossPnl)} · ${summary.clearingCount} clearing / ${summary.bleedingCount} bleeding`;

  // Meters
  dom.meterCapitalLabel.textContent = `Own ${formatPct(summary.ownSharePct)} / MTF ${formatPct(summary.fundedSharePct)}`;
  dom.meterOwnBar.style.inlineSize = `${summary.ownSharePct.toFixed(2)}%`;
  dom.meterFundedBar.style.inlineSize = `${summary.fundedSharePct.toFixed(2)}%`;

  const clearingPct = summary.count > 0 ? (summary.clearingCount / summary.count) * 100 : 0;
  const bleedingPct = summary.count > 0 ? (summary.bleedingCount / summary.count) * 100 : 0;
  dom.meterHurdleLabel.textContent = `${summary.clearingCount} Clearing / ${summary.bleedingCount} Bleeding`;
  dom.meterClearingBar.style.inlineSize = `${clearingPct.toFixed(2)}%`;
  dom.meterBleedingBar.style.inlineSize = `${bleedingPct.toFixed(2)}%`;
}

function buildPositionRow(m) {
  const tr = document.createElement('tr');
  tr.dataset.id = m.id;
  tr.dataset.status = m.isClearing ? 'clearing' : 'bleeding';
  tr.dataset.symbol = m.symbol;

  // 0: Symbol (sticky row header)
  const thSym = createEl('th', 'cell-symbol');
  thSym.scope = 'row';
  thSym.dataset.value = m.symbol;
  const symTop = createEl('div', 'symbol-row');
  symTop.append(createEl('span', 'symbol-name', m.symbol));
  const tag = createEl('span', m.ltpSource === 'live' ? 'src-tag is-live' : 'src-tag', m.ltpSource === 'live' ? 'LIVE' : 'MAN');
  tag.title = m.ltpSource === 'live' ? 'Price from data/prices.json (yfinance)' : 'Manual LTP fallback';
  symTop.append(tag);
  thSym.append(symTop);
  thSym.append(createEl('span', 'cell-sub mono', m.entryDate));
  tr.append(thSym);

  const addNumCell = (label, rawVal, primary, sub = '', toneClass = '') => {
    const td = createEl('td', `col-num ${toneClass}`.trim());
    td.dataset.label = label;
    td.dataset.value = String(rawVal);
    td.append(createEl('span', 'cell-primary', primary));
    if (sub) td.append(createEl('span', 'cell-sub', sub));
    tr.append(td);
    return td;
  };

  addNumCell('Qty', m.quantity, qtyFormatter.format(m.quantity));
  addNumCell('Buy ₹', m.buyPrice, formatPrice(m.buyPrice));
  addNumCell('LTP ₹', m.ltp, formatPrice(m.ltp), m.ltpSource === 'live' ? 'Repo feed' : 'Manual');
  addNumCell('Pos. Value', m.positionValue, formatINR(m.positionValue));
  addNumCell('Own Margin', m.ownMargin, formatINR(m.ownMargin), formatPct(m.marginPct));
  addNumCell('Funded', m.fundedAmount, formatINR(m.fundedAmount), `${formatPct(m.annualRate)} p.a.`);
  addNumCell('Days', m.daysHeld, String(m.daysHeld), m.daysHeld === 1 ? 'min 1d' : 'cal. days');
  addNumCell('Daily Int.', m.dailyInterest, formatINR(m.dailyInterest), `₹${formatPrice(m.dailyBeCreep)}/sh`, m.dailyInterest > 0 ? 'text-loss' : '');
  addNumCell('Cum. Int.', m.cumulativeInterest, formatINR(m.cumulativeInterest), '', m.cumulativeInterest > 0 ? 'text-loss' : '');
  addNumCell('Friction', m.totalFriction, formatINR(m.totalFriction), `Tax: ${formatINR(m.charges)}`, m.totalFriction > 0 ? 'text-loss' : '');
  addNumCell('Break-Even', m.breakEvenPrice, formatPrice(m.breakEvenPrice), `${formatSignedPct(m.distanceToBePct)} vs BE`);

  const grossTone = cleanZero(m.grossPnl) > 0 ? 'text-profit' : cleanZero(m.grossPnl) < 0 ? 'text-loss' : '';
  addNumCell('Gross P&L', m.grossPnl, formatSignedINR(m.grossPnl), '', grossTone);

  const netTone = m.isClearing ? 'text-profit' : 'text-loss';
  addNumCell('Net Real P&L', m.netRealPnl, formatSignedINR(m.netRealPnl), '', netTone);
  addNumCell('Net ROI %', m.netRoiPct, formatSignedPct(m.netRoiPct), `${inrFormatter.format(m.leverage)}x lev.`, netTone);

  // 15: Hurdle Status Badge
  const tdStatus = createEl('td', 'col-left');
  tdStatus.dataset.label = 'Hurdle Status';
  tdStatus.dataset.value = m.statusSortKey;
  const badge = createEl('span', `status-badge ${m.isClearing ? 'badge-profit' : 'badge-loss'}`);
  const dot = createEl('span', 'badge-dot');
  dot.setAttribute('aria-hidden', 'true');
  badge.append(dot, m.statusLabel);
  tdStatus.append(badge);
  tr.append(tdStatus);

  // 16: Actions (hidden automatically in Share Mode)
  const tdAct = createEl('td', 'col-actions owner-only');
  tdAct.dataset.label = 'Actions';
  const wrap = createEl('div', 'row-actions');

  const editBtn = createEl('button', 'icon-btn');
  editBtn.type = 'button';
  editBtn.dataset.action = 'edit';
  editBtn.dataset.id = m.id;
  editBtn.setAttribute('aria-label', `Edit ${m.symbol}`);
  editBtn.title = `Edit ${m.symbol}`;
  editBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M11.3 2.7a1.4 1.4 0 0 1 2 2L5.6 12.4 2.5 13l.6-3.1 8.2-7.2Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/></svg>';

  const delBtn = createEl('button', 'icon-btn icon-btn-danger');
  delBtn.type = 'button';
  delBtn.dataset.action = 'delete';
  delBtn.dataset.id = m.id;
  delBtn.setAttribute('aria-label', `Delete ${m.symbol}`);
  delBtn.title = `Delete ${m.symbol}`;
  delBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 4.5h10M6.2 4.5V3a.8.8 0 0 1 .8-.8h2a.8.8 0 0 1 .8.8v1.5M4.5 4.5l.6 8.3a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  wrap.append(editBtn, delBtn);
  tdAct.append(wrap);
  tr.append(tdAct);

  return tr;
}

function renderFooterTotals(rows) {
  dom.tfoot.innerHTML = '';
  if (rows.length === 0) return;

  const s = computePortfolioSummary(rows);
  const tr = document.createElement('tr');

  const th = createEl('th', '', 'TOTAL / VISIBLE');
  th.scope = 'row';
  tr.append(th);

  let totalQty = 0;
  for (const r of rows) totalQty += r.quantity;

  const addFoot = (text, cls = 'col-num') => tr.append(createEl('td', cls, text));

  addFoot(qtyFormatter.format(totalQty));
  addFoot('—');
  addFoot('—');
  addFoot(formatINR(s.posValue));
  addFoot(formatINR(s.ownMargin));
  addFoot(formatINR(s.funded));
  addFoot('—');
  addFoot(formatINR(s.dailyBurn), 'col-num text-loss');
  addFoot(formatINR(s.cumInterest), 'col-num text-loss');
  addFoot(formatINR(s.totalFriction), 'col-num text-loss');
  addFoot('—');
  addFoot(formatSignedINR(s.grossPnl), `col-num ${cleanZero(s.grossPnl) > 0 ? 'text-profit' : cleanZero(s.grossPnl) < 0 ? 'text-loss' : ''}`);
  addFoot(formatSignedINR(s.netPnl), `col-num ${cleanZero(s.netPnl) > 0 ? 'text-profit' : 'text-loss'}`);
  addFoot(formatSignedPct(s.netRoiPct), `col-num ${cleanZero(s.netPnl) > 0 ? 'text-profit' : 'text-loss'}`);
  addFoot(`${s.clearingCount}C / ${s.bleedingCount}B`, 'col-left');
  addFoot('', 'col-actions owner-only');

  dom.tfoot.append(tr);
}

function sortRowObjects(rows) {
  const { colIndex, type, direction } = state.sort;
  const factor = direction === 'ascending' ? 1 : -1;
  const getter = (row) => {
    switch (colIndex) {
      case 0: return row.symbol;
      case 1: return row.quantity;
      case 2: return row.buyPrice;
      case 3: return row.ltp;
      case 4: return row.positionValue;
      case 5: return row.ownMargin;
      case 6: return row.fundedAmount;
      case 7: return row.daysHeld;
      case 8: return row.dailyInterest;
      case 9: return row.cumulativeInterest;
      case 10: return row.totalFriction;
      case 11: return row.breakEvenPrice;
      case 12: return row.grossPnl;
      case 13: return row.netRealPnl;
      case 14: return row.netRoiPct;
      case 15: return row.statusSortKey;
      default: return row.symbol;
    }
  };

  return [...rows].sort((a, b) => {
    const va = getter(a);
    const vb = getter(b);
    if (type === 'number') return factor * (Number(va) - Number(vb));
    return factor * collator.compare(String(va), String(vb));
  });
}

function renderAll() {
  renderHeaderMeta();

  const effectiveSettings = state.isShareMode ? { ...state.settings, useLive: true } : state.settings;
  const allMetrics = state.positions.map((pos) =>
    computePositionMetrics(pos, state.todayISO, effectiveSettings, state.livePrices)
  );
  const fullSummary = computePortfolioSummary(allMetrics);
  renderSummary(fullSummary);

  // Show local-edits reminder only in Owner Mode when book diverges from repo
  dom.localEditsBanner.hidden = !hasLocalOverrides();

  dom.countAll.textContent = String(allMetrics.length);
  dom.countClearing.textContent = String(fullSummary.clearingCount);
  dom.countBleeding.textContent = String(fullSummary.bleedingCount);

  for (const pill of dom.filterPills) {
    const active = pill.dataset.filter === state.filterStatus;
    pill.classList.toggle('is-active', active);
    pill.setAttribute('aria-pressed', String(active));
  }

  const q = state.searchQuery.trim().toUpperCase();
  const filtered = allMetrics.filter((m) => {
    if (state.filterStatus === 'clearing' && !m.isClearing) return false;
    if (state.filterStatus === 'bleeding' && m.isClearing) return false;
    if (q && !m.symbol.includes(q)) return false;
    return true;
  });

  const sorted = sortRowObjects(filtered);
  dom.visibleCountLabel.textContent = `Showing ${sorted.length} of ${allMetrics.length}`;

  const frag = document.createDocumentFragment();
  for (const m of sorted) {
    frag.append(buildPositionRow(m));
  }
  dom.tbody.replaceChildren(frag);
  renderFooterTotals(sorted);

  if (allMetrics.length === 0) {
    dom.emptyState.hidden = false;
    dom.emptyTitle.textContent = state.isShareMode
      ? 'No shared MTF positions published'
      : 'No MTF positions tracked yet';
    dom.emptySub.textContent = state.isShareMode
      ? 'The repository file data/positions.json is currently empty.'
      : 'Add your first NSE Margin Trading Facility trade or reload baseline positions from data/positions.json.';
    dom.emptyAddBtn.hidden = false;
    dom.emptyResetBtn.hidden = !state.repoLoaded || state.repoPositions.length === 0;
  } else if (sorted.length === 0) {
    dom.emptyState.hidden = false;
    dom.emptyTitle.textContent = 'No positions match current filters';
    dom.emptySub.textContent = 'Clear the symbol filter or switch back to "All" to view active MTF trades.';
    dom.emptyAddBtn.hidden = true;
    dom.emptyResetBtn.hidden = true;
  } else {
    dom.emptyState.hidden = true;
  }
}

/* ==========================================================================
   Sortable Table (moves existing <tr> DOM nodes without rebuilding tbody)
   ========================================================================== */

function reorderNodes(container, orderedRows) {
  const canMoveBefore = typeof container.moveBefore === 'function';
  for (const row of orderedRows) {
    if (canMoveBefore) container.moveBefore(row, null);
    else container.appendChild(row);
  }
}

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
  const existingRows = [...dom.tbody.rows];
  const decorated = existingRows.map((row) => {
    const cell = row.cells[colIndex];
    const raw = cell?.dataset.value ?? cell?.textContent.trim() ?? '';
    return { row, raw };
  });

  decorated.sort((a, b) => {
    if (type === 'number') return factor * (Number(a.raw) - Number(b.raw));
    return factor * collator.compare(String(a.raw), String(b.raw));
  });

  const orderedRows = decorated.map((d) => d.row);
  const runReorder = () => reorderNodes(dom.tbody, orderedRows);

  if (typeof dom.table.startViewTransition === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    dom.table.startViewTransition(runReorder);
  } else {
    runReorder();
  }

  dom.sortStatus.textContent = `Sorted by ${button.textContent.trim()}, ${direction}, ${orderedRows.length} rows`;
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

// Fallback for declarative command buttons (show-modal, close, toggle-popover)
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

// Conditional fallback if native Popover API is unavailable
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

// Fallback light dismiss for <dialog closedby="any">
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
   Add / Edit Position Modal Logic (Owner Mode)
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

function updatePositionPreview() {
  const qty = Number(dom.posQty.value) || 0;
  const buy = Number(dom.posBuyPrice.value) || 0;
  const posVal = qty * buy;
  const { ownMargin, pct } = getOwnMarginFromForm(posVal);

  if (posVal > 0 && Number.isFinite(ownMargin) && ownMargin > 0) {
    if (ownMargin > posVal) {
      dom.marginConvertedHint.textContent = `Exceeds position value (${formatINR(posVal)}). Reduce own margin.`;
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

  const manualLtp = Number(dom.posManualLtp.value) || buy;
  const annualRate = Number(dom.posRate.value);
  const charges = Number(dom.posCharges.value) || 0;
  const entryDate = dom.posEntryDate.value || state.todayISO;
  const symbol = normalizeSymbol(dom.posSymbol.value) || 'PREVIEW';

  if (qty <= 0 || buy <= 0 || !Number.isFinite(ownMargin) || ownMargin <= 0 || ownMargin > posVal) {
    dom.pvPosVal.textContent = formatINR(posVal);
    dom.pvFunded.textContent = '₹0.00';
    dom.pvDays.textContent = `${Math.max(1, calendarDaysBetween(entryDate, state.todayISO))} d`;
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

  const m = computePositionMetrics(
    {
      id: 'preview',
      symbol,
      entryDate,
      quantity: qty,
      buyPrice: buy,
      ownMargin,
      annualRate: Number.isFinite(annualRate) && annualRate >= 0 ? annualRate : DEFAULT_RATE,
      charges: charges >= 0 ? charges : 0,
      manualLtp: manualLtp > 0 ? manualLtp : buy,
    },
    state.todayISO,
    { useLive: false },
    {}
  );

  dom.pvPosVal.textContent = formatINR(m.positionValue);
  dom.pvFunded.textContent = formatINR(m.fundedAmount);
  dom.pvDays.textContent = `${m.daysHeld} d`;
  dom.pvDailyInt.textContent = formatINR(m.dailyInterest);
  dom.pvCumInt.textContent = formatINR(m.cumulativeInterest);
  dom.pvFriction.textContent = formatINR(m.totalFriction);
  dom.pvBreakEven.textContent = `₹${formatPrice(m.breakEvenPrice)}`;
  dom.pvNetPnl.textContent = `${formatSignedINR(m.netRealPnl)} (${formatSignedPct(m.netRoiPct)})`;
  dom.pvNetPnl.className = `preview-v ${m.isClearing ? 'text-profit' : 'text-loss'}`;
  dom.previewStatusBadge.className = `status-badge ${m.isClearing ? 'badge-profit' : 'badge-loss'}`;
  dom.previewStatusBadge.textContent = m.statusLabel;
}

function openAddPositionModal() {
  if (state.isShareMode) return;
  dom.posFormError.hidden = true;
  dom.positionForm.reset();
  dom.posId.value = '';
  dom.positionDialogTitle.textContent = 'Add MTF Position';
  dom.posSubmitBtn.textContent = 'Add Position';
  dom.posEntryDate.value = state.todayISO;
  dom.posRate.value = state.settings.defaultRate.toFixed(2);
  dom.posCharges.value = '0.00';
  setMarginMode('pct', false);
  dom.posMarginInput.value = '25.00';
  updatePositionPreview();
  dom.positionDialog.showModal();
}

function openEditPositionModal(id) {
  if (state.isShareMode) return;
  const pos = state.positions.find((p) => p.id === id);
  if (!pos) return;

  dom.posFormError.hidden = true;
  dom.positionForm.reset();
  dom.posId.value = pos.id;
  dom.positionDialogTitle.textContent = `Edit Position · ${pos.symbol}`;
  dom.posSubmitBtn.textContent = 'Save Changes';

  dom.posSymbol.value = pos.symbol;
  dom.posEntryDate.value = pos.entryDate;
  dom.posQty.value = String(pos.quantity);
  dom.posBuyPrice.value = pos.buyPrice.toFixed(2);
  dom.posRate.value = pos.annualRate.toFixed(2);
  dom.posCharges.value = pos.charges.toFixed(2);
  dom.posManualLtp.value = pos.manualLtp.toFixed(2);

  if (pos.marginMode === 'pct') {
    setMarginMode('pct', false);
    const posVal = pos.quantity * pos.buyPrice;
    const pct = posVal > 0 ? (pos.ownMargin / posVal) * 100 : pos.marginPercent || 25;
    dom.posMarginInput.value = pct.toFixed(2);
  } else {
    setMarginMode('inr', false);
    dom.posMarginInput.value = pos.ownMargin.toFixed(2);
  }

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
  const entryDate = dom.posEntryDate.value;
  const quantity = Number(dom.posQty.value);
  const buyPrice = Number(dom.posBuyPrice.value);
  const annualRate = Number(dom.posRate.value);
  const charges = Number(dom.posCharges.value);
  const manualLtp = Number(dom.posManualLtp.value);

  if (!symbol || !/^[A-Z0-9&._-]{1,20}$/.test(symbol)) {
    showFormError('Enter a valid NSE stock symbol (e.g. POWERGRID, CAMS, M&M).');
    dom.posSymbol.focus();
    return;
  }
  if (!isValidISODate(entryDate)) {
    showFormError('Select a valid Entry Date.');
    dom.posEntryDate.focus();
    return;
  }
  if (!Number.isFinite(quantity) || quantity <= 0) {
    showFormError('Quantity must be greater than 0.');
    dom.posQty.focus();
    return;
  }
  if (!Number.isFinite(buyPrice) || buyPrice <= 0) {
    showFormError('Buy Price must be greater than ₹0.00.');
    dom.posBuyPrice.focus();
    return;
  }

  const posVal = quantity * buyPrice;
  const { ownMargin, pct } = getOwnMarginFromForm(posVal);
  if (!Number.isFinite(ownMargin) || ownMargin <= 0) {
    showFormError('Own Margin must be greater than 0.');
    dom.posMarginInput.focus();
    return;
  }
  if (ownMargin > posVal + 0.005) {
    showFormError(`Own Margin cannot exceed Position Value (${formatINR(posVal)}).`);
    dom.posMarginInput.focus();
    return;
  }
  if (!Number.isFinite(annualRate) || annualRate < 0 || annualRate > 100) {
    showFormError('Annual MTF Interest Rate must be between 0% and 100%.');
    dom.posRate.focus();
    return;
  }
  if (!Number.isFinite(charges) || charges < 0) {
    showFormError('Brokerage + Taxes/Charges cannot be negative.');
    dom.posCharges.focus();
    return;
  }
  if (!Number.isFinite(manualLtp) || manualLtp <= 0) {
    showFormError('Manual LTP override must be greater than ₹0.00.');
    dom.posManualLtp.focus();
    return;
  }

  const clampedMargin = Math.min(ownMargin, posVal);
  const existingId = dom.posId.value;
  const payload = {
    id: existingId || makeId(),
    symbol,
    entryDate,
    quantity,
    buyPrice: Math.round(buyPrice * 100) / 100,
    ownMargin: Math.round(clampedMargin * 100) / 100,
    marginMode: state.marginMode,
    marginPercent: Math.min(100, Math.round(pct * 100) / 100),
    annualRate: Math.round(annualRate * 100) / 100,
    charges: Math.round(charges * 100) / 100,
    manualLtp: Math.round(manualLtp * 100) / 100,
  };

  if (existingId) {
    const idx = state.positions.findIndex((p) => p.id === existingId);
    if (idx !== -1) state.positions[idx] = payload;
  } else {
    state.positions.push(payload);
  }

  persistPositions();
  renderAll();
  closeModalSmooth(dom.positionDialog);
  showToast(existingId ? `Updated ${symbol}.` : `Added ${symbol} to MTF book.`, 'profit');
});

for (const input of [dom.posSymbol, dom.posEntryDate, dom.posQty, dom.posBuyPrice, dom.posMarginInput, dom.posRate, dom.posCharges, dom.posManualLtp]) {
  input.addEventListener('input', updatePositionPreview);
}
dom.posSymbol.addEventListener('blur', () => {
  dom.posSymbol.value = normalizeSymbol(dom.posSymbol.value);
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
    defaultRate: Number.isFinite(rate) && rate >= 0 && rate <= 100 ? Math.round(rate * 100) / 100 : DEFAULT_RATE,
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
  // Export clean array drop-in ready for data/positions.json in the GitHub repo
  const blob = new Blob([JSON.stringify(state.positions, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'positions.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Exported ${state.positions.length} position(s) as positions.json.`, 'profit');
}

async function handleImportFile(file) {
  if (!file || state.isShareMode) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const rawList = Array.isArray(parsed) ? parsed : parsed?.positions;
    if (!Array.isArray(rawList)) {
      throw new Error('JSON must be a positions array (or contain a "positions" array).');
    }

    const cleaned = rawList.map(sanitizePosition).filter(Boolean);
    if (rawList.length > 0 && cleaned.length === 0) {
      throw new Error('No valid MTF positions found in file.');
    }

    if (state.positions.length > 0) {
      const ok = await askConfirm({
        title: 'Import positions.json?',
        message: `Replace your current ${state.positions.length} position(s) with ${cleaned.length} position(s) from "${file.name}"?`,
        confirmLabel: 'Replace Book',
      });
      if (!ok) return;
    }

    state.positions = cleaned;
    if (parsed && !Array.isArray(parsed) && parsed.settings) {
      state.settings = sanitizeSettings(parsed.settings);
      persistSettings();
    }
    persistPositions();
    renderAll();
    if (dom.settingsDialog.open) populateSettingsModal();
    showToast(`Imported ${cleaned.length} position(s).`, 'profit');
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
  const ok = await askConfirm({
    title: 'Reset to repo positions.json?',
    message: `Discard local browser edits and reload ${state.repoPositions.length} position(s) from data/positions.json?`,
    confirmLabel: 'Reset Book',
  });
  if (!ok) return;
  state.positions = state.repoPositions.map((p) => ({ ...p }));
  try {
    localStorage.removeItem(STORAGE_KEYS.positions);
  } catch {
    // ignore storage removal failures
  }
  renderAll();
  showToast('Reset to repository data/positions.json.', 'profit');
}

/* ==========================================================================
   Toast Notifications (never surfaced while a modal dialog is open)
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
dom.addPositionBtn.addEventListener('click', openAddPositionModal);
dom.emptyAddBtn.addEventListener('click', openAddPositionModal);
dom.emptyResetBtn.addEventListener('click', resetToRepoPositions);
dom.exportBtn.addEventListener('click', exportPositionsJson);
dom.bannerExportBtn.addEventListener('click', exportPositionsJson);
dom.settingsExportBtn.addEventListener('click', exportPositionsJson);
dom.bannerResetRepoBtn.addEventListener('click', resetToRepoPositions);
dom.settingsResetRepoBtn.addEventListener('click', resetToRepoPositions);
dom.importBtn.addEventListener('click', () => dom.importFileInput.click());
dom.settingsImportBtn.addEventListener('click', () => dom.importFileInput.click());
dom.importFileInput.addEventListener('change', (e) => handleImportFile(e.target.files?.[0]));

dom.dismissSyncBannerBtn.addEventListener('click', () => {
  dom.syncBanner.hidden = true;
});

dom.settingsClearAllBtn.addEventListener('click', async () => {
  if (state.isShareMode) return;
  if (state.positions.length === 0) {
    showToast('No positions to clear.', 'neutral');
    return;
  }
  const ok = await askConfirm({
    title: 'Clear all MTF positions?',
    message: `Remove all ${state.positions.length} position(s) from your local browser book? You can always reset back to data/positions.json.`,
    confirmLabel: 'Clear All',
  });
  if (!ok) return;
  state.positions = [];
  persistPositions();
  renderAll();
  showToast('Local positions cleared.', 'neutral');
});

dom.tbody.addEventListener('click', async (event) => {
  if (state.isShareMode) return;
  const btn = event.target.closest('button[data-action][data-id]');
  if (!btn) return;
  const { action, id } = btn.dataset;
  if (action === 'edit') {
    openEditPositionModal(id);
  } else if (action === 'delete') {
    const pos = state.positions.find((p) => p.id === id);
    if (!pos) return;
    const ok = await askConfirm({
      title: `Delete ${pos.symbol}?`,
      message: `Remove ${qtyFormatter.format(pos.quantity)} shares of ${pos.symbol} (entered ${pos.entryDate}) from your local MTF book?`,
      confirmLabel: 'Delete Position',
    });
    if (!ok) return;
    state.positions = state.positions.filter((p) => p.id !== id);
    persistPositions();
    renderAll();
    showToast(`Deleted ${pos.symbol}.`, 'neutral');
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
