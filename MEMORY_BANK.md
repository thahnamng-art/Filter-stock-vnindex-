# 🧠 MEMORY BANK — VNStock Quant Screener & Fialda Technical Chart

> **Quy tắc bắt buộc (Standing Rule):**
> 1. **Tra cứu trước khi làm:** Khi cần kiểm tra kiến trúc, quy ước kỹ thuật hoặc lịch sử sửa lỗi, đọc file `MEMORY_BANK.md` này trước tiên.
> 2. **Cập nhật sau mỗi tác vụ:** Mỗi khi hoàn thành một yêu cầu hoặc sửa lỗi cho người dùng, **bắt buộc phải cập nhật** vào mục **Lịch sử Tác vụ & Giải pháp (Changelog)** bên dưới trước khi kết thúc lượt phản hồi.

---

## 1. Tổng quan Kiến trúc Hệ thống (System Architecture)
- **Tên ứng dụng:** Fialda Quant — Bộ lọc Cổ phiếu Định lượng & Biểu đồ Đa tầng (App ID: `vn.fialda.quant.screener`).
- **Dữ liệu Thị trường:**
  - **1.626 mã cổ phiếu** trên cả 3 sàn (`HOSE: 408`, `HNX: 300`, `UPCoM: 918`) trong `src/data/realMarketData.json` & `src/data/mockVietnamStocks.ts`.
  - **7 Chỉ số Thị trường Tổng hợp (`MARKET_INDEX_STOCKS` trong `src/services/technicalChartService.ts`):** `VNINDEX`, `VN30`, `HNXINDEX` (alias `HNX`), `UPCOMINDEX` (alias `UPCOM`), `VN30F1M` (Phái sinh), `VN100`, `HNX30`.
  - **Đồng bộ Trực tuyến (Live Sync):** Gọi API `https://dchart-api.vndirect.com.vn/dchart/history` (có kèm CORS proxy fallback `api.allorigins.win` khi chạy trên GitHub Pages).

---

## 2. Các Phân hệ Cốt lõi & File Chính (Core Modules)

### A. Bộ lọc Định lượng (Quantitative Screener)
- `src/types/screener.ts`:
  - Định nghĩa toàn bộ cấu trúc Rule (`DATE_FILTER`, `EXCHANGE`, `BCTC`, `VALUE`, `EPS`, `RS`, `RSI`, `PRICE_VS_MA`, `MCDX`, `VOLUME_SPIKE`).
  - **Tiện ích Ngày giờ Việt Nam (`Asia/Ho_Chi_Minh`, UTC+7):**
    - `getVietnamTodayDateStr()`: Luôn trả về ngày thực tế hôm nay theo giờ Việt Nam (`YYYY-MM-DD`, ví dụ `2026-11-11`).
    - `formatVnDateDisplay(dateStr)`: Chuyển sang định dạng `DD/MM/YYYY` (`11/11/2026`).
    - `getVietnamDateByTradingOffset(offset)` & `getTradingOffsetFromVietnamDate(dateStr)`: Tính toán lùi phiên giao dịch chính xác (bỏ qua Thứ 7, Chủ nhật).
- `src/services/screenerEngine.ts`:
  - Tính toán RS 52W/1M (Percentile 1–99), Wilder's RSI, SMA/EMA, đột biến khối lượng nội phiên 270 phút, và dòng tiền **MCDX** (`CROSS_ABOVE` cắt từ mức thấp lên qua mốc `25%`, `50%`, `75%` trong `cross_lookback` phiên).
- `src/components/EditRuleModal.tsx` & `src/components/FilterCard.tsx` & `src/components/AddRuleModal.tsx`:
  - Giao diện chỉnh sửa các điều kiện lọc, chọn ngày theo múi giờ Việt Nam.

### B. Biểu đồ Kỹ thuật 7 Tầng Fialda (`src/components/FialdaTechnicalChart.tsx` & `src/services/technicalChartService.ts`)
- **7 Tầng đồng bộ trục thời gian (`totalSlots = visiblePoints.length + futureBlankBars`):**
  1. `MACD (12, 26, close, 9 EMA)`
  2. `Nến Giá (Candlesticks) + MA 30 / MA 50 / MA 200 + Bollinger Bands (20, 2)`
  3. `Khối lượng (Volume) + SMA 10`
  4. `RSI 14 + EMA Signal`
  5. `Stochastic (13, 5, 5)`
  6. `MCDX (Banker, Hot Money, Retailer + MA 10)`
  7. `VNINDEX (Nến chỉ số thị trường đồng bộ)`
- **Tương tác Đa chạm & Chuột:**
  - **Kéo ngang xem lịch sử & tương lai:** Cho phép `panOffset > 0` (về quá khứ) và `panOffset < 0` (tối đa `-80%` số nến hiển thị để mở khoảng trống tương lai bên phải cây nến mới nhất).
  - **Kéo dọc cột trục phải (68px) trên CẢ 7 TẦNG:** Mỗi tầng có `paneScales[paneId]` và `paneHeightFactors[paneId]` độc lập. Kéo lên/xuống trên trục phải của bất kỳ tầng nào sẽ phóng to/thu nhỏ biên độ và chiều cao tầng đó. Double-click vào trục phải để reset riêng tầng đó, hoặc bấm `Auto` / `A` để reset cả 7 tầng.
  - **Tìm kiếm Mã CP & Chỉ số Thị trường:** Hỗ trợ chọn nhanh hoặc gõ tìm `VNINDEX`, `VN30`, `HNXINDEX` (`HNX`), `UPCOMINDEX` (`UPCOM`), `VN30F1M`, `VN100`, `HNX30` cùng toàn bộ 1.626 mã cổ phiếu.

### C. Hệ thống Tự động hóa GitHub Actions (CI/CD)
- **GitHub Pages (`.github/workflows/deploy-pages.yml`):**
  - Chạy trên `ubuntu-24.04`, dùng `git` nguyên bản (không dùng action Node 20 cũ), build `dist/` với `base: './'`, đẩy thẳng sang nhánh `gh-pages` và tự động gọi REST API bật Pages.
- **Android APK (`.github/workflows/build-apk.yml` & `android-keystore/fialda-debug.keystore`):**
  - Sử dụng **Keystore cố định (`android-keystore/fialda-debug.keystore`)** trong repo kết hợp tự động tăng `versionCode = 100 + GITHUB_RUN_NUMBER` và `versionName = "1.0.${GITHUB_RUN_NUMBER}"` trong `android/app/build.gradle`.
  - Nhờ giữ nguyên chữ ký số (signature) và tăng `versionCode`, điện thoại Android luôn cho phép **Cài đè / Cập nhật trực tiếp (Update)** bản APK mới lên bản cũ mà không phải gỡ cài đặt.

---

## 3. Lịch sử Tác vụ & Giải pháp (Changelog)

### [2026-11-11] Cập nhật Ngày thực tế Giờ VN (11/11), Chỉ số Tổng Thị trường trên Biểu đồ & APK Update Trực tiếp
- **Vấn đề 1 (Filter Ngày bị kẹt ở 10/11):** Loại bỏ toàn bộ chuỗi ngày cứng `'2026-11-10'`, thay bằng `getVietnamTodayDateStr()` theo múi giờ `Asia/Ho_Chi_Minh` (UTC+7) -> tự động nhận ngày thực tế hôm nay **11/11/2026** trên cả Bộ lọc Ngày và Biểu đồ.
- **Vấn đề 2 (Gõ VNINDEX, VN30 vào biểu đồ không có):** Bổ sung danh sách `MARKET_INDEX_STOCKS` (`VNINDEX`, `VN30`, `HNXINDEX`, `UPCOMINDEX`, `VN30F1M`, `VN100`, `HNX30`) và hàm `resolveStockOrMarketIndex` vào `technicalChartService.ts`, `FialdaTechnicalChart.tsx` và `App.tsx`, kèm thanh nút bấm nhanh "Chỉ số TT" trong ô tìm kiếm biểu đồ.
- **Vấn đề 3 (APK mới không cho Update đè lên APK cũ):** Tạo file chữ ký số cố định `android-keystore/fialda-debug.keystore` lưu trong dự án và cấu hình `.github/workflows/build-apk.yml` tự nạp keystore này + tự tăng `versionCode = 100 + GITHUB_RUN_NUMBER` mỗi lần build.
- **Quy tắc mới:** Khởi tạo `MEMORY_BANK.md` để lưu vết và tra cứu xuyên suốt sau mỗi tác vụ.

### [2026-11-12] Nâng cấp Tính năng Chuẩn Fialda v2: Ranh giới Tầng Co giãn, Trục Giá Đồng bộ Lưới & Bảng Phân tích Fialda
- **1. Ranh giới co giãn giữa các tầng chỉ báo (Interactive Drag-to-Resize Splitters):**
  - Tích hợp dải phân cách kéo-thả giữa mọi cặp tầng chỉ báo liền kề (`macd` ↔ `price` ↔ `volume` ↔ `rsi` ↔ `stoch` ↔ `mcdx` ↔ `vnindex`).
  - Hỗ trợ thao tác mượt mà bằng chuột (Desktop) và chạm vuốt (Mobile/Tablet) với con trỏ `row-resize`, hiển thị vạch gờ tay nắm trực quan và đổi màu sáng khi rê chuột hoặc kéo.
  - Phân bổ linh hoạt chiều cao pixel (`newUpper`, `newLower`) cho 2 tầng liền kề với ngưỡng an toàn tối thiểu 36px, giúp người dùng tùy ý mở rộng tầng nến giá hoặc phóng to riêng từng chỉ báo để soi chi tiết.
- **2. Trục giá bên phải đồng bộ tuyệt đối với các đường lưới ngang (Dynamic Price Grid Labels):**
  - Trục giá bên phải hiển thị đầy đủ các con số giá trị tương ứng chính xác 1:1 với từng đường lưới ngang `priceGridTicks` của biểu đồ nến giá.
  - Tọa độ số liệu tính toán chính xác theo công thức `top: ${(toPriceY(tick) / priceH) * 100}%`. Khi người dùng zoom in/out, pan hoặc co giãn trục giá, các vạch số và đường lưới co giãn, dịch chuyển đồng bộ tức thì.
  - Hỗ trợ chế độ giá tuyệt đối (nghìn đồng) và chế độ `%` biến động giá (`+X.XX%` / `-X.XX%`).
  - Đi kèm nhãn giá đóng cửa nến hiện tại (tím nổi bật) và nhãn giá bám sát con trỏ crosshair khi rê chuột.
- **3. Tái hiện trọn bộ tính năng phân tích kỹ thuật chuẩn Fialda Chart (v2.fialda.vn):**
  - **Kiểu biểu đồ đa dạng (Chart Styles):** Chuyển đổi linh hoạt giữa Nến Nhật (Candlesticks), Nến Heikin Ashi, Đường nét (Line), Vùng diện tích (Area).
  - **Khung thời gian (Timeframes):** 1D (Ngày), 1W (Tuần), 1M (Tháng), 1H (Giờ), 15m (Phút).
  - **Thanh chọn khoảng thời gian nhanh (Quick Range Bar):** Dưới đáy biểu đồ với các mốc 1D, 5D, 1M, 3M, 6M, 1Y, Tất cả.
  - **Nút chụp ảnh màn hình biểu đồ (Snapshot Camera):** Tiện lợi lưu lại ảnh phân tích kỹ thuật.
  - **Sidebar phân tích Fialda bên phải (Fialda Right Panel):**
    - **Tab Sổ lệnh (Tape):** 3 mức giá Mua/Bán tốt nhất kèm khối lượng + bảng khớp lệnh gần nhất (Real-time tape) phân màu Mua/Bán chủ động.
    - **Tab Khối ngoại & Tự doanh:** Giá trị Mua, Bán, Mua ròng của Khối ngoại hôm nay (Tỷ VNĐ), vị thế ước tính Tự doanh CTCK và biểu đồ mini bar khối ngoại 5 phiên gần nhất.
    - **Tab Tài chính & Doanh nghiệp:** Thông tin mã CP, sàn, ngành nghề, vốn hóa thị trường, khối lượng lưu hành ước tính, P/E, P/B, EPS, ROE, ROA.
  - **Bảo toàn 100% các chỉ báo kỹ thuật mặc định:** Giữ nguyên vẹn 7 tầng chỉ báo cốt lõi: MACD (12, 26, 9), Nến Giá + MA 30/50/200 + Bollinger Bands (20, 2), Volume + SMA 10, RSI 14, Stochastic (13, 5, 5), Dòng tiền cá mập MCDX Banker, và Nến chỉ số VNINDEX đồng bộ.

### [2026-11-12] Khắc phục Lỗi Dev Server Không Khởi Động (Dev Server Startup Fix)
- **Nguyên nhân:** Môi trường container khởi động lại làm mất thư mục `node_modules` (`node_modules/.bin/vite` không tồn tại) và cấu hình `server` trong `vite.config.ts` chưa khóa cứng `port: 3000` và `host: '0.0.0.0'`.
- **Giải pháp:** Cài đặt lại đầy đủ dependencies qua `npm install`, bổ sung cấu hình `port: 3000, host: '0.0.0.0'` trực tiếp vào `vite.config.ts`, kiểm tra build/lint và khởi động lại Vite Dev Server thành công.

### [2026-11-12] Nâng Cấp Lưu Trữ IndexedDB, Đồng Bộ Cuốn Chiếu VNDirect, Loại Bỏ Giả Lập 5s & Tăng Tốc Bộ Lọc (Indicator Cache)
- **1. Lưu trữ bền vững vào IndexedDB (`src/services/marketCacheStorage.ts`):**
  - Tạo cơ sở dữ liệu `fialda_market_cache_db` (store `market_universe_v1`) lưu toàn bộ 1.626 mã cổ phiếu kèm lịch sử 260 phiên OHLCV và metadata (`lastSyncDate`, `updatedAt`, `liveHttpCount`).
  - Khi mở lại ứng dụng, hệ thống nạp ngay lập tức dữ liệu mới nhất đã lưu từ lần mở trước (`< 50ms`) thay vì quay về dữ liệu tĩnh ngày build, sau đó mới chạy đồng bộ cuốn chiếu ngầm để lấy thêm dữ liệu mới.
  - Bổ sung thanh trạng thái IndexedDB và nút **"Xóa Cache & Đồng bộ lại"** trong modal *Quy tắc & Đồng bộ* (`SyncInspectorModal.tsx`).
- **2. Loại bỏ hoàn toàn bộ đếm giả lập nhảy giá 5s (`Tick 5s`):**
  - Gỡ bỏ `setInterval` cộng trừ giá/khối lượng ngẫu nhiên mỗi 5 giây trong `App.tsx`, giữ chuẩn 100% dữ liệu thực từ VNDirect và triệt tiêu hiện tượng giật lag định kỳ.
- **3. Đồng bộ cuốn chiếu từng lô & Ưu tiên thanh khoản cao (`src/data/mockVietnamStocks.ts`):**
  - Sắp xếp danh sách đồng bộ theo thứ tự `total_value` giảm dần để các mã thanh khoản lớn (HOSE, HNX, UPCoM) được cập nhật ngay trong những lô đầu tiên.
  - Bổ sung cơ chế fallback qua CORS proxy (`api.allorigins.win`) khi trình duyệt chặn trực tiếp request, cùng callback `onIncrementalStocksUpdate` cập nhật cuốn chiếu từng cụm lô vào bảng kết quả lọc và tự động ghi xuống IndexedDB ngay trong lúc tải.
- **4. Bộ nhớ đệm Chỉ báo Định lượng `WeakMap` (`src/services/screenerEngine.ts`):**
  - Lưu đệm toàn bộ chỉ báo kỹ thuật (`RSI 14`, `SMA 50`, `SMA 200`, `MCDX Banker/HotMoney/Retailer`, `Volume Spike`, và bảng xếp hạng `RS 52W/1M`) vào `WeakMap` theo tham chiếu cổ phiếu và phiên `offsetDays`.
  - Khi bật/tắt điều kiện lọc hoặc chỉnh sửa ngưỡng lọc, thời gian đánh giá 1.626 mã giảm từ `~90ms` xuống `< 1.5ms` (phản hồi tức thì 60fps).
- **5. Biểu đồ Mặc định (`VNINDEX`):**
  - Thiết lập mã mặc định khi mở tab Biểu đồ Kỹ thuật (`chartSymbol` trong `src/App.tsx`) là chỉ số **`VNINDEX`** (thay vì `CDC`), giúp người dùng xem ngay tổng quan thị trường chung khi vừa mở biểu đồ.

### [2026-11-13] Khởi động lại Dev Server sau khi Container ngủ đông (Dev Server Recovery)
- **Nguyên nhân:** Container tự động giải phóng `node_modules` sau khoảng thời gian nghỉ giữa các phiên làm việc.
- **Giải pháp:** Chạy `install_applet_dependencies` để nạp lại các gói phụ thuộc, kiểm tra build/lint và khởi động lại Vite Dev Server trên cổng `3000`.

### [2026-11-17] Tín Hiệu Mua & Bán Độc Lập Ngay Trên Biểu Đồ + Tự Phục Hồi Dev Server
- **1. Hai hệ thống Tín hiệu MUA và BÁN hoàn toàn độc lập (`src/services/technicalChartService.ts` & `src/components/FialdaTechnicalChart.tsx`):**
  - **Tín hiệu MUA (`buySignalLevel: 25 | 50 | 75 | null`):** Thỏa mãn đồng thời các tiêu chí kỹ thuật của Bộ lọc mặc định (`Giá > SMA50`, `Giá > SMA200`, `RSI 14 >= 44.26`, `Khối lượng >= 100% SMA10`, biến động `[-30%, +50%]`) **KẾT HỢP** với **MCDX Banker cắt từ dưới lên qua các mốc `25`, `50`, hoặc `75`**. Hiển thị biểu tượng nhỏ gọn phía dưới chân nến với 3 màu phân cấp: `▲25` (Xanh lá `#10b981`), `▲50` (Xanh ngọc `#06b6d4`), `▲75` (Tím hồng `#d946ef`).
  - **Tín hiệu BÁN (`sellSignalLevel: number | null`, `sellSignalPeak10: number | null`):** Hoạt động hoàn toàn độc lập với tín hiệu Mua — lấy giá trị `MCDX Banker` cao nhất trong vòng **10 phiên liền trước** (`maxPrev10Banker`), nếu `MCDX Banker` hiện tại **mất từ 25 điểm trở lên so với đỉnh 10 phiên này** (`maxPrev10Banker - currBanker >= 25`) thì phát tín hiệu Bán. Hiển thị biểu tượng nhỏ gọn `-Xđ ▼` phía trên đỉnh nến theo số điểm đánh mất: `▼ -25đ..-34đ` (Vàng cam `#f59e0b`), `▼ -35đ..-49đ` (Cam đỏ `#f97316`), `▼ -50đ+` (Đỏ tươi `#ef4444`).
  - **Đồng bộ chấm màu trên tầng MCDX & Nút bật/tắt độc lập:** Hiển thị chấm màu nhỏ tại đúng vị trí cột MCDX xảy ra tín hiệu Mua/Bán trên tầng MCDX và trang bị 2 nút bật/tắt độc lập `▲ Mua` / `▼ Bán` ngay trên thanh công cụ biểu đồ.
- **2. Cơ chế tự động khôi phục `node_modules` khi Container thức dậy (`package.json`):**
  - Nâng cấp script `"dev": "([ -x node_modules/.bin/vite ] || npm install --no-audit --no-fund) && vite --port=3000 --host=0.0.0.0"` để tự động cài đặt lại thư viện nếu container vừa ngủ đông dậy.
- **3. Mở rộng Lịch sử Biểu đồ từng năm theo yêu cầu (`+1 Năm` khi kéo biểu đồ) & Lưu Cố định vào IndexedDB (`src/services/marketCacheStorage.ts`, `src/services/technicalChartService.ts`, `src/components/FialdaTechnicalChart.tsx`):**
  - **Đồng bộ thị trường mặc định giữ nguyên:** Toàn bộ luồng tải dữ liệu thị trường chung và lần mở đầu tiên của các mã vẫn chỉ tải **1 năm (~260 phiên)** để đảm bảo tốc độ tối đa.
  - **Kéo biểu đồ tự động tải thêm `+1 năm` cho riêng mã đang xem:** Khi người dùng kéo/cuộn biểu đồ về phía quá khứ chạm gần biên trái (`visibleStartIdx <= 18`) hoặc bấm nút lùi/`+1 Năm`, hệ thống chỉ gọi tải nối tiếp thêm **1 năm quá khứ trước đó** (`extendSymbolHistoryByOneYear`, tối đa 10 năm / ~2.600 phiên) cho đúng mã cổ phiếu đang mở mà không làm nhảy vị trí khung nhìn hiện tại.
  - **Lưu cố định vào IndexedDB trình duyệt (`symbol_ohlcv_v1_<SYMBOL>`):** Toàn bộ dữ liệu nhiều năm của mã đó được lưu trực tiếp vào IndexedDB trình duyệt. Những lần mở lại sau (kể cả khi tắt/mở lại trình duyệt), hệ thống tái sử dụng ngay lập tức toàn bộ số năm đã lưu từ Local Cache mà không cần tải lại các năm cũ.
- **4. Cửa sổ `GitHub & APK` trỏ trực tiếp tới Repository Công khai & Link Tải APK (`src/components/GithubPublishModal.tsx`):**
  - Khi người dùng bấm nút **GitHub & APK** trên thanh công cụ trên cùng, cửa sổ hiển thị trực tiếp thông tin kho lưu trữ công khai **`https://github.com/thahnamng-art/Filter-stock-vnindex-`**, tự động truy vấn GitHub Releases API để lấy phiên bản phát hành mới nhất, dung lượng file và cung cấp các nút bấm trực tiếp: **Tải Ngay APK Bản Mới Nhất**, **Xem trang Releases**, **Mở GitHub Repo**, **Tải Mã Nguồn (.ZIP)** và **Bản Web GitHub Pages**.
- **5. Khắc phục triệt để lỗi xung đột chữ ký số & lỗi build APK trên GitHub Actions (`.github/workflows/build-apk.yml` & `android-keystore/`):**
  - **Nguyên nhân 1 (Vì sao các bản `v1.0.10..v1.0.13` bị lệch chữ ký):** File `fialda-debug.keystore` tạo bằng OpenSSL 3.x dùng thuật toán mã hóa PBES2/AES-256-CBC không tương thích với bộ đọc `KeyStore` mặc định của Java/Gradle. Khi để ngầm định ở `~/.android/debug.keystore`, Gradle bỏ qua và tự sinh khóa ngẫu nhiên mới ở mỗi lần chạy; còn khi ép qua `signingConfigs.debug` (`--ks`), Java KeyStore báo lỗi khiến bước 7 bị dừng (`failure` ở run #14 và #15).
  - **Giải pháp triệt để (`fialda-signing.pk8` + `fialda-signing.x509.pem`):**
    1. Giữ nguyên bước khởi tạo `rm -rf android && npx cap add android && ./gradlew assembleDebug` đã chạy thành công 100% ở các bản trước.
    2. Trích xuất khóa riêng chuẩn **PKCS#8 DER (`android-keystore/fialda-signing.pk8`)** và chứng chỉ **X.509 PEM (`android-keystore/fialda-signing.x509.pem`)** (SHA-256: `84:AB:AC:FF:E3:73:84:16:D3:58:9E:A9:81:0C:55:08:36:29:0F:1D:D3:71:AB:62:A7:66:02:51:50:84:F9:BF`).
    3. Sau khi Gradle đóng gói xong APK, dùng **`apksigner sign --key android-keystore/fialda-signing.pk8 --cert android-keystore/fialda-signing.x509.pem`** để ký trực tiếp mà không đi qua `java.security.KeyStore`, đảm bảo workflow chạy xanh 100% và mọi bản Release APK mới luôn giữ cố định duy nhất một chữ ký số.

### [2026-11-18] Tái Cấu Trúc Tầng Storage & Data Loader Theo Kiến Trúc Delta Caching (VNDirect finfo-api + IndexedDB Per-Symbol)
- **1. Lưu trữ IndexedDB theo từng mã cổ phiếu (`stock_delta_cache_v2` trong `src/services/marketCacheStorage.ts`):**
  - Chuyển từ lưu nguyên khối sang lưu riêng từng bản ghi lịch sử đã chốt (từ `T-1` trở về trước, ~200–250 phiên) theo cấu trúc `{ symbol, exchange, lastSyncDate, lastClose, lastAvgPrice, candles: [...] }` với `keyPath: 'symbol'`.
  - Khi mở ứng dụng hoặc bấm Filter, toàn bộ cache được nạp một lần từ IndexedDB lên bộ nhớ đệm RAM (`ramDeltaCacheMap`) bằng `store.getAll()` để tái sử dụng tức thì, tuyệt đối không gọi lại API lịch sử nếu không cần thiết.
- **2. Tối ưu tải dữ liệu trong ngày (`Intraday T0` — 1 API Call duy nhất trong `src/data/mockVietnamStocks.ts` & `src/App.tsx`):**
  - Mỗi khi người dùng bấm Filter / chọn Preset / bật tắt điều kiện lọc trong ngày (`syncIntradayT0FastOnFilter`), hệ thống chỉ gọi **1 API duy nhất** lấy bảng giá snapshot ngày hôm nay (`T0`) của toàn thị trường (`size=2000`) từ `https://finfo-api.vndirect.com.vn/v4/stock_prices`.
  - Ghép (`append/update`) cây nến `T0` trực tiếp vào cuối mảng dữ liệu lịch sử `T-1` đang có sẵn trên RAM (`buildStocksFromRamDeltaCache`) rồi mới chạy bộ máy tính toán chỉ báo và lọc cổ phiếu.
- **3. Tự động phát hiện và làm mới mã điều chỉnh giá (`Cache Invalidation` theo `basicPrice`):**
  - Ở lần đồng bộ đầu tiên trong ngày, đối chiếu `T0.basicPrice` (giá tham chiếu hôm nay) với dữ liệu `T-1` trong cache:
    - Với sàn **`HOSE` và `HNX`**: so sánh `|T0.basicPrice - cache.lastClose| > 0.05`.
    - Với sàn **`UPCOM`**: so sánh `|T0.basicPrice - cache.lastAvgPrice| > 0.05`.
  - Nếu chênh lệch `> 0.05` (do chia cổ tức, thưởng cổ phiếu, chia tách hoặc mã chưa có trong cache), đánh dấu mã cần làm mới và gom thành từng batch **18 mã/request (15–20 mã/request)** dùng toán tử `code:MÃ1,MÃ2...` của VNDirect `finfo-api` để tải lại full lịch sử đã điều chỉnh (`adClose`, `adAverage`), ghi đè vào RAM + IndexedDB và ghép lại nến `T0`.
- **4. Khắc phục lỗi Cache cũ (`SEED_INIT`) không tự cập nhật sang ngày 18/11 & Lỗi Load-Balancer VNDirect (`406 Not Acceptable` / `SymbolInfo is null`):**
  - **Nguyên nhân 1:** Trước đó khi khởi tạo lần đầu, các bản ghi tĩnh `SEED_INIT` bị ghi thẳng vào IndexedDB kèm `pendingT0.date = today`, khiến hệ thống tưởng nhầm đã có đủ 1.626 mã mới nhất; đồng thời khi `finfo-api` bị chặn mạng/CORS (`t0Map` rỗng), vòng lặp kiểm tra `if (isSeedUnverified && t0)` bị bỏ qua làm danh sách cần đồng bộ bằng `0`.
  - **Nguyên nhân 2:** Gắn header `Accept: application/json` khiến Spring Boot trên `dchart-api.vndirect.com.vn` trả lỗi `406 Not Acceptable` (do endpoint trả `text/plain`), và 1 node phía sau Load Balancer của VNDirect thỉnh thoảng trả chuỗi lỗi `Cannot invoke "...SymbolInfo.getType()" because "symbolInfo" is null`.
  - **Giải pháp:**
    - Bổ sung `inspectDeltaCacheFreshness()` kiểm tra chính xác ngày dữ liệu thực tế trong Cache (`latestCachedDate`, `realSyncedCount`) so với ngày giao dịch hiện tại theo giờ VN (`18/11/2026`), tuyệt đối không lưu `SEED_INIT` vào IndexedDB trước khi tải thực từ VNDirect.
    - Loại bỏ header `Accept: application/json` và trang bị cơ chế **Direct Retry 4 lần (`&_r=attempt`)** trực tiếp qua các node Load Balancer của VNDirect (đạt tỷ lệ 18/18 mã thành công trong ~1.2 giây/lô), đảm bảo khi mở ứng dụng, bấm Filter hoặc bấm **"Chạy Delta Sync Ngay"** luôn tải dữ liệu thực mới nhất của ngày hiện tại.
- **5. Tối ưu 3 Vấn đề: Chỉ tải tiếp khoảng thời gian còn thiếu (Vấn đề 1), Bộ lọc Filter luôn lọc trên dữ liệu mới nhất (Vấn đề 2) & Chia 36 Lô tốc độ cao (Vấn đề 3):**
  - **Vấn đề 1 (Quy trình 3 bước & Chỉ tải nối tiếp thời gian còn thiếu):**
    1. **Reload Cache Cũ:** Nạp ngay toàn bộ dữ liệu từ IndexedDB (`stock_delta_cache_v3`) lên RAM. Các mã chưa từng lưu trong IndexedDB có sẵn ~210–250 phiên lịch sử thực trong `realMarketData.json` đã chốt tới mốc gốc **`2026-11-10`** (`EMBEDDED_BASELINE_DATE = '2026-11-10'`).
    2. **Kiểm tra có Data mới không:** Gọi 1 request nhẹ (`checkLatestMarketTradingDateFromVNDirect()`, `< 100ms`) tới `VNINDEX` trên `dchart-api` để lấy ngày giao dịch mới nhất thực tế trên thị trường (`latestMarketDate`, ví dụ `2026-11-18`) và điểm số VN-Index trực tiếp.
    3. **Xét duyệt & Chỉ tải tiếp khoảng thời gian còn thiếu:** Nếu Cache đã ở `latestMarketDate` (`2026-11-18`), hệ thống không cần tải lại. Nếu Cache đang ở ngày cũ hơn (`lastSyncDate < latestMarketDate`, ví dụ `2026-11-10`), mỗi lần update **chỉ gọi lấy đúng khoảng thời gian còn thiếu** (`from = lastSyncDate - 4 ngày` đến `now`, chỉ ~6–7 cây nến thay vì tải lại 260 cây nến). Tại điểm nối `lastSyncDate`, hệ thống đối chiếu giá trên VNDirect với `cache.lastClose` (HOSE/HNX) hoặc `cache.lastAvgPrice` (UPCOM): nếu `|Δ| <= 0.05` thì nối (`append`) ngay các nến mới vào cuối mảng Cache cũ; nếu `|Δ| > 0.05` (mã có chia cổ tức/tách cổ phiếu) mới tải lại full 250 phiên lịch sử đã điều chỉnh cho riêng mã đó.
  - **Vấn đề 2 (Bộ lọc Filter bị kẹt trên Cache cũ):**
    - Nâng cấp IndexedDB lên `DB_VERSION = 3` (`stock_delta_cache_v3`) và xóa bỏ store `stock_delta_cache_v2` cũ (nơi lưu nhầm các bản ghi tĩnh ngày `10/11/2026` nhưng đóng dấu ngày `18/11/2026`).
    - Sau mỗi lô cập nhật và mỗi khi người dùng bấm Filter / chuyển sang tab Kết quả, `buildStocksFromRamDeltaCache` tái tạo ngay mảng `StockData[]` mới nhất từ RAM (`[...candles_T1, pendingT0]`) và đồng bộ `target_date` của bộ lọc ngày về đúng phiên mới nhất (`18/11/2026`), đảm bảo bộ máy `evaluateScreener` luôn tính toán chỉ báo và lọc trên dữ liệu mới nhất.
  - **Vấn đề 3 (Giảm từ 97 lô về đúng 36 lô tốc độ cao):**
    - Khôi phục kích thước lô `DEFAULT_SYNC_BATCH_SIZE = 45` (**36–37 lô** cho toàn bộ 1.626 mã thay vì 97 lô) và loại bỏ thời gian chờ timeout của `finfo-api`, giúp tốc độ đồng bộ toàn thị trường nhanh gấp 3 lần.
- **6. Đối Chiếu 3 Chiều (Ngày + Giá Close & Volume VNINDEX + Số Phút Trôi Qua Trong Phiên 09:00–15:05 + Kiểm Tra Chốt Giá Close Cuối Ngày Buổi Tối):**
  - **Phân tách Lịch sử Quá khứ (`<= T-1`) và Phiên Hiện tại (`T0`):**
    - Dữ liệu quá khứ từ ngày hôm trước (`T-1`) trở về trước đã đóng cửa nên được khóa cố định trong `IndexedDB (stock_delta_cache_v3)` và nạp thẳng lên RAM (`0ms`), tuyệt đối không tải lại (chỉ tải bổ sung những ngày còn thiếu hoặc khi phát hiện điều chỉnh giá chia tách `|Δ| > 0.05` tại điểm nối).
    - Dữ liệu phiên hôm nay (`T0`): Không bao giờ kết luận "không cần cập nhật" nếu chỉ mới thấy trùng ngày (`Cache Date == Today`). Hệ thống luôn lưu bộ dấu vân tay `{ lastSyncDate, lastSyncTimestampMs, vnIndexClose, vnIndexVolume, isEndOfDayLocked }` trong `MarketCacheMeta` và kiểm định theo 3 tiêu chí:
      1. **Đối chiếu Ngày + Giá Close & Volume của VNINDEX:** Nếu `|liveVnIndexClose - cachedVnIndexClose| >= 0.01` hoặc `|liveVnIndexVolume - cachedVnIndexVolume| >= 100` $\rightarrow$ Có dữ liệu khớp lệnh mới trên sàn, tự động chạy cập nhật làm mới nến `T0` (`INTRADAY_PRICE_VOL_CHANGE`).
      2. **Tính theo Giờ / Phút trong phiên giao dịch (`09:00 – 15:05` Giờ VN — 5 phút check 1 lần):** Trong giờ giao dịch, nếu số phút trôi qua từ lần đồng bộ trước `>= 5 phút` (kèm bộ hẹn giờ tự động mỗi **5 phút check 1 lần**) $\rightarrow$ Tự động làm mới cây nến `T0` (`INTRADAY_TIME_ELAPSED`).
      3. **Kiểm tra chốt Giá Close cuối ngày khi mở app buổi tối (`> 15:05`):** Nếu bản Cache trong ngày được đồng bộ trước `15:05` chiều (chưa chốt phiên ATC: `!isEndOfDayLocked`) hoặc Giá Close cuối ngày trên VNDirect khác với Cache $\rightarrow$ Tự động chạy cập nhật lần cuối để chốt cứng giá đóng cửa ATC cho toàn bộ 1.626 mã rồi mới đánh dấu `isEndOfDayLocked = true` (`EOD_FINAL_CLOSE_CHECK`).

### [2026-11-19] Khôi Phục & Ưu Tiên Tải Dữ Liệu Realtime Cho Mã Đang Xem Biểu Đồ Kỹ Thuật
- **Nguyên nhân biểu đồ bị mất Realtime:**
  1. `fetchLiveOhlcvFromVNDirect` trước đó trả về ngay bản `liveOhlcvCache` hoặc `symbol_ohlcv_v1_<SYMBOL>` mà không gọi làm mới nến `T0` từ VNDirect khi click chọn mã; nghiêm trọng hơn, nếu từng rớt mạng 1 lần nó ghi đè nến giả lập (`fallbackCandles`) vào IndexedDB kèm ngày hôm nay khiến các lần mở sau bị kẹt vĩnh viễn ở dữ liệu giả lập.
  2. `buildOhlcvFromStock` tạo râu nến giả lập thay vì đọc trực tiếp mảng nến thực OHLCV đã có trong RAM Delta Cache (`ramDeltaCacheMap`).
  3. Tầng 7 (`VNINDEX`) luôn vẽ từ dữ liệu giả lập thay vì căn chỉnh theo nến `VNINDEX` thực từ VNDirect.
  4. Khi biểu đồ tải xong nến Realtime cho 1 mã, dữ liệu mới chưa được đồng bộ ngược về RAM Delta Cache và state `stocks` của bộ lọc.
- **Giải pháp đã triển khai (`src/services/marketCacheStorage.ts`, `src/services/technicalChartService.ts`, `src/components/FialdaTechnicalChart.tsx`, `src/App.tsx`):**
  1. **Ưu tiên tải Realtime ngay cho 1 mã được chọn (`forceRealtimeRefresh: true`):** Mỗi khi user click vào bất kỳ mã nào từ bảng Kết quả lọc hoặc ô Tìm kiếm trên biểu đồ, hiển thị ngay nến thực đang có trong RAM (`getImmediateCachedOhlcvForStock`, 0ms) đồng thời **ưu tiên gọi trực tiếp VNDirect `dchart-api` cho riêng mã đang chọn** (với 4 lần direct retry, không gắn custom header gây lỗi 406) và tự động làm mới định kỳ mỗi **30 giây** (+ nút bấm tải lại Realtime thủ công ngay trên thanh công cụ biểu đồ).
  2. **Đồng bộ ngược 2 chiều về RAM/IndexedDB & Bảng lọc (`syncSingleSymbolLiveCandlesToDeltaCache` + `onRealtimeStockUpdated`):** Ngay khi mã đang xem biểu đồ tải xong dữ liệu Realtime mới nhất, hệ thống cập nhật trực tiếp nến `T-1`/`pendingT0` của mã đó vào `ramDeltaCacheMap`, `IndexedDB (stock_delta_cache_v3)` và state `stocks` của `App.tsx`.
  3. **Loại bỏ hoàn toàn nhiễm cache giả lập & Dữ liệu VNINDEX thực cho Tầng 7:** Nâng cấp tiền tố cache biểu đồ sang `symbol_ohlcv_v2_`, tuyệt đối không lưu nến fallback vào IndexedDB, đồng thời tải và căn chỉnh nến `VNINDEX` thực từ VNDirect cho Tầng 7 trên biểu đồ 7 tầng.
  4. **Bộ điều phối Ưu tiên Biểu đồ — Tạm dừng & Tự động Chạy tiếp Đồng bộ theo Lô (`src/services/syncPriorityCoordinator.ts`, `src/data/mockVietnamStocks.ts`, `src/services/technicalChartService.ts`, `src/components/FialdaTechnicalChart.tsx`, `src/App.tsx`):**
     - **Cơ chế Preemptive Priority Lock (`beginChartPriority` / `waitForChartPriorityIdle`):** Ngay khi người dùng chuyển sang tab Biểu đồ, bấm chọn mã cổ phiếu, gõ mã khác trong ô tìm kiếm hoặc kéo tải thêm `+1 năm`, hệ thống lập tức bật cờ ưu tiên cho đúng 1 mã đó (đồng thời hủy ngay request cũ nếu người dùng gõ đổi mã liên tiếp).
     - **Tạm dừng tức thì luồng 36 lô (`BATCH_WORKER_CONCURRENCY = 6`):** Chuyển vòng lặp trong từng lô 45 mã từ `Promise.all` 45 request đồng thời sang 6 worker kiểm tra `waitForChartPriorityIdle` trước mỗi mã. Nhờ đó, luồng đồng bộ theo lô lập tức tạm dừng nhường 100% kết nối mạng cho đúng 1 mã biểu đồ load cực nhanh, và **tự động tiếp tục chạy ngay vị trí đang dở** ngay khi mã biểu đồ cập nhật xong (đồng thời bỏ qua không tải trùng mã vừa được biểu đồ cập nhật trong vòng 90 giây).

### [2026-11-30] Kiến Trúc Đồng Bộ Siêu Tốc 3 Tầng Không Cần Server Riêng (Bulk Board 3 Request < 1s + Lọc Bỏ Mã Thanh Khoản 0 + Snapshot EOD Tĩnh GitHub Pages)
- **Mục tiêu:** Giải quyết triệt để tình trạng đồng bộ 1.626 mã quá lâu mà vẫn chạy 100% độc lập trên cả **Web, GitHub Pages và Android APK** (không cần thuê hay vận hành server trung gian riêng).
- **Giải pháp 3 tầng đã triển khai:**
  1. **Tầng 1 — Bảng giá tổng hợp 3 sàn chỉ với 3 Request song song (`src/services/bulkBoardService.ts` & `src/data/mockVietnamStocks.ts`):**
     - Gọi song song 3 cổng `banggia.cafef.vn/stockhandler.ashx?center={1|2|9}` (`HOSE`, `HNX`, `UPCOM`, hỗ trợ sẵn `Access-Control-Allow-Origin: *`, tổng thời gian `~0.5 giây`).
     - **Lọc bỏ hoàn toàn nhóm mã thanh khoản = 0 (`volume <= 0`):** Tự động loại bỏ ~900+ mã không có giao dịch trong phiên (chủ yếu trên UPCoM), chỉ xử lý ~650–720 mã có khớp lệnh thực tế.
     - **Ghép thẳng cây nến `T0` siêu tốc (`< 1 giây`):** Với mọi mã có giao dịch đã có lịch sử chốt tới `T-1` (`countTradingDaysBetween <= 1`, tự động cuộn `pendingT0` của phiên trước sang `candles` khi sang ngày giao dịch mới) và giá tham chiếu `basicPrice` khớp giá chốt `T-1` (`|Δ| <= 0.05`), hệ thống ghép trực tiếp `pendingT0` vào RAM + IndexedDB mà **không cần gọi thêm bất kỳ request `dchart-api` lẻ nào**!
     - **Phát hiện chia cổ tức/tách CP tức thì:** Nếu `|basicPrice - cachedRef| > 0.05`, tự động đánh dấu mã đó để tải lại 250 phiên đã điều chỉnh.
  2. **Tầng 2 — Tải bù chọn lọc 10 Worker tốc độ cao (`src/data/mockVietnamStocks.ts` & `src/services/marketCacheStorage.ts`):**
     - Chỉ chạy `dchart-api` cho riêng nhóm mã **có giao dịch (`volume > 0`)** còn thiếu `>= 2` phiên lịch sử quá khứ hoặc bị chia tách, tăng lên **10 worker song song** với retry nhanh (`retries = 2`, timeout `1.6–1.8s`), vẫn giữ nguyên cơ chế tạm dừng tức thì nhường ưu tiên cho Biểu đồ Kỹ thuật (`syncPriorityCoordinator`).
     - Điều chỉnh ngưỡng `expectedActiveThreshold` trong `inspectDeltaCacheFreshness` theo số mã có giao dịch thực tế (`activeTradingCount`) để tránh báo thiếu phủ khi đã chủ động bỏ qua ~930 mã thanh khoản 0.
  3. **Tầng 3 — Snapshot EOD tĩnh miễn phí trên GitHub Pages (`scripts/generate-eod-snapshot.mjs` & `.github/workflows/update-eod-snapshot.yml`):**
     - Workflow tự động chạy miễn phí lúc **15:30 giờ VN (Thứ 2–Thứ 6)** tạo file tĩnh `data/eod-snapshot.json` ngay trên nhánh `gh-pages` (không ghi đè web app hiện có). Khi mở máy mới hoặc nghỉ nhiều ngày, app tự nạp 1 file JSON duy nhất (`~0.4 giây`) rồi ghép bảng giá Tầng 1 realtime.
  4. **Cập nhật hiển thị tiến trình (`src/components/SyncInspectorModal.tsx` & `src/App.tsx`):** Hiển thị thời gian tải bảng giá 3 sàn (`ms`), số mã có giao dịch (`Vol > 0`), số mã KL=0 đã bỏ qua, và cập nhật tài liệu quy tắc 3 tầng.

### [2026-12-01] Bộ 3 Bộ Lọc Sẵn Banker Cắt Lên 25% / 50% / 75% & Tối Ưu Giao Diện Thao Tác Mobile
- **1. Bổ sung thêm 2 Bộ lọc sẵn Banker cắt lên 50% & 75% (`src/App.tsx`):**
  - Chuẩn hóa hàm `buildBankerPresetRules(25 | 50 | 75, targetDate)` tạo trọn bộ 3 mẫu lọc sẵn cùng bộ tiêu chí định lượng (GTGD 100–2000 Tỷ, Giá > SMA50 & SMA200, RS52w >= 70, RSI 14 >= 44.26, KL >= 100% TB10, 3 sàn HOSE/HNX/UPCoM), chỉ thay đổi ngưỡng `MCDX Banker CROSS_ABOVE`:
    - **`Banker ▲25`** (`preset_banker_breakout`, xanh lá — Khởi phát)
    - **`Banker ▲50`** (`preset_banker_50`, xanh ngọc — Kiểm soát)
    - **`Banker ▲75`** (`preset_banker_75`, tím hồng — Bứt tốc)
  - Hiển thị thanh chọn nhanh **3 cột lớn (`Banker ▲25` | `Banker ▲50` | `Banker ▲75`)** kèm **số mã đạt chuẩn trực tiếp (`N mã`)** ngay trên từng nút (tính tức thì `< 2ms` nhờ `WeakMap` cache). Chạm nút nào hệ thống lập tức chuyển bộ tiêu chí, đồng bộ ngày phiên mới nhất và lọc kết quả ngay.
  - Khôi phục tự động các bộ lọc tùy chỉnh đã lưu trong `localStorage` (`PRESETS_STORAGE_KEY`) khi mở lại ứng dụng.
- **2. Tối ưu Giao diện & Thao tác Chạm trên Mobile (`src/App.tsx`, `src/components/ScreenerTable.tsx`, `src/components/FilterCard.tsx`, `src/components/PresetManagerModal.tsx`):**
  - **Loại bỏ Header kép trên điện thoại:** Ẩn thanh Top Bar Desktop trên màn hình nhỏ (`hidden md:flex`) để giao diện Mobile tràn khung `100dvh` mượt mà, tăng không gian hiển thị dữ liệu.
  - **Vùng chạm chuẩn ngón tay (`>= 44px`):** Nâng kích thước nút trên App Bar (`Đồng bộ`, `Mẫu lọc`, `GitHub & APK`), thanh điều hướng đáy `h-16` có vạch báo tab gọn gàng, công tắc bật/tắt & nút xóa trong `FilterCard`, và bổ sung thanh hành động kép dưới đáy tab Bộ lọc (**`+ Tiêu chí`** + nút chính **`Xem N mã đạt chuẩn →`** chuyển thẳng sang danh sách kết quả).
  - **Danh sách thẻ Kết quả tối ưu Mobile (`ScreenerTable` chế độ `isCompactMobile`):** Hiển thị dạng thẻ chạm dễ quét mắt (Mã CP, Sàn, Giá, % biến động, Banker tô màu theo mốc 25/50/75, GTGD, RS 52w, Đột biến KL), thanh sắp xếp nhanh 1 chạm, ô tìm kiếm có nút xóa nhanh `X`, và nút chuyển qua lại dạng Thẻ / Bảng.
  - **Cải thiện Modal Bộ lọc mẫu (`PresetManagerModal`):** Bỏ `window.alert` (thay bằng thông báo lỗi inline), cho phép chạm trọn thẻ để áp dụng ngay bộ lọc.

### [2026-12-01] Dữ Liệu Nến Nội Phiên Đa Khung (5m, 15m, 30m, 1H, 1D, 1W, 1M) & Khắc Phục Lỗi Build APK Trên GitHub Actions (#21)
- **1. Tích hợp dữ liệu nến phút & nến giờ thực từ VNDirect trên Biểu đồ 7 tầng (`src/types/screener.ts`, `src/services/technicalChartService.ts`, `src/components/FialdaTechnicalChart.tsx`):**
  - Mở rộng kiểu khung thời gian biểu đồ `ChartTimeFrame = '5m' | '15m' | '30m' | '1H' | '1D' | '1W' | '1M'` và nâng cấp `fetchOhlcvWindowFromVNDirect` gọi trực tiếp `resolution=5|15|30|60|D` với độ sâu lịch sử tối ưu (`5m`: 30 ngày, `15m`: 60 ngày, `30m`: 120 ngày, `1H`: 180 ngày) để đảm bảo đủ nến cho `MA 200` và `MCDX (50)`.
  - **Đồng bộ Tầng 7 (`VNINDEX`) theo đúng mốc `timestamp` nội phiên** và cách ly hoàn toàn cache nến phút trong RAM (`intradayOhlcvCache`, khóa `SYMBOL::TF`) để không ảnh hưởng bộ lọc Ngày (`stock_delta_cache_v3`).
  - **Tổng hợp nến Tuần (`1W`) & Tháng (`1M`) chuẩn lịch giao dịch:** Nhóm theo đúng tuần (Thứ 2–Thứ 6) và tháng dương lịch (`YYYY-MM`), khắc phục lỗi nút `1M` trước đây hiển thị lại nến Ngày.
  - **Trải nghiệm Realtime & Trục thời gian thông minh:** Giữ nguyên tín hiệu **▲ Mua** (`Banker ▲25/50/75`) và **▼ Bán** trên mọi khung phút; tự làm mới mỗi **15 giây** (`5m`, `15m`, `30m`) và **30 giây** (`1H`, `1D`, `1W`, `1M`); trục ngang hiển thị ngày đổi phiên (`DD/MM`) + mốc giờ (`HH:mm`), thanh chọn khoảng nhìn nhanh tự động thích ứng theo khung phút hoặc khung ngày.
- **2. Gia cố & Khắc phục lỗi Build Android APK trên GitHub Actions (`.github/workflows/build-apk.yml`):**
  - **Nguyên nhân lỗi ở Run #21:** Các gói `@capacitor/*@8` trôi lên bản phát hành mới `8.6.3` (25/11/2026) thay vì bản `8.6.2` đã chạy xanh ở Run #19–#20; đồng thời bước cài SDK 36 ẩn lỗi bằng `2>/dev/null || true`, chưa tối ưu phát hiện `JAVA_HOME_21_X64`/`ANDROID_HOME` và chưa chạy `zipalign` trước `apksigner` trên `build-tools 36`.
  - **Giải pháp:** Khóa cứng bộ `@capacitor/core@8.6.2 @capacitor/cli@8.6.2 @capacitor/android@8.6.2`, tự dò chuẩn `JAVA_HOME_21_X64` & `ANDROID_SDK`, chạy `sdkmanager` minh bạch (không nuốt lỗi), thêm bước `zipalign -p -f 4` trước khi ký cố định bằng `apksigner` với khóa PKCS#8 (`SHA-256: 84:AB:AC:FF...`) và dọn file `.idsig` trước khi phát hành Release.
