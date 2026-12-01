# Phase 11 — Relative Strength (RS) Matrix Engine

Plan: `docs/architecture/08-implementation-plan.md` §4, Phase 11.
Analytics Specification: `docs/architecture/04-analytics-engines.md` §7.
API Specification: `docs/architecture/05-api.md` §12.6.

## What exists

### 1. Pure Calculation Engine (`@tradesoft/engines`)
- **RS Engine Core (`packages/engines/src/rs/calculator.ts`, `04` §7.1, §7.3):**
  - Relative Strength ratio formula:
    $$R_a = \frac{P_a(t)}{P_a(t - W)}, \quad R_b = \frac{P_b(t)}{P_b(t - W)}$$
    $$Ratio = \frac{R_a}{R_b}, \quad Score = (Ratio - 1) \times 100$$
  - Supported standard windows: $W \in \{21, 63, 126, 252\}$ trading sessions (`RS_SUPPORTED_WINDOWS`).
  - Supported price modes: `CLOSE` (standard unadjusted close) and `DELIVERY_WEIGHTED` ($P = \text{delivery\_value} / \text{delivery\_qty}$).
  - All financial math computed using `decimal.js` with 28-digit precision and `ROUND_HALF_UP`.
- **Ranking, Percentiles & Leader/Laggard Thresholds (`04` §7.5):**
  - Ordinal ranks $1 \dots n$ strictly enforced with deterministic tie-breaking:
    `score DESC, turnover DESC NULLS LAST, symbol ASC`.
  - Monotonic percentile calculation:
    - $P = 1.0000$ when $n = 1$.
    - $P = \frac{n - \text{rank}}{n - 1}$ rounded to 4 decimals when $n > 1$.
  - Leader threshold: $\text{rank} \le \max(1, \lceil 0.10 \times n \rceil)$ when $n \ge 2$.
  - Laggard threshold: $\text{rank} > n - \text{leader\_count}$ when $n \ge 2$.
  - For $n < 2$, both `is_leader` and `is_laggard` evaluate to `false`.
- **Trend & Slope Classification (`04` §7.6):**
  - Ordinary Least Squares (OLS) log-linear slope on the RS line over the evaluation window:
    - $\text{slope} > +0.0005 \implies \text{IMPROVING}$
    - $\text{slope} < -0.0005 \implies \text{DETERIORATING}$
    - Otherwise $\implies \text{STABLE}$
- **Unit & Property Tests (`packages/engines/test/rs.test.ts`, `packages/engines/test/rs.property.test.ts`):**
  - 9 unit tests verifying worked example, boundary conditions ($n=1, n=2$), deterministic tie-breaking, insufficient history handling, and slope classification.
  - Property tests verifying rank permutations, strictly monotonic percentiles, mutual exclusivity (`not (is_leader and is_laggard)`), and latency benchmarks.

### 2. Contracts & Validation Schemas (`@tradesoft/contracts`)
- **RS Contracts (`packages/contracts/src/rs.ts`):**
  - `rsPriceMode`: `'CLOSE' | 'DELIVERY_WEIGHTED'`.
  - `rsTrend`: `'IMPROVING' | 'STABLE' | 'DETERIORATING'`.
  - `rsWindow`: `21 | 63 | 126 | 252`.
  - `rsMatrixQuery`: Request query schema with validation for `groupId`, `groupCode`, `benchmarkId`, `benchmarkCode`, `asOfDate`, `priceMode`, `windows`, and `sortWindow`.
  - `rsMatrixRow`: Comprehensive member row schema with per-window scores, ratios, ranks, percentiles, slopes, and trends.
  - `rsMatrixFinding`: Data quality finding schema (e.g. `UNEXPLAINED_PRICE_DISCONTINUITY`).
  - `rsMatrixResponse`: Envelope with rows, metadata, benchmark returns, and findings.
  - Re-exported from root index (`packages/contracts/src/index.ts`).

### 3. Database Persistence & Background Jobs (`@tradesoft/db`)
- **RS Engine & Analytics (`packages/db/src/analytics/rs.ts`):**
  - `resolveWindowAnchorDate`: Traverses `ref.trading_calendar` (or historical daily bar sessions as fallback) to locate exact $W$ trading session lookback date.
  - `getCorporateActionFactors`: Computes cumulative product of split/bonus adjustments ($\prod \text{ratio\_from} / \text{ratio\_to}$) between anchor date and target date.
  - **Corporate Action Gate (`04` §7.2, E11.3):**
    - Protects the matrix from unrecorded corporate actions: if a member drops $> 35\%$ from anchor price with no recorded split/bonus action, the symbol is quarantined from ranking with `insufficient_history = true` and flagged with finding `UNEXPLAINED_PRICE_DISCONTINUITY`.
  - `computeRSForGroup`: Manages advisory lock `ops.lock_key_64('rs:' || groupId || ':' || baseId)`, computes window results, upserts into `an.rs_snapshot` and `an.rs_value`, records audit event with `adjusted_instruments`.
  - `getRSMatrix`: Assembles rows ordered by `(ranks[sortWindow] ASC NULLS LAST, symbol ASC)`, metadata, findings, and support for on-demand calculation.
- **Job Handlers (`packages/db/src/analytics/handlers.ts`, `03` §5.1, §5.3):**
  - Registered `analytics.compute_rs` handler in background job outbox processing pipeline.
- **Integration Tests (`packages/db/test/rs.integration.test.ts`):**
  - 5 comprehensive database integration tests verifying PostgreSQL calculations, all 7 pairing types, corporate action gate, and data-integrity invariants.

### 4. HTTP API (`apps/api`)
- **RS Endpoints (`apps/api/src/routes-rs.ts`):**
  - `GET /api/v1/rs/matrix`: Query matrix with permission `rs:read`.
  - `POST /api/v1/rs/compute`: Trigger on-demand matrix computation with permission `rs:compute`.
  - Resolves group and benchmark by either UUID (`groupId`/`benchmarkId`) or human-readable symbol (`groupCode`/`benchmarkCode`).
  - Rejects invalid configurations with 422 Unprocessable Entity (e.g. benchmark member of own group, invalid window set).
- **Integration Tests (`apps/api/test/rs.integration.test.ts`):**
  - 8 integration tests covering authentication (401), authorization (403), analyst access (200), symbol resolution, parameter validation, and on-demand compute triggering.

### 5. Frontend UI (`apps/web`)
- **RS Matrix Workspace (`apps/web/src/features/rs/RSMatrix.tsx`):**
  - Benchmark selection (NIFTY 50, NIFTY BANK, Gold, etc.) and group selection (NIFTY 500, Sector indices, custom groups).
  - Price mode selector (`CLOSE` vs `DELIVERY_WEIGHTED`).
  - Active window toggles ($W \in \{21, 63, 126, 252\}$) and Sort Window selector.
  - KPI summary cards displaying Universe Size, Active Leaders count, Active Laggards count, and Data Quality findings count.
  - Corporate Action Gate alert banner displaying impacted symbols and reasons.
  - Instant text filter across symbol and company name.
  - Quick filter chips for `All`, `Leaders Only`, and `Laggards Only`.
  - Interactive table displaying ranks, color-coded RS scores, percentiles, trend badges, and quick-launch links to Candlestick and Renko charts.
- **UI Tests (`apps/web/test/rs.test.ts`):**
  - Verified static markup rendering of workspace controls, headers, and actions.

---

## Exit Criteria Verification

| Criterion | Requirement | Status | Evidence |
| :--- | :--- | :---: | :--- |
| **E11.1** | Worked example of `04` §7.7 is a passing test (`RELIANCE` vs `NIFTY50`, $W = 63$, $t = \text{2026-03-13}$, $R_a = 1.089819$, $R_b = 1.030617$, $ratio = 1.057443$, $score = +5.744100$) | **PASS** | `packages/engines/test/rs.test.ts`, `packages/db/test/rs.integration.test.ts`, `apps/api/test/rs.integration.test.ts` |
| **E11.2** | Each of the 7 supported pairing types of `04` §7.4 has an automated test with a hand-computed expected score | **PASS** | `packages/db/test/rs.integration.test.ts` tests all 7 pairings: Index vs Index, Stock vs Index, Index vs Gold proxy, Index vs GS Composite synthetic, Index vs USD-INR FX, Index vs Bonds ETF proxy, Intra-group stocks |
| **E11.3** | Corporate-action gate of `04` §7.2 is enforced: unexplained price discontinuity (> 35% drop without corporate action in `ref.corporate_action`) is reported through a data-quality finding and flagged with `insufficient_history = true` | **PASS** | `packages/db/test/rs.integration.test.ts` test case: `enforces corporate action gate on unexplained price discontinuity (> 35% drop)` |
| **E11.4** | RS latency budget of `04` §10.1 is met at p95 for 500 members × 4 windows (< 260 ms) | **PASS** | `packages/engines/test/rs.property.test.ts` benchmark: measured **p50 = 73.44 ms**, **p95 = 100.87 ms** against < 260 ms target |

---

## Static Analysis & Quality Gate

- **Typecheck:** Clean 0 errors (`pnpm typecheck` across root and `apps/web`).
- **ESLint:** Clean 0 warnings, 0 errors across `@tradesoft/engines`, `@tradesoft/contracts`, `@tradesoft/db`, `apps/api`, and `apps/web`.
- **Database Rules:** Advisory locking via `ops.lock_key_64`, corporate action factor verification, strict idempotent upserts.
- **Architectural Purity:** `@tradesoft/engines` has 0 database/network imports, strict Decimal arithmetic.
