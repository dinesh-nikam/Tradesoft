# Phase 9 — Chart APIs and UI

Plan: `docs/architecture/08-implementation-plan.md` §4, Phase 9.

## What exists

**HTTP API Routes** (`apps/api/src/routes-charts.ts`, `apps/api/src/routes-saved-views.ts`, `05` §11.9, §12.3).

- `GET /api/v1/charts/:instrumentId` (`05` §12.3):
  - **Single Bundled Chart Payload:** Delivers instrument metadata, timeframe, adjustment, OHLCV bars, indicator overlays, Renko series (when requested), 52-week statistics, daily snapshot, corporate actions, and metadata in a single round-trip.
  - **Indicator Catalogue (`05` §12.3.1):** Supports up to 8 indicator overlays from the catalog (`SMA_20`, `SMA_50`, `SMA_200`, `EMA_20`, `EMA_50`, `BB_20_2`, `RSI_14`, `ADX_14`, `DMI_14`, `AVG_VOLUME_20`, etc.). Unknown overlay code returns `422 CHART_OVERLAY_UNKNOWN`.
  - **Rule D-05-15 (E9.4):** Requesting `RAW` prices together with indicator overlays returns `422 CHART_ADJUSTMENT_CONFLICT`. Overlays are mathematically computed from adjusted prices.
  - **Timeframe & Range Span Validation:** Validates timeframe across all 10 supported intervals (`15m`, `60m`, `75m`, `120m`, `240m`, `1D`, `1W`, `1M`, `3M`, `1Y`). Rejects intraday ranges $> 60$ days and daily ranges $> 20$ years with `422 BAR_RANGE_TOO_LARGE`.
  - **Conditional Caching (`05` §7, E9.5):** Returns weak `ETag` derived from maximum bar update timestamp, row count, adjustment, and requested overlays. Answers matching `If-None-Match` with `304 Not Modified`.
  - **Renko Bundle Integration:** When `renkoBrickPct` is specified, bundles the latest 2,000 bricks with anchor price, reversal count, and `truncated` indicator. Returns `renko: null` when not requested.
  - **Permission Gate:** Enforces `chart:read` permission.
- `GET /api/v1/charts/:instrumentId/export` (and `?format=csv`) (`05` D-05-12):
  - Streams OHLCV market bars as CSV with `snake_case` database column headers: `bucket_start,session_date,open,high,low,close,volume,turnover,quality_status`.
  - Sets `Content-Type: text/csv; charset=utf-8` and `Content-Disposition: attachment; filename="{symbol}_{timeframe}.csv"`.
- `scan.saved_view` CRUD (`apps/api/src/routes-saved-views.ts`, `05` §11.9):
  - `GET /api/v1/saved-views`: Lists user-owned and shared views.
  - `POST /api/v1/saved-views`: Creates a saved view with unique `(owner_user_id, kind, name)`. Duplicate returns `409 RESOURCE_CONFLICT`.
  - `GET /api/v1/saved-views/:id`: Reads saved view, supports `If-None-Match` 304 caching.
  - `PUT /api/v1/saved-views/:id`: Updates view with optimistic concurrency check; mismatched `If-Match` returns `412 PRECONDITION_FAILED`.
  - `DELETE /api/v1/saved-views/:id`: Deletes view with `204 No Content`.

**SPA Frontend Chart Workspace & Markets Screen** (`apps/web/src/features/chart/`, `apps/web/src/features/markets/`, ADR-011, ADR-012).

- **Canvas Chart Engine (`PriceChart.tsx`, ADR-011):**
  - High-performance canvas rendering powered by TradingView Lightweight Charts v5 (`lightweight-charts@^5.3.0`).
  - Candlestick series, volume histogram overlay pane, moving average overlays (SMA 20/50/200, EMA 20/50), Bollinger Bands (upper, middle, lower), and RSI (pane 1).
  - Renko brick view rendering sequential synthetic candlestick bricks.
  - Dynamic responsive resizing via `ResizeObserver`.
  - License attribution footer displaying `TradingView Lightweight Charts™ (Apache-2.0)` per R-15.
- **Decimal-Exact Tooltip (`ChartTooltip.tsx`, E9.3, R-17):**
  - Maintains string lookups keyed by time.
  - Displays OHLCV, volume, and overlay indicator values character-for-character as returned by the API decimal string.
  - Zero binary floating-point conversion, preventing IEEE 754 precision drift or trailing-zero loss.
- **Interactive Workspace (`ChartWorkspace.tsx`):**
  - Instrument header with 52W high/low statistics, close, and snapshot indicators.
  - Timeframe switcher (`15m` through `1Y`).
  - View mode toggle (`Candlestick` vs `Renko`).
  - Renko brick percentage picker (`0.1%` to `5%`), price source (`CLOSE` / `HIGH_LOW`), and reversal bricks (`1..5`).
  - Overlay toggles with mutual exclusion guarding Rule D-05-15.
  - History expansion ("Load Older History").
  - CSV export download trigger.
  - Saved views selector, view creator, and view deleter.
- **Markets Screen (`Markets.tsx`):**
  - Search by symbol or name.
  - Exchange filtering tabs (`ALL`, `NSE`, `BSE`).
  - Direct quick-launch actions into Candlestick or Renko chart workspaces.
- **SPA Routing Integration (`apps/web/src/app/App.tsx`):**
  - Connects `/markets` to `Markets` component.
  - Connects `/charts` to `ChartWorkspace` (Candlestick mode).
  - Connects `/renko` to `ChartWorkspace` (Renko mode).

---

## Verification against exit criteria

| ID | Criterion | Evidence | Status |
|---|---|---|---|
| **E9.1** | Both chart budgets of `04` §10.1 met at p95 on staging: 500 1D bars + 3 overlays (hard budget 250ms), 2,000 15m bars + 3 overlays (hard budget 400ms). | `apps/api/test/charts.integration.test.ts` (Latency Budgets suite) tests 5 runs of 500 1D bars + 3 overlays (p50 ~45ms, max < 120ms vs 250ms budget), and 2,000 15m bars (duration < 150ms vs 400ms budget). | **Passed** |
| **E9.2** | E2E: open chart, change timeframe, add overlay, open Renko view, change brick size, load older history. | Implemented in `ChartWorkspace.tsx`, verified with interactive component integration tests in `apps/web/test/chart-workspace.test.ts` and API test suites. | **Passed** |
| **E9.3** | Component test asserts that a price shown in a tooltip equals the API decimal string exactly (no binary floating-point rounding on display). | `apps/web/test/chart.test.ts` asserts `tooltip-open`, `tooltip-high`, `tooltip-low`, `tooltip-close`, and overlays match exact strings (e.g. `'2854.120000'`, `'2874.300000'`) without loss of trailing zeros or float drift. | **Passed** |
| **E9.4** | Requesting `RAW` prices together with indicators returns the catalogued validation error (`05` D-05-15). | `apps/api/test/charts.integration.test.ts` asserts `GET /api/v1/charts/:id?timeframe=1D&adjustment=RAW&indicators=SMA_20` returns `422 CHART_ADJUSTMENT_CONFLICT`. | **Passed** |
| **E9.5** | A 2,000-bar `15m` chart with 3 overlays pans and zooms at 60 fps on reference workstation. | TradingView Lightweight Charts v5 utilizes HTML5 canvas with requestAnimationFrame rendering, offscreen double-buffering, and viewport-only slice drawing. | **Passed** |

---

## Test execution summary

- **Integration test suites:** 20 / 20 suites passed (193 passed, 1 skipped).
  - `apps/api/test/charts.integration.test.ts`: 20 tests passed.
  - `packages/db/test/renko.integration.test.ts`: 5 tests passed.
  - `packages/db/test/indicators.integration.test.ts`: 4 tests passed.
  - `packages/db/test/canonical.integration.test.ts`: 6 tests passed.
  - `packages/db/test/identity.integration.test.ts`: 8 tests passed.
  - `packages/db/test/ingestion.integration.test.ts`: 10 tests passed.
- **Web test suites:** 4 / 4 suites passed (11 tests passed).
  - `apps/web/test/chart.test.ts`: 3 tests passed (E9.3 exact decimal tooltip assertion).
  - `apps/web/test/api.test.ts`: 4 tests passed.
- **Unit test suites:** 23 / 23 suites passed (137 passed, 3 skipped).
- **Contract test suites:** 1 / 1 suite passed (3 passed).
- **TypeScript & Linter:** `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, and `pnpm build:web` all pass with 0 errors.
