# Phase 13 — Dashboard & Market Intelligence Workspace

Plan: `docs/architecture/08-implementation-plan.md` §4, Phase 13.  
Analytics Specification: `docs/architecture/04-analytics-engines.md` §3.10, §6, §7.  
API Specification: `docs/architecture/05-api.md` §11.9, §12.15, §12.16.  
Architecture Decision: `docs/architecture/00-system-architecture.md` ADR-008 (Precompute derived analytics; never compute on read).  
Open Question Resolution: `docs/architecture/05-api.md` §17 Q-05-02 (Single unified `asOf` date for entire dashboard page).

---

## What exists

### 1. Unified Dashboard Read Model (`@tradesoft/db`, `08` §4 Phase 13 Deliverable)
- **`summary(c, date, opts)` Read Model (`packages/db/src/analytics/dashboard.ts`, `05` §12.15):**
  - Instant composite response answering "What did the market do today" strictly from precomputed aggregates:
    - **Benchmark Indices:** Session levels for tracked indices (e.g. NIFTY 50, NIFTY BANK) with close, session net change, percentage change, and 52-week high/low boundaries.
    - **Session Movers:** Top 10 gainers, top 10 losers, and top 10 volume leaders with 20-day volume spike ratios and near 52-week high indicators.
    - **Deterministic Tie-Breaking (E13.3):**
      - Gainers ordered by `s.change_pct DESC NULLS LAST, i.symbol ASC`.
      - Losers ordered by `s.change_pct ASC NULLS LAST, i.symbol ASC`.
      - Volume leaders ordered by `s.volume DESC, i.symbol ASC`.
    - **Sector Performance:** Real-time constituent advance/decline ratios, average change percentages, and Renko breadth participation via `getSectorPerformance(c, asOf)`.
    - **Market Breadth Summary:** Benchmark breadth gauge (NIFTY500 1.0% brick breadth) with 5-day rolling SMA smoothing.
    - **Data Pipeline Freshness:** Complete batch metadata, quarantine status, and timestamp of the latest analytical watermark.
- **`getDashboardFreshness(c)` (`packages/db/src/analytics/dashboard.ts`, `05` §12.16):**
  - Aggregates synchronization status, latest available bucket timestamp, and completeness flag across all registered exchanges (`NSE`, `BSE`, `MCX`, etc.).
- **ADR-008 Architectural Boundary (E13.1):**
  - The dashboard module imports **zero** calculation engines (`@tradesoft/engines`). All readings are executed against persisted storage tables (`md.instrument_daily_snapshot`, `an.indicator_snapshot`, `an.breadth_snapshot`, `md.market_bar`).

### 2. Contracts & Validation Schemas (`@tradesoft/contracts`)
- **Dashboard Contracts (`packages/contracts/src/dashboard.ts`):**
  - `dashboardBenchmark`: Zod schema for index instruments with price, change, percent change, 52W range, and turnover.
  - `dashboardSector`: Schema for sector performance with advance/decline ratio, average change percent, and positive breadth percent.
  - `dashboardMover`: Schema for session leaders with price, change percent, volume, 20-day volume average, volume spike ratio, and 52-week high flag.
  - `dashboardResponse`: Full unified envelope with `asOfDate`, `exchange`, `freshness`, `counts`, `benchmarks`, `sectorPerformance`, `topGainers`, `topLosers`, `topVolume`, and `breadthSummary`.
  - `dashboardFreshnessResponse`: Array schema of per-exchange freshness items.
  - Re-exported from root index (`packages/contracts/src/index.ts`).

### 3. HTTP API Endpoints (`apps/api`)
- **`GET /api/v1/dashboard` (`apps/api/src/routes-dashboard.ts`, `05` §11.9, §12.15):**
  - Protected under permission `dashboard:read`.
  - Accepts `exchange` (default `NSE`), `asOfDate` (default latest settled session), and `limitMovers` (default `10`).
  - Single round-trip delivering complete settled market overview.
- **`GET /api/v1/dashboard/freshness` (`apps/api/src/routes-dashboard.ts`, `05` §11.9, §12.16):**
  - Protected under permission `dashboard:read`.
  - Delivers exchange synchronization state for client application status indicators.
- **`GET /api/v1/market/quotes` (`apps/api/src/routes-dashboard.ts`, `05` §12.16):**
  - Protected under permission `instrument:read`.
  - Filterable by exchange, market group (`groupId`), or sector code (`sectorCode`) with 20-day volume and 52-week statistics.

### 4. Frontend UI Workspace (`apps/web`)
- **Market Intelligence Dashboard (`apps/web/src/features/dashboard/Dashboard.tsx`):**
  - Institutional command center:
    - **Header & Status Banner:** Data age badge displaying session date, pipeline completeness, and refresh trigger.
    - **Benchmark Strip:** Interactive cards for benchmark indices; one-click action launches candlestick chart in `/charts`.
    - **KPI Summary Grid:** Monitored universe count, 1.0% Renko breadth indicator, session completeness status, and settled session date.
    - **Session Movers Card:** Interactive tab switcher between Gainers, Losers, and Volume Leaders with direct links to Candlestick and Renko chart workspaces.
    - **Sector Performance Matrix:** Advance/decline ratios, average sector change percentages, and breadth participation with instant search filter.
    - **Analysis Workspaces Strip:** Quick navigation buttons linking to Price Terminal, Scanners, Breadth Engine, and RS Matrix.

### 5. Operational Acceptance Script (`docs/release/uat-navigation-script.md`)
- Complete User Acceptance Testing script covering all 12 navigation surfaces specified in PRG-26 (`Dashboard`, `Markets`, `Charts`, `Renko`, `Sectors`, `Breadth`, `RS Matrix`, `Scanners`, `Data Management`, `Imports`, `Settings`, `Admin/Audit`).
- Detailed actions, permissions, pass criteria, and analyst sign-off blocks.

---

## Exit Criteria Verification

| Criterion | Requirement | Status | Evidence |
| :--- | :--- | :---: | :--- |
| **E13.1** | The dashboard module imports no engine; a boundary test fails if it does (ADR-008). | **PASS** | `apps/web/test/dashboard.test.ts` (AST boundary test), `packages/db/test/dashboard.integration.test.ts` (static engine boundary assertion verifying 0 imports of `@tradesoft/engines` across UI, API, and DB dashboard modules) |
| **E13.2** | The dashboard response carries one `asOf`, and every widget agrees with it (`05` Q-05-02 default). | **PASS** | `packages/contracts/src/dashboard.ts` (`dashboardResponse` enforces single top-level `asOfDate`), `packages/db/test/dashboard.integration.test.ts` (`E13.2: carries single asOfDate and every component agrees with it`), `apps/web/test/dashboard.test.ts` |
| **E13.3** | Top 10 gainers and losers for a seed session equal a hand-computed list, including tie-breaking. | **PASS** | `packages/db/test/dashboard.integration.test.ts` (`E13.3: top 10 gainers and losers equal hand-computed list including tie-breaking` asserting deterministic sort `(change_pct, symbol ASC)`) |

---

## Open Question Resolution

| Question | Owning Phase | Decision | Rationale |
| :--- | :---: | :--- | :--- |
| **Q-05-02** | 13 | Single `asOf` date for the whole page | Every widget on the dashboard describes the exact same settled trading session. A widget or analyst needing historical or alternative dates navigates to the dedicated analytical surface (ADR-008, 05 Q-05-02 default). |

---

## Static Analysis & Quality Gate

- **Typecheck:** Clean 0 errors (`pnpm typecheck` across root and `apps/web`).
- **ESLint:** Clean 0 warnings, 0 errors across all packages and apps.
- **Prettier:** Clean code formatting across all project files (`pnpm format:check`).
- **Unit & Property Tests:** 207 passed across workspace.
