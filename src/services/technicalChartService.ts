import { StockData, ChartTimeFrame, isIntradayTimeFrame, getVietnamTodayDateStr } from '../types/screener';
import {
  loadCachedSymbolOhlcv,
  saveCachedSymbolOhlcv,
  getRamDeltaCacheMap,
  syncSingleSymbolLiveCandlesToDeltaCache
} from './marketCacheStorage';
import {
  beginChartPriority,
  markSymbolSyncedByChart
} from './syncPriorityCoordinator';

export interface OhlcvCandle {
  timestamp: number;
  dateStr: string;      // YYYY-MM-DD
  shortDate: string;    // DD/MM
  monthLabel?: string;  // "Tháng 9", "Năm 2025", "Thg 6/25", etc. when month changes
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ComputedChartPoint extends OhlcvCandle {
  // 1. MACD (12, 26, 9)
  macd: number;
  macdSignal: number;
  macdHist: number;
  // 2. Price Overlays: MA 30, MA 50, MA 200, Bollinger Bands (20, 2)
  ma30: number | null;
  ma50: number | null;
  ma200: number | null;
  bbUpper: number | null;
  bbMiddle: number | null;
  bbLower: number | null;
  // 3. Volume + SMA 10
  volSma10: number;
  // 4. RSI 14 + Signal Band
  rsi14: number;
  rsiSignal: number;
  // 5. Stochastic (13, 5, 5)
  stochK: number;
  stochD: number;
  // 6. MCDX (50, 50, 1.5, 30, 40, 0.7, 20, 10)
  mcdxBanker: number;
  mcdxHotMoney: number;
  mcdxRetailer: number;
  mcdxBankerMa10: number;
  // Independent Buy & Sell Signals
  // Buy Signal: Default Filter criteria + MCDX Banker crosses above 25, 50, or 75
  buySignalLevel: 25 | 50 | 75 | null;
  // Whether this bar also satisfies the strict >= 100B VND value & RS52w >= 70 criteria
  buySignalPassesStrictValue: boolean;
  // Sell Signal (Independent): MCDX Banker loses >= 25 points compared to max MCDX of previous 10 sessions
  sellSignalLevel: number | null; // Points lost from 10-session peak (e.g. 28 means -28 points from peak)
  sellSignalPeak10: number | null; // Highest MCDX Banker in the previous 10 sessions
  // 7. VNINDEX synchronized candle
  vnindexOpen: number;
  vnindexHigh: number;
  vnindexLow: number;
  vnindexClose: number;
}

export interface FullTechnicalChartData {
  symbol: string;
  name: string;
  exchange: string;
  industry: string;
  timeframe: ChartTimeFrame;
  source: 'LIVE_VNDIRECT' | 'LOCAL_HISTORY';
  points: ComputedChartPoint[];
  vnindexPrice: number;
  vnindexChange: number;
  vnindexChangePct: number;
}

type VnDirectResolution = '5' | '15' | '30' | '60' | 'D';

const INTRADAY_TIMEFRAME_CONFIG: Record<
  '5m' | '15m' | '30m' | '1H',
  { resolution: VnDirectResolution; lookbackDays: number; minCandles: number }
> = {
  '5m': { resolution: '5', lookbackDays: 30, minCandles: 5 },
  '15m': { resolution: '15', lookbackDays: 60, minCandles: 5 },
  '30m': { resolution: '30', lookbackDays: 120, minCandles: 5 },
  '1H': { resolution: '60', lookbackDays: 180, minCandles: 5 }
};

// Cache for live + extended multi-year VNDirect Daily OHLCV responses per symbol
const liveOhlcvCache = new Map<string, OhlcvCandle[]>();
const symbolYearsLoadedCache = new Map<string, number>();
const symbolLastRealtimeFetchTime = new Map<string, string>();
let liveVnindexCandlesCache: OhlcvCandle[] | null = null;
let lastVnindexFetchMs = 0;
let activePriorityAbortController: AbortController | null = null;

// Isolated RAM cache for intraday timeframes (5m, 15m, 30m, 1H) — never pollutes Daily IndexedDB Delta Cache
const intradayOhlcvCache = new Map<string, OhlcvCandle[]>();
const intradayLastRealtimeFetchTime = new Map<string, string>();
const intradayVnindexCache = new Map<string, OhlcvCandle[]>();
const intradayVnindexLastFetchMs = new Map<string, number>();

const symbolExtendInFlight = new Map<
  string,
  Promise<{ candles: OhlcvCandle[]; yearsLoaded: number; addedBars: number }>
>();

export const MAX_CHART_HISTORY_YEARS = 10;

export function getSymbolYearsLoaded(symbol: string): number {
  const upper = symbol.trim().toUpperCase();
  return symbolYearsLoadedCache.get(upper) ?? 1;
}

export function getSymbolLastRealtimeFetchTime(
  symbol: string,
  timeframe: ChartTimeFrame = '1D'
): string | null {
  const upper = symbol.trim().toUpperCase();
  if (isIntradayTimeFrame(timeframe)) {
    return intradayLastRealtimeFetchTime.get(`${upper}::${timeframe}`) ?? null;
  }
  return symbolLastRealtimeFetchTime.get(upper) ?? null;
}

// Normalize, deduplicate, sort ascending, and assign multi-year / intraday axis labels
function normalizeAndLabelCandles(
  rawCandles: OhlcvCandle[],
  isIntraday: boolean = false
): OhlcvCandle[] {
  if (rawCandles.length === 0) return [];

  if (isIntraday) {
    const byTs = new Map<number, OhlcvCandle>();
    for (const c of rawCandles) {
      byTs.set(c.timestamp, c);
    }
    const sorted = Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);

    let prevDayKey = '';
    for (let i = 0; i < sorted.length; i++) {
      const dayKey = sorted[i].dateStr.slice(0, 10); // YYYY-MM-DD
      const dd = dayKey.slice(8, 10);
      const mm = dayKey.slice(5, 7);
      if (dayKey !== prevDayKey) {
        sorted[i].monthLabel = `${dd}/${mm}`;
        prevDayKey = dayKey;
      } else {
        sorted[i].monthLabel = undefined;
      }
    }
    return sorted;
  }

  const byDate = new Map<string, OhlcvCandle>();
  for (const c of rawCandles) {
    byDate.set(c.dateStr, c);
  }
  const sorted = Array.from(byDate.values()).sort((a, b) => a.timestamp - b.timestamp);
  const latestYear =
    Number(sorted[sorted.length - 1]?.dateStr.slice(0, 4)) || new Date().getFullYear();

  let prevMonthKey = '';
  for (let i = 0; i < sorted.length; i++) {
    const yyyy = Number(sorted[i].dateStr.slice(0, 4));
    const mNum = Number(sorted[i].dateStr.slice(5, 7));
    const monthKey = `${yyyy}-${mNum}`;
    if (monthKey !== prevMonthKey) {
      if (mNum === 1) {
        sorted[i].monthLabel = `Năm ${yyyy}`;
      } else if (yyyy < latestYear) {
        sorted[i].monthLabel = `Thg ${mNum}/${String(yyyy).slice(2)}`;
      } else {
        sorted[i].monthLabel = `Tháng ${mNum}`;
      }
      prevMonthKey = monthKey;
    } else {
      sorted[i].monthLabel = undefined;
    }
  }
  return sorted;
}

// Generate trading dates ending at current Vietnam date (e.g. 2026-11-11)
function buildTradingDates(count: number): { timestamp: number; dateStr: string; shortDate: string; monthLabel?: string }[] {
  const result: { timestamp: number; dateStr: string; shortDate: string; monthLabel?: string }[] = [];
  const todayVn = getVietnamTodayDateStr();
  const d = new Date(`${todayVn}T09:00:00Z`);

  while (result.length < count) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) {
      const yyyy = d.getUTCFullYear();
      const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(d.getUTCDate()).padStart(2, '0');
      result.unshift({
        timestamp: Math.floor(d.getTime() / 1000),
        dateStr: `${yyyy}-${mm}-${dd}`,
        shortDate: `${dd}/${mm}`
      });
    }
    d.setUTCDate(d.getUTCDate() - 1);
  }

  const latestYear = Number(todayVn.slice(0, 4)) || new Date().getFullYear();
  let prevMonthKey = '';
  for (let i = 0; i < result.length; i++) {
    const yyyy = Number(result[i].dateStr.slice(0, 4));
    const monthNum = Number(result[i].dateStr.slice(5, 7));
    const monthKey = `${yyyy}-${monthNum}`;
    if (monthKey !== prevMonthKey) {
      if (monthNum === 1) {
        result[i].monthLabel = `Năm ${yyyy}`;
      } else if (yyyy < latestYear) {
        result[i].monthLabel = `Thg ${monthNum}/${String(yyyy).slice(2)}`;
      } else {
        result[i].monthLabel = `Tháng ${monthNum}`;
      }
      prevMonthKey = monthKey;
    }
  }

  return result;
}

// Seeded deterministic pseudo-random generator based on symbol + index
function seededNoise(symbol: string, idx: number): number {
  let h = 2166136261;
  for (let i = 0; i < symbol.length; i++) {
    h ^= symbol.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= idx * 374761393;
  h = Math.imul(h, 16777619);
  return ((h >>> 0) % 1000) / 1000;
}

// Build 260-bar historical series for major Vietnam Market Indices (VNINDEX, VN30, HNXINDEX, UPCOMINDEX, VN30F1M, VN100, HNX30)
function buildIndexSeries(
  seedKey: string,
  endClose: number,
  stepAmplitude: number,
  baseVolume: number
): { closes: number[]; volumes: number[]; change: number; changePct: number } {
  const len = 260;
  const closes = new Array<number>(len);
  const volumes = new Array<number>(20);
  let curr = endClose;
  closes[len - 1] = curr;

  for (let i = len - 2; i >= 0; i--) {
    const n = seededNoise(seedKey, i);
    const delta = (n - 0.482) * stepAmplitude;
    curr = Math.max(endClose * 0.65, Math.round((curr - delta) * 100) / 100);
    closes[i] = curr;
  }

  for (let i = 0; i < 20; i++) {
    const nv = seededNoise(`${seedKey}_V`, i);
    volumes[i] = Math.round(baseVolume * (0.72 + nv * 0.65));
  }

  const prev = closes[len - 2] || endClose;
  const change = Math.round((endClose - prev) * 100) / 100;
  const changePct = prev > 0 ? Math.round((change / prev) * 10000) / 100 : 0;

  return { closes, volumes, change, changePct };
}

export const MARKET_INDEX_STOCKS: StockData[] = (() => {
  const configs: Array<{
    symbol: string;
    exchange: 'HOSE' | 'HNX' | 'UPCOM';
    name: string;
    industry: string;
    price: number;
    step: number;
    vol: number;
    val: number;
  }> = [
    {
      symbol: 'VNINDEX',
      exchange: 'HOSE',
      name: 'Chỉ số VN-Index (Toàn thị trường HOSE)',
      industry: 'Chỉ số Thị trường',
      price: 1740.1,
      step: 14.5,
      vol: 785000000,
      val: 19450.0
    },
    {
      symbol: 'VN30',
      exchange: 'HOSE',
      name: 'Chỉ số VN30-Index (30 CP vốn hóa lớn nhất HOSE)',
      industry: 'Chỉ số Thị trường',
      price: 1815.45,
      step: 15.8,
      vol: 295000000,
      val: 9820.0
    },
    {
      symbol: 'HNXINDEX',
      exchange: 'HNX',
      name: 'Chỉ số HNX-Index (Sàn Giao dịch Chứng khoán Hà Nội)',
      industry: 'Chỉ số Thị trường',
      price: 235.82,
      step: 2.35,
      vol: 68500000,
      val: 1380.0
    },
    {
      symbol: 'UPCOMINDEX',
      exchange: 'UPCOM',
      name: 'Chỉ số UPCoM-Index (Thị trường Đại chúng chưa niêm yết)',
      industry: 'Chỉ số Thị trường',
      price: 94.28,
      step: 0.92,
      vol: 42000000,
      val: 690.0
    },
    {
      symbol: 'VN30F1M',
      exchange: 'HOSE',
      name: 'Hợp đồng tương lai Chỉ số VN30F1M (Phái sinh)',
      industry: 'Chỉ số Phái sinh',
      price: 1818.2,
      step: 16.4,
      vol: 195000,
      val: 35400.0
    },
    {
      symbol: 'VN100',
      exchange: 'HOSE',
      name: 'Chỉ số VN100-Index (100 CP dẫn đầu HOSE)',
      industry: 'Chỉ số Thị trường',
      price: 1692.6,
      step: 14.1,
      vol: 560000000,
      val: 15800.0
    },
    {
      symbol: 'HNX30',
      exchange: 'HNX',
      name: 'Chỉ số HNX30-Index (30 CP dẫn đầu sàn HNX)',
      industry: 'Chỉ số Thị trường',
      price: 512.35,
      step: 5.4,
      vol: 44000000,
      val: 980.0
    }
  ];

  return configs.map((cfg) => {
    const s = buildIndexSeries(cfg.symbol, cfg.price, cfg.step, cfg.vol);
    return {
      symbol: cfg.symbol,
      exchange: cfg.exchange,
      name: cfg.name,
      industry: cfg.industry,
      price: cfg.price,
      change: s.change,
      change_pct: s.changePct,
      total_volume: cfg.vol,
      total_value: cfg.val,
      has_latest_bctc: true,
      eps: 0,
      pe: 14.2,
      pb: 1.75,
      historical_closes: s.closes,
      historical_volumes: s.volumes,
      rs_52w: 80,
      rs_1m: 78,
      rsi_14: 58.5,
      mcdx_banker: 62.4,
      mcdx_hot_money: 24.1,
      mcdx_retailer: 13.5
    };
  });
})();

/**
 * Finds a stock or market index by symbol (handling aliases like HNX -> HNXINDEX, UPCOM -> UPCOMINDEX, VN-INDEX -> VNINDEX),
 * or synthesizes a dynamic StockData object so any ticker can be charted.
 */
export function resolveStockOrMarketIndex(
  rawQuery: string,
  allStocks: StockData[]
): StockData | null {
  const clean = rawQuery.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!clean) return null;

  const aliasMap: Record<string, string> = {
    VNINDEX: 'VNINDEX',
    VNIDX: 'VNINDEX',
    VNI: 'VNINDEX',
    HOSE: 'VNINDEX',
    VN30: 'VN30',
    VN30INDEX: 'VN30',
    HNX: 'HNXINDEX',
    HNXINDEX: 'HNXINDEX',
    UPCOM: 'UPCOMINDEX',
    UPCOMINDEX: 'UPCOMINDEX',
    VN30F1M: 'VN30F1M',
    VN100: 'VN100',
    HNX30: 'HNX30'
  };

  const targetSym = aliasMap[clean] || clean;

  const foundIndex = MARKET_INDEX_STOCKS.find((idx) => idx.symbol === targetSym);
  if (foundIndex) return foundIndex;

  const foundStock = allStocks.find((st) => st.symbol.toUpperCase() === targetSym);
  if (foundStock) return foundStock;

  // Synthesize dynamic ticker so user can type any new/custom code and load live from VNDirect
  const dyn = buildIndexSeries(targetSym, 25.0, 0.45, 500000);
  return {
    symbol: targetSym,
    exchange: 'HOSE',
    name: `${targetSym} - Dữ liệu Biểu đồ Trực tuyến`,
    industry: 'Cổ phiếu / Chỉ số',
    price: 25.0,
    change: dyn.change,
    change_pct: dyn.changePct,
    total_volume: 500000,
    total_value: 12.5,
    has_latest_bctc: true,
    eps: 2200,
    pe: 12.5,
    pb: 1.5,
    historical_closes: dyn.closes,
    historical_volumes: dyn.volumes
  };
}

// Convert real DeltaCache candles (from RAM Delta Cache) or Intraday RAM Cache into OhlcvCandle[] when available
export function getImmediateCachedOhlcvForStock(
  stock: StockData,
  timeframe: ChartTimeFrame = '1D'
): OhlcvCandle[] | null {
  const upper = stock.symbol.trim().toUpperCase();

  if (isIntradayTimeFrame(timeframe)) {
    const intradayCached = intradayOhlcvCache.get(`${upper}::${timeframe}`);
    return intradayCached && intradayCached.length >= 2 ? intradayCached : null;
  }

  const memLive = liveOhlcvCache.get(upper);
  if (memLive && memLive.length >= 25) {
    return memLive;
  }

  const deltaItem = getRamDeltaCacheMap().get(upper);
  if (deltaItem && !deltaItem.isBaselineSeed && deltaItem.candles.length >= 20) {
    const combined = [...deltaItem.candles];
    if (
      deltaItem.pendingT0 &&
      deltaItem.pendingT0.close > 0 &&
      deltaItem.pendingT0.date >= (combined[combined.length - 1]?.date || '')
    ) {
      if (
        combined.length > 0 &&
        combined[combined.length - 1].date === deltaItem.pendingT0.date
      ) {
        combined[combined.length - 1] = {
          date: deltaItem.pendingT0.date,
          open: deltaItem.pendingT0.open,
          high: deltaItem.pendingT0.high,
          low: deltaItem.pendingT0.low,
          close: deltaItem.pendingT0.close,
          average: deltaItem.pendingT0.average,
          volume: deltaItem.pendingT0.volume
        };
      } else {
        combined.push({
          date: deltaItem.pendingT0.date,
          open: deltaItem.pendingT0.open,
          high: deltaItem.pendingT0.high,
          low: deltaItem.pendingT0.low,
          close: deltaItem.pendingT0.close,
          average: deltaItem.pendingT0.average,
          volume: deltaItem.pendingT0.volume
        });
      }
    }

    const mapped: OhlcvCandle[] = combined.map((c, idx) => {
      const parsedMs = Date.parse(`${c.date}T09:00:00Z`);
      const ts = Number.isFinite(parsedMs)
        ? Math.floor(parsedMs / 1000)
        : Math.floor(Date.now() / 1000) - (combined.length - idx) * 86400;
      const parts = c.date.split('-');
      const shortDate =
        parts.length === 3 ? `${parts[2]}/${parts[1]}` : c.date.slice(-5);
      return {
        timestamp: ts,
        dateStr: c.date,
        shortDate,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume
      };
    });
    return normalizeAndLabelCandles(mapped);
  }

  return null;
}

// Reconstruct realistic OHLCV candles from a stock's RAM Delta Cache or historical_closes & historical_volumes
export function buildOhlcvFromStock(stock: StockData): OhlcvCandle[] {
  const fromDeltaCache = getImmediateCachedOhlcvForStock(stock);
  if (fromDeltaCache && fromDeltaCache.length >= 20) {
    return fromDeltaCache;
  }

  const closes = stock.historical_closes;
  const vols = stock.historical_volumes;
  const len = closes.length;
  const dates = buildTradingDates(len);

  // Expand volumes to match closes length
  const fullVols: number[] = new Array(len);
  const vLen = vols.length;
  const avgVol = vLen > 0 ? vols.reduce((a, b) => a + b, 0) / vLen : stock.total_volume || 200000;

  for (let i = 0; i < len; i++) {
    const vIdx = vLen - (len - i);
    if (vIdx >= 0 && vIdx < vLen) {
      fullVols[i] = vols[vIdx];
    } else {
      const n = seededNoise(stock.symbol, i);
      fullVols[i] = Math.max(1000, Math.round(avgVol * (0.55 + n * 0.9)));
    }
  }

  const candles: OhlcvCandle[] = new Array(len);
  for (let i = 0; i < len; i++) {
    const close = closes[i];
    const prevClose = i > 0 ? closes[i - 1] : close * 0.99;
    const n1 = seededNoise(stock.symbol, i * 3 + 1);
    const n2 = seededNoise(stock.symbol, i * 3 + 2);
    const n3 = seededNoise(stock.symbol, i * 3 + 3);

    // Open is close to prevClose with realistic intraday gap
    const gapPct = (n1 - 0.5) * 0.012;
    const open = Math.max(0.5, Math.round(prevClose * (1 + gapPct) * 100) / 100);

    const bodyMax = Math.max(open, close);
    const bodyMin = Math.min(open, close);
    const bodySize = Math.max(close * 0.005, bodyMax - bodyMin);

    const upperWick = bodySize * (0.25 + n2 * 1.15);
    const lowerWick = bodySize * (0.25 + n3 * 1.15);

    const high = Math.round((bodyMax + upperWick) * 100) / 100;
    const low = Math.max(0.5, Math.round((bodyMin - lowerWick) * 100) / 100);

    candles[i] = {
      timestamp: dates[i].timestamp,
      dateStr: dates[i].dateStr,
      shortDate: dates[i].shortDate,
      monthLabel: dates[i].monthLabel,
      open,
      high,
      low,
      close,
      volume: fullVols[i]
    };
  }

  return candles;
}

const VNDIRECT_SYMBOL_MAP: Record<string, string> = {
  VNINDEX: 'VNINDEX',
  VN30: 'VN30',
  HNXINDEX: 'HNX',
  UPCOMINDEX: 'UPCOM',
  VN100: 'VN100',
  HNX30: 'HNX30',
  VN30F1M: 'VN30F1M'
};

function normalizeChartPrice(val: any, isMarketIndex: boolean, fallback = 0): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  if (isMarketIndex) {
    return Math.round(num * 100) / 100;
  }
  const normalized = num > 1000 ? num / 1000 : num;
  return Math.round(normalized * 100) / 100;
}

// Low-level helper to fetch a specific [fromSec, toSec] window from VNDirect dchart API
// Supports Daily ('D') as well as Intraday ('5', '15', '30', '60').
// Note: No custom headers so dchart-api text/plain responses never trigger preflight or 406 errors.
async function fetchOhlcvWindowFromVNDirect(
  symbol: string,
  fromSec: number,
  toSec: number,
  timeoutMs: number = 2800,
  minCandles: number = 3,
  externalSignal?: AbortSignal,
  resolution: VnDirectResolution = 'D'
): Promise<OhlcvCandle[] | null> {
  const upper = symbol.trim().toUpperCase();
  const apiSymbol = VNDIRECT_SYMBOL_MAP[upper] || upper;
  const isMarketIndex = Boolean(VNDIRECT_SYMBOL_MAP[upper]);
  const isIntraday = resolution !== 'D';
  const directUrl = `https://dchart-api.vndirect.com.vn/dchart/history?resolution=${encodeURIComponent(
    resolution
  )}&symbol=${encodeURIComponent(apiSymbol)}&from=${fromSec}&to=${toSec}`;

  const perAttemptMs = Math.max(1100, Math.floor(timeoutMs / 2));
  const candidateUrls = [
    directUrl,
    `${directUrl}&_r=1_${Date.now() % 10000}`,
    `${directUrl}&_r=2_${Date.now() % 10000}`,
    `${directUrl}&_r=3_${Date.now() % 10000}`
  ];

  for (const url of candidateUrls) {
    if (externalSignal?.aborted) return null;

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), perAttemptMs);

    try {
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      if (!res.ok) continue;
      const text = (await res.text()).trim();
      if (!text.startsWith('{')) continue;
      const data = JSON.parse(text);
      if (data && data.s === 'ok' && Array.isArray(data.c) && data.c.length >= minCandles) {
        const len = data.c.length;
        const candles: OhlcvCandle[] = [];

        for (let i = 0; i < len; i++) {
          const ts = Number(data.t?.[i] ?? 0);
          if (ts <= 0) continue;
          const dt = new Date((ts + 7 * 3600) * 1000);
          const yyyy = dt.getUTCFullYear();
          const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
          const dd = String(dt.getUTCDate()).padStart(2, '0');
          const hh = String(dt.getUTCHours()).padStart(2, '0');
          const mi = String(dt.getUTCMinutes()).padStart(2, '0');

          const c = normalizeChartPrice(data.c[i], isMarketIndex);
          if (c <= 0) continue;
          const o = normalizeChartPrice(data.o?.[i], isMarketIndex, c);
          const h = normalizeChartPrice(data.h?.[i], isMarketIndex, Math.max(o, c));
          const l = normalizeChartPrice(data.l?.[i], isMarketIndex, Math.min(o, c));

          candles.push({
            timestamp: ts,
            dateStr: isIntraday ? `${yyyy}-${mm}-${dd} ${hh}:${mi}` : `${yyyy}-${mm}-${dd}`,
            shortDate: isIntraday ? `${dd}/${mm} ${hh}:${mi}` : `${dd}/${mm}`,
            open: o,
            high: h,
            low: l,
            close: c,
            volume: Math.max(0, Math.round(Number(data.v?.[i] ?? 0)))
          });
        }

        if (candles.length >= minCandles) {
          return normalizeAndLabelCandles(candles, isIntraday);
        }
      }
    } catch {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      if (externalSignal?.aborted) return null;
    }
  }
  return null;
}

// Synthesize 1 additional prior year (~252 trading sessions) ending right before earliestCandle
function synthesizePriorOneYearOhlcv(
  stock: StockData,
  earliestCandle: OhlcvCandle,
  yearIndex: number,
  sessionsCount: number = 252
): OhlcvCandle[] {
  const dates: { timestamp: number; dateStr: string; shortDate: string }[] = [];
  const d = new Date(`${earliestCandle.dateStr}T09:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);

  while (dates.length < sessionsCount) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) {
      const yyyy = d.getUTCFullYear();
      const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(d.getUTCDate()).padStart(2, '0');
      dates.unshift({
        timestamp: Math.floor(d.getTime() / 1000),
        dateStr: `${yyyy}-${mm}-${dd}`,
        shortDate: `${dd}/${mm}`
      });
    }
    d.setUTCDate(d.getUTCDate() - 1);
  }

  const closes = new Array<number>(sessionsCount);
  let curr = earliestCandle.open;
  const minFloor = Math.max(0.5, stock.price * 0.18);

  for (let i = sessionsCount - 1; i >= 0; i--) {
    const n = seededNoise(`${stock.symbol}_Y${yearIndex}`, i);
    const pctStep = (n - 0.486) * 0.028;
    curr = Math.max(minFloor, Math.round((curr / (1 + pctStep)) * 100) / 100);
    closes[i] = curr;
  }

  const baseVol = earliestCandle.volume || stock.total_volume || 250000;
  const out: OhlcvCandle[] = new Array(sessionsCount);

  for (let i = 0; i < sessionsCount; i++) {
    const close = closes[i];
    const prevClose = i > 0 ? closes[i - 1] : close * 0.99;
    const n1 = seededNoise(`${stock.symbol}_Y${yearIndex}_O`, i);
    const n2 = seededNoise(`${stock.symbol}_Y${yearIndex}_H`, i);
    const n3 = seededNoise(`${stock.symbol}_Y${yearIndex}_L`, i);
    const nv = seededNoise(`${stock.symbol}_Y${yearIndex}_V`, i);

    const open = Math.max(minFloor, Math.round(prevClose * (1 + (n1 - 0.5) * 0.012) * 100) / 100);
    const bodyMax = Math.max(open, close);
    const bodyMin = Math.min(open, close);
    const bodySize = Math.max(close * 0.005, bodyMax - bodyMin);

    const high = Math.round((bodyMax + bodySize * (0.25 + n2 * 1.1)) * 100) / 100;
    const low = Math.max(minFloor, Math.round((bodyMin - bodySize * (0.25 + n3 * 1.1)) * 100) / 100);
    const volume = Math.max(1000, Math.round(baseVol * (0.55 + nv * 0.9)));

    out[i] = {
      timestamp: dates[i].timestamp,
      dateStr: dates[i].dateStr,
      shortDate: dates[i].shortDate,
      open,
      high,
      low,
      close,
      volume
    };
  }

  return out;
}

export interface LiveChartFetchOptions {
  /**
   * Khung thời gian biểu đồ cần tải (5m, 15m, 30m, 1H, 1D, 1W, 1M).
   */
  timeframe?: ChartTimeFrame;
  /**
   * Nếu true (mặc định khi user bấm chọn mã xem biểu đồ), luôn ưu tiên gọi trực tiếp
   * API VNDirect cho mã đang chọn để cập nhật cây nến đang chạy và lịch sử realtime mới nhất.
   */
  forceRealtimeRefresh?: boolean;
  /**
   * Nếu true (mặc định), tạm nhường băng thông từ quá trình đồng bộ theo lô
   * cho đến khi mã biểu đồ đang chọn tải xong rồi mới cho đồng bộ lô chạy tiếp.
   */
  preemptBatchSync?: boolean;
  /**
   * Callback đẩy ngược dữ liệu StockData đã cập nhật realtime về bảng lọc và state của App (chỉ chạy ở khung Ngày trở lên).
   */
  onRealtimeStockUpdated?: (updatedStock: StockData) => void;
}

/**
 * Ưu tiên tải dữ liệu Realtime OHLCV cho đúng 1 mã đang được chọn xem trên Biểu đồ Kỹ thuật:
 * - Hỗ trợ đầy đủ cả khung nội phiên (5m, 15m, 30m, 1H) lẫn khung Ngày/Tuần/Tháng (1D, 1W, 1M).
 * - Tạm dừng ngay quá trình đồng bộ theo lô qua `beginChartPriority(upper)` để nhường 100% băng thông cho mã biểu đồ.
 * - Nếu người dùng đổi/gõ mã hoặc đổi khung liên tục, tự động hủy (abort) request cũ.
 * - Dữ liệu nội phiên được cách ly hoàn toàn trong RAM (`intradayOhlcvCache`), không ghi đè vào Cache Ngày (`stock_delta_cache_v3`).
 */
export async function fetchLiveOhlcvFromVNDirect(
  symbol: string,
  timeoutMs: number = 2800,
  fallbackStock?: StockData,
  options?: LiveChartFetchOptions
): Promise<OhlcvCandle[] | null> {
  const upper = symbol.trim().toUpperCase();
  const targetTimeframe: ChartTimeFrame = options?.timeframe || '1D';
  const forceRealtime = options?.forceRealtimeRefresh !== false;
  const shouldPreempt = options?.preemptBatchSync !== false;
  const isMarketIndex =
    Boolean(VNDIRECT_SYMBOL_MAP[upper]) ||
    MARKET_INDEX_STOCKS.some((m) => m.symbol === upper);

  // =========================================================================
  // NHÁNH NỘI PHIÊN (5m, 15m, 30m, 1H): Tải trực tiếp từ VNDirect dchart-api
  // =========================================================================
  if (isIntradayTimeFrame(targetTimeframe)) {
    const cacheKey = `${upper}::${targetTimeframe}`;
    const existingIntraday = intradayOhlcvCache.get(cacheKey) || null;
    if (!forceRealtime && existingIntraday && existingIntraday.length >= 5) {
      return existingIntraday;
    }

    if (activePriorityAbortController) {
      activePriorityAbortController.abort();
    }
    const currentAbortController = new AbortController();
    activePriorityAbortController = currentAbortController;

    const releasePriority = shouldPreempt
      ? beginChartPriority(`${upper}_${targetTimeframe}`, Math.max(6000, timeoutMs * 2 + 1500))
      : () => {};

    try {
      const cfg = INTRADAY_TIMEFRAME_CONFIG[targetTimeframe];
      const nowSec = Math.floor(Date.now() / 1000);
      const fromSec = nowSec - 86400 * cfg.lookbackDays;

      const lastVniMs = intradayVnindexLastFetchMs.get(targetTimeframe) || 0;
      const needVnindexRefresh =
        upper !== 'VNINDEX' &&
        (!intradayVnindexCache.has(targetTimeframe) || Date.now() - lastVniMs > 20_000);

      const [freshCandles, freshVnindex] = await Promise.all([
        fetchOhlcvWindowFromVNDirect(
          upper,
          fromSec,
          nowSec,
          timeoutMs,
          cfg.minCandles,
          currentAbortController.signal,
          cfg.resolution
        ),
        needVnindexRefresh
          ? fetchOhlcvWindowFromVNDirect(
              'VNINDEX',
              fromSec,
              nowSec,
              2400,
              cfg.minCandles,
              currentAbortController.signal,
              cfg.resolution
            )
          : Promise.resolve(null)
      ]);

      if (currentAbortController.signal.aborted) {
        return null;
      }

      if (freshVnindex && freshVnindex.length >= cfg.minCandles) {
        intradayVnindexCache.set(targetTimeframe, freshVnindex);
        intradayVnindexLastFetchMs.set(targetTimeframe, Date.now());
      }

      if (freshCandles && freshCandles.length >= cfg.minCandles) {
        intradayOhlcvCache.set(cacheKey, freshCandles);
        intradayLastRealtimeFetchTime.set(
          cacheKey,
          new Date().toLocaleTimeString('vi-VN', { hour12: false })
        );
        if (upper === 'VNINDEX') {
          intradayVnindexCache.set(targetTimeframe, freshCandles);
          intradayVnindexLastFetchMs.set(targetTimeframe, Date.now());
        }
        return freshCandles;
      }

      // Nếu mạng gián đoạn hoặc mã ít thanh khoản không có nến phút, giữ lại cache RAM cũ nếu có
      if (existingIntraday && existingIntraday.length >= 2) {
        return existingIntraday;
      }
      return null;
    } finally {
      if (activePriorityAbortController === currentAbortController) {
        activePriorityAbortController = null;
      }
      releasePriority();
    }
  }

  // =========================================================================
  // NHÁNH NGÀY / TUẦN / THÁNG (1D, 1W, 1M): Giữ nguyên luồng Daily + IndexedDB
  // =========================================================================
  // 1. Nạp lịch sử đã lưu trong RAM hoặc IndexedDB (để giữ lại các năm quá khứ nếu đã kéo mở rộng > 1 năm)
  let baseCached: OhlcvCandle[] | null = liveOhlcvCache.get(upper) || null;
  let estYears = symbolYearsLoadedCache.get(upper) || 1;

  if (!baseCached) {
    const cachedRecord = await loadCachedSymbolOhlcv(upper);
    if (cachedRecord && cachedRecord.candles.length >= 25) {
      baseCached = normalizeAndLabelCandles(cachedRecord.candles, false);
      estYears = Math.max(
        1,
        cachedRecord.yearsLoaded || Math.round(baseCached.length / 250)
      );
      liveOhlcvCache.set(upper, baseCached);
      symbolYearsLoadedCache.set(upper, estYears);
    }
  }

  // Nếu không yêu cầu forceRealtime và đã có cache sẵn thì trả về nhanh
  if (!forceRealtime && baseCached && baseCached.length >= 25) {
    return baseCached;
  }

  // Hủy ngay request ưu tiên trước đó nếu người dùng vừa đổi/gõ mã khác
  if (activePriorityAbortController) {
    activePriorityAbortController.abort();
  }
  const currentAbortController = new AbortController();
  activePriorityAbortController = currentAbortController;

  // BẬT CỜ ƯU TIÊN BIỂU ĐỒ -> Tạm dừng luồng đồng bộ theo lô để dồn toàn lực tải nhanh 1 mã đang chọn
  const releasePriority = shouldPreempt
    ? beginChartPriority(upper, Math.max(6000, timeoutMs * 2 + 1500))
    : () => {};

  try {
    // 2. ƯU TIÊN GỌI TRỰC TIẾP VNDIRECT CHO MÃ ĐANG CHỌN (Priority Single-Symbol Realtime Fetch)
    const nowSec = Math.floor(Date.now() / 1000);
    // Nếu đã có lịch sử > 1 năm (ví dụ 500-1000 nến), chỉ cần tải 45 ngày gần nhất để ghép realtime cực nhanh;
    // Nếu chưa có hoặc mới ở mức 1 năm, tải full cửa sổ 400 ngày (~260 phiên) để đảm bảo giá điều chỉnh mới nhất
    const fetchDaysWindow = baseCached && baseCached.length > 290 && estYears > 1 ? 45 : 400;
    const fromSec = nowSec - 86400 * fetchDaysWindow;
    const minRequired = fetchDaysWindow <= 45 ? 3 : 20;

    // Chỉ gọi kèm VNINDEX cho Tầng 7 nếu chưa từng tải lần nào hoặc đã quá 3 phút (giảm tối đa số request trong chế độ ưu tiên)
    const needVnindexRefresh =
      upper !== 'VNINDEX' &&
      (!liveVnindexCandlesCache || Date.now() - lastVnindexFetchMs > 180_000);

    const [freshCandles, freshVnindex] = await Promise.all([
      fetchOhlcvWindowFromVNDirect(
        upper,
        fromSec,
        nowSec,
        timeoutMs,
        minRequired,
        currentAbortController.signal
      ),
      needVnindexRefresh
        ? fetchOhlcvWindowFromVNDirect(
            'VNINDEX',
            nowSec - 86400 * 400,
            nowSec,
            2400,
            20,
            currentAbortController.signal
          )
        : Promise.resolve(null)
    ]);

    if (currentAbortController.signal.aborted) {
      return null;
    }

    if (freshVnindex && freshVnindex.length >= 20) {
      liveVnindexCandlesCache = freshVnindex;
      lastVnindexFetchMs = Date.now();
    }

    if (freshCandles && freshCandles.length >= minRequired) {
      const merged =
        baseCached && baseCached.length > freshCandles.length
          ? normalizeAndLabelCandles([...baseCached, ...freshCandles])
          : normalizeAndLabelCandles(freshCandles);

      const finalYears = Math.max(estYears, Math.round(merged.length / 250) || 1);
      liveOhlcvCache.set(upper, merged);
      symbolYearsLoadedCache.set(upper, finalYears);
      symbolLastRealtimeFetchTime.set(
        upper,
        new Date().toLocaleTimeString('vi-VN', { hour12: false })
      );
      void saveCachedSymbolOhlcv(upper, merged, finalYears);

      if (upper === 'VNINDEX') {
        liveVnindexCandlesCache = merged;
        lastVnindexFetchMs = Date.now();
      }

      // Đồng bộ ngược dữ liệu Realtime của mã được chọn vào RAM Delta Cache + IndexedDB + State của App
      if (fallbackStock && !isMarketIndex) {
        const updatedStock = await syncSingleSymbolLiveCandlesToDeltaCache(fallbackStock, merged);
        markSymbolSyncedByChart(upper);
        if (updatedStock && options?.onRealtimeStockUpdated) {
          options.onRealtimeStockUpdated(updatedStock);
        }
      }

      return merged;
    }

    // 3. Nếu mạng tạm thời gián đoạn nhưng đã có baseCached thực từ IndexedDB hoặc RAM Delta Cache thì dùng lại
    if (baseCached && baseCached.length >= 25) {
      return baseCached;
    }

    if (fallbackStock) {
      const fallbackCandles = normalizeAndLabelCandles(buildOhlcvFromStock(fallbackStock));
      // Tuyệt đối KHÔNG ghi đè dữ liệu fallback giả lập vào IndexedDB (saveCachedSymbolOhlcv)
      // để lần click tiếp theo luôn tải dữ liệu thực từ VNDirect!
      return fallbackCandles;
    }

    return null;
  } finally {
    if (activePriorityAbortController === currentAbortController) {
      activePriorityAbortController = null;
    }
    // GIẢI PHÓNG CỜ ƯU TIÊN -> Luồng đồng bộ 36 lô lập tức tiếp tục chạy lại ngay vị trí đang dở!
    releasePriority();
  }
}

/**
 * On-demand +1 Year historical extension for ONLY the currently viewed symbol when panning left into history.
 * Persists the expanded multi-year series to browser IndexedDB so future visits reuse it without re-fetching.
 */
export async function extendSymbolHistoryByOneYear(
  stock: StockData,
  timeoutMs: number = 2800
): Promise<{ candles: OhlcvCandle[]; yearsLoaded: number; addedBars: number }> {
  const upper = stock.symbol.trim().toUpperCase();

  if (symbolExtendInFlight.has(upper)) {
    return symbolExtendInFlight.get(upper)!;
  }

  const task = (async () => {
    let existing = liveOhlcvCache.get(upper);
    if (!existing || existing.length === 0) {
      const fromDb = await loadCachedSymbolOhlcv(upper);
      if (fromDb && fromDb.candles.length >= 25) {
        existing = normalizeAndLabelCandles(fromDb.candles);
        symbolYearsLoadedCache.set(upper, fromDb.yearsLoaded || Math.max(1, Math.round(existing.length / 250)));
      } else {
        existing = normalizeAndLabelCandles(buildOhlcvFromStock(stock));
        symbolYearsLoadedCache.set(upper, 1);
      }
    }

    const currentYears =
      symbolYearsLoadedCache.get(upper) || Math.max(1, Math.round(existing.length / 250));
    if (currentYears >= MAX_CHART_HISTORY_YEARS) {
      return { candles: existing, yearsLoaded: currentYears, addedBars: 0 };
    }

    const earliestCandle = existing[0];
    const earliestTs = earliestCandle.timestamp;
    const toSec = earliestTs - 86400;
    const fromSec = earliestTs - 86400 * 372; // ~1 calendar year prior

    const releaseExtendPriority = beginChartPriority(upper, Math.max(5000, timeoutMs * 2));
    let olderCandles: OhlcvCandle[] | null = null;
    try {
      olderCandles = await fetchOhlcvWindowFromVNDirect(upper, fromSec, toSec, timeoutMs);
    } finally {
      releaseExtendPriority();
    }
    if (olderCandles) {
      olderCandles = olderCandles.filter((c) => c.dateStr < earliestCandle.dateStr);
    }

    // If VNDirect didn't return older bars for that year (or offline/index), synthesize 1 prior year smoothly
    if (!olderCandles || olderCandles.length < 15) {
      olderCandles = synthesizePriorOneYearOhlcv(
        stock,
        earliestCandle,
        currentYears + 1,
        252
      );
    }

    const merged = normalizeAndLabelCandles([...olderCandles, ...existing]);
    const addedBars = merged.length - existing.length;
    const nextYears = currentYears + 1;

    liveOhlcvCache.set(upper, merged);
    symbolYearsLoadedCache.set(upper, nextYears);
    await saveCachedSymbolOhlcv(upper, merged, nextYears);

    return {
      candles: merged,
      yearsLoaded: nextYears,
      addedBars
    };
  })();

  symbolExtendInFlight.set(upper, task);
  try {
    return await task;
  } finally {
    symbolExtendInFlight.delete(upper);
  }
}

// Aggregate Daily candles into true calendar Weekly candles (Mon-Fri) when timeframe === '1W'
function aggregateWeeklyCandles(daily: OhlcvCandle[]): OhlcvCandle[] {
  if (daily.length === 0) return [];
  const weekly: OhlcvCandle[] = [];
  let bucketKey = '';
  let bucket: OhlcvCandle[] = [];

  const getWeekKey = (dateStr: string): string => {
    const d = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return dateStr.slice(0, 10);
    // Shift to Monday of the same week
    const day = d.getUTCDay();
    const diffToMon = (day + 6) % 7;
    d.setUTCDate(d.getUTCDate() - diffToMon);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
      d.getUTCDate()
    ).padStart(2, '0')}`;
  };

  const flushBucket = (slice: OhlcvCandle[]) => {
    if (slice.length === 0) return;
    const first = slice[0];
    const last = slice[slice.length - 1];
    let high = first.high;
    let low = first.low;
    let vol = 0;
    let monthLabel: string | undefined;

    for (const c of slice) {
      if (c.high > high) high = c.high;
      if (c.low < low) low = c.low;
      vol += c.volume;
      if (c.monthLabel && !monthLabel) monthLabel = c.monthLabel;
    }

    weekly.push({
      timestamp: last.timestamp,
      dateStr: last.dateStr,
      shortDate: last.shortDate,
      monthLabel,
      open: first.open,
      high,
      low,
      close: last.close,
      volume: vol
    });
  };

  for (const c of daily) {
    const wk = getWeekKey(c.dateStr);
    if (wk !== bucketKey) {
      flushBucket(bucket);
      bucketKey = wk;
      bucket = [c];
    } else {
      bucket.push(c);
    }
  }
  flushBucket(bucket);

  return weekly;
}

// Aggregate Daily candles into true calendar Monthly candles (YYYY-MM) when timeframe === '1M'
function aggregateMonthlyCandles(daily: OhlcvCandle[]): OhlcvCandle[] {
  if (daily.length === 0) return [];
  const monthly: OhlcvCandle[] = [];
  let bucketKey = '';
  let bucket: OhlcvCandle[] = [];

  const flushBucket = (slice: OhlcvCandle[]) => {
    if (slice.length === 0) return;
    const first = slice[0];
    const last = slice[slice.length - 1];
    let high = first.high;
    let low = first.low;
    let vol = 0;

    for (const c of slice) {
      if (c.high > high) high = c.high;
      if (c.low < low) low = c.low;
      vol += c.volume;
    }

    const yyyy = last.dateStr.slice(0, 4);
    const mm = Number(last.dateStr.slice(5, 7));
    const monthLabel = mm === 1 ? `Năm ${yyyy}` : `Thg ${mm}/${yyyy.slice(2)}`;

    monthly.push({
      timestamp: last.timestamp,
      dateStr: last.dateStr,
      shortDate: `${String(mm).padStart(2, '0')}/${yyyy.slice(2)}`,
      monthLabel,
      open: first.open,
      high,
      low,
      close: last.close,
      volume: vol
    });
  };

  for (const c of daily) {
    const mk = c.dateStr.slice(0, 7); // YYYY-MM
    if (mk !== bucketKey) {
      flushBucket(bucket);
      bucketKey = mk;
      bucket = [c];
    } else {
      bucket.push(c);
    }
  }
  flushBucket(bucket);

  return monthly;
}

// Helper: Simple Moving Average series
function calcSMA(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) {
      sum -= values[i - period];
    }
    if (i >= period - 1) {
      out[i] = Math.round((sum / period) * 100) / 100;
    } else {
      out[i] = Math.round((sum / (i + 1)) * 100) / 100;
    }
  }
  return out;
}

// Helper: Exponential Moving Average series
function calcEMA(values: number[], period: number): number[] {
  const out: number[] = new Array(values.length).fill(0);
  if (values.length === 0) return out;
  const k = 2 / (period + 1);
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

// Helper: Wilder's RSI series
function calcRsiSeries(closes: number[], period: number): number[] {
  const len = closes.length;
  const rsi = new Array<number>(len).fill(50);
  if (len <= period) return rsi;

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff;
    else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;

  rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < len; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }

  for (let i = 0; i < period; i++) {
    rsi[i] = rsi[period];
  }
  return rsi;
}

// Build live or fallback VNINDEX series aligned with the stock's timestamps (Intraday) or dates (Daily/Weekly/Monthly)
function buildAlignedVnindexCandles(
  baseCandles: OhlcvCandle[],
  timeframe: ChartTimeFrame = '1D'
): OhlcvCandle[] {
  const len = baseCandles.length;
  if (len === 0) return [];
  const out: OhlcvCandle[] = new Array(len);

  if (isIntradayTimeFrame(timeframe)) {
    const realIntradayVni = intradayVnindexCache.get(timeframe) || null;
    if (realIntradayVni && realIntradayVni.length > 0) {
      // O(N) two-pointer alignment by timestamp (exact match or closest prior intraday VNINDEX bar)
      let vIdx = 0;
      const vLen = realIntradayVni.length;
      for (let i = 0; i < len; i++) {
        const targetTs = baseCandles[i].timestamp;
        while (vIdx + 1 < vLen && realIntradayVni[vIdx + 1].timestamp <= targetTs) {
          vIdx++;
        }
        const matched = realIntradayVni[vIdx];
        out[i] = {
          ...baseCandles[i],
          open: matched.open,
          high: matched.high,
          low: matched.low,
          close: matched.close
        };
      }
      return out;
    }
  }

  const rawRealVni = liveVnindexCandlesCache || liveOhlcvCache.get('VNINDEX') || null;
  const realVni =
    rawRealVni && rawRealVni.length > 0
      ? timeframe === '1W'
        ? aggregateWeeklyCandles(rawRealVni)
        : timeframe === '1M'
        ? aggregateMonthlyCandles(rawRealVni)
        : rawRealVni
      : null;

  const realVniByDate = new Map<string, OhlcvCandle>();
  if (realVni && realVni.length > 0) {
    for (const vc of realVni) {
      realVniByDate.set(vc.dateStr.slice(0, 10), vc);
    }
  }

  const latestRealClose =
    realVni && realVni.length > 0 ? realVni[realVni.length - 1].close : 1743.07;

  const closes: number[] = new Array(len);
  let curr = latestRealClose;
  closes[len - 1] = curr;

  for (let i = len - 2; i >= 0; i--) {
    const exactReal = realVniByDate.get(baseCandles[i].dateStr.slice(0, 10));
    if (exactReal) {
      curr = exactReal.close;
      closes[i] = curr;
    } else {
      const offsetFromEnd = len - 1 - i;
      const n = seededNoise('VNINDEX', offsetFromEnd);
      const step = (n - 0.485) * 14.5;
      curr = Math.max(680, Math.round((curr - step) * 100) / 100);
      closes[i] = curr;
    }
  }

  let lastMatchedReal: OhlcvCandle | null =
    realVni && realVni.length > 0 ? realVni[0] : null;

  for (let i = 0; i < len; i++) {
    const dayKey = baseCandles[i].dateStr.slice(0, 10);
    const exactReal = realVniByDate.get(dayKey);
    if (exactReal) {
      lastMatchedReal = exactReal;
      out[i] = {
        ...baseCandles[i],
        open: exactReal.open,
        high: exactReal.high,
        low: exactReal.low,
        close: exactReal.close
      };
      continue;
    }

    // If within the date range of realVni (e.g. weekly/monthly aggregation or holiday alignment), use closest prior real VNINDEX candle
    if (
      realVni &&
      realVni.length > 0 &&
      dayKey >= realVni[0].dateStr.slice(0, 10) &&
      lastMatchedReal
    ) {
      out[i] = {
        ...baseCandles[i],
        open: lastMatchedReal.open,
        high: lastMatchedReal.high,
        low: lastMatchedReal.low,
        close: lastMatchedReal.close
      };
      continue;
    }

    const offsetFromEnd = len - 1 - i;
    const c = closes[i];
    const prev = i > 0 ? closes[i - 1] : c - 2.5;
    const n1 = seededNoise('VNINDEX_O', offsetFromEnd);
    const n2 = seededNoise('VNINDEX_H', offsetFromEnd);
    const open = Math.round((prev + (n1 - 0.5) * 4.2) * 100) / 100;
    const high = Math.round((Math.max(open, c) + 2.5 + n2 * 6.5) * 100) / 100;
    const low = Math.round((Math.min(open, c) - 2.2 - (1 - n2) * 6.0) * 100) / 100;
    out[i] = {
      ...baseCandles[i],
      open,
      high,
      low,
      close: c
    };
  }
  return out;
}

// Compute all 7 Fialda panes for a stock across any ChartTimeFrame (5m, 15m, 30m, 1H, 1D, 1W, 1M)
export function computeFullTechnicalChart(
  stock: StockData,
  timeframe: ChartTimeFrame = '1D',
  liveCandles?: OhlcvCandle[] | null
): FullTechnicalChartData {
  const isIntraday = isIntradayTimeFrame(timeframe);
  const hasLiveIntraday = isIntraday && Boolean(liveCandles && liveCandles.length >= 2);
  const hasLiveDaily = !isIntraday && Boolean(liveCandles && liveCandles.length >= 25);

  let candles: OhlcvCandle[];
  if (isIntraday) {
    candles = hasLiveIntraday ? (liveCandles as OhlcvCandle[]) : buildOhlcvFromStock(stock);
  } else {
    const rawDaily = hasLiveDaily ? (liveCandles as OhlcvCandle[]) : buildOhlcvFromStock(stock);
    candles =
      timeframe === '1W'
        ? aggregateWeeklyCandles(rawDaily)
        : timeframe === '1M'
        ? aggregateMonthlyCandles(rawDaily)
        : rawDaily;
  }

  const len = candles.length;
  const closes = candles.map((c) => c.close);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const volumes = candles.map((c) => c.volume);

  // 1. MACD (12, 26, close, 9 EMA)
  const ema12 = calcEMA(closes, 12);
  const ema26 = calcEMA(closes, 26);
  const macdLine = closes.map((_, i) => ema12[i] - ema26[i]);
  const signalLine = calcEMA(macdLine, 9);

  // 2. Moving Averages: MA 30, MA 50, MA 200
  const ma30 = calcSMA(closes, 30);
  const ma50 = calcSMA(closes, 50);
  const ma200 = calcSMA(closes, 200);

  // Bollinger Bands (20, 2.0 SMA)
  const bbMiddle = calcSMA(closes, 20);
  const bbUpper: (number | null)[] = new Array(len).fill(null);
  const bbLower: (number | null)[] = new Array(len).fill(null);

  for (let i = 0; i < len; i++) {
    const start = Math.max(0, i - 19);
    const slice = closes.slice(start, i + 1);
    const mean = bbMiddle[i] ?? closes[i];
    const variance = slice.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / slice.length;
    const std = Math.sqrt(variance);
    bbUpper[i] = Math.round((mean + 2 * std) * 100) / 100;
    bbLower[i] = Math.round((mean - 2 * std) * 100) / 100;
  }

  // 3. Volume SMA 10
  const volSma10 = calcSMA(volumes, 10);

  // 4. RSI 14 + Signal EMA 9
  const rsi14 = calcRsiSeries(closes, 14);
  const rsiSignal = calcEMA(rsi14, 9);

  // 5. Stochastic (13, 5, 5)
  const rawK: number[] = new Array(len).fill(50);
  for (let i = 0; i < len; i++) {
    const start = Math.max(0, i - 12);
    let highest = -Infinity;
    let lowest = Infinity;
    for (let j = start; j <= i; j++) {
      if (highs[j] > highest) highest = highs[j];
      if (lows[j] < lowest) lowest = lows[j];
    }
    const denom = highest - lowest;
    rawK[i] = denom > 0 ? ((closes[i] - lowest) / denom) * 100 : 50;
  }
  const stochKSeries = calcSMA(rawK, 5).map((v) => v ?? 50);
  const stochDSeries = calcSMA(stochKSeries, 5).map((v) => v ?? 50);

  // 6. MCDX (50, 50, 1.5, 30, 40, 0.7, 20, 10)
  const rsi50 = calcRsiSeries(closes, 50);
  const rsi40 = calcRsiSeries(closes, 40);
  const bankerArr: number[] = new Array(len).fill(0);
  const hotArr: number[] = new Array(len).fill(0);
  const retailerArr: number[] = new Array(len).fill(100);

  for (let i = 0; i < len; i++) {
    const bRaw = 1.5 * (rsi50[i] - 50.0);
    const b = Math.max(0, Math.min(20, bRaw)) * 5;
    const hRaw = 0.7 * (rsi40[i] - 30.0);
    const h = Math.max(0, Math.min(20, hRaw)) * 5;
    const r = Math.max(0, Math.min(100, 100 - b - Math.max(0, h - b)));
    bankerArr[i] = Math.round(b * 100) / 100;
    hotArr[i] = Math.round(Math.min(100, h) * 100) / 100;
    retailerArr[i] = Math.round(r * 100) / 100;
  }
  const bankerMa10 = calcSMA(bankerArr, 10).map((v) => v ?? 0);

  // 7. VNINDEX aligned series (matches intraday timestamps or daily/weekly/monthly dates)
  const vnCandles = buildAlignedVnindexCandles(candles, timeframe);

  const isMarketIndex = MARKET_INDEX_STOCKS.some((m) => m.symbol === stock.symbol);
  const stockRs52 = stock.rs_52w ?? 75;

  const points: ComputedChartPoint[] = new Array(len);
  for (let i = 0; i < len; i++) {
    const currClose = closes[i];
    const prevClose = i > 0 ? closes[i - 1] : currClose;
    const ret1d = prevClose > 0 ? ((currClose - prevClose) / prevClose) * 100 : 0;

    const currMa50 = ma50[i];
    const currMa200 = ma200[i];
    const currRsi14 = rsi14[i];
    const currVol = volumes[i];
    const currVolSma10 = volSma10[i] ?? currVol;

    const currBanker = bankerArr[i];
    const prevBanker = i > 0 ? bankerArr[i - 1] : currBanker;
    // Minimum and maximum banker in recent 3 prior bars (matching default rule cross_lookback = 3)
    let minPrev3Banker = prevBanker;
    for (let k = Math.max(0, i - 3); k < i; k++) {
      if (bankerArr[k] < minPrev3Banker) minPrev3Banker = bankerArr[k];
    }

    // -------------------------------------------------------------------------
    // 1. INDEPENDENT BUY SIGNAL:
    //    Default Filter technical rules + MCDX Banker crosses above 25, 50, or 75
    // -------------------------------------------------------------------------
    const passesDefaultTechFilter =
      i > 0 &&
      currMa50 !== null &&
      currClose > currMa50 &&
      currMa200 !== null &&
      currClose > currMa200 &&
      currRsi14 >= 44.26 &&
      currVol >= currVolSma10 &&
      ret1d >= -30.0 &&
      ret1d <= 50.0 &&
      currBanker > prevBanker;

    let buySignalLevel: 25 | 50 | 75 | null = null;
    if (passesDefaultTechFilter) {
      // Check crossing above 75, 50, or 25 (when previous bar was below threshold or 3-bar lookback crossed up)
      if (currBanker >= 75 && prevBanker < 75 && minPrev3Banker < 75) {
        buySignalLevel = 75;
      } else if (currBanker >= 50 && prevBanker < 50 && minPrev3Banker < 50) {
        buySignalLevel = 50;
      } else if (currBanker >= 25 && prevBanker < 25 && minPrev3Banker < 25) {
        buySignalLevel = 25;
      }
    }

    const barValueBillion = (currVol * currClose * 1000) / 1e9;
    const buySignalPassesStrictValue =
      isMarketIndex ||
      ((barValueBillion >= 100 || stock.total_value >= 100) && stockRs52 >= 70);

    // -------------------------------------------------------------------------
    // 2. INDEPENDENT SELL SIGNAL:
    //    Triggers when current MCDX Banker loses >= 25 points compared to the
    //    highest MCDX Banker in the previous 10 sessions (maxPrev10Banker - currBanker >= 25)
    // -------------------------------------------------------------------------
    let maxPrev10Banker = 0;
    const start10 = Math.max(0, i - 10);
    for (let k = start10; k < i; k++) {
      if (bankerArr[k] > maxPrev10Banker) {
        maxPrev10Banker = bankerArr[k];
      }
    }

    let prevMax10Banker = 0;
    if (i > 1) {
      const prevStart10 = Math.max(0, i - 11);
      for (let k = prevStart10; k < i - 1; k++) {
        if (bankerArr[k] > prevMax10Banker) {
          prevMax10Banker = bankerArr[k];
        }
      }
    }

    let sellSignalLevel: number | null = null;
    const sellSignalPeak10 = i > 0 ? Math.round(maxPrev10Banker * 10) / 10 : null;
    const pointsLostFromPeak10 = maxPrev10Banker - currBanker;
    const prevPointsLostFromPeak10 = prevMax10Banker - prevBanker;

    if (
      i > 0 &&
      maxPrev10Banker >= 25 &&
      currBanker < prevBanker &&
      pointsLostFromPeak10 >= 25 &&
      (i === 1 || prevPointsLostFromPeak10 < 25)
    ) {
      sellSignalLevel = Math.max(25, Math.round(pointsLostFromPeak10));
    }

    points[i] = {
      ...candles[i],
      macd: Math.round(macdLine[i] * 100) / 100,
      macdSignal: Math.round(signalLine[i] * 100) / 100,
      macdHist: Math.round((macdLine[i] - signalLine[i]) * 100) / 100,
      ma30: ma30[i],
      ma50: ma50[i],
      ma200: ma200[i],
      bbUpper: bbUpper[i],
      bbMiddle: bbMiddle[i],
      bbLower: bbLower[i],
      volSma10: Math.round(currVolSma10),
      rsi14: Math.round(currRsi14 * 100) / 100,
      rsiSignal: Math.round(rsiSignal[i] * 100) / 100,
      stochK: Math.round(stochKSeries[i] * 100) / 100,
      stochD: Math.round(stochDSeries[i] * 100) / 100,
      mcdxBanker: currBanker,
      mcdxHotMoney: hotArr[i],
      mcdxRetailer: retailerArr[i],
      mcdxBankerMa10: Math.round(bankerMa10[i] * 10000) / 10000,
      buySignalLevel,
      buySignalPassesStrictValue,
      sellSignalLevel,
      sellSignalPeak10,
      vnindexOpen: vnCandles[i].open,
      vnindexHigh: vnCandles[i].high,
      vnindexLow: vnCandles[i].low,
      vnindexClose: vnCandles[i].close
    };
  }

  const lastVn = vnCandles[vnCandles.length - 1];
  const prevVn = vnCandles[vnCandles.length - 2] || lastVn;
  const vnChange = Math.round((lastVn.close - prevVn.close) * 100) / 100;
  const vnChangePct = prevVn.close > 0 ? Math.round((vnChange / prevVn.close) * 10000) / 100 : -0.17;

  return {
    symbol: stock.symbol,
    name: stock.name,
    exchange: stock.exchange,
    industry: stock.industry,
    timeframe,
    source: hasLiveIntraday || hasLiveDaily ? 'LIVE_VNDIRECT' : 'LOCAL_HISTORY',
    points,
    vnindexPrice: lastVn.close,
    vnindexChange: vnChange,
    vnindexChangePct: vnChangePct
  };
}
