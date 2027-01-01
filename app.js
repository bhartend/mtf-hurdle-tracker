/* ==========================================================================
   MTF Hurdle Tracker — Dynamic Platform Flat Slabs, Day-by-Day Interest,
   Grouped Tranches Accordion & Newton-Raphson XIRR
   Pure vanilla ES6+, zero dependencies.
   ========================================================================== */

'use strict';

const STORAGE_KEYS = {
  positions: 'mtf_hurdle_positions_v2',
  settings: 'mtf_hurdle_settings_v2',
  ratesOverride: 'mtf_hurdle_rates_override_v1',
  githubSync: 'mtf_hurdle_github_sync_v1',
  syncMeta: 'mtf_hurdle_sync_meta_v1',
};

const DEFAULT_GITHUB_SYNC = {
  repo: 'bhartend/mtf-hurdle-tracker',
  branch: 'main',
  path: 'data/positions.json',
  workflow: 'update_prices.yml',
  token: '',
};

const DATA_URLS = {
  positions: './data/positions.json',
  prices: './data/prices.json',
  rates: './data/rates.json',
  symbols: './data/nse_symbols.json',
};

const DEFAULT_PLATFORM = 'dhan';
const DEFAULT_CUSTOM_RATE = 12.49;

const DEFAULT_RATES_FALLBACK = {
  dhan: {
    name: 'Dhan',
    type: 'flat_slab',
    lastChecked: '2026-12-28 09:08 IST',
    history: [
      {
        effectiveFrom: '2026-05-07',
        slabs: [
          { maxFunded: 500, annualRate: 0.00, dailyRate: 0.0000 },
          { maxFunded: 500000, annualRate: 12.49, dailyRate: 0.0342 },
          { maxFunded: 1000000, annualRate: 13.49, dailyRate: 0.0369 },
          { maxFunded: 2500000, annualRate: 14.49, dailyRate: 0.0397 },
          { maxFunded: null, annualRate: 15.49, dailyRate: 0.0425 },
        ],
      },
    ],
  },
};

const DEFAULT_SETTINGS = {
  platform: DEFAULT_PLATFORM,
  defaultRate: DEFAULT_CUSTOM_RATE,
  useLive: true,
  ownerSyncEnabled: false,
};

const isShareMode = new URLSearchParams(window.location.search).get('share') === 'view';

/* ==========================================================================
   Formatters (Strict 2-decimal precision, Indian numbering system)
   ========================================================================== */

const inrFormatter = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const inrIntFormatter = new Intl.NumberFormat('en-IN', {
  maximumFractionDigits: 0,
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

function round4(num) {
  return Math.round((Number(num) || 0) * 10000) / 10000;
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
  return inrFormatter.format(cleanZero(Number(value) || 0));
}

function formatPct(value) {
  return `${inrFormatter.format(cleanZero(Number(value) || 0))}%`;
}

function formatDailyPct(value) {
  return `${(Number(value) || 0).toFixed(4)}%`;
}

function formatSignedPct(value) {
  const n = cleanZero(Number(value) || 0);
  const abs = inrFormatter.format(Math.abs(n));
  if (n > 0) return `+${abs}%`;
  if (n < 0) return `-${abs}%`;
  return `0.00%`;
}

function formatSlabRange(slab, prevMax) {
  if (slab.maxFunded === null || slab.maxFunded === undefined) {
    return `Above ₹${inrIntFormatter.format(prevMax || 0)}`;
  }
  if (!prevMax || prevMax <= 0) {
    return `Up to ₹${inrIntFormatter.format(slab.maxFunded)}`;
  }
  return `₹${inrFormatter.format(prevMax + 0.01)} – ₹${inrIntFormatter.format(slab.maxFunded)}`;
}

function formatXIRR(xirrResult) {
  if (xirrResult?.isPledgeZeroCash) {
    return {
      text: 'N/A (0% Cash)',
      title: '100% pledge-funded (₹0.00 cash outflow) — cash XIRR is undefined; see ROI on position value.',
      tone: 'neutral',
    };
  }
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

function addDaysISO(isoDate, deltaDays) {
  if (typeof Temporal !== 'undefined' && Temporal.PlainDate) {
    return Temporal.PlainDate.from(isoDate).add({ days: deltaDays }).toString();
  }
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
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
    return Temporal.PlainDate.from(startISO).until(Temporal.PlainDate.from(endISO), { largestUnit: 'day' }).days;
  }
  const [sy, sm, sd] = startISO.split('-').map(Number);
  const [ey, em, ed] = endISO.split('-').map(Number);
  return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / 86_400_000);
}

function normalizeSymbol(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/^NSE:\s*/i, '')
    .replace(/^BSE:\s*/i, '')
    .replace(/\s+/g, '');
}

function normalizePlatform(raw, fallback = DEFAULT_PLATFORM) {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'dhan' || val === 'custom') return val;
  return fallback === 'custom' ? 'custom' : 'dhan';
}

function makeLotId() {
  if (crypto?.randomUUID) return `lot-${crypto.randomUUID().slice(0, 8)}`;
  return `lot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

/* ==========================================================================
   Historical Platform Slab Resolution
   ========================================================================== */

function cloneRates(rates) {
  return JSON.parse(JSON.stringify(rates));
}

function sanitizeRatesData(raw) {
  if (!raw || typeof raw !== 'object') return cloneRates(DEFAULT_RATES_FALLBACK);
  const dhanRaw = raw.dhan;
  if (!dhanRaw || typeof dhanRaw !== 'object' || !Array.isArray(dhanRaw.history) || dhanRaw.history.length === 0) {
    return cloneRates(DEFAULT_RATES_FALLBACK);
  }

  const history = [];
  for (const entry of dhanRaw.history) {
    if (!entry || !isValidISODate(entry.effectiveFrom) || !Array.isArray(entry.slabs) || entry.slabs.length === 0) {
      continue;
    }
    const slabs = entry.slabs
      .map((s) => {
        if (!s || typeof s !== 'object') return null;
        const annual = Number(s.annualRate);
        if (!Number.isFinite(annual) || annual < 0 || annual > 100) return null;
        const daily = Number.isFinite(Number(s.dailyRate)) ? Number(s.dailyRate) : annual / 365;
        const maxFunded = s.maxFunded === null || s.maxFunded === undefined || s.maxFunded === ''
          ? null
          : Number(s.maxFunded);
        if (maxFunded !== null && (!Number.isFinite(maxFunded) || maxFunded < 0)) return null;
        return {
          maxFunded,
          annualRate: round2(annual),
          dailyRate: round4(daily),
        };
      })
      .filter(Boolean)
      .sort((a, b) => {
        if (a.maxFunded === null) return 1;
        if (b.maxFunded === null) return -1;
        return a.maxFunded - b.maxFunded;
      });
    if (slabs.length > 0) {
      history.push({ effectiveFrom: entry.effectiveFrom, slabs });
    }
  }

  if (history.length === 0) return cloneRates(DEFAULT_RATES_FALLBACK);
  history.sort((a, b) => collator.compare(a.effectiveFrom, b.effectiveFrom));

  return {
    ...raw,
    dhan: {
      name: typeof dhanRaw.name === 'string' && dhanRaw.name.trim() ? dhanRaw.name.trim() : 'Dhan',
      type: 'flat_slab',
      lastChecked: typeof dhanRaw.lastChecked === 'string' ? dhanRaw.lastChecked : '—',
      history,
    },
  };
}

function getEffectiveSchedule(ratesData, platformKey, dateISO) {
  const broker = ratesData?.[platformKey];
  if (!broker || !Array.isArray(broker.history) || broker.history.length === 0) return null;

  // History is sorted ascending by effectiveFrom
  let active = broker.history[0];
  for (const entry of broker.history) {
    if (entry.effectiveFrom <= dateISO) {
      active = entry;
    } else {
      break;
    }
  }
  return active;
}

function findFlatSlab(schedule, fundedAmount) {
  if (!schedule || !Array.isArray(schedule.slabs) || schedule.slabs.length === 0) {
    return { maxFunded: null, annualRate: DEFAULT_CUSTOM_RATE, dailyRate: round4(DEFAULT_CUSTOM_RATE / 365), index: 0 };
  }
  const amt = Math.max(0, Number(fundedAmount) || 0);
  for (let i = 0; i < schedule.slabs.length; i++) {
    const slab = schedule.slabs[i];
    if (slab.maxFunded === null || slab.maxFunded === undefined || amt <= slab.maxFunded) {
      return { ...slab, index: i };
    }
  }
  const last = schedule.slabs[schedule.slabs.length - 1];
  return { ...last, index: schedule.slabs.length - 1 };
}

function getSlabForDate(ratesData, platformKey, dateISO, fundedAmount) {
  const schedule = getEffectiveSchedule(ratesData, platformKey, dateISO);
  return { schedule, slab: findFlatSlab(schedule, fundedAmount) };
}

/* ==========================================================================
   Dhan 2026 NSE Equity Delivery / MTF Round-Trip Charge Estimator
   ========================================================================== */

const DHAN_CHARGE_RATES = {
  brokerage: 0,
  sttRate: 0.001,            // 0.1% on buy + 0.1% on sell
  nseTxnRate: 0.0000307,     // 0.00307% on total turnover (buy + sell)
  sebiRate: 0.000001,        // 0.0001% (₹10/crore) on total turnover
  stampRate: 0.00015,        // 0.015% on buy value
  gstRate: 0.18,             // 18% on (brokerage + NSE txn + SEBI fee)
  dpSellFee: 14.75,          // ₹12.50 + 18% GST once per holding on exit
  pledgeFee: 23.60,          // ₹20.00 + 18% GST once per holding
  unpledgeFee: 23.60,        // ₹20.00 + 18% GST once per holding
};

function computeDhanCharges({ buyValue, sellValue, includePledgeFee = true, applyFixedFees = true }) {
  const bv = Math.max(0, Number(buyValue) || 0);
  const sv = Math.max(0, Number(sellValue) || 0);
  const turnover = bv + sv;

  const brokerage = DHAN_CHARGE_RATES.brokerage;
  const sttBuy = bv * DHAN_CHARGE_RATES.sttRate;
  const sttSell = sv * DHAN_CHARGE_RATES.sttRate;
  const stt = sttBuy + sttSell;
  const stamp = bv * DHAN_CHARGE_RATES.stampRate;
  const nseTxn = turnover * DHAN_CHARGE_RATES.nseTxnRate;
  const sebi = turnover * DHAN_CHARGE_RATES.sebiRate;
  const gst = (brokerage + nseTxn + sebi) * DHAN_CHARGE_RATES.gstRate;
  const exchSebiGst = nseTxn + sebi + gst;

  const dp = applyFixedFees ? DHAN_CHARGE_RATES.dpSellFee : 0;
  const pledgeUnpledge = (applyFixedFees && includePledgeFee)
    ? (DHAN_CHARGE_RATES.pledgeFee + DHAN_CHARGE_RATES.unpledgeFee)
    : 0;

  const total = round2(brokerage + stt + stamp + exchSebiGst + dp + pledgeUnpledge);
  return {
    brokerage: round2(brokerage),
    stt: round2(stt),
    stamp: round2(stamp),
    nseTxn: round2(nseTxn),
    sebi: round2(sebi),
    gst: round2(gst),
    exchSebiGst: round2(exchSebiGst),
    dp: round2(dp),
    pledgeUnpledge: round2(pledgeUnpledge),
    applyFixedFees,
    includePledgeFee: Boolean(includePledgeFee),
    total,
  };
}

function formatChargesBreakdown(bd) {
  if (!bd) return '';
  const parts = [
    `STT ${formatINR(bd.stt)}`,
    `Stamp ${formatINR(bd.stamp)}`,
    `Exch/SEBI/GST ${formatINR(bd.exchSebiGst)}`,
  ];
  if (bd.applyFixedFees) {
    parts.push(`DP ${formatINR(bd.dp)}`);
    if (bd.includePledgeFee) {
      parts.push(`Pledge/Unpledge ${formatINR(bd.pledgeUnpledge)}`);
    } else {
      parts.push('Pledge/Unpledge ₹0.00 (off)');
    }
  } else {
    parts.push('DP & Pledge incl. in lot 1');
  }
  return parts.join(' · ');
}

/* ==========================================================================
   Schema Normalization (Grouped tranches + top-level platform + Legacy compat)
   ========================================================================== */

function sanitizeTranche(raw) {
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
  if (!Number.isFinite(ownMargin) || ownMargin < 0) return null;
  if (!Number.isFinite(charges) || charges < 0) return null;

  const posVal = qty * buyPrice;
  const clampedMargin = Math.min(ownMargin, posVal);

  const out = {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : makeLotId(),
    date,
    qty,
    buyPrice: round2(buyPrice),
    ownMargin: round2(clampedMargin),
    charges: round2(charges),
  };

  if (raw.chargesAuto === true) {
    out.chargesAuto = true;
    out.chargesIncludePledge = raw.chargesIncludePledge !== false;
  } else if (raw.chargesAuto === false) {
    out.chargesAuto = false;
  }
  if (raw.platform === 'dhan' || raw.platform === 'custom') {
    out.platform = raw.platform;
  }
  if (Number.isFinite(Number(raw.customRate)) && Number(raw.customRate) >= 0) {
    out.customRate = round2(Number(raw.customRate));
  }
  return out;
}

function normalizeIsoTimestamp(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return trimmed;
}

function compareSyncTimestamps(remoteIso, localIso) {
  const remoteNorm = normalizeIsoTimestamp(remoteIso);
  const localNorm = normalizeIsoTimestamp(localIso);
  if (!remoteNorm) return 0;
  if (!localNorm) return 1;
  const remoteMs = Date.parse(remoteNorm);
  const localMs = Date.parse(localNorm);
  if (remoteMs > localMs) return 1;
  if (remoteMs < localMs) return -1;
  return 0;
}

function formatSyncTime(iso) {
  const norm = normalizeIsoTimestamp(iso);
  if (!norm) return 'unknown time';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(norm)) + ' IST';
  } catch {
    return norm;
  }
}

function normalizePortfolioPayload(rawInput, fallbackPlatform = DEFAULT_PLATFORM) {
  const platform = (!Array.isArray(rawInput) && rawInput && typeof rawInput === 'object')
    ? normalizePlatform(rawInput.platform, fallbackPlatform)
    : fallbackPlatform;
  const lastSyncedAt = (!Array.isArray(rawInput) && rawInput && typeof rawInput === 'object')
    ? normalizeIsoTimestamp(rawInput.lastSyncedAt)
    : null;

  const list = Array.isArray(rawInput)
    ? rawInput
    : (rawInput && Array.isArray(rawInput.positions) ? rawInput.positions : []);

  const bySymbol = new Map();

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const symbol = normalizeSymbol(item.symbol);
    if (!symbol) continue;

    const holdingPlatform = (item.platform === 'dhan' || item.platform === 'custom')
      ? item.platform
      : platform;

    const rawRate = item.interestRate ?? item.annualRate;
    const customRate = Number.isFinite(Number(rawRate)) && Number(rawRate) >= 0 && Number(rawRate) <= 100
      ? round2(Number(rawRate))
      : DEFAULT_CUSTOM_RATE;

    const rawManual = (item.manualLtp === null || item.manualLtp === undefined || String(item.manualLtp).trim() === '')
      ? NaN
      : Number(item.manualLtp);
    const manualLtp = Number.isFinite(rawManual) && rawManual > 0 ? round2(rawManual) : null;

    const incomingTranches = Array.isArray(item.tranches)
      ? item.tranches.map((t) => sanitizeTranche(t)).filter(Boolean)
      : [sanitizeTranche(item)].filter(Boolean);

    if (incomingTranches.length === 0) continue;

    if (bySymbol.has(symbol)) {
      const existing = bySymbol.get(symbol);
      const existingIds = new Set(existing.tranches.map((t) => t.id));
      for (const lot of incomingTranches) {
        if (existingIds.has(lot.id)) lot.id = makeLotId();
        existingIds.add(lot.id);
        existing.tranches.push(lot);
      }
      if (existing.manualLtp === null && manualLtp !== null) existing.manualLtp = manualLtp;
    } else {
      bySymbol.set(symbol, {
        symbol,
        platform: holdingPlatform,
        interestRate: holdingPlatform === 'custom' ? customRate : null,
        manualLtp,
        tranches: incomingTranches,
      });
    }
  }

  const holdings = [...bySymbol.values()];
  for (const h of holdings) {
    h.tranches.sort((a, b) => collator.compare(a.date, b.date) || collator.compare(a.id, b.id));
  }
  return { platform, holdings, lastSyncedAt };
}

function serializePortfolioForExport(platform, holdings, options = {}) {
  const outPayload = {
    platform: normalizePlatform(platform),
  };
  const syncedAt = normalizeIsoTimestamp(options?.lastSyncedAt);
  if (syncedAt) {
    outPayload.lastSyncedAt = syncedAt;
  }
  outPayload.positions = holdings.map((h) => {
    const plat = normalizePlatform(h.platform, platform);
    const out = {
      symbol: normalizeSymbol(h.symbol),
      platform: plat,
    };
    if (plat === 'custom') {
      out.interestRate = round2(Number.isFinite(Number(h.interestRate)) ? Number(h.interestRate) : DEFAULT_CUSTOM_RATE);
    }
    out.manualLtp = (Number.isFinite(h.manualLtp) && h.manualLtp > 0)
      ? round2(h.manualLtp)
      : null;
    out.tranches = h.tranches.map((t) => {
      const lot = {
        id: t.id,
        date: t.date,
        qty: Number(t.qty),
        buyPrice: round2(t.buyPrice),
        ownMargin: round2(t.ownMargin),
        charges: round2(t.charges),
      };
      if (t.chargesAuto === true) {
        lot.chargesAuto = true;
        lot.chargesIncludePledge = t.chargesIncludePledge !== false;
      } else if (t.chargesAuto === false) {
        lot.chargesAuto = false;
      }
      if (t.platform === 'dhan' || t.platform === 'custom') {
        lot.platform = t.platform;
        if (t.platform === 'custom' && Number.isFinite(Number(t.customRate))) {
          lot.customRate = round2(t.customRate);
        }
      }
      return lot;
    });
    return out;
  });
  return outPayload;
}

function portfolioSignature(platform, holdings) {
  return JSON.stringify(serializePortfolioForExport(platform, holdings));
}

/* ==========================================================================
   Newton-Raphson XIRR Solver (leveraged MTF own-margin cash flows)
   ========================================================================== */

function computeXIRR(trancheFlows, terminalEquity) {
  if (!Array.isArray(trancheFlows) || trancheFlows.length === 0) {
    return { pct: NaN, wipedOut: false };
  }
  const totalOutflow = trancheFlows.reduce((acc, f) => acc + f.outflow, 0);
  if (totalOutflow <= 0) return { pct: NaN, wipedOut: false, isPledgeZeroCash: true };
  if (terminalEquity <= 0) return { pct: -100, wipedOut: true };
  if (Math.abs(terminalEquity - totalOutflow) < 1e-6) return { pct: 0, wipedOut: false };

  const weightedYears = trancheFlows.reduce((acc, f) => acc + f.outflow * (f.daysHeld / 365), 0) / totalOutflow;
  if (weightedYears <= 0) return { pct: NaN, wipedOut: false };

  const fVal = (r) => {
    const base = 1 + r;
    let sum = 0;
    for (const flow of trancheFlows) sum += flow.outflow * Math.pow(base, flow.daysHeld / 365);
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

  let guess = Math.pow(terminalEquity / totalOutflow, 1 / weightedYears) - 1;
  if (!Number.isFinite(guess) || guess <= -0.9999) guess = 0.1;
  guess = Math.min(guess, 100);

  let r = guess;
  for (let i = 0; i < 80; i++) {
    const val = fVal(r);
    if (Number.isFinite(val) && Math.abs(val) < 1e-6) return { pct: r * 100, wipedOut: false };
    const deriv = fDeriv(r);
    if (!Number.isFinite(deriv) || Math.abs(deriv) < 1e-12) break;
    const next = r - val / deriv;
    if (!Number.isFinite(next) || next <= -0.999999 || next > 1e9) break;
    if (Math.abs(next - r) < 1e-8) return { pct: next * 100, wipedOut: false };
    r = next;
  }

  let low = -0.999999;
  let high = Math.max(1, guess * 2, 10);
  while (fVal(high) > 0 && high < 1e8) high *= 2;
  if (fVal(low) <= 0) return { pct: -99.99, wipedOut: false };
  if (fVal(high) > 0) return { pct: high * 100, wipedOut: false };

  for (let i = 0; i < 100; i++) {
    const mid = (low + high) / 2;
    const val = fVal(mid);
    if (Math.abs(val) < 1e-5 || (high - low) < 1e-9) return { pct: mid * 100, wipedOut: false };
    if (val > 0) low = mid;
    else high = mid;
  }
  return { pct: ((low + high) / 2) * 100, wipedOut: false };
}

/* ==========================================================================
   Day-by-Day Flat-Slab Interest & Portfolio Metrics Engine
   ========================================================================== */

function resolveHoldingLtp(holding, settings, livePrices) {
  const sym = normalizeSymbol(holding.symbol);
  if (settings.useLive && livePrices && Number.isFinite(livePrices[sym]) && livePrices[sym] > 0) {
    return { ltp: livePrices[sym], evalLtp: livePrices[sym], source: 'live' };
  }
  if (Number.isFinite(holding.manualLtp) && holding.manualLtp > 0) {
    return { ltp: holding.manualLtp, evalLtp: holding.manualLtp, source: 'manual' };
  }
  const lastLot = holding.tranches[holding.tranches.length - 1];
  return { ltp: null, evalLtp: lastLot ? lastLot.buyPrice : 0, source: 'pending' };
}

function formatRateBreakdown(rateBuckets) {
  const parts = [];
  for (const [rate, days] of rateBuckets.entries()) {
    parts.push(`${days}d @ ${inrFormatter.format(rate)}%`);
  }
  return parts.join(' · ');
}

function computePortfolioMetrics(holdings, todayISO, settings, livePrices, ratesData) {
  const globalPlatform = normalizePlatform(settings.platform);
  const fallbackCustomRate = Number.isFinite(Number(settings.defaultRate)) ? Number(settings.defaultRate) : DEFAULT_CUSTOM_RATE;

  // Step 1: Collect every tranche and find earliest active Dhan accrual date
  const allTrancheCtx = [];
  let earliestDhanDate = null;
  let currentDhanFunded = 0;
  let customFundedTotal = 0;

  for (const h of holdings) {
    const holdingPlatform = normalizePlatform(h.platform, globalPlatform);
    const holdingCustomRate = Number.isFinite(Number(h.interestRate)) ? Number(h.interestRate) : fallbackCustomRate;
    const { ltp, evalLtp, source } = resolveHoldingLtp(h, settings, livePrices);

    const lotContexts = [];
    for (const t of h.tranches) {
      const qty = Math.max(0, Number(t.qty) || 0);
      const buyPrice = Math.max(0, Number(t.buyPrice) || 0);
      const positionValue = qty * buyPrice;
      const ownMargin = Math.min(Math.max(0, Number(t.ownMargin) || 0), positionValue);
      const fundedAmount = Math.max(0, positionValue - ownMargin);
      const daysHeld = Math.max(1, calendarDaysBetween(t.date, todayISO));
      const startAccrualDate = t.date < todayISO ? t.date : todayISO;
      const endAccrualDate = addDaysISO(startAccrualDate, daysHeld - 1); // inclusive
      const lotPlatform = normalizePlatform(t.platform, holdingPlatform);
      const lotCustomRate = Number.isFinite(Number(t.customRate)) ? Number(t.customRate) : holdingCustomRate;

      if (lotPlatform === 'dhan') {
        currentDhanFunded += fundedAmount;
        if (!earliestDhanDate || startAccrualDate < earliestDhanDate) {
          earliestDhanDate = startAccrualDate;
        }
      } else {
        customFundedTotal += fundedAmount;
      }

      const lotCtx = {
        raw: t,
        symbol: normalizeSymbol(h.symbol),
        qty,
        buyPrice,
        positionValue,
        ownMargin,
        fundedAmount,
        marginPct: positionValue > 0 ? (ownMargin / positionValue) * 100 : 0,
        daysHeld,
        startAccrualDate,
        endAccrualDate,
        charges: Math.max(0, Number(t.charges) || 0),
        platform: lotPlatform,
        customRate: lotCustomRate,
        cumulativeInterest: 0,
        dailyInterest: 0,
        currentAnnualRate: 0,
        currentDailyRate: 0,
        rateBuckets: new Map(), // annualRate -> day count
      };
      lotContexts.push(lotCtx);
      allTrancheCtx.push(lotCtx);
    }

    h._ctx = { holdingPlatform, holdingCustomRate, ltp, evalLtp, source, lotContexts };
  }

  // Step 2: Determine today's active Dhan flat slab (across ALL active Dhan funded balance)
  const { schedule: todayDhanSchedule, slab: todayDhanSlab } = getSlabForDate(
    ratesData,
    'dhan',
    todayISO,
    currentDhanFunded
  );

  // Step 3: Day-by-day accrual across effective dates in rates.json for all Dhan tranches
  const dhanLots = allTrancheCtx.filter((lc) => lc.platform === 'dhan');
  if (earliestDhanDate && dhanLots.length > 0) {
    let cursor = earliestDhanDate;
    const maxDate = dhanLots.reduce((m, lc) => (lc.endAccrualDate > m ? lc.endAccrualDate : m), earliestDhanDate);
    while (cursor <= maxDate) {
      let dayDhanFunded = 0;
      const activeLots = [];
      for (const lc of dhanLots) {
        if (lc.startAccrualDate <= cursor && cursor <= lc.endAccrualDate) {
          dayDhanFunded += lc.fundedAmount;
          activeLots.push(lc);
        }
      }
      if (activeLots.length > 0) {
        const { slab } = getSlabForDate(ratesData, 'dhan', cursor, dayDhanFunded);
        const dayRate = slab.annualRate;
        for (const lc of activeLots) {
          lc.cumulativeInterest += lc.fundedAmount * (dayRate / 100 / 365);
          lc.rateBuckets.set(dayRate, (lc.rateBuckets.get(dayRate) || 0) + 1);
        }
      }
      cursor = addDaysISO(cursor, 1);
    }
  }

  // Assign current daily burn + Custom-rate fixed accrual
  for (const lc of allTrancheCtx) {
    if (lc.platform === 'dhan') {
      lc.currentAnnualRate = todayDhanSlab.annualRate;
      lc.currentDailyRate = todayDhanSlab.dailyRate;
      lc.dailyInterest = lc.fundedAmount * (todayDhanSlab.annualRate / 100 / 365);
    } else {
      lc.currentAnnualRate = lc.customRate;
      lc.currentDailyRate = round4(lc.customRate / 365);
      lc.dailyInterest = lc.fundedAmount * (lc.customRate / 100 / 365);
      lc.cumulativeInterest = lc.dailyInterest * lc.daysHeld;
      lc.rateBuckets.set(lc.customRate, lc.daysHeld);
    }
  }

  // Step 4: Build per-holding & portfolio summaries
  const holdingMetrics = [];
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

  for (const h of holdings) {
    const { holdingPlatform, holdingCustomRate, ltp, evalLtp, source, lotContexts } = h._ctx;
    delete h._ctx;

    let hQty = 0;
    let hInvested = 0;
    let hOwnMargin = 0;
    let hFunded = 0;
    let hDailyInt = 0;
    let hCumInt = 0;
    let hCharges = 0;
    let hWeightedDays = 0;
    const hFlows = [];
    const hRateBuckets = new Map();
    const trancheMetrics = [];

    let fixedFeesApplied = false;
    for (const lc of lotContexts) {
      let lotCharges = lc.charges;
      let chargesBreakdown = null;
      const isAutoCharges = lc.raw.chargesAuto === true;
      if (isAutoCharges) {
        const includePledgeFee = lc.raw.chargesIncludePledge !== false;
        const applyFixedFees = !fixedFeesApplied;
        chargesBreakdown = computeDhanCharges({
          buyValue: lc.positionValue,
          sellValue: lc.qty * evalLtp,
          includePledgeFee,
          applyFixedFees,
        });
        lotCharges = chargesBreakdown.total;
        fixedFeesApplied = true;
      }

      const totalFrictionLot = lc.cumulativeInterest + lotCharges;
      const currentValueLot = lc.qty * evalLtp;
      const grossPnlLot = currentValueLot - lc.positionValue;
      const netPnlLot = grossPnlLot - totalFrictionLot;
      const isPledgeLot = lc.ownMargin <= 0;
      const netPnlPctLot = lc.ownMargin > 0 ? (netPnlLot / lc.ownMargin) * 100 : null;
      const roiOnValLot = lc.positionValue > 0 ? (netPnlLot / lc.positionValue) * 100 : 0;
      const beLot = lc.qty > 0 ? (lc.positionValue + totalFrictionLot) / lc.qty : 0;

      hQty += lc.qty;
      hInvested += lc.positionValue;
      hOwnMargin += lc.ownMargin;
      hFunded += lc.fundedAmount;
      hDailyInt += lc.dailyInterest;
      hCumInt += lc.cumulativeInterest;
      hCharges += lotCharges;
      hWeightedDays += lc.daysHeld * lc.positionValue;
      if (lc.ownMargin > 0) hFlows.push({ outflow: lc.ownMargin, daysHeld: lc.daysHeld });

      for (const [r, d] of lc.rateBuckets.entries()) {
        hRateBuckets.set(r, (hRateBuckets.get(r) || 0) + d);
      }

      trancheMetrics.push({
        id: lc.raw.id,
        date: lc.raw.date,
        daysHeld: lc.daysHeld,
        qty: lc.qty,
        buyPrice: lc.buyPrice,
        positionValue: lc.positionValue,
        ownMargin: lc.ownMargin,
        marginPct: lc.marginPct,
        fundedAmount: lc.fundedAmount,
        platform: lc.platform,
        currentAnnualRate: lc.currentAnnualRate,
        currentDailyRate: lc.currentDailyRate,
        dailyInterest: lc.dailyInterest,
        cumulativeInterest: lc.cumulativeInterest,
        charges: lotCharges,
        chargesAuto: isAutoCharges,
        chargesIncludePledge: isAutoCharges ? (lc.raw.chargesIncludePledge !== false) : true,
        chargesBreakdown,
        totalFriction: totalFrictionLot,
        currentValue: currentValueLot,
        grossPnl: grossPnlLot,
        netPnl: netPnlLot,
        netPnlPct: netPnlPctLot,
        roiOnValuePct: roiOnValLot,
        isPledge: isPledgeLot,
        breakEvenPrice: beLot,
        isClearing: cleanZero(netPnlLot) > 0,
        rateSplitText: lc.rateBuckets.size > 1 ? formatRateBreakdown(lc.rateBuckets) : '',
        rateTooltip: formatRateBreakdown(lc.rateBuckets),
      });
    }

    const hFriction = hCumInt + hCharges;
    const hAvgBuy = hQty > 0 ? hInvested / hQty : 0;
    const hCurVal = hQty * evalLtp;
    const hGross = hCurVal - hInvested;
    const hNet = hGross - hFriction;
    const hIsPledge = hOwnMargin <= 0;
    const hRoi = hOwnMargin > 0 ? (hNet / hOwnMargin) * 100 : null;
    const hRoiOnVal = hInvested > 0 ? (hNet / hInvested) * 100 : 0;
    const hMarginPct = hInvested > 0 ? (hOwnMargin / hInvested) * 100 : 0;
    const hLev = hOwnMargin > 0 ? hInvested / hOwnMargin : null;
    const hBe = hQty > 0 ? (hInvested + hFriction) / hQty : 0;
    const hBeGapPct = hBe > 0 ? ((evalLtp - hBe) / hBe) * 100 : 0;
    const hBeGapPerShare = hBe - evalLtp;
    const hMoveToBePct = evalLtp > 0 ? ((hBe - evalLtp) / evalLtp) * 100 : 0;
    const hWtdDays = hInvested > 0 ? hWeightedDays / hInvested : 0;
    const hClearing = cleanZero(hNet) > 0;
    const hXirr = hIsPledge ? { pct: NaN, wipedOut: false, isPledgeZeroCash: true } : computeXIRR(hFlows, hOwnMargin + hNet);

    const appliedRate = holdingPlatform === 'dhan' ? todayDhanSlab.annualRate : holdingCustomRate;
    const appliedDailyRate = holdingPlatform === 'dhan' ? todayDhanSlab.dailyRate : round4(holdingCustomRate / 365);

    const metric = {
      symbol: normalizeSymbol(h.symbol),
      platform: holdingPlatform,
      interestRate: appliedRate,
      dailyRate: appliedDailyRate,
      customRate: holdingCustomRate,
      manualLtp: h.manualLtp,
      ltp,
      evalLtp,
      ltpSource: source,
      trancheCount: trancheMetrics.length,
      tranches: trancheMetrics,
      xirrFlows: hFlows,
      totalQty: hQty,
      avgBuyPrice: hAvgBuy,
      totalInvested: hInvested,
      totalOwnMargin: hOwnMargin,
      marginPct: hMarginPct,
      totalFunded: hFunded,
      leverage: hLev,
      weightedAvgDays: hWtdDays,
      dailyInterest: hDailyInt,
      cumulativeInterest: hCumInt,
      totalCharges: hCharges,
      totalFriction: hFriction,
      currentValue: hCurVal,
      grossPnl: hGross,
      netRealPnl: hNet,
      netRoiPct: hRoi,
      roiOnValuePct: hRoiOnVal,
      isPledge: hIsPledge,
      breakEvenPrice: hBe,
      beGapPct: hBeGapPct,
      beGapPerShare: hBeGapPerShare,
      moveToBePct: hMoveToBePct,
      distanceToBePct: hMoveToBePct,
      isClearing: hClearing,
      statusLabel: hClearing ? 'CLEARING HURDLE' : 'BLEEDING INTEREST',
      statusSortKey: hClearing ? 'CLEARING' : 'BLEEDING',
      xirr: hXirr,
      hasRateSplit: hRateBuckets.size > 1,
      rateTooltip: formatRateBreakdown(hRateBuckets),
    };
    holdingMetrics.push(metric);

    totalTranches += trancheMetrics.length;
    ownMargin += hOwnMargin;
    funded += hFunded;
    invested += hInvested;
    dailyBurn += hDailyInt;
    cumInterest += hCumInt;
    totalCharges += hCharges;
    totalFriction += hFriction;
    grossPnl += hGross;
    netPnl += hNet;
    weightedRateNum += hFunded * appliedRate;
    weightedDaysNum += hWtdDays * hInvested;
    allFlows.push(...hFlows);
    if (hClearing) clearingCount++;
    else bleedingCount++;
  }

  const isAllPledge = invested > 0 && ownMargin <= 0;
  const netRoiPct = ownMargin > 0 ? (netPnl / ownMargin) * 100 : null;
  const roiOnValuePct = invested > 0 ? (netPnl / invested) * 100 : 0;
  const avgRate = funded > 0 ? weightedRateNum / funded : todayDhanSlab.annualRate;
  const ownSharePct = invested > 0 ? (ownMargin / invested) * 100 : 0;
  const fundedSharePct = invested > 0 ? (funded / invested) * 100 : 0;
  const leverage = ownMargin > 0 ? invested / ownMargin : null;
  const weightedAvgDays = invested > 0 ? weightedDaysNum / invested : 0;
  const xirr = isAllPledge ? { pct: NaN, wipedOut: false, isPledgeZeroCash: true } : computeXIRR(allFlows, ownMargin + netPnl);

  return {
    holdings: holdingMetrics,
    summary: {
      stockCount: holdingMetrics.length,
      totalTranches,
      ownMargin,
      funded,
      currentDhanFunded,
      customFundedTotal,
      invested,
      dailyBurn,
      cumInterest,
      totalCharges,
      totalFriction,
      grossPnl,
      netPnl,
      netRoiPct,
      roiOnValuePct,
      isAllPledge,
      avgRate,
      ownSharePct,
      fundedSharePct,
      leverage,
      weightedAvgDays,
      clearingCount,
      bleedingCount,
      xirr,
      todayDhanSchedule,
      todayDhanSlab,
      globalPlatform,
    },
  };
}

/* ==========================================================================
   Persistence Helpers
   ========================================================================== */

function safeReadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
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
    platform: normalizePlatform(raw.platform, DEFAULT_PLATFORM),
    defaultRate: Number.isFinite(rate) && rate >= 0 && rate <= 100 ? round2(rate) : DEFAULT_CUSTOM_RATE,
    useLive: typeof raw.useLive === 'boolean' ? raw.useLive : true,
    ownerSyncEnabled: raw.ownerSyncEnabled === true,
  };
}

function sanitizeGithubSync(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_GITHUB_SYNC };
  const cleanStr = (val, fallback) => (typeof val === 'string' && val.trim() ? val.trim() : fallback);
  return {
    repo: cleanStr(raw.repo, DEFAULT_GITHUB_SYNC.repo).replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, ''),
    branch: cleanStr(raw.branch, DEFAULT_GITHUB_SYNC.branch),
    path: cleanStr(raw.path, DEFAULT_GITHUB_SYNC.path).replace(/^\/+/, ''),
    workflow: cleanStr(raw.workflow, DEFAULT_GITHUB_SYNC.workflow).replace(/^.*\//, ''),
    token: typeof raw.token === 'string' ? raw.token.trim() : '',
  };
}

function parsePriceMap(rawPrices) {
  const out = {};
  if (!rawPrices || typeof rawPrices !== 'object' || Array.isArray(rawPrices)) return out;
  for (const [key, val] of Object.entries(rawPrices)) {
    const sym = normalizeSymbol(key);
    const num = Number(val);
    if (sym && Number.isFinite(num) && num > 0) out[sym] = round2(num);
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
  repoPlatform: DEFAULT_PLATFORM,
  repoSyncedAt: null,
  localSyncedAt: null,
  hasUnsavedEdits: false,
  dismissedRemoteSyncedAt: null,
  repoLoaded: false,
  ratesData: cloneRates(DEFAULT_RATES_FALLBACK),
  repoRatesData: cloneRates(DEFAULT_RATES_FALLBACK),
  ratesHasOverride: false,
  ratesMeta: { lastChecked: DEFAULT_RATES_FALLBACK.dhan.lastChecked, error: null },
  nseSymbols: [],
  acMatches: [],
  acActiveIndex: -1,
  acLastPickTs: 0,
  expandedSymbols: new Set(),
  settings: { ...DEFAULT_SETTINGS },
  githubSync: { ...DEFAULT_GITHUB_SYNC },
  githubSyncing: false,
  livePrices: {},
  priceMeta: { lastUpdated: null, count: 0, error: null },
  lastSummary: null,
  filterStatus: 'all',
  searchQuery: '',
  sort: { colIndex: 0, type: 'text', direction: 'ascending' },
  marginMode: 'pct',
  refreshing: false,
};

function loadSyncMeta() {
  const raw = safeReadJSON(STORAGE_KEYS.syncMeta, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { lastSyncedAt: null, hasUnsavedEdits: null, dismissedRemoteSyncedAt: null };
  }
  return {
    lastSyncedAt: normalizeIsoTimestamp(raw.lastSyncedAt),
    hasUnsavedEdits: typeof raw.hasUnsavedEdits === 'boolean' ? raw.hasUnsavedEdits : null,
    dismissedRemoteSyncedAt: normalizeIsoTimestamp(raw.dismissedRemoteSyncedAt),
  };
}

function persistSyncMeta() {
  if (state.isShareMode) return;
  safeWriteJSON(STORAGE_KEYS.syncMeta, {
    lastSyncedAt: state.localSyncedAt,
    hasUnsavedEdits: state.hasUnsavedEdits === true,
    dismissedRemoteSyncedAt: state.dismissedRemoteSyncedAt,
  });
}

function persistGithubSync() {
  if (state.isShareMode) return;
  safeWriteJSON(STORAGE_KEYS.githubSync, sanitizeGithubSync(state.githubSync));
}

function persistHoldings({ markDirty = true, lastSyncedAt = undefined } = {}) {
  if (state.isShareMode) return;
  if (lastSyncedAt !== undefined) {
    state.localSyncedAt = normalizeIsoTimestamp(lastSyncedAt);
  }
  if (markDirty) {
    state.hasUnsavedEdits = true;
  }
  safeWriteJSON(
    STORAGE_KEYS.positions,
    serializePortfolioForExport(state.settings.platform, state.holdings, { lastSyncedAt: state.localSyncedAt })
  );
  persistSyncMeta();
}

function applyRemotePortfolioSnapshot(normalized, { persist = true } = {}) {
  const clean = normalizePortfolioPayload(
    serializePortfolioForExport(normalized.platform, normalized.holdings, { lastSyncedAt: normalized.lastSyncedAt }),
    normalized.platform
  );
  state.repoPlatform = clean.platform;
  state.repoHoldings = clean.holdings;
  state.repoSyncedAt = clean.lastSyncedAt;
  state.repoLoaded = true;
  state.settings.platform = clean.platform;
  state.holdings = normalizePortfolioPayload(
    serializePortfolioForExport(clean.platform, clean.holdings),
    clean.platform
  ).holdings;
  state.localSyncedAt = clean.lastSyncedAt;
  state.hasUnsavedEdits = false;
  state.dismissedRemoteSyncedAt = null;
  if (persist && !state.isShareMode) {
    persistSettings();
    persistHoldings({ markDirty: false, lastSyncedAt: clean.lastSyncedAt });
  }
}

function persistSettings() {
  if (state.isShareMode) return;
  safeWriteJSON(STORAGE_KEYS.settings, state.settings);
}

function hasLocalOverrides() {
  if (state.isShareMode || !state.repoLoaded) return false;
  return portfolioSignature(state.settings.platform, state.holdings) !== portfolioSignature(state.repoPlatform, state.repoHoldings);
}

function getCurrentDhanFunded({ excludeSymbol = null, excludeLotId = null } = {}) {
  const globalPlat = normalizePlatform(state.settings.platform);
  let total = 0;
  for (const h of state.holdings) {
    const hPlat = normalizePlatform(h.platform, globalPlat);
    for (const t of h.tranches) {
      if (excludeSymbol && excludeLotId && h.symbol === excludeSymbol && t.id === excludeLotId) {
        continue;
      }
      const lPlat = normalizePlatform(t.platform, hPlat);
      if (lPlat === 'dhan') {
        const posVal = (Number(t.qty) || 0) * (Number(t.buyPrice) || 0);
        const margin = Math.min(Math.max(0, Number(t.ownMargin) || 0), posVal);
        total += Math.max(0, posVal - margin);
      }
    }
  }
  return total;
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
  kpiPlatformBadge: document.getElementById('kpi-platform-badge'),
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
  meterOwnLabel: document.getElementById('meter-own-label'),
  meterFundedLabel: document.getElementById('meter-funded-label'),
  meterOwnBar: document.getElementById('meter-own-bar'),
  meterFundedBar: document.getElementById('meter-funded-bar'),
  meterHurdleLabel: document.getElementById('meter-hurdle-label'),
  meterClearingBar: document.getElementById('meter-clearing-bar'),
  meterBleedingBar: document.getElementById('meter-bleeding-bar'),

  // Banners
  remoteNewerBanner: document.getElementById('remote-newer-banner'),
  remoteNewerBannerText: document.getElementById('remote-newer-banner-text'),
  bannerPullLatestBtn: document.getElementById('banner-pull-latest-btn'),
  bannerKeepLocalBtn: document.getElementById('banner-keep-local-btn'),
  localEditsBanner: document.getElementById('local-edits-banner'),
  bannerGhPushBtn: document.getElementById('banner-gh-push-btn'),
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
  toolbarAddBtn: document.getElementById('toolbar-add-btn'),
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
  symbolAcList: document.getElementById('symbol-ac-list'),
  posSymbolModeHint: document.getElementById('pos-symbol-mode-hint'),
  posEntryDate: document.getElementById('pos-entry-date'),
  posQty: document.getElementById('pos-qty'),
  posBuyPrice: document.getElementById('pos-buy-price'),
  posMarginInput: document.getElementById('pos-margin-input'),
  marginModeInr: document.getElementById('margin-mode-inr'),
  marginModePct: document.getElementById('margin-mode-pct'),
  marginAffix: document.getElementById('margin-affix'),
  marginConvertedHint: document.getElementById('margin-converted-hint'),
  posPlatform: document.getElementById('pos-platform'),
  posRateWrap: document.getElementById('pos-rate-wrap'),
  posRate: document.getElementById('pos-rate'),
  posSlabBadge: document.getElementById('pos-slab-badge'),
  posSlabProjection: document.getElementById('pos-slab-projection'),
  posCharges: document.getElementById('pos-charges'),
  posChargesHint: document.getElementById('pos-charges-hint'),
  posChargesAuto: document.getElementById('pos-charges-auto'),
  posChargesPledge: document.getElementById('pos-charges-pledge'),
  posChargesPledgeWrap: document.getElementById('pos-charges-pledge-wrap'),
  posChargesBreakdown: document.getElementById('pos-charges-breakdown'),
  posManualLtp: document.getElementById('pos-manual-ltp'),
  posManualLtpClear: document.getElementById('pos-manual-ltp-clear'),
  posManualLtpHint: document.getElementById('pos-manual-ltp-hint'),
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
  settingPlatform: document.getElementById('setting-platform'),
  settingDefaultRate: document.getElementById('setting-default-rate'),
  settingUseLive: document.getElementById('setting-use-live'),
  settingsSyncStatus: document.getElementById('settings-sync-status'),
  slabTableTitle: document.getElementById('slab-table-title'),
  slabTableMeta: document.getElementById('slab-table-meta'),
  slabHistoryCount: document.getElementById('slab-history-count'),
  slabTableBody: document.getElementById('slab-table-body'),
  overrideEffectiveDate: document.getElementById('override-effective-date'),
  overrideSlabsEditor: document.getElementById('override-slabs-editor'),
  applyRateOverrideBtn: document.getElementById('apply-rate-override-btn'),
  exportRatesBtn: document.getElementById('export-rates-btn'),
  resetRatesRepoBtn: document.getElementById('reset-rates-repo-btn'),
  rateHistoryList: document.getElementById('rate-history-list'),
  settingsRefreshBtn: document.getElementById('settings-refresh-btn'),
  ghSyncSection: document.getElementById('gh-sync-section'),
  settingOwnerSync: document.getElementById('setting-owner-sync'),
  ghSyncBadge: document.getElementById('gh-sync-badge'),
  ghTokenInput: document.getElementById('gh-token-input'),
  ghTokenToggleBtn: document.getElementById('gh-token-toggle-btn'),
  ghTokenClearBtn: document.getElementById('gh-token-clear-btn'),
  ghTargetSummary: document.getElementById('gh-target-summary'),
  ghRepoInput: document.getElementById('gh-repo-input'),
  ghBranchInput: document.getElementById('gh-branch-input'),
  ghPathInput: document.getElementById('gh-path-input'),
  ghWorkflowInput: document.getElementById('gh-workflow-input'),
  settingsGhPushBtn: document.getElementById('settings-gh-push-btn'),
  ghSyncStatusText: document.getElementById('gh-sync-status-text'),
  settingsAutoCalcChargesBtn: document.getElementById('settings-auto-calc-charges-btn'),
  settingsExportBtn: document.getElementById('settings-export-btn'),
  settingsImportBtn: document.getElementById('settings-import-btn'),
  settingsResetRepoBtn: document.getElementById('settings-reset-repo-btn'),
  settingsClearAllBtn: document.getElementById('settings-clear-all-btn'),

  // Confirm Dialog
  confirmDialog: document.getElementById('confirm-dialog'),
  confirmTitle: document.getElementById('confirm-dialog-title'),
  confirmMessage: document.getElementById('confirm-dialog-message'),
  confirmCancelBtn: document.getElementById('confirm-dialog-cancel'),
  confirmAltBtn: document.getElementById('confirm-dialog-alt'),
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
   Fetch Repo JSON Files (positions.json, prices.json, rates.json)
   ========================================================================== */

async function fetchRepoJSON(basePath) {
  const res = await fetch(`${basePath}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Failed to fetch ${basePath} (HTTP ${res.status})`);
  return res.json();
}

async function loadRepoData({ isInitial = false, notify = false } = {}) {
  state.refreshing = true;
  renderHeaderMeta();

  let positionsError = null;
  let pricesError = null;
  let ratesError = null;

  const [posResult, priceResult, rateResult] = await Promise.allSettled([
    fetchRepoJSON(DATA_URLS.positions),
    fetchRepoJSON(DATA_URLS.prices),
    fetchRepoJSON(DATA_URLS.rates),
  ]);

  let autoPulledRemote = false;
  let remoteNewerWithEdits = false;
  let repoNormalized = null;

  if (posResult.status === 'fulfilled') {
    const raw = posResult.value;
    if (Array.isArray(raw) || Array.isArray(raw?.positions)) {
      repoNormalized = normalizePortfolioPayload(raw, DEFAULT_PLATFORM);
      state.repoPlatform = repoNormalized.platform;
      state.repoHoldings = repoNormalized.holdings;
      state.repoSyncedAt = repoNormalized.lastSyncedAt;
      state.repoLoaded = true;
    } else {
      positionsError = 'data/positions.json invalid format.';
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
        lastUpdated: typeof raw.lastUpdated === 'string' && raw.lastUpdated.trim() ? raw.lastUpdated.trim() : null,
        count: Object.keys(prices).length,
        error: null,
      };
    } else {
      pricesError = 'data/prices.json invalid format.';
    }
  } else {
    pricesError = priceResult.reason?.message || 'Could not load data/prices.json.';
    state.priceMeta.error = pricesError;
  }

  if (rateResult.status === 'fulfilled') {
    state.repoRatesData = sanitizeRatesData(rateResult.value);
    state.ratesMeta = { lastChecked: state.repoRatesData.dhan.lastChecked, error: null };
  } else {
    ratesError = rateResult.reason?.message || 'Could not load data/rates.json.';
    state.ratesMeta.error = ratesError;
  }

  // Apply rates (Share Mode always uses repo rates.json strictly)
  if (state.isShareMode) {
    state.ratesData = cloneRates(state.repoRatesData);
    state.ratesHasOverride = false;
  } else {
    const savedOverride = safeReadJSON(STORAGE_KEYS.ratesOverride, null);
    if (savedOverride) {
      state.ratesData = sanitizeRatesData(savedOverride);
      state.ratesHasOverride = true;
    } else {
      state.ratesData = cloneRates(state.repoRatesData);
      state.ratesHasOverride = false;
    }
  }

  if (state.isShareMode) {
    state.settings = { ...DEFAULT_SETTINGS, platform: state.repoPlatform, useLive: true };
    if (!positionsError && repoNormalized) {
      state.holdings = normalizePortfolioPayload(
        serializePortfolioForExport(state.repoPlatform, state.repoHoldings),
        state.repoPlatform
      ).holdings;
      state.localSyncedAt = state.repoSyncedAt;
    }
  } else if (isInitial) {
    const rawLocal = localStorage.getItem(STORAGE_KEYS.positions);
    const syncMeta = loadSyncMeta();
    state.dismissedRemoteSyncedAt = syncMeta.dismissedRemoteSyncedAt;

    if (rawLocal === null) {
      if (!positionsError && repoNormalized) {
        applyRemotePortfolioSnapshot(repoNormalized, { persist: true });
      }
    } else {
      let localValid = false;
      let localNormalized = null;
      try {
        const parsed = JSON.parse(rawLocal);
        localNormalized = normalizePortfolioPayload(parsed, state.settings.platform);
        state.holdings = localNormalized.holdings;
        state.localSyncedAt = syncMeta.lastSyncedAt || localNormalized.lastSyncedAt || null;
        localValid = true;
      } catch {
        if (!positionsError && repoNormalized) {
          applyRemotePortfolioSnapshot(repoNormalized, { persist: true });
        }
      }

      if (localValid) {
        if (syncMeta.hasUnsavedEdits !== null) {
          state.hasUnsavedEdits = syncMeta.hasUnsavedEdits;
        } else if (!positionsError && repoNormalized) {
          // Upgrade path for legacy localStorage created before syncMeta existed
          state.hasUnsavedEdits =
            portfolioSignature(state.settings.platform, state.holdings) !==
            portfolioSignature(state.repoPlatform, state.repoHoldings);
        } else {
          state.hasUnsavedEdits = false;
        }

        if (!positionsError && repoNormalized) {
          const remoteIsNewer = compareSyncTimestamps(state.repoSyncedAt, state.localSyncedAt) > 0;
          if (remoteIsNewer) {
            if (!state.hasUnsavedEdits) {
              const hadLocalStamp = Boolean(state.localSyncedAt);
              applyRemotePortfolioSnapshot(repoNormalized, { persist: true });
              if (hadLocalStamp) autoPulledRemote = true;
            } else {
              remoteNewerWithEdits = true;
            }
          } else if (!state.hasUnsavedEdits && !state.localSyncedAt && state.repoSyncedAt) {
            state.localSyncedAt = state.repoSyncedAt;
            persistHoldings({ markDirty: false, lastSyncedAt: state.repoSyncedAt });
          } else if (syncMeta.hasUnsavedEdits === null) {
            persistSyncMeta();
          }
        }
      }
    }
  } else if (!positionsError && repoNormalized) {
    const remoteIsNewer = compareSyncTimestamps(state.repoSyncedAt, state.localSyncedAt) > 0;
    if (remoteIsNewer) {
      if (!state.hasUnsavedEdits) {
        applyRemotePortfolioSnapshot(repoNormalized, { persist: true });
        autoPulledRemote = true;
      } else {
        // Re-surface conflict banner on explicit refresh
        if (notify) {
          state.dismissedRemoteSyncedAt = null;
          persistSyncMeta();
        }
        remoteNewerWithEdits = true;
      }
    } else if (!state.hasUnsavedEdits && !hasLocalOverrides()) {
      applyRemotePortfolioSnapshot(repoNormalized, { persist: true });
    }
  }

  state.refreshing = false;
  updateSharePopover();
  renderAll();
  if (dom.settingsDialog.open) renderSettingsSlabSection();
  renderSettingsSyncStatus();

  if (notify) {
    if (pricesError || positionsError || ratesError) {
      showSyncBanner(`Feed warning — ${[pricesError, positionsError, ratesError].filter(Boolean).join(' · ')}`, 'error');
      showToast('Some repo JSON files could not be refreshed.', 'loss');
    } else if (autoPulledRemote) {
      const stamp = state.repoSyncedAt ? ` (${formatSyncTime(state.repoSyncedAt)})` : '';
      showSyncBanner(`Auto-pulled newer portfolio from GitHub${stamp} and refreshed ${state.priceMeta.count} quote(s).`, 'success');
      showToast('Updated portfolio & prices from GitHub.', 'profit');
    } else if (remoteNewerWithEdits) {
      const stamp = state.priceMeta.lastUpdated ? ` (${state.priceMeta.lastUpdated})` : '';
      showSyncBanner(`Refreshed ${state.priceMeta.count} quote(s)${stamp}. GitHub also has a newer positions.json — review banner above.`, 'info');
      showToast('Prices refreshed — GitHub has a newer portfolio copy.', 'neutral');
    } else {
      const stamp = state.priceMeta.lastUpdated ? ` (${state.priceMeta.lastUpdated})` : '';
      showSyncBanner(`Refreshed ${state.priceMeta.count} quote(s) and broker slab schedule${stamp}.`, 'success');
      showToast('Prices & rates refreshed.', 'profit');
    }
  } else if (autoPulledRemote && !state.isShareMode) {
    const stamp = state.repoSyncedAt ? ` (${formatSyncTime(state.repoSyncedAt)})` : '';
    showToast(`Auto-synced newer portfolio from GitHub${stamp}.`, 'profit');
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
  } else if (state.settings.ownerSyncEnabled) {
    dom.footerModeNote.textContent = 'Owner Sync enabled · Saved locally until pushed to GitHub';
  } else {
    dom.footerModeNote.textContent = '100% Private · Saved locally on this device';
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
  dom.kpiOwnMarginSub.textContent = `${s.stockCount} ${s.stockCount === 1 ? 'stock' : 'stocks'} · ${s.totalTranches} ${s.totalTranches === 1 ? 'tranche' : 'tranches'}`;

  // Active platform & flat-slab indicator pill
  if (s.currentDhanFunded > 0 || s.globalPlatform === 'dhan') {
    const label = s.customFundedTotal > 0
      ? `Dhan • ${formatPct(s.todayDhanSlab.annualRate)} + Custom`
      : `Dhan • ${formatPct(s.todayDhanSlab.annualRate)} Flat Slab`;
    dom.kpiPlatformBadge.textContent = label;
    dom.kpiPlatformBadge.dataset.tone = s.todayDhanSlab.annualRate > 12.49 ? 'warn' : 'ok';
    dom.kpiPlatformBadge.title = `Active Dhan funded balance: ${formatINR(s.currentDhanFunded)} · Effective from ${s.todayDhanSchedule?.effectiveFrom || '—'}`;
  } else {
    dom.kpiPlatformBadge.textContent = 'Custom Rate';
    dom.kpiPlatformBadge.dataset.tone = 'ok';
    dom.kpiPlatformBadge.title = 'Manual per-holding interest rate';
  }

  dom.kpiFunded.textContent = formatINR(s.funded);
  dom.kpiFundedSub.textContent = s.leverage !== null ? `Avg ${formatPct(s.avgRate)} p.a. · ${inrFormatter.format(s.leverage)}x lev.` : `Avg ${formatPct(s.avgRate)} p.a. · 100% Pledge`;

  dom.kpiDailyBurn.textContent = '';
  dom.kpiDailyBurn.append(formatINR(s.dailyBurn), createEl('span', 'kpi-unit', '/day'));
  const dailyPctText = s.currentDhanFunded > 0 && s.customFundedTotal === 0
    ? `${formatDailyPct(s.todayDhanSlab.dailyRate)}/d · `
    : '';
  dom.kpiDailyBurnSub.textContent = `${dailyPctText}${formatINR(s.dailyBurn * 30)}/30d`;

  dom.kpiCumInterest.textContent = formatINR(s.cumInterest);
  dom.kpiCumInterestSub.textContent = `Total friction: ${formatINR(s.totalFriction)}`;

  const hasData = s.stockCount > 0;
  const pnlTone = !hasData ? 'neutral' : cleanZero(s.netPnl) > 0 ? 'profit' : 'loss';
  dom.kpiPnlCard.dataset.tone = pnlTone;
  dom.kpiNetRoi.dataset.tone = pnlTone;
  dom.kpiNetPnl.textContent = hasData ? formatSignedINR(s.netPnl) : '₹0.00';
  dom.kpiNetPnl.classList.toggle('text-profit', pnlTone === 'profit');
  dom.kpiNetPnl.classList.toggle('text-loss', pnlTone === 'loss');
  if (!hasData) { dom.kpiNetRoi.textContent = '0.00%'; dom.kpiNetRoi.title = ''; } else if (s.netRoiPct !== null) { dom.kpiNetRoi.textContent = formatSignedPct(s.netRoiPct); dom.kpiNetRoi.title = 'Net return on own cash margin'; } else { dom.kpiNetRoi.textContent = `${formatSignedPct(s.roiOnValuePct)} val`; dom.kpiNetRoi.title = '100% pledge collateral (0% cash margin) — showing ROI on Position Value'; }
  dom.kpiNetPnlSub.textContent = `Gross ${formatSignedINR(s.grossPnl)} · ${s.clearingCount}C / ${s.bleedingCount}B`;

  const xirrFmt = formatXIRR(s.xirr);
  dom.kpiXirrCard.dataset.tone = hasData ? xirrFmt.tone : 'neutral';
  dom.kpiXirr.textContent = hasData ? xirrFmt.text : '0.00%';
  dom.kpiXirr.title = xirrFmt.title;
  dom.kpiXirr.classList.toggle('text-profit', hasData && xirrFmt.tone === 'profit');
  dom.kpiXirr.classList.toggle('text-loss', hasData && xirrFmt.tone === 'loss');
  dom.kpiXirrSub.textContent = `Wtd avg ${inrFormatter.format(s.weightedAvgDays)} days held`;

  dom.meterOwnLabel.textContent = `Own ${formatPct(s.ownSharePct)}`;
  dom.meterFundedLabel.textContent = `MTF ${formatPct(s.fundedSharePct)}`;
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

  const sidebar = createEl('aside', 'drawer-sidebar');
  sidebar.setAttribute('aria-label', `${h.symbol} summary`);

  const sideHead = createEl('div', 'drawer-side-head');
  const rateLabel = h.platform === 'dhan'
    ? `Dhan ${formatPct(h.interestRate)}`
    : `Custom ${formatPct(h.interestRate)}`;
  const rateChip = createEl('span', 'rate-chip', rateLabel);
  rateChip.title = h.hasRateSplit
    ? `Historical rate split: ${h.rateTooltip}`
    : `${rateLabel} p.a. (${formatDailyPct(h.dailyRate)}/day)`;
  sideHead.append(createEl('span', 'drawer-eyebrow', 'Holding Summary'), rateChip);
  sidebar.append(sideHead);

  const dl = createEl('dl', 'drawer-stat-list');
  const addStat = (label, value, toneClass = '', title = '') => {
    const row = createEl('div', 'drawer-stat');
    if (title) row.title = title;
    row.append(createEl('dt', '', label), createEl('dd', toneClass, value));
    dl.append(row);
  };

  addStat('Total Qty', qtyFormatter.format(h.totalQty));
  addStat('Avg Buy Price', `₹${formatPrice(h.avgBuyPrice)}`);
  addStat('Wtd Avg Days', `${inrFormatter.format(h.weightedAvgDays)} d`);
  addStat('Own Margin', h.isPledge ? '₹0.00 (0% Cash · Pledge)' : `${formatINR(h.totalOwnMargin)} (${formatPct(h.marginPct)})`);
  addStat('MTF Funded', formatINR(h.totalFunded));
  addStat('Cum. Interest', formatINR(h.cumulativeInterest), h.cumulativeInterest > 0 ? 'text-loss' : '', h.rateTooltip);
  addStat('Brok. + Taxes', formatINR(h.totalCharges));
  addStat('True Break-Even', `₹${formatPrice(h.breakEvenPrice)}`);
  sidebar.append(dl);

  const xirrFmt = formatXIRR(h.xirr);
  const xirrBox = createEl('div', 'drawer-xirr-box');
  xirrBox.dataset.tone = xirrFmt.tone;
  xirrBox.title = xirrFmt.title;
  const xirrLabel = createEl('div', 'drawer-xirr-label');
  xirrLabel.append(createEl('span', '', 'Holding XIRR'), createEl('span', '', 'Annualized net return'));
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
    if (t.isPledge) {
      const pSub = createEl('span', 'cell-sub');
      pSub.append('0.00% cash', createEl('span', 'pledge-tag', 'PLEDGE'));
      tdMargin.append(pSub);
    } else {
      tdMargin.append(createEl('span', 'cell-sub', formatPct(t.marginPct)));
    }
    tr.append(tdMargin);

    const tdFriction = createEl('td', 'col-num text-loss');
    tdFriction.title = t.chargesBreakdown
      ? `Rate accrual: ${t.rateTooltip}\nDhan charges: ${formatChargesBreakdown(t.chargesBreakdown)}`
      : `Rate accrual: ${t.rateTooltip}`;
    tdFriction.append(createEl('span', 'cell-primary', formatINR(t.totalFriction)));
    const fricSub = createEl('span', 'cell-sub');
    fricSub.append(`I: ${formatINR(t.cumulativeInterest)} · C: ${formatINR(t.charges)}`);
    if (t.chargesAuto) {
      fricSub.append(createEl('span', 'auto-charge-tag', 'AUTO'));
    }
    tdFriction.append(fricSub);
    if (t.rateSplitText) {
      tdFriction.append(createEl('span', 'cell-sub rate-split-note', t.rateSplitText));
    }
    tr.append(tdFriction);

    tr.append(createEl('td', `col-num ${netTone}`, formatSignedINR(t.netPnl)));
    const tdPct = createEl('td', `col-num ${netTone}`);
    if (t.isPledge) {
      tdPct.title = '0% cash margin (100% pledge collateral) — showing net ROI on Position Value';
      tdPct.append(createEl('span', 'cell-primary', formatSignedPct(t.roiOnValuePct)));
      tdPct.append(createEl('span', 'cell-sub', 'on pos. val'));
    } else {
      tdPct.textContent = formatSignedPct(t.netPnlPct);
    }
    tr.append(tdPct);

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

  const tr = document.createElement('tr');
  tr.className = isExpanded ? 'summary-row is-expanded' : 'summary-row';
  tr.dataset.symbol = h.symbol;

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
  const tagClass = h.ltpSource === 'live'
    ? 'src-tag is-live'
    : h.ltpSource === 'pending'
      ? 'src-tag is-pending'
      : 'src-tag';
  const tagText = h.ltpSource === 'live' ? 'LIVE' : h.ltpSource === 'pending' ? 'PEND' : 'MAN';
  const tagTitle = h.ltpSource === 'live'
    ? 'Live NSE price from data/prices.json'
    : h.ltpSource === 'pending'
      ? 'Quote unavailable in current feed — enter a Manual LTP override if needed'
      : 'Manual LTP override';
  const tag = createEl('span', tagClass, tagText);
  tag.title = tagTitle;
  symTop.append(tag);
  const quickAddBtn = createEl('button', 'quick-add-btn owner-only');
  quickAddBtn.type = 'button';
  quickAddBtn.dataset.action = 'add-tranche';
  quickAddBtn.dataset.symbol = h.symbol;
  quickAddBtn.setAttribute('aria-label', `Add tranche for ${h.symbol}`);
  quickAddBtn.title = `Add tranche for ${h.symbol}`;
  quickAddBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  symTop.append(quickAddBtn);

  const lotLabel = h.trancheCount === 1 ? '1 tranche' : `${h.trancheCount} tranches`;
  symMeta.append(symTop, createEl('span', 'cell-sub mono', `${qtyFormatter.format(h.totalQty)} qty · ${lotLabel}`));
  triggerWrap.append(expandBtn, symMeta);
  thSym.append(triggerWrap);
  tr.append(thSym);

  const addCell = (rawVal, primary, sub = '', toneClass = '', title = '') => {
    const td = createEl('td', `col-num ${toneClass}`.trim());
    td.dataset.value = String(rawVal);
    if (title) td.title = title;
    td.append(createEl('span', 'cell-primary', primary));
    if (sub) td.append(createEl('span', 'cell-sub', sub));
    tr.append(td);
  };

  addCell(h.avgBuyPrice, formatPrice(h.avgBuyPrice), `Wtd avg · ${inrFormatter.format(h.weightedAvgDays)}d`);
  if (h.ltpSource === 'pending') {
    const tdLtp = createEl('td', 'col-num');
    tdLtp.dataset.value = '-1';
    tdLtp.title = 'Quote not in current NSE feed — enter a Manual LTP override if needed';
    tdLtp.append(createEl('span', 'cell-primary text-muted', '—'));
    tdLtp.append(createEl('span', 'cell-sub is-pending', 'No Live Quote'));
    tr.append(tdLtp);
  } else {
    addCell(h.ltp, formatPrice(h.ltp), h.ltpSource === 'live' ? 'Repo feed' : 'Manual');
  }
  const tdInv = createEl('td', 'col-num');
  tdInv.dataset.value = String(h.totalInvested);
  tdInv.append(createEl('span', 'cell-primary', formatINR(h.totalInvested)));
  const invSub = createEl('span', 'cell-sub');
  if (h.isPledge) {
    invSub.append('Own: ₹0.00', createEl('span', 'pledge-tag', 'PLEDGE'));
  } else {
    invSub.textContent = `Own: ${formatINR(h.totalOwnMargin)} (${formatPct(h.marginPct)})`;
  }
  tdInv.append(invSub);
  tr.append(tdInv);

  addCell(h.totalFunded, formatINR(h.totalFunded), `${formatINR(h.dailyInterest)}/day · ${formatPct(h.interestRate)}`);
  const gapAbs = Math.abs(h.beGapPerShare);
  const moveAbs = Math.abs(h.moveToBePct);
  let frictionSub;
  let frictionTitle;
  let moveText;
  let moveClass;
  let moveSub;
  let moveTitle;
  if (h.ltpSource === 'pending') {
    frictionSub = `BE ₹${formatPrice(h.breakEvenPrice)} (est.)`;
    frictionTitle = `No live quote yet — Break-Even ₹${formatPrice(h.breakEvenPrice)}`;
    moveText = '—';
    moveClass = 'is-flat';
    moveSub = 'No live quote';
    moveTitle = frictionTitle;
  } else if (moveAbs < 0.005) {
    frictionSub = `BE ₹${formatPrice(h.breakEvenPrice)} (${formatSignedPct(h.beGapPct)})`;
    frictionTitle = `At exact break-even (LTP ₹${formatPrice(h.evalLtp)} = BE ₹${formatPrice(h.breakEvenPrice)})`;
    moveText = 'at BE';
    moveClass = 'is-flat';
    moveSub = '₹0.00/sh';
    moveTitle = frictionTitle;
  } else if (h.isClearing) {
    frictionSub = `BE ₹${formatPrice(h.breakEvenPrice)} (${formatSignedPct(h.beGapPct)})`;
    frictionTitle = `LTP ₹${formatPrice(h.evalLtp)} is ${formatSignedPct(h.beGapPct)} above BE ₹${formatPrice(h.breakEvenPrice)}`;
    moveText = `↓ ${formatSignedPct(h.moveToBePct)} cushion`;
    moveClass = 'is-clearing';
    moveSub = `${formatSignedINR(h.beGapPerShare)}/sh`;
    moveTitle = `₹${formatPrice(gapAbs)}/sh cushion (${formatSignedPct(h.moveToBePct)} from LTP ₹${formatPrice(h.evalLtp)} to BE ₹${formatPrice(h.breakEvenPrice)})`;
  } else {
    frictionSub = `BE ₹${formatPrice(h.breakEvenPrice)} (${formatSignedPct(h.beGapPct)})`;
    frictionTitle = `LTP ₹${formatPrice(h.evalLtp)} is ${formatSignedPct(h.beGapPct)} vs BE ₹${formatPrice(h.breakEvenPrice)}`;
    moveText = `↑ +${inrFormatter.format(moveAbs)}% to BE`;
    moveClass = 'is-bleeding';
    moveSub = `${formatSignedINR(h.beGapPerShare)}/sh`;
    moveTitle = `Need +₹${formatPrice(gapAbs)}/sh (+${inrFormatter.format(moveAbs)}% from LTP ₹${formatPrice(h.evalLtp)}) to reach BE ₹${formatPrice(h.breakEvenPrice)}`;
  }
  if (h.rateTooltip) frictionTitle += `\nRate accrual: ${h.rateTooltip}`;
  addCell(h.totalFriction, formatINR(h.totalFriction), frictionSub, h.totalFriction > 0 ? 'text-loss' : '', frictionTitle);

  const netTone = h.isClearing ? 'text-profit' : 'text-loss';
  const roiSub = h.isPledge
    ? `${formatSignedPct(h.roiOnValuePct)} on val (0% cash)`
    : `${formatSignedPct(h.netRoiPct)} on margin`;
  const pnlTitle = h.ltpSource === 'pending'
    ? 'Quote unavailable — estimated using buy price until a live quote or manual LTP is set'
    : '';
  addCell(h.netRealPnl, formatSignedINR(h.netRealPnl), roiSub, netTone, pnlTitle);

  const tdMoveBe = createEl('td', 'col-num col-move-be');
  tdMoveBe.dataset.value = h.ltpSource === 'pending' ? '-999999' : String(h.moveToBePct);
  tdMoveBe.title = moveTitle;
  tdMoveBe.append(
    createEl('span', `cell-primary be-move ${moveClass}`, moveText),
    createEl('span', 'cell-sub', moveSub),
  );
  tr.append(tdMoveBe);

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

function renderFooterTotals(s) {
  dom.tfoot.innerHTML = '';
  if (s.stockCount === 0) return;

  const tr = document.createElement('tr');
  const th = createEl('th', '', `TOTAL (${s.stockCount} / ${s.totalTranches} lots)`);
  th.scope = 'row';
  tr.append(th);

  const netTone = cleanZero(s.netPnl) > 0 ? 'text-profit' : 'text-loss';
  tr.append(createEl('td', 'col-num', '—'));
  tr.append(createEl('td', 'col-num', '—'));
  tr.append(createEl('td', 'col-num', formatINR(s.invested)));
  tr.append(createEl('td', 'col-num', formatINR(s.funded)));
  tr.append(createEl('td', 'col-num text-loss', formatINR(s.totalFriction)));
  const footPct = s.netRoiPct !== null ? formatSignedPct(s.netRoiPct) : `${formatSignedPct(s.roiOnValuePct)} val`;
  tr.append(createEl('td', `col-num ${netTone}`, `${formatSignedINR(s.netPnl)} (${footPct})`));
  tr.append(createEl('td', 'col-num', `${s.clearingCount}C / ${s.bleedingCount}B`));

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
      case 7: return h.ltpSource === 'pending' ? -999999 : h.moveToBePct;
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
  // Replaced by live NSE symbol autocomplete dropdown (#symbol-ac-list)
}

async function loadNseSymbols() {
  try {
    const res = await fetch(DATA_URLS.symbols);
    if (!res.ok) return;
    const list = await res.json();
    if (Array.isArray(list)) {
      state.nseSymbols = list
        .filter((s) => s && typeof s.symbol === 'string' && typeof s.name === 'string')
        .map((s) => ({
          symbol: s.symbol.trim().toUpperCase(),
          name: s.name.trim(),
          _symLower: s.symbol.trim().toLowerCase(),
          _nameLower: s.name.trim().toLowerCase(),
        }));
    }
  } catch (err) {
    console.warn('Could not load data/nse_symbols.json:', err);
  }
}

function getSymbolSuggestions(queryRaw) {
  const q = String(queryRaw || '').trim().toLowerCase().replace(/^nse:s*/i, '');
  if (q.length < 1) return [];

  const inBookSet = new Set(state.holdings.map((h) => h.symbol));
  const pool = [...state.nseSymbols];
  const known = new Set(pool.map((p) => p.symbol));
  for (const h of state.holdings) {
    if (!known.has(h.symbol)) {
      pool.push({ symbol: h.symbol, name: 'In your MTF book', _symLower: h.symbol.toLowerCase(), _nameLower: '' });
    }
  }

  const scored = [];
  for (const item of pool) {
    let rank = 99;
    if (item._symLower === q) rank = 0;
    else if (item._symLower.startsWith(q)) rank = 1;
    else if (item._nameLower.startsWith(q) || item._nameLower.includes(' ' + q)) rank = 2;
    else if (item._symLower.includes(q) || item._nameLower.includes(q)) rank = 3;
    else continue;

    scored.push({ symbol: item.symbol, name: item.name, inBook: inBookSet.has(item.symbol), rank });
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.inBook !== b.inBook) return a.inBook ? -1 : 1;
    return collator.compare(a.symbol, b.symbol);
  });
  return scored.slice(0, 12);
}

function closeSymbolDropdown() {
  state.acMatches = [];
  state.acActiveIndex = -1;
  dom.symbolAcList.hidden = true;
  dom.symbolAcList.replaceChildren();
  dom.posSymbol.setAttribute('aria-expanded', 'false');
  dom.posSymbol.setAttribute('aria-activedescendant', '');
}

function setAcActiveIndex(idx) {
  const options = dom.symbolAcList.querySelectorAll('.ac-option');
  if (options.length === 0) {
    state.acActiveIndex = -1;
    dom.posSymbol.setAttribute('aria-activedescendant', '');
    return;
  }
  const wrapped = ((idx % options.length) + options.length) % options.length;
  state.acActiveIndex = wrapped;
  options.forEach((opt, i) => {
    const selected = i === wrapped;
    opt.setAttribute('aria-selected', String(selected));
    if (selected) {
      dom.posSymbol.setAttribute('aria-activedescendant', opt.id);
      opt.scrollIntoView({ block: 'nearest' });
    }
  });
}

function selectSymbolSuggestion(symbol) {
  state.acLastPickTs = Date.now();
  dom.posSymbol.value = symbol;
  closeSymbolDropdown();
  syncFieldsWhenExistingSymbolPicked();
}

function renderSymbolDropdown() {
  if (dom.posSymbol.readOnly) {
    closeSymbolDropdown();
    return;
  }
  const raw = dom.posSymbol.value.trim();
  if (raw.length < 1) {
    closeSymbolDropdown();
    return;
  }
  const matches = getSymbolSuggestions(raw);
  state.acMatches = matches;
  state.acActiveIndex = -1;

  const frag = document.createDocumentFragment();
  if (matches.length === 0) {
    const li = createEl('li', 'ac-empty', 'No exact NSE match — you can still enter a custom ticker.');
    li.setAttribute('role', 'option');
    li.setAttribute('aria-disabled', 'true');
    frag.append(li);
  } else {
    matches.forEach((item, idx) => {
      const li = createEl('li', 'ac-option');
      li.id = `ac-opt-${idx}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', idx === 0 ? 'true' : 'false');
      li.dataset.symbol = item.symbol;

      const left = createEl('span', 'ac-sym-group');
      left.append(createEl('span', 'ac-sym', item.symbol));
      if (item.inBook) left.append(createEl('span', 'ac-inbook', 'IN BOOK'));

      const right = createEl('span', 'ac-name', item.name);
      right.title = item.name;
      li.append(left, right);

      li.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        selectSymbolSuggestion(item.symbol);
      });
      frag.append(li);
    });
    state.acActiveIndex = 0;
  }

  dom.symbolAcList.replaceChildren(frag);
  dom.symbolAcList.hidden = false;
  dom.posSymbol.setAttribute('aria-expanded', 'true');
  dom.posSymbol.setAttribute('aria-activedescendant', matches.length > 0 ? 'ac-opt-0' : '');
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

  const effectiveSettings = state.isShareMode
    ? { ...state.settings, platform: state.repoPlatform, useLive: true }
    : state.settings;

  const { holdings: allMetrics, summary } = computePortfolioMetrics(
    state.holdings,
    state.todayISO,
    effectiveSettings,
    state.livePrices,
    state.ratesData
  );
  state.lastSummary = summary;
  renderSummary(summary);

  const showRemoteNewer =
    !state.isShareMode &&
    state.repoLoaded &&
    state.hasUnsavedEdits &&
    compareSyncTimestamps(state.repoSyncedAt, state.localSyncedAt) > 0 &&
    state.dismissedRemoteSyncedAt !== state.repoSyncedAt;
  dom.remoteNewerBanner.hidden = !showRemoteNewer;
  if (showRemoteNewer) {
    const remoteStamp = formatSyncTime(state.repoSyncedAt);
    const localStamp = state.localSyncedAt ? ` (this browser: ${formatSyncTime(state.localSyncedAt)})` : ' (this browser: unstamped)';
    dom.remoteNewerBannerText.textContent = `GitHub has a newer copy of data/positions.json (${remoteStamp})${localStamp} while you have unsaved local edits.`;
  }

  dom.localEditsBanner.hidden = !state.settings.ownerSyncEnabled || !hasLocalOverrides();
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

  // Compute totals for visible filtered holdings
  const visibleTotals = computePortfolioMetrics(
    state.holdings.filter((h) => sorted.some((m) => m.symbol === h.symbol)),
    state.todayISO,
    effectiveSettings,
    state.livePrices,
    state.ratesData
  ).summary;
  // Preserve portfolio-level net/funded totals cleanly
  let visInvested = 0, visFunded = 0, visFriction = 0, visOwn = 0, visNet = 0, visLots = 0, visC = 0, visB = 0;
  for (const h of sorted) {
    visInvested += h.totalInvested;
    visFunded += h.totalFunded;
    visFriction += h.totalFriction;
    visOwn += h.totalOwnMargin;
    visNet += h.netRealPnl;
    visLots += h.trancheCount;
    if (h.isClearing) visC++; else visB++;
  }
  renderFooterTotals({
    stockCount: sorted.length,
    totalTranches: visLots,
    invested: visInvested,
    funded: visFunded,
    totalFriction: visFriction,
    netPnl: visNet,
    netRoiPct: visOwn > 0 ? (visNet / visOwn) * 100 : null,
    roiOnValuePct: visInvested > 0 ? (visNet / visInvested) * 100 : 0,
    clearingCount: visC,
    bleedingCount: visB,
    _unused: visibleTotals,
  });

  if (allMetrics.length === 0) {
    dom.emptyState.hidden = false;
    dom.emptyTitle.textContent = state.isShareMode ? 'No shared MTF holdings published' : 'No MTF holdings tracked yet';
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
   Accordion Expand / Collapse & Sort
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
});

function handleTableSort(button) {
  const th = button.closest('th');
  if (!th) return;

  const colIndex = th.cellIndex;
  const type = th.dataset.type || 'text';
  const direction = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';

  for (const header of dom.table.tHead.rows[0].cells) header.removeAttribute('aria-sort');
  th.setAttribute('aria-sort', direction);
  state.sort = { colIndex, type, direction };

  const factor = direction === 'ascending' ? 1 : -1;
  const summaryRows = [...dom.tbody.querySelectorAll('tr.summary-row')];
  const decorated = summaryRows.map((row) => ({
    row,
    drawer: dom.tbody.querySelector(`tr.drawer-row[data-drawer-for="${CSS.escape(row.dataset.symbol)}"]`),
    raw: row.cells[colIndex]?.dataset.value ?? row.cells[colIndex]?.textContent.trim() ?? '',
  }));

  decorated.sort((a, b) => (type === 'number' ? factor * (Number(a.raw) - Number(b.raw)) : factor * collator.compare(String(a.raw), String(b.raw))));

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
  if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) return false;
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransition;
}

async function closeModalSmooth(dialog) {
  if (!dialog.open) return;
  if (!(window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay())) {
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([Promise.allSettled(animations.map((a) => a.finished)), new Promise((r) => setTimeout(r, 400))]);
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
    if (cmd === 'show-modal' && target instanceof HTMLDialogElement && !target.open) target.showModal();
    else if (cmd === 'close' && target instanceof HTMLDialogElement && target.open) closeModalSmooth(target);
    else if (cmd === 'toggle-popover' && typeof target.togglePopover === 'function') target.togglePopover();
  });
}

if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
  dom.shareBtn.addEventListener('click', () => {
    dom.sharePopover.classList.toggle(':popover-open');
    updateSharePopover();
  });
}

dom.shareBtn.addEventListener('click', updateSharePopover);
dom.sharePopover.addEventListener('beforetoggle', (e) => { if (e.newState === 'open') updateSharePopover(); });

if (!('closedBy' in HTMLDialogElement.prototype)) {
  const outside = (e, d) => {
    const r = d.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let downOut = false;
    dialog.addEventListener('pointerdown', (e) => { downOut = outside(e, dialog); });
    dialog.addEventListener('pointerup', (e) => { if (downOut && outside(e, dialog)) closeModalSmooth(dialog); downOut = false; });
  }
}

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('cancel', (event) => { if (dialog === dom.positionDialog && !dom.symbolAcList.hidden) { event.preventDefault(); closeSymbolDropdown(); return; } event.preventDefault(); closeModalSmooth(dialog); });
}

/* ==========================================================================
   Confirmation Dialog
   ========================================================================== */

let confirmResolve = null;
function askConfirmChoice({ title, message, confirmLabel = 'Delete', altLabel = '', cancelLabel = 'Cancel' }) {
  dom.confirmTitle.textContent = title;
  dom.confirmMessage.textContent = message;
  dom.confirmCancelBtn.textContent = cancelLabel;
  if (altLabel) {
    dom.confirmAltBtn.textContent = altLabel;
    dom.confirmAltBtn.hidden = false;
  } else {
    dom.confirmAltBtn.hidden = true;
  }
  dom.confirmOkBtn.textContent = confirmLabel;
  dom.confirmDialog.returnValue = '';
  dom.confirmDialog.showModal();
  return new Promise((resolve) => { confirmResolve = resolve; });
}

async function askConfirm({ title, message, confirmLabel = 'Delete' }) {
  const result = await askConfirmChoice({ title, message, confirmLabel });
  return result === 'confirm';
}

dom.confirmDialog.addEventListener('close', () => {
  const choice = dom.confirmDialog.returnValue || 'cancel';
  dom.confirmDialog.returnValue = '';
  if (confirmResolve) { const fn = confirmResolve; confirmResolve = null; fn(choice); }
});

/* ==========================================================================
   Add / Edit Position & Tranche Modal (Live Auto-Slab Projection)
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
    const posVal = (Number(dom.posQty.value) || 0) * (Number(dom.posBuyPrice.value) || 0);
    const cur = Number(dom.posMarginInput.value);
    if (posVal > 0 && Number.isFinite(cur) && cur >= 0) {
      dom.posMarginInput.value = state.marginMode === 'pct'
        ? Math.min(100, (cur / posVal) * 100).toFixed(2)
        : ((Math.min(100, cur) / 100) * posVal).toFixed(2);
    }
  }
  updatePositionPreview();
}

function getOwnMarginFromForm(posValue) {
  const raw = Number(dom.posMarginInput.value);
  if (!Number.isFinite(raw) || raw < 0) return { ownMargin: NaN, pct: NaN };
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
    dom.posSubmitBtn.textContent = 'Save Changes';
    return;
  }
  if (!sym) {
    dom.posSymbolModeHint.textContent = 'Enter a new NSE ticker or pick an existing one to add a tranche.';
    dom.posSymbolModeHint.classList.remove('is-append');
    dom.posSubmitBtn.textContent = 'Save Tranche';
    return;
  }
  const existing = state.holdings.find((h) => h.symbol === sym);
  if (existing) {
    dom.posSymbolModeHint.textContent = `Appending new tranche to existing ${sym} (${existing.tranches.length} ${existing.tranches.length === 1 ? 'tranche' : 'tranches'}).`;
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
    dom.posPlatform.value = normalizePlatform(existing.platform, state.settings.platform);
    if (dom.posPlatform.value === 'custom' && Number.isFinite(Number(existing.interestRate))) {
      dom.posRate.value = Number(existing.interestRate).toFixed(2);
    }
    dom.posManualLtp.value = (Number.isFinite(existing.manualLtp) && existing.manualLtp > 0)
      ? existing.manualLtp.toFixed(2)
      : '';
  }
  updateSymbolModeHint();
  updatePositionPreview();
}

function updatePositionPreview() {
  const qty = Number(dom.posQty.value) || 0;
  const buy = Number(dom.posBuyPrice.value) || 0;
  const posVal = qty * buy;
  const { ownMargin, pct } = getOwnMarginFromForm(posVal);
  const hasValidMargin = Number.isFinite(ownMargin) && ownMargin >= 0;
  const newFunded = (posVal > 0 && hasValidMargin && ownMargin <= posVal)
    ? posVal - ownMargin
    : 0;

  if (posVal > 0 && hasValidMargin) {
    if (ownMargin > posVal) {
      dom.marginConvertedHint.textContent = `Exceeds tranche value (${formatINR(posVal)}). Reduce own margin.`;
      dom.marginConvertedHint.classList.add('text-loss');
    } else if (ownMargin === 0) {
      dom.marginConvertedHint.classList.remove('text-loss');
      dom.marginConvertedHint.textContent = `0.00% cash (100% Pledge collateral) · Funded: ${formatINR(newFunded)}`;
    } else {
      dom.marginConvertedHint.classList.remove('text-loss');
      dom.marginConvertedHint.textContent = state.marginMode === 'pct'
        ? `${formatPct(pct)} of ${formatINR(posVal)} = ${formatINR(ownMargin)} · Funded: ${formatINR(newFunded)}`
        : `${formatPct(pct)} of ${formatINR(posVal)} · Funded: ${formatINR(newFunded)}`;
    }
  } else {
    dom.marginConvertedHint.classList.remove('text-loss');
    dom.marginConvertedHint.textContent = 'Enter Quantity & Buy Price to see margin % / funded split (0% = 100% pledge funded).';
  }

  // Platform & Live Auto-Slab Badge
  const selectedPlatform = normalizePlatform(dom.posPlatform.value, state.settings.platform);
  const isCustom = selectedPlatform === 'custom';
  dom.posRateWrap.hidden = !isCustom;
  dom.posRate.required = isCustom;

  let evalAnnualRate = state.settings.defaultRate;
  if (isCustom) {
    const customInput = Number(dom.posRate.value);
    evalAnnualRate = Number.isFinite(customInput) && customInput >= 0 ? customInput : state.settings.defaultRate;
    dom.posSlabBadge.dataset.tone = 'custom';
    dom.posSlabBadge.textContent = `Custom Rate: ${formatPct(evalAnnualRate)} p.a.`;
    dom.posSlabProjection.textContent = 'Fixed manual rate applies only to this custom holding.';
  } else {
    const existingFunded = getCurrentDhanFunded({
      excludeSymbol: dom.posOriginalSymbol.value || null,
      excludeLotId: dom.posTrancheId.value || null,
    });
    const projectedTotal = existingFunded + newFunded;
    const { slab: curSlab } = getSlabForDate(state.ratesData, 'dhan', state.todayISO, existingFunded);
    const { slab: projSlab } = getSlabForDate(state.ratesData, 'dhan', state.todayISO, projectedTotal);
    const steppedUp = projSlab.annualRate > curSlab.annualRate;
    evalAnnualRate = projSlab.annualRate;

    dom.posSlabBadge.dataset.tone = steppedUp ? 'stepup' : 'ok';
    dom.posSlabBadge.textContent = `Dhan Auto Slab: ${formatPct(projSlab.annualRate)} p.a. (${formatDailyPct(projSlab.dailyRate)}/day)`;
    dom.posSlabProjection.textContent = newFunded > 0
      ? `Dhan funded: ${formatINR(existingFunded)} + ${formatINR(newFunded)} = ${formatINR(projectedTotal)} → ${formatPct(projSlab.annualRate)} Flat Slab${steppedUp ? ' (SLAB STEP-UP!)' : ''}`
      : `Current active Dhan funded: ${formatINR(existingFunded)} → ${formatPct(curSlab.annualRate)} Flat Slab`;
  }

  const sym = normalizeSymbol(dom.posSymbol.value);
  const liveRef = state.settings.useLive && Number.isFinite(state.livePrices[sym]) && state.livePrices[sym] > 0
    ? state.livePrices[sym]
    : null;
  const rawManualVal = dom.posManualLtp.value.trim();
  const manualInput = rawManualVal === '' ? NaN : Number(rawManualVal);
  dom.posManualLtpClear.hidden = rawManualVal === '';
  if (rawManualVal !== '' && Number.isFinite(manualInput) && manualInput > 0) {
    dom.posManualLtpHint.textContent = liveRef !== null
      ? `Manual override saved (live feed ₹${formatPrice(liveRef)} takes priority while Live Feed is on). Click Clear to remove.`
      : 'Manual override active. Click Clear to remove override.';
  } else if (liveRef !== null) {
    dom.posManualLtpHint.textContent = `Using live feed: ₹${formatPrice(liveRef)} (data/prices.json).`;
  } else if (sym) {
    dom.posManualLtpHint.textContent = `No live quote found for ${sym} — enter a Manual LTP override if needed.`;
  } else {
    dom.posManualLtpHint.textContent = 'Leave blank to use live feed from data/prices.json.';
  }
  const evalLtp = liveRef ?? (Number.isFinite(manualInput) && manualInput > 0 ? manualInput : buy);
  const date = dom.posEntryDate.value || state.todayISO;

  // Determine whether DP ₹14.75 & MTF Pledge/Unpledge ₹47.20 apply to this lot (once per holding)
  const existingHolding = sym ? state.holdings.find((h) => h.symbol === sym) : null;
  const editingLotId = dom.posTrancheId.value || '';
  const otherAutoLots = existingHolding
    ? existingHolding.tranches.filter((t) => t.chargesAuto === true && t.id !== editingLotId)
    : [];
  let applyFixedFees = true;
  if (otherAutoLots.length > 0) {
    const earliestOther = otherAutoLots[0];
    // If editing an existing lot dated earlier than the earliest other auto lot, it keeps fixed fees
    applyFixedFees = Boolean(editingLotId) && (
      date < earliestOther.date ||
      (date === earliestOther.date && collator.compare(editingLotId, earliestOther.id) < 0)
    );
  }

  const autoChargesOn = dom.posChargesAuto.checked;
  const includePledge = dom.posChargesPledge.checked;
  dom.posCharges.readOnly = autoChargesOn;
  dom.posChargesPledge.disabled = !autoChargesOn;
  dom.posChargesPledgeWrap.classList.toggle('is-disabled', !autoChargesOn);

  let charges = Math.max(0, Number(dom.posCharges.value) || 0);
  if (autoChargesOn) {
    dom.posChargesHint.textContent = 'Auto-estimated Dhan charges (entry + exit at live LTP/buy price).';
    dom.posChargesBreakdown.classList.remove('is-manual');
    if (qty > 0 && buy > 0) {
      const bd = computeDhanCharges({
        buyValue: posVal,
        sellValue: qty * evalLtp,
        includePledgeFee: includePledge,
        applyFixedFees,
      });
      charges = bd.total;
      dom.posCharges.value = bd.total.toFixed(2);
      dom.posChargesBreakdown.textContent = formatChargesBreakdown(bd);
    } else {
      charges = 0;
      dom.posCharges.value = '0.00';
      dom.posChargesBreakdown.textContent = 'Enter Quantity & Buy Price to estimate STT, Stamp, Exch/SEBI/GST, DP & Pledge fees.';
    }
  } else {
    dom.posChargesHint.textContent = 'Manual override mode — enter exact contract-note charges.';
    dom.posChargesBreakdown.classList.add('is-manual');
    dom.posChargesBreakdown.textContent = 'Auto-calculate OFF · Saved as fixed manual charge (won\'t change with LTP).';
  }

  if (qty <= 0 || buy <= 0 || !Number.isFinite(ownMargin) || ownMargin < 0 || ownMargin > posVal) {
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

  const daysHeld = Math.max(1, calendarDaysBetween(date, state.todayISO));
  const dailyInt = newFunded * (evalAnnualRate / 100 / 365);
  const cumInt = dailyInt * daysHeld;
  const friction = cumInt + charges;
  const gross = (qty * evalLtp) - posVal;
  const net = gross - friction;
  const roiText = ownMargin > 0
    ? formatSignedPct((net / ownMargin) * 100)
    : `${formatSignedPct(posVal > 0 ? (net / posVal) * 100 : 0)} on val · Pledge`;
  const be = qty > 0 ? (posVal + friction) / qty : 0;
  const isClearing = cleanZero(net) > 0;

  dom.pvPosVal.textContent = formatINR(posVal);
  dom.pvFunded.textContent = formatINR(newFunded);
  dom.pvDays.textContent = `${daysHeld} d`;
  dom.pvDailyInt.textContent = formatINR(dailyInt);
  dom.pvCumInt.textContent = formatINR(cumInt);
  dom.pvFriction.textContent = formatINR(friction);
  dom.pvBreakEven.textContent = `₹${formatPrice(be)}`;
  dom.pvNetPnl.textContent = `${formatSignedINR(net)} (${roiText})`;
  dom.pvNetPnl.className = `preview-v ${isClearing ? 'text-profit' : 'text-loss'}`;
  dom.previewStatusBadge.className = `status-badge ${isClearing ? 'badge-profit' : 'badge-loss'}`;
  dom.previewStatusBadge.textContent = isClearing ? 'CLEARING HURDLE' : 'BLEEDING INTEREST';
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
  dom.posChargesAuto.checked = true;
  dom.posChargesPledge.checked = true;

  const sym = normalizeSymbol(presetSymbol);
  const existing = sym ? state.holdings.find((h) => h.symbol === sym) : null;

  if (existing) {
    dom.positionDialogTitle.textContent = `Add Tranche · ${existing.symbol}`;
    dom.positionDialogSub.textContent = `Append a new buy lot under ${existing.symbol} (${existing.tranches.length} existing).`;
    dom.posSymbol.value = existing.symbol;
    dom.posPlatform.value = normalizePlatform(existing.platform, state.settings.platform);
    dom.posRate.value = Number.isFinite(Number(existing.interestRate))
      ? Number(existing.interestRate).toFixed(2)
      : state.settings.defaultRate.toFixed(2);
    dom.posManualLtp.value = (Number.isFinite(existing.manualLtp) && existing.manualLtp > 0)
      ? existing.manualLtp.toFixed(2)
      : '';
  } else {
    dom.positionDialogTitle.textContent = 'Add Position / Tranche';
    dom.positionDialogSub.textContent = 'Create a new stock holding or append a buy tranche to an existing symbol.';
    dom.posSymbol.value = sym;
    dom.posPlatform.value = state.settings.platform;
    dom.posRate.value = state.settings.defaultRate.toFixed(2);
    dom.posManualLtp.value = '';
  }

  setMarginMode('pct', false);
  dom.posMarginInput.value = '25.00';
  closeSymbolDropdown();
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
  dom.positionDialogSub.textContent = `Updating lot from ${lot.date}. Broker / platform applies across ${holding.symbol} tranches.`;
  dom.posSubmitBtn.textContent = 'Save Changes';

  dom.posEntryDate.value = lot.date;
  dom.posQty.value = String(lot.qty);
  dom.posBuyPrice.value = lot.buyPrice.toFixed(2);
  dom.posPlatform.value = normalizePlatform(holding.platform, state.settings.platform);
  dom.posRate.value = Number.isFinite(Number(holding.interestRate))
    ? Number(holding.interestRate).toFixed(2)
    : state.settings.defaultRate.toFixed(2);
  dom.posCharges.value = lot.charges.toFixed(2);
  const isLegacyZeroCharges = lot.chargesAuto === undefined && Number(lot.charges) === 0;
  dom.posChargesAuto.checked = lot.chargesAuto === true || isLegacyZeroCharges;
  dom.posChargesPledge.checked = lot.chargesIncludePledge !== false;
  dom.posManualLtp.value = (Number.isFinite(holding.manualLtp) && holding.manualLtp > 0)
    ? holding.manualLtp.toFixed(2)
    : '';

  setMarginMode('inr', false);
  dom.posMarginInput.value = lot.ownMargin.toFixed(2);
  closeSymbolDropdown();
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
  if (Date.now() - state.acLastPickTs < 350) return;
  dom.posFormError.hidden = true;

  const symbol = normalizeSymbol(dom.posSymbol.value);
  const date = dom.posEntryDate.value;
  const qty = Number(dom.posQty.value);
  const buyPrice = Number(dom.posBuyPrice.value);
  const platform = normalizePlatform(dom.posPlatform.value, state.settings.platform);
  const customRate = platform === 'custom' ? Number(dom.posRate.value) : null;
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
  if (!Number.isFinite(ownMargin) || ownMargin < 0) {
    showFormError('Own Margin cannot be negative.');
    dom.posMarginInput.focus();
    return;
  }
  if (ownMargin > posVal + 0.005) {
    showFormError(`Own Margin cannot exceed Tranche Amount (${formatINR(posVal)}).`);
    dom.posMarginInput.focus();
    return;
  }
  if (platform === 'custom' && (!Number.isFinite(customRate) || customRate < 0 || customRate > 100)) {
    showFormError('Custom MTF Rate must be between 0% and 100%.');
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
  const chargesAuto = dom.posChargesAuto.checked;
  const chargesIncludePledge = dom.posChargesPledge.checked;
  const tranchePayload = {
    id: lotId,
    date,
    qty,
    buyPrice: round2(buyPrice),
    ownMargin: round2(Math.min(ownMargin, posVal)),
    charges: round2(charges),
  };
  if (chargesAuto) {
    tranchePayload.chargesAuto = true;
    tranchePayload.chargesIncludePledge = chargesIncludePledge;
  } else {
    tranchePayload.chargesAuto = false;
  }

  const holding = state.holdings.find((h) => h.symbol === symbol);
  const isEditing = Boolean(dom.posTrancheId.value);
  let toastMsg;

  if (holding) {
    const prevManualLtp = holding.manualLtp;
    holding.platform = platform;
    holding.interestRate = platform === 'custom' ? round2(customRate) : null;
    holding.manualLtp = manualLtp !== null ? round2(manualLtp) : null;

    if (isEditing) {
      const idx = holding.tranches.findIndex((t) => t.id === lotId);
      if (idx !== -1) holding.tranches[idx] = tranchePayload;
      if (prevManualLtp !== null && holding.manualLtp === null) {
        const liveVal = state.settings.useLive && Number.isFinite(state.livePrices[symbol]) && state.livePrices[symbol] > 0
          ? state.livePrices[symbol]
          : null;
        toastMsg = liveVal !== null
          ? `Updated ${symbol} — cleared manual LTP, now using live ₹${formatPrice(liveVal)}.`
          : `Updated ${symbol} — cleared manual LTP (no live quote found in current feed).`;
      } else {
        toastMsg = `Updated tranche for ${symbol}.`;
      }
    } else {
      holding.tranches.push(tranchePayload);
      toastMsg = `Added tranche to ${symbol} (${holding.tranches.length} lots total).`;
    }
    holding.tranches.sort((a, b) => collator.compare(a.date, b.date) || collator.compare(a.id, b.id));
  } else {
    state.holdings.push({
      symbol,
      platform,
      interestRate: platform === 'custom' ? round2(customRate) : null,
      manualLtp: manualLtp !== null ? round2(manualLtp) : null,
      tranches: [tranchePayload],
    });
    toastMsg = `Added new holding ${symbol}.`;
  }

  state.expandedSymbols.add(symbol);
  persistHoldings();
  renderAll();
  closeModalSmooth(dom.positionDialog);
  showToast(toastMsg, 'profit');
});

for (const input of [dom.posSymbol, dom.posEntryDate, dom.posQty, dom.posBuyPrice, dom.posMarginInput, dom.posPlatform, dom.posRate, dom.posCharges, dom.posManualLtp, dom.posChargesAuto, dom.posChargesPledge]) {
  input.addEventListener('input', updatePositionPreview);
  input.addEventListener('change', updatePositionPreview);
}
dom.posManualLtpClear.addEventListener('click', () => {
  dom.posManualLtp.value = '';
  updatePositionPreview();
  dom.posManualLtp.focus();
});
dom.posSymbol.addEventListener('input', () => {
  updateSymbolModeHint();
  renderSymbolDropdown();
});
dom.posSymbol.addEventListener('focus', () => {
  if (!dom.posSymbol.readOnly && dom.symbolAcList.hidden && dom.posSymbol.value.trim().length >= 1) {
    renderSymbolDropdown();
  }
});
dom.posSymbol.addEventListener('keydown', (event) => {
  const isOpen = !dom.symbolAcList.hidden && state.acMatches.length > 0;
  if (event.key === 'ArrowDown') {
    if (!isOpen) renderSymbolDropdown();
    if (state.acMatches.length > 0) {
      event.preventDefault();
      setAcActiveIndex(state.acActiveIndex + 1);
    }
  } else if (event.key === 'ArrowUp' && isOpen) {
    event.preventDefault();
    setAcActiveIndex(state.acActiveIndex - 1);
  } else if (event.key === 'Enter' && (!dom.symbolAcList.hidden || Date.now() - state.acLastPickTs < 350)) {
    event.preventDefault();
    event.stopPropagation();
    if (isOpen && state.acActiveIndex >= 0) {
      const picked = state.acMatches[state.acActiveIndex];
      if (picked) selectSymbolSuggestion(picked.symbol);
    }
  } else if (event.key === 'Escape' && !dom.symbolAcList.hidden) {
    event.preventDefault();
    event.stopPropagation();
    closeSymbolDropdown();
  }
});
dom.posSymbol.addEventListener('change', syncFieldsWhenExistingSymbolPicked);
dom.posSymbol.addEventListener('blur', () => {
  closeSymbolDropdown();
  dom.posSymbol.value = normalizeSymbol(dom.posSymbol.value);
  syncFieldsWhenExistingSymbolPicked();
});
dom.positionDialog.addEventListener('close', closeSymbolDropdown);
dom.marginModeInr.addEventListener('click', () => setMarginMode('inr', true));
dom.marginModePct.addEventListener('click', () => setMarginMode('pct', true));

/* ==========================================================================
   Settings Modal — Active Broker Slab Table & Manual Rate Override
   ========================================================================== */

function renderSettingsSlabSection() {
  const broker = state.ratesData.dhan;
  const activeSchedule = getEffectiveSchedule(state.ratesData, 'dhan', state.todayISO);
  const currentDhanFunded = state.lastSummary ? state.lastSummary.currentDhanFunded : getCurrentDhanFunded();
  const activeSlab = findFlatSlab(activeSchedule, currentDhanFunded);

  dom.slabTableTitle.textContent = `${broker.name} Flat-Slab Schedule`;
  dom.slabTableMeta.textContent = `Effective: ${activeSchedule?.effectiveFrom || '—'} · Last checked: ${broker.lastChecked || '—'}${state.ratesHasOverride ? ' · LOCAL OVERRIDE' : ''}`;
  dom.slabHistoryCount.textContent = `${broker.history.length} ${broker.history.length === 1 ? 'schedule' : 'schedules'}`;
  dom.resetRatesRepoBtn.hidden = !state.ratesHasOverride;

  // Render current slab table
  const tbodyFrag = document.createDocumentFragment();
  let prevMax = 0;
  for (let i = 0; i < (activeSchedule?.slabs.length || 0); i++) {
    const slab = activeSchedule.slabs[i];
    const isActive = i === activeSlab.index;
    const tr = document.createElement('tr');
    if (isActive) tr.className = 'is-active-slab';
    tr.append(createEl('td', 'col-left', formatSlabRange(slab, prevMax)));
    tr.append(createEl('td', 'col-num', formatPct(slab.annualRate)));
    tr.append(createEl('td', 'col-num', formatDailyPct(slab.dailyRate)));
    const tdStatus = createEl('td', 'col-left');
    if (isActive) tdStatus.append(createEl('span', 'slab-row-pill', 'ACTIVE'));
    else tdStatus.textContent = '—';
    tr.append(tdStatus);
    tbodyFrag.append(tr);
    if (slab.maxFunded !== null) prevMax = slab.maxFunded;
  }
  dom.slabTableBody.replaceChildren(tbodyFrag);

  // Render manual override inputs initialized from latest schedule
  dom.overrideEffectiveDate.value = state.todayISO;
  const edFrag = document.createDocumentFragment();
  prevMax = 0;
  for (let i = 0; i < (activeSchedule?.slabs.length || 0); i++) {
    const slab = activeSchedule.slabs[i];
    const row = createEl('div', 'override-slab-row');
    row.dataset.index = String(i);
    row.dataset.maxFunded = slab.maxFunded === null ? '' : String(slab.maxFunded);
    row.append(createEl('span', 'override-slab-label mono', formatSlabRange(slab, prevMax)));

    const annInput = document.createElement('input');
    annInput.type = 'number';
    annInput.className = 'input mono ov-annual';
    annInput.min = '0';
    annInput.max = '100';
    annInput.step = '0.01';
    annInput.value = slab.annualRate.toFixed(2);
    annInput.setAttribute('aria-label', `Annual rate percent for ${formatSlabRange(slab, prevMax)}`);

    const dayInput = document.createElement('input');
    dayInput.type = 'number';
    dayInput.className = 'input mono ov-daily';
    dayInput.min = '0';
    dayInput.max = '1';
    dayInput.step = '0.0001';
    dayInput.value = slab.dailyRate.toFixed(4);
    dayInput.setAttribute('aria-label', `Daily rate percent for ${formatSlabRange(slab, prevMax)}`);

    annInput.addEventListener('input', () => {
      const val = Number(annInput.value);
      if (Number.isFinite(val) && val >= 0) dayInput.value = (val / 365).toFixed(4);
    });

    row.append(annInput, dayInput);
    edFrag.append(row);
    if (slab.maxFunded !== null) prevMax = slab.maxFunded;
  }
  dom.overrideSlabsEditor.replaceChildren(edFrag);

  // Render historical schedule log
  const histFrag = document.createDocumentFragment();
  histFrag.append(createEl('div', '', `Stored history (${broker.history.length}):`));
  for (const entry of [...broker.history].reverse()) {
    const ratesList = entry.slabs.map((s) => `${formatPct(s.annualRate)}`).join(' / ');
    histFrag.append(createEl('div', '', `• ${entry.effectiveFrom}: ${ratesList}`));
  }
  dom.rateHistoryList.replaceChildren(histFrag);
}

function renderGithubSyncSection() {
  if (state.isShareMode) return;
  const cfg = state.githubSync;
  dom.ghTokenInput.value = cfg.token || '';
  dom.ghTokenInput.type = 'password';
  dom.ghTokenToggleBtn.textContent = 'Show';
  dom.ghTokenClearBtn.hidden = !cfg.token;
  dom.ghRepoInput.value = cfg.repo;
  dom.ghBranchInput.value = cfg.branch;
  dom.ghPathInput.value = cfg.path;
  dom.ghWorkflowInput.value = cfg.workflow;
  dom.ghTargetSummary.textContent = `${cfg.repo} · ${cfg.branch}`;
  if (cfg.token) {
    dom.ghSyncBadge.dataset.tone = 'profit';
    dom.ghSyncBadge.textContent = 'Token saved locally';
    dom.ghSyncStatusText.textContent = `Ready to push ${cfg.path} → ${cfg.repo} (${cfg.branch}).`;
  } else {
    dom.ghSyncBadge.dataset.tone = 'neutral';
    dom.ghSyncBadge.textContent = 'Not configured';
    dom.ghSyncStatusText.textContent = 'Fallback: Export positions.json works without a token.';
  }
}

function readGithubSyncFromForm() {
  return sanitizeGithubSync({
    repo: dom.ghRepoInput.value,
    branch: dom.ghBranchInput.value,
    path: dom.ghPathInput.value,
    workflow: dom.ghWorkflowInput.value,
    token: dom.ghTokenInput.value,
  });
}

function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64Utf8(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function setGithubSyncBusy(busy, label = 'Save & Push to GitHub') {
  state.githubSyncing = busy;
  for (const btn of [dom.bannerGhPushBtn, dom.settingsGhPushBtn]) {
    if (!btn) continue;
    btn.disabled = busy;
    btn.classList.toggle('is-spinning', busy);
    const span = btn.querySelector('.gh-push-label');
    if (span) span.textContent = label;
  }
}

async function pushPositionsToGitHub({ fromSettings = false } = {}) {
  if (state.isShareMode || state.githubSyncing) return;

  if (fromSettings) {
    state.githubSync = readGithubSyncFromForm();
    persistGithubSync();
    renderGithubSyncSection();
  }

  const cfg = state.githubSync;
  if (!cfg.token) {
    showToast('Add a GitHub fine-grained token in Settings to enable one-click sync (or use Export positions.json).', 'neutral');
    if (!dom.settingsDialog.open) {
      populateSettingsModal();
      dom.settingsDialog.showModal();
    }
    dom.ghTokenInput.focus();
    return;
  }

  const parts = cfg.repo.split('/').filter(Boolean);
  if (parts.length !== 2) {
    showToast('Repository must be in owner/repo format (e.g. bhartend/mtf-hurdle-tracker).', 'loss');
    return;
  }
  const [owner, repo] = parts;
  const encodedPath = cfg.path.split('/').map(encodeURIComponent).join('/');
  const encodedBranch = encodeURIComponent(cfg.branch);
  const apiBase = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${cfg.token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };

  setGithubSyncBusy(true, 'Checking...');
  showToast('Checking GitHub copy...', 'neutral');
  dom.ghSyncStatusText.textContent = 'Checking remote positions.json...';

  try {
    // 1. Fetch current file sha + remote lastSyncedAt (if present)
    const getRes = await fetch(`${apiBase}/contents/${encodedPath}?ref=${encodedBranch}`, {
      method: 'GET',
      headers,
      cache: 'no-store',
    });

    let currentSha = null;
    let remoteNormalized = null;
    if (getRes.ok) {
      const existing = await getRes.json();
      currentSha = existing && typeof existing.sha === 'string' ? existing.sha : null;
      if (existing && typeof existing.content === 'string' && existing.encoding === 'base64') {
        try {
          const parsedRemote = JSON.parse(decodeBase64Utf8(existing.content));
          if (Array.isArray(parsedRemote) || Array.isArray(parsedRemote?.positions)) {
            remoteNormalized = normalizePortfolioPayload(parsedRemote, DEFAULT_PLATFORM);
          }
        } catch {
          remoteNormalized = null;
        }
      }
    } else if (getRes.status !== 404) {
      if (getRes.status === 401 || getRes.status === 403) {
        throw new Error(`GitHub auth failed (HTTP ${getRes.status}) — check token expiry and Contents: Read & Write permission.`);
      }
      throw new Error(`Could not read ${cfg.path} on GitHub (HTTP ${getRes.status}).`);
    }

    // Prevent accidental blind overwrite if GitHub has a newer copy than this browser
    const remoteSyncedAt = remoteNormalized?.lastSyncedAt || null;
    if (remoteSyncedAt && compareSyncTimestamps(remoteSyncedAt, state.localSyncedAt) > 0) {
      setGithubSyncBusy(false, 'Save & Push to GitHub');
      const remoteLabel = formatSyncTime(remoteSyncedAt);
      const localLabel = state.localSyncedAt ? formatSyncTime(state.localSyncedAt) : 'unstamped';
      const choice = await askConfirmChoice({
        title: 'GitHub has a newer copy',
        message: `GitHub has a newer copy (${remoteLabel}) than this browser (${localLabel}). Overwrite anyway, or Pull Latest first?`,
        cancelLabel: 'Cancel',
        altLabel: 'Pull Latest First',
        confirmLabel: 'Overwrite Anyway',
      });
      if (choice === 'alt') {
        applyRemotePortfolioSnapshot(remoteNormalized, { persist: true });
        renderAll();
        if (dom.settingsDialog.open) populateSettingsModal();
        dom.ghSyncBadge.dataset.tone = 'profit';
        dom.ghSyncBadge.textContent = 'Pulled latest';
        dom.ghSyncStatusText.textContent = `Pulled latest ${cfg.path} (${remoteLabel}).`;
        showSyncBanner(`Pulled latest positions.json from GitHub (${remoteLabel}).`, 'success');
        showToast('Pulled latest positions.json from GitHub.', 'profit');
        return;
      }
      if (choice !== 'confirm') {
        dom.ghSyncStatusText.textContent = 'Push cancelled — GitHub has a newer copy.';
        showToast('Push cancelled to avoid overwriting newer GitHub data.', 'neutral');
        return;
      }
    }

    // 2. Commit updated data/positions.json (never includes token or localStorage settings)
    setGithubSyncBusy(true, 'Pushing...');
    showToast('Pushing positions.json...', 'neutral');
    dom.ghSyncStatusText.textContent = 'Pushing positions.json...';

    const newSyncedAt = new Date().toISOString();
    const payload = serializePortfolioForExport(state.settings.platform, state.holdings, { lastSyncedAt: newSyncedAt });
    const jsonText = JSON.stringify(payload, null, 2) + '\n';
    const putBody = {
      message: `Update ${cfg.path} via MTF Hurdle Tracker`,
      content: encodeBase64Utf8(jsonText),
      branch: cfg.branch,
    };
    if (currentSha) putBody.sha = currentSha;

    const putRes = await fetch(`${apiBase}/contents/${encodedPath}`, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(putBody),
    });

    if (!putRes.ok) {
      if (putRes.status === 401 || putRes.status === 403) {
        throw new Error(`Push denied (HTTP ${putRes.status}) — grant Contents: Read & Write to your fine-grained token.`);
      }
      if (putRes.status === 409) {
        throw new Error('Conflict (HTTP 409) — data/positions.json changed remotely. Refresh and try again.');
      }
      throw new Error(`Failed to commit ${cfg.path} (HTTP ${putRes.status}).`);
    }

    // Update repo + local baseline snapshot immediately so banners clear
    const syncedNorm = normalizePortfolioPayload(payload, state.settings.platform);
    applyRemotePortfolioSnapshot(syncedNorm, { persist: true });
    renderAll();

    // 3. Dispatch update_prices.yml workflow
    setGithubSyncBusy(true, 'Fetching...');
    showToast('Triggering live price fetch...', 'neutral');
    dom.ghSyncStatusText.textContent = 'Triggering live price fetch...';

    const dispatchRes = await fetch(
      `${apiBase}/actions/workflows/${encodeURIComponent(cfg.workflow)}/dispatches`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref: cfg.branch }),
      }
    );

    if (!dispatchRes.ok) {
      if (dispatchRes.status === 401 || dispatchRes.status === 403) {
        throw new Error(`${cfg.path} pushed, but workflow dispatch failed (HTTP ${dispatchRes.status}) — grant Actions: Read & Write permission.`);
      }
      throw new Error(`${cfg.path} pushed, but failed to trigger ${cfg.workflow} (HTTP ${dispatchRes.status}).`);
    }

    dom.ghSyncBadge.dataset.tone = 'profit';
    dom.ghSyncBadge.textContent = 'Synced';
    dom.ghSyncStatusText.textContent = 'Synced! Prices updating (~30s).';
    showSyncBanner('Synced positions.json to GitHub and triggered update_prices.yml (~30s). Click Refresh Prices shortly.', 'success');
    showToast('Synced! Prices updating (~30s).', 'profit');
    if (fromSettings && dom.settingsDialog.open) closeModalSmooth(dom.settingsDialog);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'GitHub sync failed.';
    dom.ghSyncBadge.dataset.tone = 'loss';
    dom.ghSyncBadge.textContent = 'Sync error';
    dom.ghSyncStatusText.textContent = msg;
    showSyncBanner(msg, 'error');
    showToast(msg, 'loss');
  } finally {
    setGithubSyncBusy(false, 'Save & Push to GitHub');
  }
}

function populateSettingsModal() {
  dom.settingPlatform.value = state.settings.platform;
  dom.settingDefaultRate.value = state.settings.defaultRate.toFixed(2);
  dom.settingUseLive.checked = state.settings.useLive;
  dom.settingOwnerSync.checked = state.settings.ownerSyncEnabled === true;
  dom.ghSyncSection.hidden = !dom.settingOwnerSync.checked;
  renderGithubSyncSection();
  renderSettingsSyncStatus();
  renderSettingsSlabSection();
}

function renderSettingsSyncStatus() {
  const box = dom.settingsSyncStatus;
  if (state.refreshing) {
    box.dataset.tone = 'neutral';
    box.textContent = 'Refreshing positions.json, prices.json, and rates.json...';
    return;
  }
  if (state.priceMeta.error && state.priceMeta.count === 0) {
    box.dataset.tone = 'loss';
    box.textContent = `Price feed unavailable (${state.priceMeta.error}). Showing Manual LTP fallback.`;
    return;
  }
  if (state.priceMeta.lastUpdated) {
    box.dataset.tone = 'profit';
    box.textContent = `data/prices.json · ${state.priceMeta.lastUpdated} (${state.priceMeta.count} quotes) · Rates checked ${state.ratesData.dhan.lastChecked}`;
    return;
  }
  box.dataset.tone = 'neutral';
  box.textContent = 'No automated prices loaded yet. Run GitHub Actions to populate data/prices.json.';
}

function showSyncBanner(message, tone = 'success') {
  dom.syncBanner.hidden = false;
  dom.syncBanner.className = `banner ${tone === 'error' ? 'banner-error' : 'banner-success'}`;
  dom.syncBannerText.textContent = message;
}

dom.settingsBtn.addEventListener('click', populateSettingsModal);
dom.settingsRefreshBtn.addEventListener('click', () => loadRepoData({ notify: true }));

dom.applyRateOverrideBtn.addEventListener('click', () => {
  const effDate = dom.overrideEffectiveDate.value;
  if (!isValidISODate(effDate)) {
    showToast('Select a valid Effective From date.', 'loss');
    return;
  }
  const rows = [...dom.overrideSlabsEditor.querySelectorAll('.override-slab-row')];
  const newSlabs = [];
  for (const row of rows) {
    const rawMax = row.dataset.maxFunded;
    const maxFunded = rawMax === '' ? null : Number(rawMax);
    const annualRate = Number(row.querySelector('.ov-annual').value);
    const dailyRate = Number(row.querySelector('.ov-daily').value);
    if (!Number.isFinite(annualRate) || annualRate < 0 || annualRate > 100) {
      showToast('Enter valid annual % values (0–100).', 'loss');
      return;
    }
    newSlabs.push({
      maxFunded,
      annualRate: round2(annualRate),
      dailyRate: Number.isFinite(dailyRate) && dailyRate >= 0 ? round4(dailyRate) : round4(annualRate / 365),
    });
  }

  const nextRates = cloneRates(state.ratesData);
  nextRates.dhan.history = nextRates.dhan.history.filter((e) => e.effectiveFrom !== effDate);
  nextRates.dhan.history.push({ effectiveFrom: effDate, slabs: newSlabs });
  nextRates.dhan.history.sort((a, b) => collator.compare(a.effectiveFrom, b.effectiveFrom));
  nextRates.dhan.lastChecked = `${state.todayISO} (manual override)`;

  state.ratesData = sanitizeRatesData(nextRates);
  state.ratesHasOverride = true;
  safeWriteJSON(STORAGE_KEYS.ratesOverride, state.ratesData);
  renderAll();
  renderSettingsSlabSection();
  showToast(`Applied Dhan rate revision effective ${effDate}.`, 'profit');
});

dom.exportRatesBtn.addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state.ratesData, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'rates.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Exported rates.json for data/rates.json.', 'profit');
});

dom.resetRatesRepoBtn.addEventListener('click', () => {
  try { localStorage.removeItem(STORAGE_KEYS.ratesOverride); } catch { /* ignore */ }
  state.ratesData = cloneRates(state.repoRatesData);
  state.ratesHasOverride = false;
  renderAll();
  renderSettingsSlabSection();
  showToast('Reset rates to repository data/rates.json.', 'profit');
});

dom.settingOwnerSync.addEventListener('change', () => {
  const enabled = dom.settingOwnerSync.checked;
  dom.ghSyncSection.hidden = !enabled;
  state.settings.ownerSyncEnabled = enabled;
  persistSettings();
  renderAll();
});

dom.settingsForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const prevPlatform = state.settings.platform;
  const nextPlatform = normalizePlatform(dom.settingPlatform.value, DEFAULT_PLATFORM);
  const platformChanged = prevPlatform !== nextPlatform;
  const rate = Number(dom.settingDefaultRate.value);
  state.settings = {
    platform: nextPlatform,
    defaultRate: Number.isFinite(rate) && rate >= 0 && rate <= 100 ? round2(rate) : DEFAULT_CUSTOM_RATE,
    useLive: dom.settingUseLive.checked,
    ownerSyncEnabled: dom.settingOwnerSync.checked,
  };
  persistSettings();
  if (!state.isShareMode && state.settings.ownerSyncEnabled) {
    state.githubSync = readGithubSyncFromForm();
    persistGithubSync();
  }
  if (platformChanged) {
    persistHoldings({ markDirty: true });
  }
  renderAll();
  closeModalSmooth(dom.settingsDialog);
  showToast(`Settings saved (platform: ${state.settings.platform}).`, 'profit');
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
  try { return document.execCommand('copy'); }
  finally { field.remove(); previousFocus?.focus({ preventScroll: true }); }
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
  requestAnimationFrame(() => { if (tip) tip.textContent = message; });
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
  try { await navigator.clipboard.writeText(text); reportCopy(button, true); }
  catch { reportCopy(button, legacyCopy(text)); }
}

if ('CommandEvent' in window) {
  document.addEventListener('command', (event) => { if (event.command === '--copy') copyTargetText(event.source, event.target); }, true);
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
  const payload = serializePortfolioForExport(state.settings.platform, state.holdings, {
    lastSyncedAt: new Date().toISOString(),
  });
  const blob = new Blob([JSON.stringify(payload, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'positions.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  const lotCount = payload.positions.reduce((acc, h) => acc + h.tranches.length, 0);
  showToast(`Exported ${payload.positions.length} holding(s) / ${lotCount} tranche(s) as positions.json.`, 'profit');
}

async function handleImportFile(file) {
  if (!file || state.isShareMode) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (!Array.isArray(parsed) && !Array.isArray(parsed?.positions)) {
      throw new Error('JSON must contain a positions array.');
    }
    const { platform, holdings, lastSyncedAt } = normalizePortfolioPayload(parsed, state.settings.platform);
    const lotCount = holdings.reduce((acc, h) => acc + h.tranches.length, 0);
    if (state.holdings.length > 0) {
      const ok = await askConfirm({
        title: 'Import positions.json?',
        message: `Replace your current ${state.holdings.length} holding(s) with ${holdings.length} holding(s) (${lotCount} tranches) from "${file.name}"?`,
        confirmLabel: 'Replace Book',
      });
      if (!ok) return;
    }
    state.settings.platform = platform;
    state.holdings = holdings;
    state.dismissedRemoteSyncedAt = null;
    persistSettings();
    persistHoldings({ markDirty: true, lastSyncedAt: lastSyncedAt || state.localSyncedAt });
    renderAll();
    if (dom.settingsDialog.open) populateSettingsModal();
    showToast(`Imported ${holdings.length} holding(s) / ${lotCount} tranche(s).`, 'profit');
  } catch (err) {
    showToast(`Import failed: ${err?.message || 'Invalid JSON file.'}`, 'loss');
  } finally {
    dom.importFileInput.value = '';
  }
}

async function pullLatestFromRepo({ confirmOverwrite = false } = {}) {
  if (state.isShareMode || !state.repoLoaded) {
    showToast('Repo data/positions.json is not available yet.', 'loss');
    return;
  }
  const repoLots = state.repoHoldings.reduce((acc, h) => acc + h.tranches.length, 0);
  if (confirmOverwrite) {
    const ok = await askConfirm({
      title: 'Pull latest from GitHub?',
      message: `Discard unsaved local edits and load ${state.repoHoldings.length} holding(s) (${repoLots} tranches) from GitHub's data/positions.json?`,
      confirmLabel: 'Pull Latest',
    });
    if (!ok) return;
  }
  applyRemotePortfolioSnapshot({
    platform: state.repoPlatform,
    holdings: state.repoHoldings,
    lastSyncedAt: state.repoSyncedAt,
  }, { persist: true });
  renderAll();
  if (dom.settingsDialog.open) populateSettingsModal();
  const stamp = state.repoSyncedAt ? ` (${formatSyncTime(state.repoSyncedAt)})` : '';
  showSyncBanner(`Pulled latest positions.json from GitHub${stamp}.`, 'success');
  showToast('Pulled latest positions.json from GitHub.', 'profit');
}

function keepLocalOverRemote() {
  if (state.isShareMode || !state.repoLoaded) return;
  state.dismissedRemoteSyncedAt = state.repoSyncedAt;
  persistSyncMeta();
  renderAll();
  showToast('Kept local edits. Push will still check for remote conflicts.', 'neutral');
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
  applyRemotePortfolioSnapshot({
    platform: state.repoPlatform,
    holdings: state.repoHoldings,
    lastSyncedAt: state.repoSyncedAt,
  }, { persist: true });
  renderAll();
  showToast('Reset to repository data/positions.json.', 'profit');
}

/* ==========================================================================
   Toast Notifications
   ========================================================================== */

const queuedToasts = [];
function showToast(message, tone = 'neutral') {
  if (document.querySelector('dialog[open]')) { queuedToasts.push({ message, tone }); return; }
  const toast = createEl('div', 'toast-item');
  toast.dataset.tone = tone;
  const closeBtn = createEl('button', 'toast-close', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Dismiss notification');
  toast.append(createEl('span', '', message), closeBtn);
  dom.toastRegion.append(toast);
  if (typeof document.ariaNotify === 'function') document.ariaNotify(message);
  else {
    dom.toastLiveFallback.textContent = '';
    requestAnimationFrame(() => { dom.toastLiveFallback.textContent = message; });
  }
  let timer = null;
  const dismiss = () => { clearTimeout(timer); toast.remove(); };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (toast.contains(document.activeElement)) schedule(); else dismiss(); }, 4500);
  };
  closeBtn.addEventListener('click', dismiss);
  toast.addEventListener('pointerenter', () => clearTimeout(timer));
  toast.addEventListener('pointerleave', schedule);
  toast.addEventListener('focusin', () => clearTimeout(timer));
  toast.addEventListener('focusout', schedule);
  while (dom.toastRegion.children.length > 3) dom.toastRegion.firstElementChild.remove();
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

async function autoCalcAllCharges() {
  if (state.isShareMode) return;
  const totalLots = state.holdings.reduce((acc, h) => acc + h.tranches.length, 0);
  if (totalLots === 0) {
    showToast('No tranches found to update.', 'neutral');
    return;
  }

  const manualNonZeroLots = [];
  let alreadyAutoCount = 0;
  for (const h of state.holdings) {
    for (const t of h.tranches) {
      if (t.chargesAuto === true) alreadyAutoCount += 1;
      else if (Number(t.charges) > 0) manualNonZeroLots.push({ symbol: h.symbol, lot: t });
    }
  }

  if (alreadyAutoCount === totalLots) {
    showToast('All tranches already use Dhan auto-calculated charges.', 'neutral');
    return;
  }

  if (manualNonZeroLots.length > 0) {
    const ok = await askConfirm({
      title: 'Enable Dhan auto-charges on all tranches?',
      message: `${manualNonZeroLots.length} tranche(s) already have manual non-zero charges. Switch all ${totalLots - alreadyAutoCount} remaining tranche(s) to Dhan auto-calculated round-trip charges (DP ₹14.75 & Pledge/Unpledge ₹47.20 once per holding)?`,
      confirmLabel: 'Auto-Calc All',
    });
    if (!ok) return;
  }

  let updatedCount = 0;
  let holdingCount = 0;
  for (const h of state.holdings) {
    const { evalLtp } = resolveHoldingLtp(h, state.settings, state.livePrices);
    let holdingUpdated = false;
    let fixedApplied = false;

    for (const t of h.tranches) {
      const applyFixedFees = !fixedApplied;
      const wasAuto = t.chargesAuto === true;
      const includePledgeFee = wasAuto ? (t.chargesIncludePledge !== false) : true;
      const bd = computeDhanCharges({
        buyValue: t.qty * t.buyPrice,
        sellValue: t.qty * evalLtp,
        includePledgeFee,
        applyFixedFees,
      });
      if (!wasAuto) {
        t.chargesAuto = true;
        t.chargesIncludePledge = true;
        updatedCount += 1;
        holdingUpdated = true;
      }
      t.charges = bd.total;
      fixedApplied = true;
    }
    if (holdingUpdated) holdingCount += 1;
  }

  persistHoldings();
  renderAll();
  closeModalSmooth(dom.settingsDialog);
  showToast(`Enabled Dhan auto-charges on ${updatedCount} tranche(s) across ${holdingCount} holding(s).`, 'profit');
}

/* ==========================================================================
   Event Wiring
   ========================================================================== */

dom.refreshBtn.addEventListener('click', () => loadRepoData({ notify: true }));
dom.addPositionBtn.addEventListener('click', () => openAddModal(''));
dom.toolbarAddBtn.addEventListener('click', () => openAddModal(''));
dom.emptyAddBtn.addEventListener('click', () => openAddModal(''));
dom.emptyResetBtn.addEventListener('click', resetToRepoPositions);
dom.exportBtn.addEventListener('click', exportPositionsJson);
dom.bannerGhPushBtn.addEventListener('click', () => pushPositionsToGitHub({ fromSettings: false }));
dom.settingsGhPushBtn.addEventListener('click', () => pushPositionsToGitHub({ fromSettings: true }));
dom.ghTokenToggleBtn.addEventListener('click', () => {
  const isHidden = dom.ghTokenInput.type === 'password';
  dom.ghTokenInput.type = isHidden ? 'text' : 'password';
  dom.ghTokenToggleBtn.textContent = isHidden ? 'Hide' : 'Show';
});
dom.ghTokenClearBtn.addEventListener('click', () => {
  dom.ghTokenInput.value = '';
  dom.ghTokenInput.type = 'password';
  dom.ghTokenToggleBtn.textContent = 'Show';
  state.githubSync.token = '';
  persistGithubSync();
  renderGithubSyncSection();
  showToast('Removed saved GitHub token from this browser.', 'neutral');
});
dom.ghTokenInput.addEventListener('input', () => {
  dom.ghTokenClearBtn.hidden = dom.ghTokenInput.value.trim() === '';
});
for (const inp of [dom.ghRepoInput, dom.ghBranchInput]) {
  inp.addEventListener('input', () => {
    const r = dom.ghRepoInput.value.trim() || DEFAULT_GITHUB_SYNC.repo;
    const b = dom.ghBranchInput.value.trim() || DEFAULT_GITHUB_SYNC.branch;
    dom.ghTargetSummary.textContent = `${r} · ${b}`;
  });
}
dom.bannerPullLatestBtn.addEventListener('click', () => pullLatestFromRepo({ confirmOverwrite: true }));
dom.bannerKeepLocalBtn.addEventListener('click', keepLocalOverRemote);
dom.bannerExportBtn.addEventListener('click', exportPositionsJson);
dom.settingsAutoCalcChargesBtn.addEventListener('click', autoCalcAllCharges);
dom.settingsExportBtn.addEventListener('click', exportPositionsJson);
dom.bannerResetRepoBtn.addEventListener('click', resetToRepoPositions);
dom.settingsResetRepoBtn.addEventListener('click', resetToRepoPositions);
dom.importBtn.addEventListener('click', () => dom.importFileInput.click());
dom.settingsImportBtn.addEventListener('click', () => dom.importFileInput.click());
dom.importFileInput.addEventListener('change', (e) => handleImportFile(e.target.files?.[0]));
dom.dismissSyncBannerBtn.addEventListener('click', () => { dom.syncBanner.hidden = true; });

dom.settingsClearAllBtn.addEventListener('click', async () => {
  if (state.isShareMode) return;
  if (state.holdings.length === 0) { showToast('No holdings to clear.', 'neutral'); return; }
  const ok = await askConfirm({
    title: 'Clear all holdings?',
    message: `Remove all ${state.holdings.length} holding(s) from your local browser book? You can reset back to data/positions.json anytime.`,
    confirmLabel: 'Clear All',
  });
  if (!ok) return;
  state.holdings = [];
  state.expandedSymbols.clear();
  persistHoldings();
  renderAll();
  showToast('Local holdings cleared.', 'neutral');
});

dom.tbody.addEventListener('click', async (event) => {
  const actionBtn = event.target.closest('button[data-action]');
  if (actionBtn) {
    const { action, symbol, lotId } = actionBtn.dataset;
    if (action === 'toggle-drawer') { toggleHoldingDrawer(symbol); return; }
    if (state.isShareMode) return;
    if (action === 'add-tranche') { openAddModal(symbol); return; }
    if (action === 'edit-tranche') { openEditTrancheModal(symbol, lotId); return; }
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
  const summaryRow = event.target.closest('tr.summary-row');
  if (summaryRow && summaryRow.dataset.symbol) toggleHoldingDrawer(summaryRow.dataset.symbol);
});

dom.searchInput.addEventListener('input', (event) => { state.searchQuery = event.target.value; renderAll(); });
for (const pill of dom.filterPills) {
  pill.addEventListener('click', () => { state.filterStatus = pill.dataset.filter || 'all'; renderAll(); });
}

setInterval(() => {
  const nowISO = getTodayISO();
  if (nowISO !== state.todayISO) { state.todayISO = nowISO; renderAll(); }
}, 60_000);

/* ==========================================================================
   Bootstrap
   ========================================================================== */

function init() {
  if (state.isShareMode) {
    document.body.classList.add('is-share-mode');
  } else {
    state.settings = sanitizeSettings(safeReadJSON(STORAGE_KEYS.settings, DEFAULT_SETTINGS));
    state.githubSync = sanitizeGithubSync(safeReadJSON(STORAGE_KEYS.githubSync, DEFAULT_GITHUB_SYNC));
  }
  updateSharePopover();
  renderAll();
  loadNseSymbols();
  loadRepoData({ isInitial: true, notify: false });
}

init();
