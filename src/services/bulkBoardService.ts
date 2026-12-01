import { ExchangeType, getVietnamTodayDateStr } from '../types/screener';
import { DeltaHistoricalCandle } from './marketCacheStorage';

export interface BulkBoardQuote {
  symbol: string;
  exchange: ExchangeType;
  date: string; // YYYY-MM-DD
  timeStr: string; // HH:mm
  basicPrice: number; // Giá tham chiếu hôm nay (dùng đối chiếu chia tách/cổ tức |Δ| > 0.05)
  ceilPrice: number;
  floorPrice: number;
  open: number;
  high: number;
  low: number;
  close: number; // Giá khớp gần nhất (T0)
  average: number;
  change: number;
  changePct: number;
  volume: number; // Tổng khối lượng khớp lệnh T0
  totalValueB: number; // Giá trị GD ước tính (Tỷ VNĐ)
}

export interface BulkMarketBoardResult {
  quotesBySymbol: Map<string, BulkBoardQuote>;
  activeSymbols: Set<string>;
  zeroVolumeSymbols: Set<string>;
  marketDate: string;
  marketTimeStr: string;
  elapsedMs: number;
  totalBoardCount: number;
  activeCount: number;
  skippedZeroVolCount: number;
  exchangeActiveBreakdown: { HOSE: number; HNX: number; UPCOM: number };
}

export interface StaticEodSnapshotSymbolEntry {
  lastSyncDate: string;
  lastClose: number;
  lastAvgPrice: number;
  recentCandles: DeltaHistoricalCandle[];
}

export interface StaticEodSnapshotPayload {
  generatedDate: string;
  generatedAt: string;
  vnIndexClose?: number;
  vnIndexVolume?: number;
  symbols: Record<string, StaticEodSnapshotSymbolEntry>;
}

const BOARD_CENTERS: Array<{ exchange: ExchangeType; centerId: number }> = [
  { exchange: 'HOSE', centerId: 1 },
  { exchange: 'HNX', centerId: 2 },
  { exchange: 'UPCOM', centerId: 9 }
];

function normalizeBoardPrice(val: any, fallback = 0): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  const normalized = num > 1000 ? num / 1000 : num;
  return Math.round(normalized * 100) / 100;
}

/**
 * Parse chuỗi thời gian bảng giá (vd: "10:53 01/12/2026" hoặc "15:00 30/11/2026")
 * về chuẩn { date: "YYYY-MM-DD", timeStr: "HH:mm" }
 */
function parseBoardTimestamp(rawTime: any): { date: string; timeStr: string } {
  const fallbackDate = getVietnamTodayDateStr();
  if (typeof rawTime !== 'string') {
    return { date: fallbackDate, timeStr: '' };
  }
  const m = rawTime.trim().match(/(\d{1,2}:\d{2})\s+(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) {
    return { date: fallbackDate, timeStr: '' };
  }
  const timeStr = m[1];
  const dd = m[2].padStart(2, '0');
  const mm = m[3].padStart(2, '0');
  const yyyy = m[4];
  return {
    date: `${yyyy}-${mm}-${dd}`,
    timeStr
  };
}

async function fetchExchangeBulkBoard(
  exchange: ExchangeType,
  centerId: number,
  timeoutMs: number
): Promise<BulkBoardQuote[]> {
  const url = `https://banggia.cafef.vn/stockhandler.ashx?center=${centerId}&_t=${Date.now() % 100000}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return [];
    const data = await res.json();
    if (!Array.isArray(data)) return [];

    const quotes: BulkBoardQuote[] = [];
    for (const row of data) {
      const sym = typeof row?.a === 'string' ? row.a.trim().toUpperCase() : '';
      if (!sym || sym.length > 10) continue;

      const basicPrice = normalizeBoardPrice(row.b, 0);
      const ceilPrice = normalizeBoardPrice(row.c, basicPrice);
      const floorPrice = normalizeBoardPrice(row.d, basicPrice);
      const lastPrice = normalizeBoardPrice(row.l, 0);
      const volume = Math.max(0, Math.round(Number(row.totalvolume ?? row.n ?? 0)));

      // Giá đóng cửa/khớp hiện tại: ưu tiên giá khớp (l), nếu chưa khớp dùng giá tham chiếu (b)
      const close = lastPrice > 0 ? lastPrice : basicPrice;
      if (close <= 0) continue;

      const rawHigh = normalizeBoardPrice(row.v, 0);
      const rawLow = normalizeBoardPrice(row.w, 0);
      const high = rawHigh > 0 ? Math.max(rawHigh, close) : close;
      const low = rawLow > 0 ? Math.min(rawLow, close) : close;
      const openBase = basicPrice > 0 ? basicPrice : close;
      const open = Math.round(Math.min(high, Math.max(low, openBase)) * 100) / 100;
      const average = Math.round(((open + high + low + close) / 4) * 100) / 100;

      const change =
        basicPrice > 0
          ? Math.round((close - basicPrice) * 100) / 100
          : Math.round(Number(row.k || 0) * 100) / 100;
      const changePct =
        basicPrice > 0
          ? Math.round(((close - basicPrice) / basicPrice) * 10000) / 100
          : 0;
      const totalValueB = Math.round(((volume * close * 1000) / 1e9) * 10) / 10;

      const { date, timeStr } = parseBoardTimestamp(row.Time);

      quotes.push({
        symbol: sym,
        exchange,
        date,
        timeStr,
        basicPrice: basicPrice || close,
        ceilPrice,
        floorPrice,
        open,
        high,
        low,
        close,
        average,
        change,
        changePct,
        volume,
        totalValueB
      });
    }

    return quotes;
  } catch {
    clearTimeout(timer);
    return [];
  }
}

/**
 * TẦNG 1 — TẢI BẢNG GIÁ TỔNG HỢP TOÀN THỊ TRƯỜNG CHỈ VỚI 3 REQUEST SONG SONG (~0.5 GIÂY):
 * - Gọi đồng thời 3 sàn HOSE (center=1), HNX (center=2), UPCOM (center=9) — hỗ trợ sẵn CORS: *
 * - Hoạt động trực tiếp trên Web, GitHub Pages và Android APK (0 server trung gian).
 * - Tự động phân tách ngay danh sách mã CÓ GIAO DỊCH (volume > 0) và mã THANH KHOẢN = 0.
 */
export async function fetchBulkMarketBoardT0(
  timeoutMs = 3500
): Promise<BulkMarketBoardResult | null> {
  const startedAt = Date.now();
  const results = await Promise.all(
    BOARD_CENTERS.map((c) => fetchExchangeBulkBoard(c.exchange, c.centerId, timeoutMs))
  );

  const quotesBySymbol = new Map<string, BulkBoardQuote>();
  const activeSymbols = new Set<string>();
  const zeroVolumeSymbols = new Set<string>();
  const exchangeActiveBreakdown = { HOSE: 0, HNX: 0, UPCOM: 0 };

  let latestDate = '';
  let latestTimeStr = '';

  for (const list of results) {
    for (const q of list) {
      quotesBySymbol.set(q.symbol, q);
      if (q.date > latestDate) {
        latestDate = q.date;
        latestTimeStr = q.timeStr;
      } else if (q.date === latestDate && q.timeStr > latestTimeStr) {
        latestTimeStr = q.timeStr;
      }

      if (q.volume > 0) {
        activeSymbols.add(q.symbol);
        exchangeActiveBreakdown[q.exchange]++;
      } else {
        zeroVolumeSymbols.add(q.symbol);
      }
    }
  }

  if (quotesBySymbol.size < 100) {
    return null;
  }

  return {
    quotesBySymbol,
    activeSymbols,
    zeroVolumeSymbols,
    marketDate: latestDate || getVietnamTodayDateStr(),
    marketTimeStr: latestTimeStr,
    elapsedMs: Date.now() - startedAt,
    totalBoardCount: quotesBySymbol.size,
    activeCount: activeSymbols.size,
    skippedZeroVolCount: zeroVolumeSymbols.size,
    exchangeActiveBreakdown
  };
}

/**
 * TẦNG 3 (Tùy chọn tự động): Tải 1 file Snapshot EOD tĩnh từ GitHub Pages CDN
 * nếu thiết bị đang thiếu nhiều ngày lịch sử quá khứ (giúp nạp bù toàn thị trường trong ~0.4 giây).
 */
export async function fetchStaticEodSnapshotIfNewer(
  currentCachedDate: string,
  timeoutMs = 2400
): Promise<StaticEodSnapshotPayload | null> {
  const candidateUrls = [
    './data/eod-snapshot.json',
    'https://thahnamng-art.github.io/Filter-stock-vnindex-/data/eod-snapshot.json'
  ];

  for (const baseUrl of candidateUrls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const url = `${baseUrl}?_d=${getVietnamTodayDateStr()}`;
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) continue;
      const payload = (await res.json()) as StaticEodSnapshotPayload;
      if (
        payload &&
        typeof payload.generatedDate === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(payload.generatedDate) &&
        payload.generatedDate > currentCachedDate &&
        payload.symbols &&
        Object.keys(payload.symbols).length >= 100
      ) {
        return payload;
      }
    } catch {
      clearTimeout(timer);
    }
  }
  return null;
}
