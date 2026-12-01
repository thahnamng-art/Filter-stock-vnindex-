import {
  StockData,
  ExchangeType,
  getVietnamDateByTradingOffset
} from '../types/screener';
import REAL_STOCKS_DATA from './realMarketData.json';
import {
  EMBEDDED_BASELINE_DATE,
  DeltaHistoricalCandle,
  StockDeltaCacheItem,
  IntradayT0Quote,
  DeltaCacheFreshnessReport,
  DeltaSyncUpdateReason,
  hydrateDeltaCacheToRAM,
  saveStockDeltaCachesBatch,
  buildStocksFromRamDeltaCache,
  inspectDeltaCacheFreshness,
  getItemEffectiveDate,
  dateStrToUnixSec,
  countTradingDaysBetween,
  setKnownLatestMarketDate,
  setKnownLiveMarketProbe,
  getVietnamSessionClockInfo
} from '../services/marketCacheStorage';
import {
  fetchBulkMarketBoardT0,
  fetchStaticEodSnapshotIfNewer,
  BulkBoardQuote
} from '../services/bulkBoardService';
import {
  isChartPriorityActive,
  getActiveChartPrioritySymbol,
  waitForChartPriorityIdle,
  wasRecentlySyncedByChart
} from '../services/syncPriorityCoordinator';

interface RawStockItem {
  symbol: string;
  exchange: ExchangeType;
  name: string;
  industry: string;
  price: number;
  change: number;
  change_pct: number;
  total_volume: number;
  total_value: number;
  has_latest_bctc: boolean;
  eps: number;
  pe: number;
  pb: number;
  price_52w_ago?: number;
  historical_closes: number[];
  historical_volumes: number[];
}

export type SyncScopeMode =
  | 'INTRADAY_T0_ONLY'
  | 'DELTA_ADJUSTED'
  | 'FAST_200'
  | 'BY_EXCHANGE'
  | 'FULL_1626';

export type TurboSyncStrategy =
  | 'BULK_BOARD_INSTANT'
  | 'BULK_PLUS_GAP_FILL'
  | 'DCHART_FALLBACK';

export interface SyncLogItem {
  symbol: string;
  exchange: ExchangeType;
  oldPrice: number;
  newPrice: number;
  basicPrice?: number;
  cachedRefPrice?: number;
  refDiff?: number;
  changePct: number;
  totalVolume: number;
  totalValue: number;
  barsCount: number;
  missingCandlesAdded?: number;
  fromCacheDate?: string;
  toLatestDate?: string;
  status:
    | 'BULK_BOARD_T0'
    | 'T0_CACHE_HIT'
    | 'INTRADAY_T0_REFRESH'
    | 'EOD_FINAL_LOCK'
    | 'ADJUSTED_REFRESH'
    | 'LIVE_HTTP';
  timestamp: string;
}

export interface SyncBatchProgress {
  processed: number;
  totalTarget: number;
  totalUniverse: number;
  liveUpdatedCount: number;
  fallbackCount: number;
  cacheHitCount?: number;
  invalidatedCount?: number;
  refreshedAdjustedCount?: number;
  t0SnapshotCount?: number;
  activeTradingCount?: number;
  skippedZeroVolCount?: number;
  bulkBoardMs?: number;
  syncStrategy?: TurboSyncStrategy;
  batchIndex: number;
  totalBatches: number;
  currentBatchSymbols: string[];
  recentLogs: SyncLogItem[];
  exchangeDone: { HOSE: number; HNX: number; UPCOM: number };
  updateReason?: DeltaSyncUpdateReason;
  updateReasonText?: string;
  pausedForChartSymbol?: string | null;
}

export interface MarketIndexLiveStatus {
  latestMarketDate: string;
  vnIndexClose: number;
  vnIndexVolume: number;
  vnIndexChange: number;
  vnIndexChangePct: number;
}

// Mặc định 45 mã/lô cho phần tải bù các mã có giao dịch (Vol > 0) còn thiếu >= 2 phiên
export const DEFAULT_SYNC_BATCH_SIZE = 45;

function expandTo260Bars(recentCloses: number[], price52wAgo?: number): number[] {
  if (recentCloses.length >= 260) {
    return recentCloses.slice(-260);
  }
  const targetLen = 260;
  const recentLen = recentCloses.length;
  const padLen = targetLen - recentLen;
  const firstRecent = recentCloses[0] || 10;
  const startPrice = price52wAgo && price52wAgo > 0 ? price52wAgo : firstRecent;

  const full: number[] = new Array(targetLen);
  for (let i = 0; i < padLen; i++) {
    const ratio = i / padLen;
    full[i] = Math.round((startPrice + (firstRecent - startPrice) * ratio) * 100) / 100;
  }
  for (let i = 0; i < recentLen; i++) {
    full[padLen + i] = recentCloses[i];
  }
  return full;
}

export function initializeVietnamStockUniverse(): StockData[] {
  const rawList = REAL_STOCKS_DATA as RawStockItem[];
  return rawList.map((item) => ({
    symbol: item.symbol,
    exchange: item.exchange,
    name: item.name,
    industry: item.industry,
    price: item.price,
    change: item.change,
    change_pct: item.change_pct,
    total_volume: item.total_volume,
    total_value: item.total_value,
    has_latest_bctc: item.has_latest_bctc,
    eps: item.eps,
    pe: item.pe,
    pb: item.pb,
    historical_closes: expandTo260Bars(item.historical_closes, item.price_52w_ago),
    historical_volumes: item.historical_volumes
  }));
}

export function getExchangeBreakdown(stocks: StockData[]): {
  total: number;
  HOSE: number;
  HNX: number;
  UPCOM: number;
} {
  let HOSE = 0;
  let HNX = 0;
  let UPCOM = 0;
  for (const s of stocks) {
    if (s.exchange === 'HOSE') HOSE++;
    else if (s.exchange === 'HNX') HNX++;
    else UPCOM++;
  }
  return { total: stocks.length, HOSE, HNX, UPCOM };
}

export interface SyncOptions {
  mode?: SyncScopeMode;
  targetExchanges?: ExchangeType[];
  batchSize?: number;
  timeoutMs?: number;
  forceManualSync?: boolean;
  skipInvalidationCheck?: boolean;
  shouldAbort?: () => boolean;
  onProgress?: (completed: number, total: number) => void;
  onBatchProgress?: (progress: SyncBatchProgress) => void;
  onMarketIndexUpdate?: (indexStatus: MarketIndexLiveStatus) => void;
  onIncrementalStocksUpdate?: (
    stocksSnapshot: StockData[],
    meta: {
      lastDate: string;
      liveHttpCount: number;
      processed: number;
      totalTarget: number;
      t0SnapshotCount?: number;
      cacheHitCount?: number;
      invalidatedRefreshedCount?: number;
      activeTradingCount?: number;
      skippedZeroVolCount?: number;
      bulkBoardMs?: number;
    }
  ) => void;
}

function normalizePrice(val: any, fallback = 0): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  const normalized = num > 1000 ? num / 1000 : num;
  return Math.round(normalized * 100) / 100;
}

function bulkQuoteToIntradayT0(q: BulkBoardQuote): IntradayT0Quote {
  return {
    symbol: q.symbol,
    exchange: q.exchange,
    date: q.date,
    basicPrice: q.basicPrice,
    open: q.open,
    high: q.high,
    low: q.low,
    close: q.close,
    average: q.average,
    volume: q.volume,
    totalValueB: q.totalValueB,
    change: q.change,
    changePct: q.changePct
  };
}

/**
 * Gọi HTTP JSON KHÔNG gắn custom header `Accept: application/json`
 * (vì cổng dchart-api của VNDirect trả Content-Type: text/plain và sẽ báo lỗi 406 nếu ép Accept: application/json).
 * Tự động retry trực tiếp với tham số `_r` để vượt qua node load-balancer lỗi SymbolInfo của VNDirect.
 */
async function fetchJsonDirectWithRetry(
  targetUrl: string,
  timeoutMs: number,
  directRetries = 2
): Promise<any | null> {
  const tryFetch = async (url: string, ms: number): Promise<any | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return null;
      const text = (await res.text()).trim();
      if (!text || (!text.startsWith('{') && !text.startsWith('['))) {
        return null;
      }
      return JSON.parse(text);
    } catch {
      clearTimeout(timer);
      return null;
    }
  };

  const perAttemptMs = Math.max(950, Math.floor(timeoutMs / Math.max(1, directRetries)));
  for (let attempt = 0; attempt < directRetries; attempt++) {
    const sep = targetUrl.includes('?') ? '&' : '?';
    const urlWithRetry =
      attempt === 0 ? targetUrl : `${targetUrl}${sep}_r=${attempt}_${Date.now() % 10000}`;
    const okJson = await tryFetch(urlWithRetry, perAttemptMs);
    if (okJson) return okJson;
  }
  return null;
}

/**
 * Kiểm tra nhanh chỉ số VNINDEX trên VNDirect (< 150ms) để lấy Ngày + Giá Close + Volume
 */
export async function checkLatestMarketTradingDateFromVNDirect(
  timeoutMs = 2400
): Promise<MarketIndexLiveStatus | null> {
  const toSec = Math.floor(Date.now() / 1000);
  const fromSec = toSec - 15 * 86400;
  const url = `https://dchart-api.vndirect.com.vn/dchart/history?resolution=D&symbol=VNINDEX&from=${fromSec}&to=${toSec}`;
  const data = await fetchJsonDirectWithRetry(url, timeoutMs, 3);

  if (!data || data.s !== 'ok' || !Array.isArray(data.t) || data.t.length === 0) {
    return null;
  }

  const len = data.t.length;
  const lastTs = Number(data.t[len - 1] || 0);
  if (lastTs <= 0) return null;

  const latestMarketDate = new Date((lastTs + 7 * 3600) * 1000).toISOString().slice(0, 10);
  const lastClose = Math.round(Number(data.c?.[len - 1] || 1743.07) * 100) / 100;
  const lastVolume = Math.max(0, Math.round(Number(data.v?.[len - 1] || 0)));
  const prevClose =
    len >= 2 ? Math.round(Number(data.c?.[len - 2] || lastClose) * 100) / 100 : lastClose;
  const vnIndexChange = Math.round((lastClose - prevClose) * 100) / 100;
  const vnIndexChangePct =
    prevClose > 0 ? Math.round(((lastClose - prevClose) / prevClose) * 10000) / 100 : 0;

  const probe: MarketIndexLiveStatus = {
    latestMarketDate,
    vnIndexClose: lastClose,
    vnIndexVolume: lastVolume,
    vnIndexChange,
    vnIndexChangePct
  };

  setKnownLiveMarketProbe(probe);
  return probe;
}

/**
 * Lấy chuỗi nến từ dchart-api.vndirect.com.vn/dchart/history theo khoảng thời gian [fromSec, toSec]
 */
async function fetchVNDirectDChartCandles(
  symbol: string,
  fromSec: number,
  toSec: number,
  timeoutMs: number,
  minCandles = 1,
  directRetries = 2
): Promise<DeltaHistoricalCandle[] | null> {
  const targetUrl = `https://dchart-api.vndirect.com.vn/dchart/history?resolution=D&symbol=${encodeURIComponent(
    symbol
  )}&from=${fromSec}&to=${toSec}`;

  const data = await fetchJsonDirectWithRetry(targetUrl, timeoutMs, directRetries);
  if (!data || data.s !== 'ok' || !Array.isArray(data.c) || data.c.length < minCandles) {
    return null;
  }

  const len = data.c.length;
  const candles: DeltaHistoricalCandle[] = [];
  for (let i = 0; i < len; i++) {
    const c = normalizePrice(data.c[i]);
    if (c <= 0) continue;
    const o = normalizePrice(data.o?.[i], c);
    const h = normalizePrice(data.h?.[i], Math.max(o, c));
    const l = normalizePrice(data.l?.[i], Math.min(o, c));
    const avg = Math.round(((o + h + l + c) / 4) * 100) / 100;
    const v = Math.max(0, Math.round(Number(data.v?.[i] ?? 0)));
    const ts = Number(data.t?.[i] ?? 0);
    const dateStr =
      ts > 0
        ? new Date((ts + 7 * 3600) * 1000).toISOString().slice(0, 10)
        : `D-${len - i}`;
    candles.push({
      date: dateStr,
      open: o,
      high: h,
      low: l,
      close: c,
      average: avg,
      volume: v
    });
  }
  return candles.length >= minCandles ? candles : null;
}

/**
 * Chuẩn hóa bản ghi StockDeltaCacheItem từ danh sách nến lịch sử đầy đủ:
 * - Tách lịch sử quá khứ đã chốt (<= T-1) lưu cố định trong `candles`
 * - Tách cây nến phiên hiện tại (T0) lưu trong `pendingT0` để sẵn sàng cập nhật realtime trong phiên
 */
function buildDeltaCacheItemFromCandles(
  symbol: string,
  exchange: ExchangeType,
  allCandles: DeltaHistoricalCandle[],
  t0Quote?: IntradayT0Quote
): { item: StockDeltaCacheItem; latestDate: string } {
  const lastCandle = allCandles[allCandles.length - 1];
  const latestDate = t0Quote?.date || lastCandle.date;

  // Tách lịch sử đã chốt T-1 (các phiên trước phiên mới nhất, khoảng 200-250 phiên)
  let t1Candles = allCandles.filter((c) => c.date < latestDate).slice(-250);
  if (t1Candles.length < 15 && allCandles.length >= 2) {
    t1Candles = allCandles.slice(0, -1).slice(-250);
  } else if (t1Candles.length === 0) {
    t1Candles = allCandles.slice(-250);
  }

  const lastT1 = t1Candles[t1Candles.length - 1] || lastCandle;
  const lastClose =
    t0Quote && exchange !== 'UPCOM' ? t0Quote.basicPrice || lastT1.close : lastT1.close;
  const lastAvgPrice =
    t0Quote && exchange === 'UPCOM' ? t0Quote.basicPrice || lastT1.average : lastT1.average;

  const refPriceForChange = exchange === 'UPCOM' ? lastT1.average || lastT1.close : lastT1.close;

  const activeT0 = t0Quote
    ? {
        date: t0Quote.date,
        open: t0Quote.open,
        high: t0Quote.high,
        low: t0Quote.low,
        close: t0Quote.close,
        average: t0Quote.average,
        volume: t0Quote.volume,
        basicPrice: t0Quote.basicPrice,
        change: t0Quote.change,
        changePct: t0Quote.changePct,
        totalValueB: t0Quote.totalValueB
      }
    : {
        date: lastCandle.date,
        open: lastCandle.open,
        high: lastCandle.high,
        low: lastCandle.low,
        close: lastCandle.close,
        average: lastCandle.average,
        volume: lastCandle.volume,
        basicPrice: refPriceForChange,
        change: Math.round((lastCandle.close - refPriceForChange) * 100) / 100,
        changePct:
          refPriceForChange > 0
            ? Math.round(((lastCandle.close - refPriceForChange) / refPriceForChange) * 10000) / 100
            : 0,
        totalValueB: Math.round(((lastCandle.volume * lastCandle.close * 1000) / 1e9) * 10) / 10
      };

  return {
    latestDate,
    item: {
      symbol,
      exchange,
      lastSyncDate: lastT1.date,
      lastClose,
      lastAvgPrice,
      candles: t1Candles,
      verifiedT0Date: latestDate,
      isBaselineSeed: false,
      pendingT0: activeT0
    }
  };
}

/**
 * Kiểm định 3 chiều xem trên VNDirect có dữ liệu mới hơn Cache hiện tại không:
 * - Bước 1: Nạp Cache từ IndexedDB/RAM
 * - Bước 2: Gọi 1 request nhẹ kiểm tra VNINDEX lấy { Ngày, Giá Close, Volume }
 * - Bước 3: Đối chiếu Ngày + Giá Close & Volume VNINDEX + Số phút trôi qua trong phiên + Chốt giá cuối ngày buổi tối
 */
export async function checkAndDecideMarketDeltaSync(
  currentStocks: StockData[]
): Promise<{
  stocks: StockData[];
  latestMarketDate: string;
  latestCachedDate: string;
  missingDaysEstimate: number;
  needsUpdate: boolean;
  freshness: DeltaCacheFreshnessReport;
  marketIndex: MarketIndexLiveStatus | null;
}> {
  await hydrateDeltaCacheToRAM(currentStocks);
  const marketIndex = await checkLatestMarketTradingDateFromVNDirect(2400);
  const targetMarketDate = marketIndex?.latestMarketDate || getVietnamDateByTradingOffset(0);
  const freshness = inspectDeltaCacheFreshness(currentStocks.length, targetMarketDate, marketIndex);
  const stocksFromRam = buildStocksFromRamDeltaCache(currentStocks);

  return {
    stocks: stocksFromRam,
    latestMarketDate: targetMarketDate,
    latestCachedDate: freshness.latestCachedDate,
    missingDaysEstimate: freshness.missingDaysEstimate,
    needsUpdate: freshness.needsUpdate,
    freshness,
    marketIndex
  };
}

/**
 * KIẾN TRÚC TĂNG TỐC 3 TẦNG KHÔNG CẦN SERVER RIÊNG (Web + GitHub Pages + Android APK):
 * - Tầng 1 (Bulk Board 3 Request ~0.5 giây): Tải bảng giá trực tiếp cả 3 sàn HOSE/HNX/UPCOM (CORS: *).
 *   + Bỏ qua hoàn toàn ~900+ mã thanh khoản = 0 (không gọi API lẻ).
 *   + Ghép thẳng cây nến T0 realtime vào RAM + IndexedDB cho mọi mã đã đủ lịch sử T-1 (< 1 giây toàn thị trường!).
 *   + Tự động phát hiện mã chia cổ tức/tách CP nhờ đối chiếu `basicPrice` vs `lastClose`/`lastAvgPrice` (|Δ| > 0.05).
 * - Tầng 3 (Snapshot EOD tĩnh GitHub Pages ~0.4 giây): Khi máy mới hoặc nghỉ nhiều ngày, tự tải 1 file JSON EOD tĩnh nạp bù tức thì.
 * - Tầng 2 (Selective Gap-Fill 10 Worker): Chỉ gọi `dchart-api` cho riêng nhóm mã CÓ GIAO DỊCH (Vol > 0) còn thiếu >= 2 phiên hoặc có chia tách,
 *   vẫn giữ nguyên cơ chế tạm dừng tức thì nhường 100% băng thông cho Biểu đồ khi người dùng xem/đổi mã.
 */
export async function syncRealMarketDataFromVNDirect(
  currentStocks: StockData[],
  optionsOrCallback?: SyncOptions | ((completed: number, total: number) => void)
): Promise<{
  stocks: StockData[];
  successCount: number;
  liveHttpCount: number;
  fallbackCount: number;
  t0SnapshotCount: number;
  cacheHitCount: number;
  invalidatedRefreshedCount: number;
  activeTradingCount: number;
  skippedZeroVolCount: number;
  bulkBoardMs: number;
  syncStrategy: TurboSyncStrategy;
  lastDate: string;
  updateReason: DeltaSyncUpdateReason;
  updateReasonText: string;
  breakdown: { HOSE: number; HNX: number; UPCOM: number };
  logs: SyncLogItem[];
}> {
  const opts: SyncOptions =
    typeof optionsOrCallback === 'function'
      ? { onProgress: optionsOrCallback }
      : optionsOrCallback || {};

  const mode: SyncScopeMode = opts.mode || 'DELTA_ADJUSTED';
  const batchSize = Math.max(25, opts.batchSize || DEFAULT_SYNC_BATCH_SIZE);
  const fastTimeoutMs = Math.min(2000, opts.timeoutMs || 1800);
  const targetExchanges = opts.targetExchanges || ['HOSE', 'HNX', 'UPCOM'];

  // BƯỚC 1: Nạp Data Cache Cũ từ IndexedDB lên RAM (0ms)
  const { cacheMap } = await hydrateDeltaCacheToRAM(currentStocks);
  const totalUniverse = currentStocks.length;

  // BƯỚC 2: Gọi SONG SONG Tầng 1 (Bảng giá tổng hợp 3 sàn ~0.5s) + VNINDEX Probe (~0.2s)
  const [bulkBoard, marketIndex] = await Promise.all([
    fetchBulkMarketBoardT0(3500),
    checkLatestMarketTradingDateFromVNDirect(2400)
  ]);

  if (marketIndex && opts.onMarketIndexUpdate) {
    opts.onMarketIndexUpdate(marketIndex);
  }

  let lastTradingDate =
    marketIndex?.latestMarketDate || bulkBoard?.marketDate || getVietnamDateByTradingOffset(0);
  if (bulkBoard?.marketDate && bulkBoard.marketDate > lastTradingDate) {
    lastTradingDate = bulkBoard.marketDate;
  }

  let freshness = inspectDeltaCacheFreshness(totalUniverse, lastTradingDate, marketIndex);
  const clock = getVietnamSessionClockInfo();

  const stockBySymbol = new Map<string, StockData>();
  for (const s of currentStocks) {
    stockBySymbol.set(s.symbol, s);
  }

  // TẦNG 3 (Tự động nếu thiếu >= 2 ngày lịch sử hoặc lần đầu mở máy):
  // Thử nạp 1 file EOD Snapshot tĩnh từ GitHub Pages CDN (~0.4s) để bù toàn bộ quá khứ mà không cần gọi hàng trăm request lẻ!
  if (freshness.missingDaysEstimate >= 2 || freshness.realSyncedCount < 250) {
    const eodSnapshot = await fetchStaticEodSnapshotIfNewer(freshness.latestCachedDate, 2200);
    if (eodSnapshot && eodSnapshot.symbols) {
      const snapshotMergedItems: StockDeltaCacheItem[] = [];
      for (const [sym, snapEntry] of Object.entries(eodSnapshot.symbols)) {
        const stock = stockBySymbol.get(sym);
        if (!stock || !Array.isArray(snapEntry?.recentCandles) || snapEntry.recentCandles.length === 0) {
          continue;
        }
        const prevCache = cacheMap.get(sym);
        const candleMap = new Map<string, DeltaHistoricalCandle>();
        if (prevCache && Array.isArray(prevCache.candles)) {
          for (const c of prevCache.candles) {
            candleMap.set(c.date, c);
          }
        }
        for (const c of snapEntry.recentCandles) {
          if (c && c.date && c.close > 0) {
            candleMap.set(c.date, c);
          }
        }
        const merged = Array.from(candleMap.values())
          .sort((a, b) => a.date.localeCompare(b.date))
          .slice(-255);
        if (merged.length >= 20) {
          const { item } = buildDeltaCacheItemFromCandles(sym, stock.exchange, merged);
          snapshotMergedItems.push(item);
        }
      }

      if (snapshotMergedItems.length >= 100) {
        await saveStockDeltaCachesBatch(snapshotMergedItems, {
          lastSyncDate: eodSnapshot.generatedDate,
          liveHttpCount: snapshotMergedItems.length,
          totalStocks: totalUniverse,
          t0SnapshotCount: snapshotMergedItems.length,
          cacheHitCount: snapshotMergedItems.length,
          latestMarketDate: lastTradingDate,
          vnIndexClose: eodSnapshot.vnIndexClose ?? marketIndex?.vnIndexClose,
          vnIndexVolume: eodSnapshot.vnIndexVolume ?? marketIndex?.vnIndexVolume,
          isEndOfDayLocked: false
        });
        freshness = inspectDeltaCacheFreshness(totalUniverse, lastTradingDate, marketIndex);
      }
    }
  }

  let workingStocks = buildStocksFromRamDeltaCache(currentStocks);
  const recentLogs: SyncLogItem[] = [];
  const exchangeDone = { HOSE: 0, HNX: 0, UPCOM: 0 };
  let cacheHitCount = 0;
  let refreshedAdjustedCount = 0;
  let activeTradingCount = 0;
  let skippedZeroVolCount = 0;
  const bulkBoardMs = bulkBoard?.elapsedMs || 0;
  let syncStrategy: TurboSyncStrategy = bulkBoard ? 'BULK_BOARD_INSTANT' : 'DCHART_FALLBACK';

  // Sắp xếp ưu tiên các mã thanh khoản cao nhất hôm nay (từ Bulk Board nếu có, fallback về total_value)
  const sortedSymbols = [...currentStocks]
    .sort((a, b) => {
      const valA = bulkBoard?.quotesBySymbol.get(a.symbol)?.totalValueB ?? a.total_value ?? 0;
      const valB = bulkBoard?.quotesBySymbol.get(b.symbol)?.totalValueB ?? b.total_value ?? 0;
      return valB - valA;
    })
    .filter((s) => {
      if (mode === 'BY_EXCHANGE') return targetExchanges.includes(s.exchange);
      return true;
    })
    .slice(0, mode === 'FAST_200' ? 200 : currentStocks.length)
    .map((s) => s.symbol);

  const symbolsToDeltaUpdate: string[] = [];
  const adjustedRefreshSet = new Set<string>();
  const bulkT0QuoteBySymbol = new Map<string, IntradayT0Quote>();
  const nowTime = new Date().toLocaleTimeString('vi-VN', { hour12: false });

  if (bulkBoard) {
    // =========================================================================
    // TẦNG 1: XỬ LÝ TỨC THÌ TỪ BẢNG GIÁ 3 SÀN (0.5s) + LỌC BỎ MÃ THANH KHOẢN = 0
    // =========================================================================
    const instantT0ItemsToSave: StockDeltaCacheItem[] = [];

    for (const sym of sortedSymbols) {
      const stock = stockBySymbol.get(sym)!;
      const boardQuote = bulkBoard.quotesBySymbol.get(sym);

      // Lọc sạch nhóm mã không có giao dịch (volume = 0) -> bỏ qua hoàn toàn, 0 request lẻ!
      if (!boardQuote || boardQuote.volume <= 0) {
        skippedZeroVolCount++;
        continue;
      }

      activeTradingCount++;
      const t0Quote = bulkQuoteToIntradayT0(boardQuote);
      bulkT0QuoteBySymbol.set(sym, t0Quote);

      const prevCache = cacheMap.get(sym);
      const hasRealHistory = Boolean(
        prevCache && !prevCache.isBaselineSeed && prevCache.candles.length >= 20
      );

      if (hasRealHistory && prevCache) {
        const shouldRollPendingT0ToHistory = Boolean(
          prevCache.pendingT0 &&
            prevCache.pendingT0.date < t0Quote.date &&
            prevCache.pendingT0.date > prevCache.lastSyncDate
        );

        const effectiveT1Date = shouldRollPendingT0ToHistory
          ? prevCache.pendingT0!.date
          : prevCache.lastSyncDate;

        const tradingGap = countTradingDaysBetween(effectiveT1Date, t0Quote.date);

        // Nếu lịch sử quá khứ đã sát tới T-1 (cách hôm nay <= 1 phiên giao dịch, kể cả Thứ 6 -> Thứ 2):
        if (tradingGap <= 1) {
          const cachedRefPrice = shouldRollPendingT0ToHistory
            ? stock.exchange === 'UPCOM'
              ? prevCache.pendingT0!.average || prevCache.pendingT0!.close
              : prevCache.pendingT0!.close
            : stock.exchange === 'UPCOM'
            ? prevCache.lastAvgPrice || prevCache.lastClose
            : prevCache.lastClose;

          const refDiff = Math.abs(t0Quote.basicPrice - cachedRefPrice);

          // Đối chiếu giá tham chiếu hôm nay với giá đóng cửa T-1:
          // Nếu |Δ| <= 0.05 -> Ghép thẳng nến T0 tức thì (0 request dchart-api!)
          if (refDiff <= 0.05) {
            let nextCandles = prevCache.candles;
            let nextLastSyncDate = prevCache.lastSyncDate;
            let nextLastClose = prevCache.lastClose;
            let nextLastAvgPrice = prevCache.lastAvgPrice;

            if (shouldRollPendingT0ToHistory && prevCache.pendingT0) {
              const promotedCandle: DeltaHistoricalCandle = {
                date: prevCache.pendingT0.date,
                open: prevCache.pendingT0.open,
                high: prevCache.pendingT0.high,
                low: prevCache.pendingT0.low,
                close: prevCache.pendingT0.close,
                average: prevCache.pendingT0.average,
                volume: prevCache.pendingT0.volume
              };
              const lastExisting = nextCandles[nextCandles.length - 1];
              if (!lastExisting || lastExisting.date < promotedCandle.date) {
                nextCandles = [...nextCandles, promotedCandle].slice(-250);
              }
              nextLastSyncDate = promotedCandle.date;
              nextLastClose = promotedCandle.close;
              nextLastAvgPrice = promotedCandle.average;
            }

            const oldDisplayedPrice = prevCache.pendingT0?.close || prevCache.lastClose;
            const graftedItem: StockDeltaCacheItem = {
              symbol: sym,
              exchange: stock.exchange,
              lastSyncDate: nextLastSyncDate,
              lastClose: nextLastClose,
              lastAvgPrice: nextLastAvgPrice,
              candles: nextCandles,
              verifiedT0Date: t0Quote.date,
              isBaselineSeed: false,
              pendingT0: {
                date: t0Quote.date,
                open: t0Quote.open,
                high: t0Quote.high,
                low: t0Quote.low,
                close: t0Quote.close,
                average: t0Quote.average,
                volume: t0Quote.volume,
                basicPrice: t0Quote.basicPrice,
                change: t0Quote.change,
                changePct: t0Quote.changePct,
                totalValueB: t0Quote.totalValueB
              }
            };

            instantT0ItemsToSave.push(graftedItem);
            cacheHitCount++;
            exchangeDone[stock.exchange]++;

            if (recentLogs.length < 80) {
              recentLogs.push({
                symbol: sym,
                exchange: stock.exchange,
                oldPrice: oldDisplayedPrice,
                newPrice: t0Quote.close,
                basicPrice: t0Quote.basicPrice,
                cachedRefPrice,
                refDiff: Math.round(refDiff * 1000) / 1000,
                changePct: t0Quote.changePct,
                totalVolume: t0Quote.volume,
                totalValue: t0Quote.totalValueB,
                barsCount: nextCandles.length + 1,
                missingCandlesAdded: shouldRollPendingT0ToHistory ? 1 : 0,
                fromCacheDate: effectiveT1Date,
                toLatestDate: t0Quote.date,
                status: clock.isAfterMarketClose ? 'EOD_FINAL_LOCK' : 'BULK_BOARD_T0',
                timestamp: nowTime
              });
            }
            continue;
          }

          // Nếu |Δ| > 0.05 -> Phát hiện mã chia cổ tức/tách cổ phiếu -> đánh dấu tải lại full 250 phiên đã điều chỉnh!
          adjustedRefreshSet.add(sym);
          symbolsToDeltaUpdate.push(sym);
          continue;
        }
      }

      // Thiếu >= 2 phiên lịch sử quá khứ hoặc lần đầu nạp từ baseline -> đưa vào hàng đợi Tầng 2 (chỉ gồm mã Vol > 0)
      symbolsToDeltaUpdate.push(sym);
    }

    // Ưu tiên đẩy các mã chia tách lên đầu hàng đợi Tầng 2
    if (adjustedRefreshSet.size > 0) {
      symbolsToDeltaUpdate.sort((a, b) => {
        const aAdj = adjustedRefreshSet.has(a) ? 0 : 1;
        const bAdj = adjustedRefreshSet.has(b) ? 0 : 1;
        return aAdj - bAdj;
      });
    }

    syncStrategy =
      symbolsToDeltaUpdate.length === 0 ? 'BULK_BOARD_INSTANT' : 'BULK_PLUS_GAP_FILL';

    // Lưu tức thì toàn bộ các mã đã ghép T0 từ Bảng giá 3 sàn vào RAM + IndexedDB!
    setKnownLatestMarketDate(lastTradingDate);
    if (instantT0ItemsToSave.length > 0 || symbolsToDeltaUpdate.length === 0) {
      const shouldLockInstantEod = clock.isAfterMarketClose && symbolsToDeltaUpdate.length === 0;
      await saveStockDeltaCachesBatch(instantT0ItemsToSave, {
        lastSyncDate: lastTradingDate,
        liveHttpCount: cacheHitCount,
        totalStocks: totalUniverse,
        t0SnapshotCount: activeTradingCount,
        invalidatedRefreshedCount: refreshedAdjustedCount,
        cacheHitCount,
        latestMarketDate: lastTradingDate,
        vnIndexClose: marketIndex?.vnIndexClose,
        vnIndexVolume: marketIndex?.vnIndexVolume,
        isEndOfDayLocked: shouldLockInstantEod,
        activeTradingCount,
        skippedZeroVolCount,
        bulkBoardMs
      });
    }

    // Cập nhật ngay toàn bộ giá T0 mới nhất lên Bộ lọc (< 0.8s sau khi mở app / bấm lọc!)
    workingStocks = buildStocksFromRamDeltaCache(currentStocks, bulkT0QuoteBySymbol);

    const activeTargetCount = Math.max(1, activeTradingCount);
    if (opts.onIncrementalStocksUpdate) {
      opts.onIncrementalStocksUpdate(workingStocks, {
        lastDate: lastTradingDate,
        liveHttpCount: Math.max(cacheHitCount, activeTradingCount),
        processed: cacheHitCount,
        totalTarget: activeTargetCount,
        t0SnapshotCount: activeTradingCount,
        cacheHitCount,
        invalidatedRefreshedCount: refreshedAdjustedCount,
        activeTradingCount,
        skippedZeroVolCount,
        bulkBoardMs
      });
    }

    if (opts.onBatchProgress) {
      opts.onBatchProgress({
        processed: symbolsToDeltaUpdate.length === 0 ? activeTargetCount : cacheHitCount,
        totalTarget: activeTargetCount,
        totalUniverse,
        liveUpdatedCount: Math.max(cacheHitCount, activeTradingCount),
        fallbackCount: 0,
        cacheHitCount,
        invalidatedCount: refreshedAdjustedCount,
        refreshedAdjustedCount,
        t0SnapshotCount: activeTradingCount,
        activeTradingCount,
        skippedZeroVolCount,
        bulkBoardMs,
        syncStrategy,
        batchIndex: 1,
        totalBatches: Math.max(1, Math.ceil(symbolsToDeltaUpdate.length / batchSize)),
        currentBatchSymbols: symbolsToDeltaUpdate.slice(0, 8),
        recentLogs: [...recentLogs],
        exchangeDone: { ...exchangeDone },
        updateReason: freshness.updateReason,
        updateReasonText: freshness.updateReasonText,
        pausedForChartSymbol: null
      });
    }

    // Nếu 100% mã có giao dịch đã ghép T0 trực tiếp xong (< 1 giây) -> KẾT THÚC NGAY!
    if (symbolsToDeltaUpdate.length === 0) {
      const breakdown = getExchangeBreakdown(workingStocks);
      return {
        stocks: workingStocks,
        successCount: workingStocks.length,
        liveHttpCount: cacheHitCount,
        fallbackCount: skippedZeroVolCount,
        t0SnapshotCount: activeTradingCount,
        cacheHitCount,
        invalidatedRefreshedCount: refreshedAdjustedCount,
        activeTradingCount,
        skippedZeroVolCount,
        bulkBoardMs,
        syncStrategy: 'BULK_BOARD_INSTANT',
        lastDate: lastTradingDate,
        updateReason: freshness.updateReason,
        updateReasonText: freshness.updateReasonText,
        breakdown: {
          HOSE: breakdown.HOSE,
          HNX: breakdown.HNX,
          UPCOM: breakdown.UPCOM
        },
        logs: recentLogs
      };
    }
  } else {
    // =========================================================================
    // FALLBACK (Chỉ chạy nếu cả 3 cổng bảng giá tổng hợp không phản hồi)
    // =========================================================================
    const requireGlobalT0Refresh =
      opts.forceManualSync ||
      mode === 'INTRADAY_T0_ONLY' ||
      freshness.updateReason === 'INTRADAY_PRICE_VOL_CHANGE' ||
      freshness.updateReason === 'INTRADAY_TIME_ELAPSED' ||
      freshness.updateReason === 'EOD_FINAL_CLOSE_CHECK';

    for (const sym of sortedSymbols) {
      const stock = stockBySymbol.get(sym)!;
      const cached = cacheMap.get(sym);

      if (!cached || cached.candles.length < 20 || cached.isBaselineSeed) {
        symbolsToDeltaUpdate.push(sym);
        continue;
      }

      const effectiveDate = getItemEffectiveDate(cached);
      if (effectiveDate < lastTradingDate || requireGlobalT0Refresh) {
        symbolsToDeltaUpdate.push(sym);
        continue;
      }

      cacheHitCount++;
      exchangeDone[stock.exchange]++;
    }
    activeTradingCount = sortedSymbols.length;
  }

  // ===========================================================================
  // TẦNG 2: SELECTIVE GAP-FILL & SPLIT REFRESH (10 WORKERS SONG SONG)
  // Chỉ chạy cho đúng nhóm mã CÓ GIAO DỊCH (Vol > 0) bị thiếu >= 2 phiên hoặc có chia tách
  // Luôn tôn trọng Preemptive Priority của Biểu đồ Kỹ thuật (tạm dừng tức thì khi xem mã!)
  // ===========================================================================
  const totalToProcess = symbolsToDeltaUpdate.length;
  const totalTargetCount = Math.max(1, activeTradingCount || sortedSymbols.length);
  const totalBatches = Math.max(1, Math.ceil(totalToProcess / batchSize));
  const toSec = Math.floor(Date.now() / 1000);
  const fromSec380d = toSec - 380 * 86400;
  const baseAlreadyDone = cacheHitCount;

  if (totalToProcess > 0) {
    for (let b = 0; b < totalToProcess; b += batchSize) {
      if (opts.shouldAbort && opts.shouldAbort()) {
        break;
      }

      const batchSymbols = symbolsToDeltaUpdate.slice(b, b + batchSize);
      const batchIndex = Math.floor(b / batchSize) + 1;
      const batchCacheToSave: StockDeltaCacheItem[] = [];
      const batchTime = new Date().toLocaleTimeString('vi-VN', { hour12: false });

      if (isChartPriorityActive()) {
        if (opts.onBatchProgress) {
          const totalSyncedNow = cacheHitCount + refreshedAdjustedCount;
          const processedNow = Math.min(totalTargetCount, baseAlreadyDone + b);
          opts.onBatchProgress({
            processed: processedNow,
            totalTarget: totalTargetCount,
            totalUniverse,
            liveUpdatedCount: totalSyncedNow,
            fallbackCount: Math.max(0, processedNow - totalSyncedNow),
            cacheHitCount,
            invalidatedCount: refreshedAdjustedCount,
            refreshedAdjustedCount,
            t0SnapshotCount: activeTradingCount,
            activeTradingCount,
            skippedZeroVolCount,
            bulkBoardMs,
            syncStrategy,
            batchIndex,
            totalBatches,
            currentBatchSymbols: batchSymbols,
            recentLogs: [...recentLogs],
            exchangeDone: { ...exchangeDone },
            updateReason: freshness.updateReason,
            updateReasonText: freshness.updateReasonText,
            pausedForChartSymbol: getActiveChartPrioritySymbol()
          });
        }
        await waitForChartPriorityIdle(opts.shouldAbort);
        if (opts.shouldAbort && opts.shouldAbort()) {
          break;
        }
      }

      // Pool 10 worker tốc độ cao (retry=2, timeout=1.6-1.8s), tạm dừng tức thì khi Biểu đồ ưu tiên tải 1 mã
      let nextSymIdx = 0;
      const BATCH_WORKER_CONCURRENCY = 10;
      const processOneSymbol = async (sym: string): Promise<void> => {
        if (opts.shouldAbort && opts.shouldAbort()) return;

        if (isChartPriorityActive()) {
          if (opts.onBatchProgress) {
            const totalSyncedNow = cacheHitCount + refreshedAdjustedCount;
            const processedNow = Math.min(totalTargetCount, baseAlreadyDone + b + nextSymIdx);
            opts.onBatchProgress({
              processed: processedNow,
              totalTarget: totalTargetCount,
              totalUniverse,
              liveUpdatedCount: totalSyncedNow,
              fallbackCount: Math.max(0, processedNow - totalSyncedNow),
              cacheHitCount,
              invalidatedCount: refreshedAdjustedCount,
              refreshedAdjustedCount,
              t0SnapshotCount: activeTradingCount,
              activeTradingCount,
              skippedZeroVolCount,
              bulkBoardMs,
              syncStrategy,
              batchIndex,
              totalBatches,
              currentBatchSymbols: batchSymbols,
              recentLogs: [...recentLogs],
              exchangeDone: { ...exchangeDone },
              updateReason: freshness.updateReason,
              updateReasonText: freshness.updateReasonText,
              pausedForChartSymbol: getActiveChartPrioritySymbol()
            });
          }
          await waitForChartPriorityIdle(opts.shouldAbort);
          if (opts.shouldAbort && opts.shouldAbort()) return;
        }

        const stock = stockBySymbol.get(sym)!;
        const prevCache = cacheMap.get(sym);
        const liveT0Quote = bulkT0QuoteBySymbol.get(sym);

        // Nếu mã này VỪA ĐƯỢC Biểu đồ ưu tiên tải dữ liệu Realtime trong vòng 90 giây qua -> tái sử dụng luôn!
        if (
          wasRecentlySyncedByChart(sym, 90_000) &&
          prevCache &&
          !prevCache.isBaselineSeed &&
          prevCache.pendingT0
        ) {
          cacheHitCount++;
          exchangeDone[stock.exchange]++;
          return;
        }

        // Nếu mã bị đánh dấu chia tách/cổ tức từ Bảng giá 3 sàn HOẶC chưa có lịch sử tối thiểu -> tải thẳng 250 phiên đã điều chỉnh!
        if (adjustedRefreshSet.has(sym) || !prevCache || prevCache.candles.length < 20) {
          const fullCandles = await fetchVNDirectDChartCandles(
            sym,
            fromSec380d,
            toSec,
            fastTimeoutMs + 400,
            20,
            2
          );
          if (fullCandles && fullCandles.length >= 20) {
            const { item: newItem, latestDate } = buildDeltaCacheItemFromCandles(
              sym,
              stock.exchange,
              fullCandles,
              liveT0Quote
            );
            if (latestDate > lastTradingDate) {
              lastTradingDate = latestDate;
            }
            batchCacheToSave.push(newItem);
            refreshedAdjustedCount++;
            exchangeDone[stock.exchange]++;

            const pT0 = newItem.pendingT0!;
            recentLogs.unshift({
              symbol: sym,
              exchange: stock.exchange,
              oldPrice: prevCache?.pendingT0?.close || prevCache?.lastClose || stock.price,
              newPrice: pT0.close,
              basicPrice: pT0.basicPrice ?? newItem.lastClose,
              cachedRefPrice:
                stock.exchange === 'UPCOM' ? prevCache?.lastAvgPrice : prevCache?.lastClose,
              refDiff: liveT0Quote && prevCache ? Math.round(Math.abs(liveT0Quote.basicPrice - prevCache.lastClose) * 100) / 100 : 0,
              changePct: pT0.changePct ?? 0,
              totalVolume: pT0.volume,
              totalValue: pT0.totalValueB ?? 0,
              barsCount: newItem.candles.length + 1,
              missingCandlesAdded: fullCandles.length,
              fromCacheDate: prevCache?.lastSyncDate || EMBEDDED_BASELINE_DATE,
              toLatestDate: latestDate,
              status: 'ADJUSTED_REFRESH',
              timestamp: batchTime
            });
          } else {
            exchangeDone[stock.exchange]++;
          }
          return;
        }

        // Chỉ tải cửa sổ ngắn phần ngày còn thiếu từ anchorDate - 4 ngày đến hiện tại
        const anchorDate = prevCache.lastSyncDate || EMBEDDED_BASELINE_DATE;
        const anchorSec = dateStrToUnixSec(anchorDate);
        const deltaFromSec = Math.max(
          fromSec380d,
          Math.min(toSec - 7 * 86400, anchorSec - 4 * 86400)
        );

        const missingOrT0Candles = await fetchVNDirectDChartCandles(
          sym,
          deltaFromSec,
          toSec,
          fastTimeoutMs,
          1,
          2
        );

        if (!missingOrT0Candles || missingOrT0Candles.length === 0) {
          exchangeDone[stock.exchange]++;
          return;
        }

        let junctionCandle: DeltaHistoricalCandle | undefined;
        for (const c of missingOrT0Candles) {
          if (c.date <= anchorDate) {
            junctionCandle = c;
          } else {
            break;
          }
        }

        const cachedAnchorRef =
          stock.exchange === 'UPCOM'
            ? prevCache.lastAvgPrice || prevCache.lastClose
            : prevCache.lastClose;
        const vndAnchorRef = junctionCandle
          ? stock.exchange === 'UPCOM'
            ? junctionCandle.average || junctionCandle.close
            : junctionCandle.close
          : cachedAnchorRef;

        const junctionDiff = Math.abs(vndAnchorRef - cachedAnchorRef);
        const prevEffectiveDate = getItemEffectiveDate(prevCache);
        const oldDisplayedPrice = prevCache.pendingT0?.close || prevCache.lastClose;

        if (junctionDiff <= 0.05) {
          const candleMap = new Map<string, DeltaHistoricalCandle>();
          for (const c of prevCache.candles) {
            candleMap.set(c.date, c);
          }
          let addedCount = 0;
          for (const c of missingOrT0Candles) {
            if (!candleMap.has(c.date) && c.date > prevEffectiveDate) {
              addedCount++;
            }
            candleMap.set(c.date, c);
          }

          const mergedCandles = Array.from(candleMap.values()).sort((a, b) =>
            a.date.localeCompare(b.date)
          );
          const { item: updatedItem, latestDate } = buildDeltaCacheItemFromCandles(
            sym,
            stock.exchange,
            mergedCandles,
            liveT0Quote
          );

          if (latestDate > lastTradingDate) {
            lastTradingDate = latestDate;
          }

          batchCacheToSave.push(updatedItem);
          cacheHitCount++;
          exchangeDone[stock.exchange]++;

          const pT0 = updatedItem.pendingT0!;
          const logStatus: SyncLogItem['status'] =
            freshness.updateReason === 'EOD_FINAL_CLOSE_CHECK'
              ? 'EOD_FINAL_LOCK'
              : prevEffectiveDate === latestDate && !prevCache.isBaselineSeed
              ? 'INTRADAY_T0_REFRESH'
              : 'T0_CACHE_HIT';

          recentLogs.unshift({
            symbol: sym,
            exchange: stock.exchange,
            oldPrice: oldDisplayedPrice,
            newPrice: pT0.close,
            basicPrice: pT0.basicPrice ?? updatedItem.lastClose,
            cachedRefPrice: cachedAnchorRef,
            refDiff: Math.round(junctionDiff * 1000) / 1000,
            changePct: pT0.changePct ?? 0,
            totalVolume: pT0.volume,
            totalValue: pT0.totalValueB ?? 0,
            barsCount: updatedItem.candles.length + 1,
            missingCandlesAdded: addedCount,
            fromCacheDate: prevCache.isBaselineSeed ? anchorDate : prevEffectiveDate,
            toLatestDate: latestDate,
            status: logStatus,
            timestamp: batchTime
          });
          return;
        }

        // Chênh lệch điểm nối > 0.05 -> Tải lại 250 phiên lịch sử đã điều chỉnh cho riêng mã này
        const fullAdjustedCandles = await fetchVNDirectDChartCandles(
          sym,
          fromSec380d,
          toSec,
          fastTimeoutMs + 400,
          20,
          2
        );

        if (fullAdjustedCandles && fullAdjustedCandles.length >= 20) {
          const { item: newItem, latestDate } = buildDeltaCacheItemFromCandles(
            sym,
            stock.exchange,
            fullAdjustedCandles,
            liveT0Quote
          );
          if (latestDate > lastTradingDate) {
            lastTradingDate = latestDate;
          }

          batchCacheToSave.push(newItem);
          refreshedAdjustedCount++;
          exchangeDone[stock.exchange]++;

          const pT0 = newItem.pendingT0!;
          recentLogs.unshift({
            symbol: sym,
            exchange: stock.exchange,
            oldPrice: oldDisplayedPrice,
            newPrice: pT0.close,
            basicPrice: pT0.basicPrice ?? newItem.lastClose,
            cachedRefPrice: cachedAnchorRef,
            refDiff: Math.round(junctionDiff * 100) / 100,
            changePct: pT0.changePct ?? 0,
            totalVolume: pT0.volume,
            totalValue: pT0.totalValueB ?? 0,
            barsCount: newItem.candles.length + 1,
            missingCandlesAdded: fullAdjustedCandles.length,
            fromCacheDate: anchorDate,
            toLatestDate: latestDate,
            status: 'ADJUSTED_REFRESH',
            timestamp: batchTime
          });
        } else {
          exchangeDone[stock.exchange]++;
        }
      };

      const workerCount = Math.min(BATCH_WORKER_CONCURRENCY, batchSymbols.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (true) {
            if (opts.shouldAbort && opts.shouldAbort()) break;
            const idx = nextSymIdx++;
            if (idx >= batchSymbols.length) break;
            await processOneSymbol(batchSymbols[idx]);
          }
        })
      );

      if (recentLogs.length > 120) {
        recentLogs.length = 120;
      }

      const processedInLoop = Math.min(totalToProcess, b + batchSymbols.length);
      const totalSyncedSoFar = cacheHitCount + refreshedAdjustedCount;
      const progressProcessed = Math.min(totalTargetCount, baseAlreadyDone + processedInLoop);
      const isLastBatch = processedInLoop >= totalToProcess;

      if (batchCacheToSave.length > 0) {
        setKnownLatestMarketDate(lastTradingDate);
        const shouldLockEod = clock.isAfterMarketClose && isLastBatch;
        await saveStockDeltaCachesBatch(batchCacheToSave, {
          lastSyncDate: lastTradingDate,
          liveHttpCount: totalSyncedSoFar,
          totalStocks: totalUniverse,
          t0SnapshotCount: activeTradingCount || totalSyncedSoFar,
          invalidatedRefreshedCount: refreshedAdjustedCount,
          cacheHitCount,
          latestMarketDate: lastTradingDate,
          vnIndexClose: marketIndex?.vnIndexClose,
          vnIndexVolume: marketIndex?.vnIndexVolume,
          isEndOfDayLocked: shouldLockEod,
          activeTradingCount,
          skippedZeroVolCount,
          bulkBoardMs
        });
      }

      workingStocks = buildStocksFromRamDeltaCache(
        currentStocks,
        bulkT0QuoteBySymbol.size > 0 ? bulkT0QuoteBySymbol : undefined
      );

      if (opts.onProgress) {
        opts.onProgress(progressProcessed, totalTargetCount);
      }
      if (opts.onBatchProgress) {
        opts.onBatchProgress({
          processed: progressProcessed,
          totalTarget: totalTargetCount,
          totalUniverse,
          liveUpdatedCount: totalSyncedSoFar,
          fallbackCount: Math.max(0, progressProcessed - totalSyncedSoFar),
          cacheHitCount,
          invalidatedCount: refreshedAdjustedCount,
          refreshedAdjustedCount,
          t0SnapshotCount: activeTradingCount || totalSyncedSoFar,
          activeTradingCount,
          skippedZeroVolCount,
          bulkBoardMs,
          syncStrategy,
          batchIndex,
          totalBatches,
          currentBatchSymbols: batchSymbols,
          recentLogs: [...recentLogs],
          exchangeDone: { ...exchangeDone },
          updateReason: freshness.updateReason,
          updateReasonText: freshness.updateReasonText,
          pausedForChartSymbol: null
        });
      }

      if (opts.onIncrementalStocksUpdate && batchCacheToSave.length > 0) {
        opts.onIncrementalStocksUpdate(workingStocks, {
          lastDate: lastTradingDate,
          liveHttpCount: totalSyncedSoFar,
          processed: progressProcessed,
          totalTarget: totalTargetCount,
          t0SnapshotCount: activeTradingCount || totalSyncedSoFar,
          cacheHitCount,
          invalidatedRefreshedCount: refreshedAdjustedCount,
          activeTradingCount,
          skippedZeroVolCount,
          bulkBoardMs
        });
      }
    }
  }

  const breakdown = getExchangeBreakdown(workingStocks);
  const totalLive = cacheHitCount + refreshedAdjustedCount;

  return {
    stocks: workingStocks,
    successCount: workingStocks.length,
    liveHttpCount: totalLive,
    fallbackCount: Math.max(0, totalTargetCount - totalLive),
    t0SnapshotCount: activeTradingCount || totalLive,
    cacheHitCount,
    invalidatedRefreshedCount: refreshedAdjustedCount,
    activeTradingCount,
    skippedZeroVolCount,
    bulkBoardMs,
    syncStrategy,
    lastDate: lastTradingDate,
    updateReason: freshness.updateReason,
    updateReasonText: freshness.updateReasonText,
    breakdown: {
      HOSE: breakdown.HOSE,
      HNX: breakdown.HNX,
      UPCOM: breakdown.UPCOM
    },
    logs: recentLogs
  };
}

export { inspectDeltaCacheFreshness };
