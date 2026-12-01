# Phase 10 — Sector and Breadth Engine, Dynamic Groups

Plan: `docs/architecture/08-implementation-plan.md` §4, Phase 10.
Analytics Specification: `docs/architecture/04-analytics-engines.md` §6.
API Specification: `docs/architecture/05-api.md` §11.7, §12.5.

## What exists

### 1. Pure Calculation Engine (`@tradesoft/engines`)
- **Breadth Definition & Invariants (`packages/engines/src/breadth/calculator.ts`, `04` §6.1, §6.3):**
  - Evaluates Renko brick trend participation for group members:
    - `positive_bricks = count(members whose latest brick printed today is UP)`
    - `negative_bricks = count(members whose latest brick printed today is DOWN)`
    - `unchanged_bricks = eligible_members − positive_bricks − negative_bricks` (residual count of constituents with no brick printed today)
    - `positive_pct = round_half_up(positive_bricks / eligible_members × 100, 4)`
    - Strict invariant enforced: `positive_bricks + negative_bricks + unchanged_bricks == eligible_members`.
  - Zero eligible members edge case (`04` §6.3): writes `positive_pct = 0.0000`, all counts `0`, and `sma5_positive_pct = null`.
- **5-Period Rolling SMA (`packages/engines/src/breadth/sma.ts`, `04` §6.4):**
  - `computeBreadthSMA5(currentPositivePct, previousPositivePcts)` computes rolling average over the last 5 available sessions (not calendar days). Returns `null` when fewer than 5 observations exist.
- **Eligibility Engine (`packages/engines/src/breadth/calculator.ts`, `04` §6.2):**
  - Encapsulates the 5 canonical criteria:
    1. Active group membership window on `session_date` (`added_on <= session_date and (removed_on is null or removed_on > session_date)`).
    2. Active instrument status (`status = 'ACTIVE'` and `delisting_date is null or delisting_date > session_date`).
    3. Traded on `session_date` (1D bar exists, not halted).
    4. Bar quality valid (`quality_status <> 'QUARANTINED'`).
    5. Renko brick set exists with at least one brick printed on or before `session_date`.

### 2. Contracts & Validation Schemas (`@tradesoft/contracts`)
- **Breadth Contracts (`packages/contracts/src/breadth.ts`):**
  - `breadthPoint`: Schema for individual breadth observations.
  - `breadthResponse`: Full historical series response with group metadata, timeframe, brick percentage, pagination, and `meta.isStale` flag.
  - `breadthLatestItem` & `breadthLatestResponse`: Dashboard and sector-level latest breadth items.
  - `sectorPerformanceItem` & `sectorPerformanceResponse`: Sector advances/declines, average change %, and positive breadth %.
- **Dynamic Group Contracts (`packages/contracts/src/group.ts`):**
  - `dynamicGroupRule`: Enforces closed predicate set (`EXCHANGE`, `SECTOR`, `INDEX`, `INSTRUMENT_TYPE`, `STATUS`, `SYMBOL_IN`, `SYMBOL_PREFIX`) with combinators `AND` / `OR` (`00` §5, `06` §10).
  - `resolveGroupResponse`: Response schema for resolved dynamic membership preview.

### 3. Database Persistence & Background Jobs (`@tradesoft/db`)
- **Dynamic Group Resolution & Materialisation (`packages/db/src/analytics/dynamic-groups.ts`):**
  - `compileDynamicRule`: Compiles AST rules to SQL predicates safely with parameterized queries.
  - `resolveDynamicGroup`: Resolves active instruments matching dynamic rule as of a specified date.
  - `materialiseDynamicGroup`: Atomically synchronizes membership into `ref.market_group_member` using Postgres advisory lock `ops.lock_key_64('group:' || groupId)`. Closes removed members softly (`removed_on = asOfDate`) and inserts new members (`added_on = asOfDate`), ensuring reproducible historical membership (E10.3).
- **Breadth Engine & Analytics (`packages/db/src/analytics/breadth.ts`):**
  - `computeBreadthForGroup`: Evaluates 5 eligibility rules against database tables, reads latest Renko brick at or before `sessionDate`, computes breadth point, fetches previous 4 snapshots, computes rolling SMA5, and upserts into `an.breadth_snapshot`.
  - Cascading Recompute (`04` §6.4): Automatically recomputes SMA-5 for the subsequent 4 sessions whenever historical rows are updated.
  - `getBreadthSeries`, `getLatestBreadth`, and `getSectorPerformance` query services.
- **Job Handlers (`packages/db/src/analytics/handlers.ts`, `03` §5.1, §5.3):**
  - `analytics.compute_breadth` (`ComputeBreadthPayload`): Idempotent queue-backed breadth compute job.
  - `group.materialise_dynamic` (`MaterialiseDynamicGroupPayload`): Idempotent dynamic group materialisation job.

### 4. HTTP APIs (`apps/api`)
- **Breadth Routes (`apps/api/src/routes-breadth.ts`, `05` §11.7, §12.5):**
  - `GET /api/v1/breadth`: Returns historical breadth series guarded by `breadth:read`. Supports `groupId` (UUID or code), `timeframe`, `brickPct`, date range, and pagination. Rejects unmaterialized dynamic groups with `422 BREADTH_GROUP_INELIGIBLE`.
  - `GET /api/v1/breadth/latest`: Returns latest breadth snapshots across groups for dashboards.
  - `GET /api/v1/sectors/performance`: Returns sector advance/decline ratios, average daily price change %, and breadth. Guarded by `sector:read`.
  - `POST /api/v1/groups/:id/materialise`: Manually or system-triggered materialisation of dynamic membership. Guarded by `group:write`.
- **Dynamic Group CRUD Updates (`apps/api/src/routes-reference.ts`):**
  - `POST /api/v1/groups`: Accepts `isDynamic: true` and validates `dynamicRule` using `dynamicGroupRule.safeParse`. Invalid rules return `422 GROUP_DYNAMIC_RULE_INVALID`.
  - `PATCH /api/v1/groups/:id`: Updates dynamic rules.
  - `POST /api/v1/groups/:id/resolve`: Previews resolved member IDs as of a given date.

### 5. Frontend UI (`apps/web`)
- **Breadth Workspace (`apps/web/src/features/breadth/BreadthWorkspace.tsx`):**
  - Interactive dashboard supporting both Market Breadth and Sector Performance views.
  - Controls: group selector, timeframe switcher (`1D`, `1W`, `1M`), and Renko brick percentage picker (`0.1%` to `5%`).
  - KPI Cards: Total Members, Eligible Members, UP Bricks, DOWN Bricks, Unchanged Bricks, Positive Breadth %, and 5-Period SMA %.
  - Dual-line SVG breadth chart with 50% benchmark reference line, overbought (>70%) and oversold (<30%) zones, and session hover tooltips.
  - Historical observation table with pagination and sorting.
  - Sector Performance overview table with Advance/Decline ratios and sector breadth.
- **Dynamic Group Builder (`apps/web/src/features/groups/GroupBuilder.tsx`):**
  - UI for creating dynamic groups with closed predicate conditions (`EXCHANGE`, `SECTOR`, `INSTRUMENT_TYPE`, `STATUS`, `SYMBOL_PREFIX`).
  - Action button to save and immediately materialise group membership.
- **Navigation Integration (`apps/web/src/app/App.tsx`):**
  - Wired `/breadth` and `/sectors` navigation items to `BreadthWorkspace`.

---

## Verification against exit criteria

| ID | Criterion | Evidence | Status |
|---|---|---|---|
| **E10.1** | The worked example of `04` §6.7 is a passing test. | Unit test (`packages/engines/test/breadth.test.ts`) and PostgreSQL integration test (`packages/db/test/breadth.integration.test.ts`) test NIFTY500 on 2026-03-13 with 500 members: 493 eligible, 331 UP, 154 DOWN, 8 unchanged, `67.1400%` breadth, and rolling SMA-5 `61.4295%` (`61.4293%` with printed typo value). | **Passed** |
| **E10.2** | Eligibility edge cases of `04` §6.2 (insufficient history, suspended or delisted member, member joining mid-window, halted member, quarantined bar) each have a test. | Unit test suite (`packages/engines/test/breadth.test.ts`) and PostgreSQL integration suite (`packages/db/test/breadth.integration.test.ts`) verify each edge case individually in isolation and assert correct exclusion from both numerator and denominator. | **Passed** |
| **E10.3** | A dynamic group resolved twice for the same date returns the same members, and membership changes are visible only from their effective date. | PostgreSQL integration test (`packages/db/test/breadth.integration.test.ts`) verifies: (1) dynamic group resolved twice on `date1` returns identical members; (2) materialised twice on `date1` produces zero duplicate mutations (`added: 0, removed: 0`); (3) changes made on `date2` take effect on `date2` while `asOfDate = date1` queries continue to return the original historical membership. | **Passed** |

---

## Test execution summary

- **Breadth Engine Unit Tests (`packages/engines/test/breadth.test.ts`):** 11 / 11 tests passed.
- **Breadth Database Integration Tests (`packages/db/test/breadth.integration.test.ts`):** 4 / 4 tests passed (E10.1 worked example in Postgres, E10.2 database eligibility checks, E10.3 reproducibility & effective-date visibility, query API & sector performance).
- **Breadth API Integration Tests (`apps/api/test/breadth.integration.test.ts`):** 13 / 13 tests passed (Breadth series, latest breadth, sector performance, dynamic group CRUD, preview resolve, materialisation, E10.3 reproducibility and effective-date visibility in API, and invalidation recompute).
- **Web Component Tests (`apps/web/test/breadth.test.ts`):** 3 / 3 tests passed (Breadth Workspace, Sector Performance mode, Dynamic Group Builder).
- **Typecheck & Linter:** `pnpm typecheck` and `pnpm lint` pass with 0 errors.
