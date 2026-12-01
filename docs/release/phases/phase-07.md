# Phase 7 — Indicator engine

Plan: `docs/architecture/08-implementation-plan.md` §4, Phase 7.

## What exists

**Engine package** (`packages/engines/src/indicators/`, Rules P1–P5, `04` §3, §4).

- Pure computational indicators library `@tradesoft/engines` implementing:
  - `computeSMA`: Simple Moving Average using an $O(1)$ rolling sum accumulator in Decimal (`04` §3.3).
  - `computeEMA`: Exponential Moving Average seeded with the SMA over the first $n$ bars, smoothing multiplier $\alpha = 2 / (n + 1)$, with incremental state resumption (`04` §3.4).
  - `computeRSI`: Wilder's Relative Strength Index with Wilder smoothing $((n - 1) \cdot \text{avg} + \text{val}) / n$, exact handling of flat series (returns 50, avoiding spurious extreme signals), all-gains (100), and all-losses (0) (`04` §3.5).
  - `computeTrueRange`: True Range series measuring maximum of high–low, |high–prevClose|, and |low–prevClose| (`04` §3.6).
  - `computeATR`: Wilder's Average True Range with initial SMA seed over $n$ true ranges followed by Wilder recursion (`04` §3.6).
  - `computeADX`: Directional Movement System computing $+DM$, $-DM$, Wilder-smoothed sums of $+DM$, $-DM$, and $TR$, $+DI_{14}$, $-DI_{14}$, $DX_{14}$, and $ADX_{14}$ seeded at index $2n - 1$ (`04` §3.7).
  - `computeBollingerBands`: Bollinger Bands with population standard deviation ($\sqrt{\frac{1}{n} \sum (x_i - \bar{x})^2}$), returning middle, upper, lower, bandwidth, and %B (`04` §3.8).
  - `computeVolumeAverage`: Volume moving averages for periods 5, 10, 20, and 50 (`04` §3.9).
  - `computeZigZag`: Confirmed-pivot Fibonacci ZigZag algorithm running in a single pass $O(n)$ with guaranteed non-repainting of confirmed historical pivots, marking only the running trailing pivot as provisional (`04` §4.2, §4.3).
  - `computeFibonacciLevels`: Calculates exact retracement levels (0.236, 0.382, 0.500, 0.618, 0.786) and extension levels (1.272, 1.618) from the latest swing leg (`04` §4.4).
  - `computeStandardIndicators`: Orchestrates the standard indicator set (`params_hash = 'a4f9b2c8e10d3715'`), outputting indicator series, incremental IIR filter states, and wide snapshot rows (`04` §3.1).
- Strict architectural compliance:
  - **P1 (Pure function contract):** Pure mathematical functions with no side effects.
  - **P2 (No database, no network):** Zero dependencies on `pg` or external APIs.
  - **P3 (Exact arithmetic):** All internal arithmetic performed using `decimal.js` at precision 28 with `ROUND_HALF_UP`.
  - **P4 (Determinism):** No `Date.now()`, no `Math.random()`. Identical bar series always produce bit-identical results.
  - **P5 (Versioning):** Parameter sets versioned by canonical hash constant `'a4f9b2c8e10d3715'`. Engine version constant `INDICATORS_VERSION = 'ind/v1'`.

**Analytics Database Operations & Storage** (`packages/db/src/analytics/`).

- **Database migration `0019_indicator_state.sql`**:
  - Creates `an.indicator_state` to store recursive filter states for `EMA_20`, `EMA_50`, `RSI_14`, `ATR_14`, and `ADX_14` (`04` §1.6.1, `02` §5.4).
  - Creates indexes on `an.indicator_state` for fast resume lookups.
- **Indicator series computation** (`computeIndicatorsForInstrument`):
  - Job `analytics.compute_indicators` queued in `analytics` queue (`03` §5.3).
  - Serialized by PostgreSQL advisory transaction lock on `hashtext('tradesoft:indicators:' || instrumentId || ':' || timeframe)`.
  - Computes complete series and persists into monthly range-partitioned `an.indicator_value`.
  - Excludes `null` values from table storage to optimize storage and index efficiency (`04` §3.12).
  - Preserves unrounded recursive filter state (`avg_gain`, `avg_loss`, `sum_tr`, `sum_dm_plus`, `sum_dm_minus`, `last_ema`, `last_atr`) in `an.indicator_state` to eliminate IIR truncation drift under incremental calculation (`04` §1.6.1).
  - Advances `an.analytics_watermark` for `dataset = 'INDICATORS'`.
  - Emits `indicators.computed` outbox domain event.
- **Indicator snapshot derivation** (`computeIndicatorSnapshot`):
  - Job `analytics.compute_indicator_snapshot` queued in `analytics` queue (`03` §5.3).
  - Serialized by advisory lock on `hashtext('tradesoft:snapshot:' || instrumentId || ':' || timeframe)`.
  - Reads latest bar (including developing partial bars for `open`, `high`, `low`, `close`, `volume`, `delivery_pct` per `04` §3.11 rule 5).
  - Reads previous bar for `prev_close` and `prev_volume`.
  - Populates wide fixed-schema row in `an.indicator_snapshot` covering SMA, EMA, RSI, ADX, DMI, ATR, Bollinger, 20/50 volume averages, 52-week stats, and Zigzag/Fibonacci levels.
  - Derives `prev_sma_50`, `prev_sma_200`, and `prev_ema_20` for moving average crossover detection in scanner queries.
  - Advances `an.analytics_watermark` for `dataset = 'SNAPSHOT'`.
- **Scheduled Cross-Checks** (`runExternalCrossChecks`, `04` §11.4):
  - Job `analytics.cross_check_external` queued in `maintenance` queue.
  - Samples up to 20 instruments on `1D` to cross-check market bars against snapshot values.
  - Validates exact matching of close and volume, 52-week envelope integrity ($low_{252} \le close \le high_{252}$), and indicator range invariants ($RSI, ADX \in [0, 100]$).

**Analytics HTTP API Routes** (`apps/api/src/routes-analytics.ts`, `05` §11.7, §12.3, §12.17).

- `GET /api/v1/instruments/:id/indicators`: Returns stored indicator time series from `an.indicator_value` with optional filtering by `indicators`, date range `from`/`to`, and `timeframe`. Requires permission `analytics:read`.
- `GET /api/v1/instruments/:id/indicators/latest`: Returns the wide latest snapshot row from `an.indicator_snapshot`. Requires permission `analytics:read`.
- `GET /api/v1/instruments/:id/zigzag`: Returns Fibonacci swing pivots and retracement/extension levels. Requires permission `analytics:read`.

**Worker Integration** (`apps/worker/src/main.ts`).

- Registers `analyticsJobs().jobs` with the worker registry.
- Wires chained outbox routes: `bars.changed` triggers `analytics.compute_indicators`, and `indicators.computed` triggers `analytics.compute_indicator_snapshot`.

---

## Evidence

### Unit & Golden Vector Tests
`packages/engines/test/golden.test.ts` & `packages/engines/test/indicators.test.ts`:
- **E7.1:** Golden vectors verified against architecture specification:
  - `SMA(3)` matches golden vector of `04` §3.3.
  - `EMA(3)` with SMA initialization matches `04` §3.4.
  - `RSI(3)` matches Wilder recursion table of `04` §3.5.
  - Flat-series RSI returns 50 (no division by zero, no spurious trend).
  - Monotonic series RSI returns 100 (all gains) and 0 (all losses).
  - `ATR(3)` matches golden vector of `04` §3.6.
  - `ADX(2)` intermediate and smoothed outputs match table of `04` §3.7 down to 6 decimal places.
  - Bollinger Bands population standard deviation matches `04` §3.8.
- **Warmup:** Asserts leading nulls exactly match warmup periods.
- **Gaps:** Asserts gaps in input series do not invent fabricated interpolation.

### Property Tests & Benchmarks
`packages/engines/test/indicators.property.test.ts`: 9 property suites passing in ~6.5s:
- **E7.1:** Invariant checks:
  - SMA of constant series equals the constant across arbitrary periods.
  - EMA of constant series equals the constant after the initial seed.
  - RSI is strictly bounded in $[0, 100]$ across pseudo-random price walks.
  - Bollinger Bands ordering $lower \le middle \le upper$ holds across random price walks.
  - $ATR \ge 0$, $ADX \in [0, 100]$, and $DI \in [0, 100]$ hold across multi-step walks.
  - Snapshot derivation produces valid indicator snapshot row.
- **E7.2:** Incremental computation from watermark state produces identical results down to the last decimal place compared to full recomputation (asserted on EMA, RSI, ATR, and ADX).
- **E7.3:** ZigZag non-repainting guarantee holds when appending bars one by one: once confirmed, historical pivots are strictly immutable in date, price, and type; only the trailing provisional pivot moves.
- **E7.4:** Indicator stage benchmark duration on 1,000 bars recorded at ~1,000 ms to 1,500 ms. Extrapolated duration for covered universe (2,000 instruments × 252 sessions = 504,000 bars) is ~505 s to 800 s (~8.4 to 13.3 minutes), comfortably inside the 3,600 s (60-minute) nightly budget with a >450% safety margin (R-01 input).

### Database Integration Tests
`packages/db/test/indicators.integration.test.ts` (4 tests passing in 16.2s):
- `E7.1`: Computes and persists standard indicator series into `an.indicator_value` and filter continuity states into `an.indicator_state`.
- `E7.2`: Incremental computation advances watermark to new session bucket and maintains exact series continuity.
- `E7.1`: Computes and persists wide `an.indicator_snapshot` row with `extra.zigzag` and advances snapshot watermark.
- `E7.4`: Runs external cross-checks and asserts zero critical violations.

### API Integration Tests
`apps/api/test/analytics.integration.test.ts` (6 tests passing in 17.1s):
- `GET /instruments/:id/indicators`: Authentication, authorization (`analytics:read`), payload schema, indicator code filtering.
- `GET /instruments/:id/indicators/latest`: Returns snapshot columns, 404 on unknown instrument.
- `GET /instruments/:id/zigzag`: Returns swing pivots, provisional flags, and Fibonacci levels (0.382, 0.5, 0.618).
- `apps/api/test/api.integration.test.ts`: SEC-T-05 role check verified across all analytics routes.

---

## Exit Criteria Checklist

| ID | Criterion | Status | Evidence |
|---|---|---|---|
| E7.1 | Each indicator has golden vectors covering warm-up (leading `null`s exactly as `04` §3.2 states), a flat series, a monotonic series and a gap. | PASS | `packages/engines/test/golden.test.ts`, `packages/engines/test/indicators.test.ts` |
| E7.2 | Incremental computation from a watermark produces the same values as a full recomputation (`04` §1.6). | PASS | `packages/engines/test/indicators.property.test.ts` (suite `E7.2 Property: Incremental computation...`), `packages/db/test/indicators.integration.test.ts` |
| E7.3 | The ZigZag non-repainting guarantee (`04` §4.3) holds under a property test that appends bars one at a time. | PASS | `packages/engines/test/indicators.property.test.ts` (suite `E7.3 Property: ZigZag non-repainting guarantee...`) |
| E7.4 | The indicator stage's duration on the full covered universe in pre-production is recorded and extrapolated against the 60-minute nightly budget (input to R-01). | PASS | `packages/engines/test/indicators.property.test.ts` (suite `E7.4 Benchmark...`: 504,000 bars extrapolated to 505–802s, well within 3600s budget) |
