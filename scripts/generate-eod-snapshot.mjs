import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Layer 3 — Free GitHub Actions EOD Snapshot Generator (Zero external dependencies, Node 20+ native fetch)
 * Chạy lúc 15:30 giờ VN (Thứ 2 - Thứ 6) để tổng hợp 1 file tĩnh `public/data/eod-snapshot.json`
 * cho toàn bộ nhóm mã có giao dịch (volume > 0), giúp máy mới hoặc máy nghỉ nhiều ngày
 * tải bù dữ liệu lịch sử chỉ với 1 HTTP request duy nhất (~0.4 giây) trên Web, GitHub Pages & Android APK.
 */

const BOARD_CENTERS = [
  { exchange: 'HOSE', centerId: 1 },
  { exchange: 'HNX', centerId: 2 },
  { exchange: 'UPCOM', centerId: 9 }
];

const CONCURRENCY = 12;
const OUTPUT_PATH = path.resolve(process.cwd(), 'public/data/eod-snapshot.json');

function normalizePrice(val, fallback = 0) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  const normalized = num > 1000 ? num / 1000 : num;
  return Math.round(normalized * 100) / 100;
}

function getVietnamDateStr() {
  const vnDate = new Date(Date.now() + 7 * 3600 * 1000);
  return vnDate.toISOString().slice(0, 10);
}

async function fetchJsonWithRetry(url, timeoutMs = 4500, retries = 3) {
  for (let attempt = 0; attempt < retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const sep = url.includes('?') ? '&' : '?';
      const targetUrl =
        attempt === 0 ? url : `${url}${sep}_r=${attempt}_${Date.now() % 10000}`;
      const res = await fetch(targetUrl, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) continue;
      const text = (await res.text()).trim();
      if (!text || (!text.startsWith('{') && !text.startsWith('['))) continue;
      return JSON.parse(text);
    } catch {
      clearTimeout(timer);
    }
  }
  return null;
}

async function fetchActiveSymbolsFromBulkBoard() {
  const activeSymbols = new Set();
  let totalRows = 0;

  const boards = await Promise.all(
    BOARD_CENTERS.map(async ({ exchange, centerId }) => {
      const url = `https://banggia.cafef.vn/stockhandler.ashx?center=${centerId}&_t=${Date.now() % 100000}`;
      const data = await fetchJsonWithRetry(url, 6000, 3);
      return { exchange, data: Array.isArray(data) ? data : [] };
    })
  );

  for (const { data } of boards) {
    for (const row of data) {
      const sym = typeof row?.a === 'string' ? row.a.trim().toUpperCase() : '';
      if (!sym || sym.length > 10) continue;
      totalRows++;
      const volume = Math.max(0, Math.round(Number(row.totalvolume ?? row.n ?? 0)));
      if (volume > 0) {
        activeSymbols.add(sym);
      }
    }
  }

  return {
    activeSymbols: Array.from(activeSymbols),
    totalRows
  };
}

async function fetchRecentCandles(symbol, fromSec, toSec) {
  const url = `https://dchart-api.vndirect.com.vn/dchart/history?resolution=D&symbol=${encodeURIComponent(
    symbol
  )}&from=${fromSec}&to=${toSec}`;
  const data = await fetchJsonWithRetry(url, 3200, 3);
  if (!data || data.s !== 'ok' || !Array.isArray(data.c) || data.c.length === 0) {
    return null;
  }

  const candles = [];
  for (let i = 0; i < data.c.length; i++) {
    const close = normalizePrice(data.c[i]);
    if (close <= 0) continue;
    const open = normalizePrice(data.o?.[i], close);
    const high = normalizePrice(data.h?.[i], Math.max(open, close));
    const low = normalizePrice(data.l?.[i], Math.min(open, close));
    const average = Math.round(((open + high + low + close) / 4) * 100) / 100;
    const volume = Math.max(0, Math.round(Number(data.v?.[i] ?? 0)));
    const ts = Number(data.t?.[i] ?? 0);
    if (ts <= 0) continue;
    const date = new Date((ts + 7 * 3600) * 1000).toISOString().slice(0, 10);
    candles.push({ date, open, high, low, close, average, volume });
  }

  return candles.length > 0 ? candles : null;
}

async function main() {
  const startedAt = Date.now();
  console.log('[EOD Snapshot] Fetching active symbols from 3 exchanges (HOSE, HNX, UPCOM)...');

  const { activeSymbols, totalRows } = await fetchActiveSymbolsFromBulkBoard();
  console.log(
    `[EOD Snapshot] Board total: ${totalRows} symbols | Active (volume > 0): ${activeSymbols.length} symbols`
  );

  if (activeSymbols.length < 50) {
    throw new Error(`Too few active symbols (${activeSymbols.length}); aborting snapshot generation.`);
  }

  const toSec = Math.floor(Date.now() / 1000);
  // Lấy 35 ngày lịch (~23-25 phiên giao dịch gần nhất) để bù nhanh cho người dùng nghỉ dài ngày
  const fromSec = toSec - 35 * 86400;

  const vnIndexCandles = await fetchRecentCandles('VNINDEX', toSec - 15 * 86400, toSec);
  const lastVnIndex = vnIndexCandles?.[vnIndexCandles.length - 1] || null;
  const generatedDate = lastVnIndex?.date || getVietnamDateStr();

  const symbolsMap = {};
  let cursor = 0;
  let successCount = 0;

  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= activeSymbols.length) break;
      const sym = activeSymbols[idx];
      const candles = await fetchRecentCandles(sym, fromSec, toSec);
      if (candles && candles.length > 0) {
        const last = candles[candles.length - 1];
        symbolsMap[sym] = {
          lastSyncDate: last.date,
          lastClose: last.close,
          lastAvgPrice: last.average,
          recentCandles: candles
        };
        successCount++;
      }
    }
  });

  await Promise.all(workers);

  const payload = {
    generatedDate,
    generatedAt: new Date().toISOString(),
    vnIndexClose: lastVnIndex?.close,
    vnIndexVolume: lastVnIndex?.volume,
    symbols: symbolsMap
  };

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  const serialized = JSON.stringify(payload);
  await fs.writeFile(OUTPUT_PATH, serialized, 'utf8');

  const sizeKb = Math.round(Buffer.byteLength(serialized, 'utf8') / 1024);
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `[EOD Snapshot] Done in ${elapsedSec}s! Saved ${successCount}/${activeSymbols.length} active symbols for ${generatedDate} (${sizeKb} KB) -> ${OUTPUT_PATH}`
  );
}

main().catch((err) => {
  console.error('[EOD Snapshot] Fatal error:', err);
  process.exit(1);
});
