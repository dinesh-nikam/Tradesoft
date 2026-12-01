# Phase 6 — Canonical time-series storage

Plan: `docs/architecture/08-implementation-plan.md` §4, Phase 6.

## What exists

**Engine package** (`packages/engines`, Rules P1–P5, `04` §1.2).

- Pure computational library `@tradesoft/engines` containing:
  - `bucketForIntraday`, `computeIntradayBuckets`: Intraday session anchoring and bucketing (`04` §2.1–§2.4).
  - `higherTimeframeKey`, `getIsoWeekKey`, `getCalendarMonthKey`, `getCalendarQuarterKey`, `getCalendarYearKey`: Calendar timeframe partitioning (`04` §2.5).
  - `aggregateBars`: Deterministic aggregation of source bars into OHLCV, volume, turnover, delivery percentage, open interest, partial flags, and quality status.
  - `compute52wStats`: 52-week lookback statistics (`high_252`, `low_252`, `pct_from_high`, `pct_from_low`, `sessions_used`) with 252-session sliding window and 60-session minimum threshold (`04` §3.10).
  - `computeSyntheticCompositeBar`: Equal-weighted 1000-rebased composite bar computation (`04` §7.8, Assumption A11).
  - `calculateCumulativeFactor`, `adjustBarPrices`: Price and volume back-adjustments using Decimal arithmetic.
- Strict architectural compliance:
  - **P1 (Pure function contract):** No side effects, no mutations.
  - **P2 (No database, no network):** Zero dependencies on `pg`, HTTP, or file systems.
  - **P3 (Exact arithmetic):** All calculations use `decimal.js` (precision 28, `ROUND_HALF_UP`). Zero `Math.round` or binary IEEE-754 floats for monetary prices.
  - **P4 (Determinism):** No `Date.now()`, no `Math.random()`. Identical inputs produce byte-identical outputs.
  - **P5 (Versioning):** Engine version constants (`ENGINE_VERSION`, `TIMEFRAME_ENGINE_VERSION`, etc.) exported.

**Canonical Database Operations** (`packages/db/src/canonical/`).

- **Intraday derivation** (`deriveIntradayTimeframes`):
  - Derives `60m`, `75m`, `120m`, and `240m` bars from authoritative `15m` ingestion bars.
  - Anchors to `ref.trading_calendar` session bounds (`session_open_at`, `session_close_at`).
  - Flags partial final buckets (e.g. 15:15–15:30 IST for 60m, 13:15–15:30 IST for 240m) as `is_partial = true`.
  - Enforces `INV-D1`: `import_batch_id = null`.
- **Higher timeframe derivation** (`deriveHigherTimeframes`):
  - Derives `1W`, `1M`, `3M`, `1Y` bars from authoritative `1D` bars (`04` §2.5, §2.6).
  - Multi-session period bounds: `bucket_start` is `session_open_at` of the first session in the period; `session_date` is the date of the last session in the period.
  - Partial higher timeframe handling: marks incomplete periods (e.g. current week) as `is_partial = true`, updated to `false` when period completes.
  - Enforces `INV-D2`: Daily bars are never derived from intraday bars.
- **Corporate Action Adjustments** (`rebuildAdjustments`, `getAdjustmentFactors`):
  - Extracts split and bonus actions from `ref.corporate_action`.
  - Calculates event factor = `ratio_from / ratio_to` and stores in `md.bar_adjustment_factor` keyed by `(instrument_id, session_date)`.
  - Query-time back-adjustment: cumulative factor is product of all event factors strictly after `bar.session_date` (`04` §7.2, `05` §12.2.1).
- **Daily Snapshots** (`refreshDailySnapshot`):
  - Populates `md.instrument_daily_snapshot` with session OHLCV, turnover, delivery %, open interest, `prev_close`, and `change_pct`.
- **52-Week Statistics** (`compute52wStats`):
  - Computes and upserts `md.instrument_stat_52w` when `sessions_used >= 60`.
- **Synthetic Instrument Series** (`computeGSCompositeBars`):
  - Generates synthetic `1D` bars for `GS_COMPOSITE` rebased to 1000 at base session (`04` §7.8, Assumption A11).
  - Writes rows with `import_batch_id = null` and `is_synthetic = true`.
- **Watermarking & Invalidation** (`advanceWatermark`, `invalidateAndRecompute`):
  - Tracks watermark progression in `an.analytics_watermark` for `DERIVED_BARS`, `SNAPSHOTS`, and `STATS_52W`.
  - Cascading invalidation: correcting a `15m` bar re-derives intraday series; correcting a `1D` bar re-derives `1W`, `1M`, `3M`, `1Y` bars and refreshes snapshots/stats (`04` §1.7).
- **Nightly Invariant Verifier** (`verifyCanonicalInvariants`):
  - Queries `inv_d1a`, `inv_d1b`, `inv_d2`, `inv_d3`, `inv_ohlc`, `inv_volume`, `inv_adjustment_factor`, `inv_daily_snapshot`, and `inv_stat_52w` (`04` §11.3).
  - Reports all violations cleanly.

**Worker Jobs** (`apps/worker/src/main.ts`, `packages/db/src/canonical/handlers.ts`).

- `canonical.derive_timeframes`: Intraday and higher-timeframe bar derivations.
- `canonical.rebuild_adjustments`: Adjustment factor computation from corporate actions.
- `canonical.refresh_daily_snapshot`: Daily snapshot refreshes.
- `canonical.compute_52w_stats`: 52-week statistics calculations.
- Chained outbox routes registered on events `bars.changed` and `corporate_action.changed`.

**API** (`apps/api/src/routes-market-data.ts`, `05` §12.2).

- `GET /api/v1/market-data/bars`:
  - `ADJUSTED` by default with query-time multiplicative back-adjustment; `adjustment=RAW` opt-in.
  - Span validation: intraday range capped at 90 days (`BAR_RANGE_TOO_LARGE`); daily capped at 20 years.
  - Date validation: `from <= to` required (`DATE_RANGE_INVALID`).
  - Authorization: `marketdata:read` required.
  - Provenance: `includeProvenance=true` returns `importBatchId` and requires `ingestion:read` (`BAR_INCLUDE_PROVENANCE_FORBIDDEN`).
  - Bucket start alignment: 00:00:00Z for daily bars per `05` §12.2.
- `GET /api/v1/market-data/bars/latest`: Returns latest bar for instrument and timeframe.
- `GET /api/v1/market-data/snapshots`: Returns instrument snapshots for a session date.
- `GET /api/v1/instruments/:id/statistics/52w`: Returns 52-week stats series.

**Database Migrations**.

- `0018_higher_timeframe_integrity.sql`: Updates `md.check_bar_session()` deferred trigger to support multi-session higher timeframes (`1W`, `1M`, `3M`, `1Y`) where `bucket_start` corresponds to the first session and `session_date` corresponds to the last session of the period (`04` §2.5).

---

## Evidence

### Unit Tests
`packages/engines/test/`: 17 tests across 3 suites, all passing in < 50ms:
- `bucketing.test.ts`: Verifies exact worked example of `04` §2.7:
  - NSE 240m timeframe produces 2 buckets (one 240m, one 135m partial).
  - NSE 60m timeframe produces 7 buckets (six 60m, last 15m partial).
  - ISO week, month, quarter, and year grouping keys verified.
- `aggregate.test.ts`: Pure aggregation of source bars into OHLCV, volume, turnover, delivery %, open interest, partial flags, and quality status.
- `stats.test.ts`: 52-week statistics lookback window, threshold checks (< 60 returns null), sign conventions (pctFromHigh <= 0, pctFromLow >= 0).

### Database Integration Tests
`packages/db/test/canonical.integration.test.ts`: 6 tests passing against PostgreSQL 18 in ~25 seconds:
- **E6.1:** Derives NSE 240m (2 buckets) and 60m (7 buckets) from 15m bars, with `is_partial` correctly flagged on the final 15-minute chunk.
- **E6.2:** Property test confirms that no derived bucket crosses a session boundary for any calendar session (`bucket_start >= session_open_at and bucket_start < session_close_at`).
- **E6.3:** 1:2 split corporate action fixture demonstrates continuous adjusted closes across ex-dates (`adjustedPostClose / adjustedPrevClose = 1.0`), while raw closes show the 50% drop.
- **E6.4:** Idempotency verified (second derivation over unchanged inputs produces identical row count); mutating a 1D bar close and running `invalidateAndRecompute` re-derives affected `1W` and `1M` bars with the corrected value.
- **E6.5:** Nightly invariant verifier reports 0 violations on clean database; correctly detects injected defect class INV-D1a (derived bar with `import_batch_id != null`) and INV-D1b (ingestion bar with `import_batch_id = null`); returns to clean after reversion.
- **Snapshots & 52w stats:** Generates daily snapshot with `prev_close` and `change_pct = -50.0%`, and 52-week stats with `sessions_used >= 60`.

### API Integration Tests
`apps/api/test/market-data.integration.test.ts`: 7 tests passing in ~15 seconds:
- 401 Unauthorized without bearer token.
- 403 Forbidden when role lacks `marketdata:read`.
- Default `ADJUSTED` response applies cumulative factor (52.5000 vs raw 105.0000 on 1:2 split).
- Opt-in `RAW` response returns unmodified prices.
- `includeProvenance=true` requires `ingestion:read` (`BAR_INCLUDE_PROVENANCE_FORBIDDEN` returned if lacking).
- Intraday range span limit (> 90 days returns 422 `BAR_RANGE_TOO_LARGE`).
- Latest bar, snapshots, and 52-week statistics endpoints return expected schemas.

### Static Verification
- `pnpm static` (`pnpm typecheck && pnpm lint && pnpm format:check`) passes with 0 errors across all workspace packages and apps.

---

## Decisions recorded

1. **Pure Engine Architecture (`@tradesoft/engines`):**
   - Pure function contract isolated in `@tradesoft/engines`. Zero I/O or stateful dependencies.
   - All arithmetic uses `decimal.js` with precision 28 and `ROUND_HALF_UP`.
2. **Bar Ownership Contract (INV-D1, INV-D2):**
   - Derived bars (`60m`, `75m`, `120m`, `240m`, `1W`, `1M`, `3M`, `1Y`) must always have `import_batch_id IS NULL`.
   - Ingestion bars (`15m`, `1D`) must always have `import_batch_id IS NOT NULL`, except for synthetic instruments (`GS_COMPOSITE`) whose `1D` bars are engine-written with `import_batch_id = null`.
3. **Multi-Session Integrity Trigger (`0018_higher_timeframe_integrity.sql`):**
   - Updated `md.check_bar_session()` deferred constraint trigger to recognize that `1W`, `1M`, `3M`, and `1Y` bars span multiple sessions: `bucket_start` is the session open of the first session, and `session_date` is the exchange date of the last session.
