import React, { useState, useMemo } from 'react';
import {
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Search,
  Eye,
  ChevronDown,
  LayoutList,
  Table2,
  X
} from 'lucide-react';
import { StockData, ExchangeType } from '../types/screener';

interface ScreenerTableProps {
  stocks: StockData[];
  totalUniverseCount?: number;
  onSelectStock: (stock: StockData) => void;
  isLoading?: boolean;
  isCompactMobile?: boolean;
}

type SortField =
  | 'symbol'
  | 'price'
  | 'change_pct'
  | 'total_volume'
  | 'total_value'
  | 'rs_52w'
  | 'rs_1m'
  | 'rsi_14'
  | 'mcdx_banker'
  | 'volume_spike_ratio'
  | 'eps';

const MOBILE_SORT_OPTIONS: Array<{ field: SortField; label: string }> = [
  { field: 'total_value', label: 'GTGD' },
  { field: 'mcdx_banker', label: 'Banker' },
  { field: 'change_pct', label: '+/- %' },
  { field: 'rs_52w', label: 'RS 52w' },
  { field: 'volume_spike_ratio', label: 'Đột biến KL' }
];

function getBankerTone(banker: number): { text: string; bar: string } {
  if (banker >= 75) {
    return { text: 'text-fuchsia-400', bar: 'bg-fuchsia-500' };
  }
  if (banker >= 50) {
    return { text: 'text-cyan-400', bar: 'bg-cyan-400' };
  }
  if (banker >= 25) {
    return { text: 'text-emerald-400', bar: 'bg-emerald-500' };
  }
  return { text: 'text-slate-400', bar: 'bg-slate-600' };
}

export const ScreenerTable: React.FC<ScreenerTableProps> = ({
  stocks,
  totalUniverseCount = 1626,
  onSelectStock,
  isCompactMobile = false
}) => {
  const [sortField, setSortField] = useState<SortField>('total_value');
  const [sortAsc, setSortAsc] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [exchangeTab, setExchangeTab] = useState<'ALL' | ExchangeType>('ALL');
  const [displayLimit, setDisplayLimit] = useState<number>(80);
  const [layoutMode, setLayoutMode] = useState<'CARDS' | 'TABLE'>(
    isCompactMobile ? 'CARDS' : 'TABLE'
  );

  const effectiveLayout = isCompactMobile ? layoutMode : 'TABLE';

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortAsc(!sortAsc);
    } else {
      setSortField(field);
      setSortAsc(false);
    }
  };

  // Exchange counts among matched stocks
  const exchangeCounts = useMemo(() => {
    let hose = 0;
    let hnx = 0;
    let upcom = 0;
    for (const s of stocks) {
      if (s.exchange === 'HOSE') hose++;
      else if (s.exchange === 'HNX') hnx++;
      else upcom++;
    }
    return { ALL: stocks.length, HOSE: hose, HNX: hnx, UPCOM: upcom };
  }, [stocks]);

  const filteredStocks = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    return stocks.filter((s) => {
      if (exchangeTab !== 'ALL' && s.exchange !== exchangeTab) return false;
      if (!q) return true;
      return (
        s.symbol.includes(q) ||
        s.name.toUpperCase().includes(q) ||
        s.industry.toUpperCase().includes(q)
      );
    });
  }, [stocks, searchQuery, exchangeTab]);

  const sortedStocks = useMemo(() => {
    return [...filteredStocks].sort((a, b) => {
      const aVal = a[sortField] ?? 0;
      const bVal = b[sortField] ?? 0;

      if (typeof aVal === 'string') {
        return sortAsc
          ? (aVal as string).localeCompare(bVal as string)
          : (bVal as string).localeCompare(aVal as string);
      }
      return sortAsc ? (aVal as number) - (bVal as number) : (bVal as number) - (aVal as number);
    });
  }, [filteredStocks, sortField, sortAsc]);

  const visibleStocks = useMemo(() => {
    return sortedStocks.slice(0, displayLimit);
  }, [sortedStocks, displayLimit]);

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) return <ArrowUpDown className="w-3 h-3 text-slate-600" />;
    return sortAsc ? (
      <ArrowUp className="w-3 h-3 text-purple-400" />
    ) : (
      <ArrowDown className="w-3 h-3 text-purple-400" />
    );
  };

  return (
    <div className="flex flex-col h-full bg-[#0c1017]">
      {/* Search, Exchange & Sort Toolbar */}
      <div className="px-3 py-2.5 border-b border-[#1b2332] flex flex-col gap-2 bg-[#0f141f] shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              placeholder="Tìm mã CP, tên công ty, ngành..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setDisplayLimit(80);
              }}
              className="w-full min-h-[40px] bg-[#161e2c] border border-[#232f42] rounded-xl pl-9 pr-8 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-purple-500"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Xóa từ khóa tìm kiếm"
                onClick={() => setSearchQuery('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {isCompactMobile ? (
            <div className="flex items-center bg-[#151d2b] p-0.5 rounded-xl border border-[#233046] shrink-0">
              <button
                type="button"
                aria-label="Hiển thị dạng thẻ"
                onClick={() => setLayoutMode('CARDS')}
                className={`min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center transition-colors ${
                  layoutMode === 'CARDS'
                    ? 'bg-purple-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                title="Dạng thẻ dễ xem trên điện thoại"
              >
                <LayoutList className="w-4 h-4" />
              </button>
              <button
                type="button"
                aria-label="Hiển thị dạng bảng"
                onClick={() => setLayoutMode('TABLE')}
                className={`min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center transition-colors ${
                  layoutMode === 'TABLE'
                    ? 'bg-purple-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                title="Dạng bảng đầy đủ cột"
              >
                <Table2 className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="text-[11px] text-slate-400 tabular-nums shrink-0">
              <strong className="text-purple-300">{sortedStocks.length.toLocaleString()}</strong> /{' '}
              <span>{totalUniverseCount.toLocaleString()} mã</span>
            </div>
          )}
        </div>

        {/* Exchange Breakdown Quick Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {(
            [
              { id: 'ALL', label: 'Tất cả', count: exchangeCounts.ALL },
              { id: 'HOSE', label: 'HOSE', count: exchangeCounts.HOSE },
              { id: 'HNX', label: 'HNX', count: exchangeCounts.HNX },
              { id: 'UPCOM', label: 'UPCoM', count: exchangeCounts.UPCOM }
            ] as const
          ).map((tab) => {
            const active = exchangeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setExchangeTab(tab.id);
                  setDisplayLimit(80);
                }}
                className={`min-h-[36px] px-3 rounded-xl text-[11px] font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  active
                    ? 'bg-purple-600/20 text-purple-200 border border-purple-500/60'
                    : 'bg-[#141b27] text-slate-400 hover:text-slate-200 border border-[#1f293a]'
                }`}
              >
                <span>{tab.label}</span>
                <span className={active ? 'text-purple-300' : 'text-slate-500'}>
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Mobile One-Tap Sort Strip when in Card mode */}
        {effectiveLayout === 'CARDS' && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5">
            <span className="text-[10px] text-slate-500 shrink-0 mr-0.5">Sắp xếp:</span>
            {MOBILE_SORT_OPTIONS.map((opt) => {
              const active = sortField === opt.field;
              return (
                <button
                  key={opt.field}
                  type="button"
                  onClick={() => handleSort(opt.field)}
                  className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#1f2940] text-slate-100 border border-purple-500/50'
                      : 'bg-[#121824] text-slate-400 hover:text-slate-200 border border-[#1e2738]'
                  }`}
                >
                  <span>{opt.label}</span>
                  {active &&
                    (sortAsc ? (
                      <ArrowUp className="w-3 h-3 text-purple-400" />
                    ) : (
                      <ArrowDown className="w-3 h-3 text-purple-400" />
                    ))}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Results Body: Mobile Touch Cards OR Full Financial Table */}
      <div className="flex-1 overflow-x-auto overflow-y-auto">
        {effectiveLayout === 'CARDS' ? (
          <div className="divide-y divide-[#17202e]">
            {visibleStocks.map((stock) => {
              const isUp = stock.change > 0;
              const isDown = stock.change < 0;
              const colorClass = isUp
                ? 'text-emerald-400'
                : isDown
                ? 'text-rose-400'
                : 'text-amber-300';
              const banker = stock.mcdx_banker || 0;
              const bankerTone = getBankerTone(banker);

              return (
                <button
                  key={stock.symbol}
                  type="button"
                  onClick={() => onSelectStock(stock)}
                  className="w-full text-left px-3.5 py-3 hover:bg-[#141b27] active:bg-[#192233] transition-colors flex flex-col gap-2"
                >
                  {/* Row 1: Symbol + Industry | Price + % */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="text-[15px] font-bold text-white tracking-tight">
                          {stock.symbol}
                        </span>
                        <span className="text-[11px] text-slate-500 font-medium">
                          {stock.exchange}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 truncate mt-0.5">
                        {stock.industry}
                      </p>
                    </div>

                    <div className="text-right tabular-nums shrink-0">
                      <div className={`text-[15px] font-bold leading-tight ${colorClass}`}>
                        {stock.price.toFixed(2)}
                      </div>
                      <div className={`text-[11px] font-semibold mt-0.5 ${colorClass}`}>
                        {isUp ? `+${stock.change_pct}%` : `${stock.change_pct}%`}
                      </div>
                    </div>
                  </div>

                  {/* Row 2: 4-Column Unboxed Quantitative Metrics */}
                  <div className="grid grid-cols-4 gap-2 pt-1.5 border-t border-[#141c29] text-[11px] tabular-nums">
                    <div>
                      <span className="text-[10px] text-slate-500 block">GTGD</span>
                      <span className="font-semibold text-slate-200">
                        {stock.total_value.toFixed(1)} Tỷ
                      </span>
                    </div>

                    <div>
                      <span className="text-[10px] text-slate-500 block">Banker</span>
                      <div className="flex items-center gap-1.5">
                        <span className={`font-bold ${bankerTone.text}`}>{banker}%</span>
                        <div className="w-8 h-1.5 bg-slate-800 rounded-full overflow-hidden">
                          <div
                            style={{ width: `${Math.min(100, banker)}%` }}
                            className={`h-full rounded-full ${bankerTone.bar}`}
                          />
                        </div>
                      </div>
                    </div>

                    <div>
                      <span className="text-[10px] text-slate-500 block">RS 52w</span>
                      <span
                        className={`font-semibold ${
                          (stock.rs_52w || 0) >= 80 ? 'text-purple-300' : 'text-slate-300'
                        }`}
                      >
                        {stock.rs_52w}
                      </span>
                    </div>

                    <div className="text-right">
                      <span className="text-[10px] text-slate-500 block">Đột biến KL</span>
                      <span
                        className={`font-semibold ${
                          (stock.volume_spike_ratio || 0) >= 120
                            ? 'text-orange-400'
                            : 'text-slate-300'
                        }`}
                      >
                        {stock.volume_spike_ratio}%
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}

            {sortedStocks.length === 0 && (
              <div className="py-12 px-5 text-center text-slate-500">
                <p className="text-sm font-medium text-slate-300">
                  Không có cổ phiếu nào thỏa mãn toàn bộ tiêu chí đang bật.
                </p>
                <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
                  Hãy chạm thử mốc Banker 25% phía trên hoặc vào tab Bộ lọc để nới rộng ngưỡng.
                </p>
              </div>
            )}
          </div>
        ) : (
          <table className="w-full text-left text-xs whitespace-nowrap border-collapse">
            <thead className="bg-[#121824] text-[11px] text-slate-400 font-semibold sticky top-0 z-10 border-b border-[#212c3d]">
              <tr>
                <th
                  className="py-2.5 px-3.5 cursor-pointer hover:text-white"
                  onClick={() => handleSort('symbol')}
                >
                  <div className="flex items-center gap-1.5">
                    Mã CP {renderSortIcon('symbol')}
                  </div>
                </th>
                <th
                  className="py-2.5 px-3 cursor-pointer hover:text-white text-right"
                  onClick={() => handleSort('price')}
                >
                  <div className="flex items-center justify-end gap-1.5">
                    Giá {renderSortIcon('price')}
                  </div>
                </th>
                <th
                  className="py-2.5 px-3 cursor-pointer hover:text-white text-right"
                  onClick={() => handleSort('change_pct')}
                >
                  <div className="flex items-center justify-end gap-1.5">
                    +/- % {renderSortIcon('change_pct')}
                  </div>
                </th>
                <th
                  className="py-2.5 px-3 cursor-pointer hover:text-white text-right"
                  onClick={() => handleSort('total_value')}
                >
                  <div className="flex items-center justify-end gap-1.5">
                    GTGD (Tỷ) {renderSortIcon('total_value')}
                  </div>
                </th>
                <th
                  className="py-2.5 px-3 cursor-pointer hover:text-white text-right"
                  onClick={() => handleSort('mcdx_banker')}
                >
                  <div className="flex items-center justify-end gap-1.5">
                    MCDX Banker {renderSortIcon('mcdx_banker')}
                  </div>
                </th>
                <th
                  className="py-2.5 px-3 cursor-pointer hover:text-white text-right"
                  onClick={() => handleSort('rs_52w')}
                >
                  <div className="flex items-center justify-end gap-1.5">
                    RS 52w {renderSortIcon('rs_52w')}
                  </div>
                </th>
                <th
                  className="py-2.5 px-3 cursor-pointer hover:text-white text-right"
                  onClick={() => handleSort('rsi_14')}
                >
                  <div className="flex items-center justify-end gap-1.5">
                    RSI 14 {renderSortIcon('rsi_14')}
                  </div>
                </th>
                <th
                  className="py-2.5 px-3 cursor-pointer hover:text-white text-right"
                  onClick={() => handleSort('volume_spike_ratio')}
                >
                  <div className="flex items-center justify-end gap-1.5">
                    Đột biến KL {renderSortIcon('volume_spike_ratio')}
                  </div>
                </th>
                <th
                  className="py-2.5 px-3 cursor-pointer hover:text-white text-right"
                  onClick={() => handleSort('eps')}
                >
                  <div className="flex items-center justify-end gap-1.5">
                    EPS (TTM) {renderSortIcon('eps')}
                  </div>
                </th>
                <th className="py-2.5 px-3 text-center">Xem</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-[#17202e] text-slate-200 tabular-nums">
              {visibleStocks.map((stock) => {
                const isUp = stock.change > 0;
                const isDown = stock.change < 0;
                const colorClass = isUp
                  ? 'text-emerald-400'
                  : isDown
                  ? 'text-rose-400'
                  : 'text-amber-300';
                const banker = stock.mcdx_banker || 0;
                const bankerTone = getBankerTone(banker);

                return (
                  <tr
                    key={stock.symbol}
                    onClick={() => onSelectStock(stock)}
                    className="hover:bg-[#141b27] cursor-pointer transition-colors group"
                  >
                    {/* Symbol & Exchange */}
                    <td className="py-2.5 px-3.5">
                      <div className="flex items-baseline gap-1.5">
                        <span className="font-bold text-slate-100 group-hover:text-purple-300 transition-colors">
                          {stock.symbol}
                        </span>
                        <span className="text-[10px] text-slate-500 font-medium">
                          {stock.exchange}
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-500 truncate max-w-[140px]">
                        {stock.industry}
                      </p>
                    </td>

                    {/* Price */}
                    <td className={`py-2.5 px-3 text-right font-bold ${colorClass}`}>
                      {stock.price.toFixed(2)}
                    </td>

                    {/* Change % */}
                    <td className={`py-2.5 px-3 text-right font-semibold ${colorClass}`}>
                      {isUp ? `+${stock.change_pct}%` : `${stock.change_pct}%`}
                    </td>

                    {/* Total Value (Tỷ) */}
                    <td className="py-2.5 px-3 text-right text-slate-300">
                      {stock.total_value.toFixed(1)}
                    </td>

                    {/* MCDX Banker with mini bar */}
                    <td className="py-2.5 px-3 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <div className="w-12 h-1.5 bg-slate-800 rounded-full overflow-hidden">
                          <div
                            style={{ width: `${Math.min(100, banker)}%` }}
                            className={`h-full rounded-full ${bankerTone.bar}`}
                          />
                        </div>
                        <span className={`font-semibold ${bankerTone.text}`}>
                          {banker}%
                        </span>
                      </div>
                    </td>

                    {/* RS 52w */}
                    <td className="py-2.5 px-3 text-right">
                      <span
                        className={`font-semibold ${
                          (stock.rs_52w || 0) >= 80 ? 'text-purple-300' : 'text-slate-400'
                        }`}
                      >
                        {stock.rs_52w}
                      </span>
                    </td>

                    {/* RSI 14 */}
                    <td className="py-2.5 px-3 text-right text-slate-300">
                      {stock.rsi_14}
                    </td>

                    {/* Volume Spike % */}
                    <td className="py-2.5 px-3 text-right">
                      <span
                        className={`font-semibold ${
                          (stock.volume_spike_ratio || 0) >= 120
                            ? 'text-orange-400'
                            : 'text-slate-400'
                        }`}
                      >
                        {stock.volume_spike_ratio}%
                      </span>
                    </td>

                    {/* EPS (TTM) */}
                    <td className="py-2.5 px-3 text-right text-slate-300">
                      {stock.eps.toLocaleString()}đ
                    </td>

                    {/* Actions */}
                    <td className="py-2.5 px-3 text-center">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectStock(stock);
                        }}
                        className="p-1.5 text-slate-500 hover:text-purple-300 hover:bg-[#1f283d] rounded-lg"
                        title="Xem biểu đồ kỹ thuật"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })}

              {sortedStocks.length === 0 && (
                <tr>
                  <td colSpan={10} className="py-12 text-center text-slate-500">
                    <p className="text-sm font-medium text-slate-300">
                      Không tìm thấy cổ phiếu nào thỏa mãn toàn bộ tiêu chí đã bật.
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      Hãy nới rộng khoảng giá trị hoặc chọn mốc Banker 25% phía trên.
                    </p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}

        {/* Load More Pagination Bar when > displayLimit */}
        {sortedStocks.length > displayLimit && (
          <div className="p-3 bg-[#0f141f] border-t border-[#1b2332] flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setDisplayLimit((prev) => prev + 150)}
              className="min-h-[40px] px-4 rounded-xl bg-purple-600/20 hover:bg-purple-600/30 text-purple-300 border border-purple-500/40 text-xs font-semibold flex items-center gap-1.5 transition-colors"
            >
              <ChevronDown className="w-3.5 h-3.5" />
              Xem thêm 150 mã ({visibleStocks.length} / {sortedStocks.length})
            </button>
            <button
              type="button"
              onClick={() => setDisplayLimit(sortedStocks.length)}
              className="min-h-[40px] px-3.5 rounded-xl bg-[#161e2c] hover:bg-[#1f2a3d] text-slate-300 border border-[#253247] text-xs font-medium transition-colors"
            >
              Hiển thị tất cả ({sortedStocks.length})
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
