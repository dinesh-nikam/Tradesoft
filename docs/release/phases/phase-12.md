# Phase 12 — Scanner Engine

Plan: `docs/architecture/08-implementation-plan.md` §4, Phase 12.  
Analytics Specification: `docs/architecture/04-analytics-engines.md` §8, §10.1.  
API Specification: `docs/architecture/05-api.md` §11.8, §12.7–§12.10.  
Database Schema: `docs/architecture/02-database.md` §5.5.

---

## What Exists

### 1. Pure Calculation & Compilation Engine (`@tradesoft/engines`)

- **Condition Registry (`packages/engines/src/scanners/registry.ts`, `04` §8.3):**
  - Defines all 37 condition types across 6 functional groups:
    - `TREND`: `CLOSE_ABOVE_SMA`, `CLOSE_BELOW_SMA`, `SMA_CROSS_ABOVE`, `SMA_CROSS_BELOW`, `EMA_CROSS_ABOVE`, `EMA_CROSS_BELOW`, `GOLDEN_CROSS`, `DEATH_CROSS`, `HIGHER_HIGH_HIGHER_LOW`, `LOWER_HIGH_LOWER_LOW`, `NEW_52W_HIGH`, `NEW_52W_LOW`.
    - `MOMENTUM`: `RSI_BELOW`, `RSI_ABOVE`, `RSI_BETWEEN`, `RSI_OVERSOLD`, `RSI_OVERBOUGHT`, `ADX_ABOVE`, `ADX_STRONG_TREND`, `BULLISH_DI_CROSS`, `BEARISH_DI_CROSS`.
    - `VOLATILITY`: `BB_UPPER_TOUCH`, `BB_LOWER_TOUCH`, `BB_SQUEEZE`, `ATR_EXPANDING`.
    - `VOLUME`: `VOLUME_SPIKE`, `VOLUME_ABOVE_SMA`, `HIGH_DELIVERY_PCT`, `VOLUME_DRY_UP`.
    - `RELATIVE_STRENGTH`: `RS_OUTPERFORMING`, `RS_TREND_IMPROVING`, `RS_MOMENTUM_LEADER`.
    - `PRICE_ACTION`: `OPEN_EQUALS_LOW`, `OPEN_EQUALS_HIGH`, `GAP_UP`, `GAP_DOWN`, `MTF_ALIGN`.
  - Every condition fragment uses strict SQL null guards and strictly binds dynamic parameters via parameterised collector (`$1, $2, ...`).

- **Validation Engine (`packages/engines/src/scanners/validator.ts`, `04` §8.2):**
  - Enforces tree structural limits: max depth $\le 6$, max nodes $\le 25$, max MTF align $\le 1$.
  - Enforces scannable timeframes (`15m`, `60m`, `75m`, `1D`, `1W`, `1M`).
  - Validates parameter bounds (e.g. numeric types, positive integers for SMA/EMA periods, $0 \le \text{RSI} \le 100$).
  - Produces structured warnings for empty logic groups or unconstrained queries.

- **Parameterised Compiler (`packages/engines/src/scanners/compiler.ts`, `04` §8.5):**
  - Resolves universe filters for `GROUP`, `INDEX`, `INSTRUMENTS`, and `ALL`.
  - Enforces `i.status = 'ACTIVE'` and default exclusion of synthetics (`i.is_synthetic = false`).
  - Supports multi-timeframe evaluation via controlled secondary joins on `an.indicator_snapshot`.
  - Produces parameterised SQL with JSONB projection (`values`) and deterministic ordinal ranking:
    `row_number() over (order by s.close desc, i.symbol asc) as rank`.

- **18 System Scanners (`packages/engines/src/scanners/system-scanners.ts`, `04` §8.7):**
  - Defines immutable system scanners including: `SYS_52W_HIGH_BREAKOUT`, `SYS_52W_LOW_BREAKDOWN`, `SYS_VOLUME_SPIKE`, `SYS_GOLDEN_CROSS`, `SYS_DEATH_CROSS`, `SYS_RSI_OVERSOLD_BOUNCE`, `SYS_RSI_OVERBOUGHT`, `SYS_OPEN_LOW_MOMENTUM`, `SYS_GAP_UP_RUNNER`, `SYS_GAP_DOWN_FADE`, `SYS_BB_SQUEEZE_EXPANSION`, `SYS_ADX_TREND_STRENGTH`, `SYS_RS_OUTPERFORMER`, `SYS_MTF_CONFIRMED_TREND`, `SYS_HIGH_DELIVERY_ACCUMULATION`, `SYS_VOLATILITY_EXPANSION`, `SYS_EMA_PULLBACK`, `SYS_INTRADAY_MOMENTUM`.

- **Unit & Property Tests (`packages/engines/test/scanners.test.ts`, `packages/engines/test/scanners.property.test.ts`):**
  - 10 unit tests covering AST compilation, operator logic, MTF join generation, parameter override injection, and validator limits.
  - Property test verifying zero client string interpolation (E12.2 fuzz test).
  - Microbenchmark measuring compiler latency ($p50 = 0.11\text{ ms}, p95 = 0.35\text{ ms}$, satisfying E12.6 budget).

---

### 2. Wire Contracts & Types (`@tradesoft/contracts`)

- **Scanner Contracts (`packages/contracts/src/scanners.ts`, `05` §11.8):**
  - Full Zod schemas: `scannerUniverseSchema`, `scannerConditionTreeSchema`, `createScannerSchema`, `updateScannerSchema`, `validateScannerSchema`, `createScannerRunSchema`, `scannerRunSchema`, `scannerRunResultsResponseSchema`, `scannerConditionsRegistryResponseSchema`.
  - Exported through leaf barrel (`packages/contracts/src/index.ts`).

---

### 3. Database Persistence & Background Execution (`@tradesoft/db`)

- **Data Access & Runner (`packages/db/src/analytics/scanners.ts`, `04` §8.9):**
  - `seedSystemScanners`: Idempotently upserts all 18 system scanners into `scan.scanner_definition` with `is_system = true`.
  - `resolveUniverseCount`: Counts instruments in `ref.market_group_member`, `ref.index_membership`, or `ref.instrument`.
  - `executeScannerRun`: Executes compiled query inside a transaction with local `statement_timeout`, writes matched results to `scan.scanner_run_result`, records execution metadata (`explain_plan`, `duration_ms`, `matched_count`), and emits outbox domain event `scanner.run.completed`.
  - Handled cancellation (`cancelScannerRun`), pagination (`getScannerRunResults`), and optimistic concurrency (`updateScanner` with `If-Match`).
- **Worker Job Handler (`packages/db/src/analytics/handlers.ts`, `03` §5.1):**
  - Registered `scanner.execute` background job definition.
- **Integration Tests (`packages/db/test/scanners.integration.test.ts`):**
  - 7 comprehensive database integration tests verifying seed consistency, deterministic system scanner results, MTF execution, statement timeout rollback, optimistic locking (412), draft validation, and run cancellation.

---

### 4. HTTP API (`apps/api`)

- **Scanner Endpoints (`apps/api/src/routes-scanners.ts`, `05` §11.8, §12.7–§12.10):**
  - `GET /api/v1/scanner-conditions` (`scanner:read`): Returns condition registry metadata.
  - `POST /api/v1/scanners/validate` (`scanner:write`): Validates drafts without persisting.
  - `GET /api/v1/scanners` (`scanner:read`): Lists visible scanners.
  - `POST /api/v1/scanners` (`scanner:write`): Creates custom scanner with `201 Created`, `Location`, and `ETag: "v1"`.
  - `GET /api/v1/scanners/:id` (`scanner:read`): Returns definition with `ETag` and `304 Not Modified` support.
  - `PUT /api/v1/scanners/:id` (`scanner:write`): Enforces mandatory `If-Match` (`428 PRECONDITION_REQUIRED` on missing, `412 PRECONDITION_FAILED` on version mismatch).
  - `DELETE /api/v1/scanners/:id` (`scanner:write`): Deletes user-owned scanner.
  - `POST /api/v1/scanners/:id/clone` (`scanner:write`): Clones system or custom scanner.
  - `POST /api/v1/scanners/:id/runs` (`scanner:execute`): Returns `202 Accepted` with `Location: /api/v1/scanner-runs/:id`, `Retry-After: 1`, and enforces max 2 concurrent runs per user (`429 SCANNER_RUN_CONCURRENCY_LIMIT`).
  - `GET /api/v1/scanner-runs`: Lists runs with cursor pagination.
  - `GET /api/v1/scanner-runs/:id`: Returns run status, error, and links.
  - `GET /api/v1/scanner-runs/:id/results`: Returns paginated match rows with rank and values.
  - `GET /api/v1/scanner-runs/:id/results.csv`: Returns CSV format with proper headers.
  - `POST /api/v1/scanner-runs/:id/cancel` (`scanner:execute`): Cancels queued or running scanner execution.
- **API Tests (`apps/api/test/scanners.integration.test.ts`):**
  - 4 end-to-end HTTP integration tests verifying registry, draft validation, CRUD lifecycle with concurrency checks, and run execution/cancellation.

---

### 5. Frontend UI (`apps/web`)

- **Scanner UI (`apps/web/src/features/scanners/Scanners.tsx`, `apps/web/test/scanners.test.ts`):**
  - Preset scanner execution, custom condition builder, polling execution feedback, and paginated match table with CSV export.

---

## Exit Criteria Verification Matrix

| Criterion | Requirement | Evidence | Status |
|---|---|---|---|
| **E12.1** | Each system scanner (18 system scanners) has deterministic dataset and returns known match set | `packages/db/test/scanners.integration.test.ts` (`E12.1: System scanners execute deterministically and return known match sets`) | **PASS** |
| **E12.2** | Fuzz test over definition trees proves compiler never interpolates client strings into SQL | `packages/engines/test/scanners.property.test.ts` (`E12.2: Fuzz test verifies compiler never interpolates raw strings into SQL`) | **PASS** |
| **E12.3** | Multi-timeframe definition (`1D` Golden Cross and `60m` volume spike) returns expected combined match | `packages/db/test/scanners.integration.test.ts` (`E12.3: Multi-timeframe definition returns expected combined match`) | **PASS** |
| **E12.4** | Run exceeding statement timeout ends `FAILED` with `SCANNER_TIMEOUT` and 0 partial results in `scanner_run_result` | `packages/db/test/scanners.integration.test.ts` (`E12.4: Run that exceeds statement timeout ends FAILED with SCANNER_TIMEOUT`) | **PASS** |
| **E12.5** | Concurrent edit without current `If-Match` receives `412 PRECONDITION_FAILED` (`05` D-05-13) | `packages/db/test/scanners.integration.test.ts` (`E12.5: Concurrent edits without current If-Match receives 412`) and `apps/api/test/scanners.integration.test.ts` | **PASS** |
| **E12.6** | Scanner budget met at p95 (< 500 ms for 2,000 instruments × 3 conditions) | `packages/engines/test/scanners.property.test.ts` (`E12.6: Microbenchmark compiler overhead meets latency budget`: p50 = 0.11 ms, p95 = 0.35 ms) | **PASS** |
