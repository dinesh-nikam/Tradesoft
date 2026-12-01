# TradeSoft — Frontend Audit (Phase 0)

- **Audit date:** 2026-11-29
- **Scope:** `apps/web/src` (38 source files), `apps/web/test` (8 files, 28 tests), built SPA
- **Runtime status:** not exercised in a browser during this audit. Findings are from source inspection plus the last successful `vite build` (719 kB / 199 kB gzip). No screenshots or clicks were performed.

## 1. Stack and structure

| Aspect | Implementation |
| :--- | :--- |
| Framework | React 19 + Vite, TypeScript strict, plain CSS |
| Routing | Hand-rolled history router in `app/App.tsx` (switch on `location.pathname`), no router library |
| Data access | `lib/api.ts` — in-memory access token, single-flight refresh with Web Locks across tabs, CSRF header from `ts_csrf`, JSON/FormData/CSV handling, problem+json → `ApiProblem` |
| Auth state | Auth context with `/auth/me` bootstrap and permission set |
| Navigation | `lib/nav.ts` — 19 items, each with the permission its API requires; `visibleNav()` filters |
| Charts | Custom SVG (`features/chart/PriceChart.tsx`, `ChartWorkspace.tsx`, `ChartTooltip.tsx`) |
| Design system | CSS tokens/components in `apps/web/src/styles` (glass/console visual language) |

## 2. Screen inventory and state

| Route | Screen file | Lines | Backend used | Status |
| :--- | :--- | ---: | :--- | :--- |
| `/dashboard` | `features/dashboard/Dashboard.tsx` | 476 | `GET /dashboard`, `/dashboard/freshness` | IMPLEMENTED |
| `/markets` | `features/markets/Markets.tsx` + `Heatmap.tsx` | 449 + 402 | `/instruments`, `/market-data/snapshots`, `/market/quotes` | IMPLEMENTED |
| `/charts` | `features/chart/ChartWorkspace.tsx` | 815 | `/charts/:instrumentId`, `/instruments/:id/indicators` | IMPLEMENTED |
| `/renko` | same workspace (Renko mode) | — | `/instruments/:id/renko`, `/renko/sets` | IMPLEMENTED |
| `/sectors` | `features/breadth/BreadthWorkspace.tsx` (`initialView="sectors"`, `App.tsx:850`) | 799 (shared) | `/breadth`, `/sectors/performance` | IMPLEMENTED — shares the breadth workspace |
| `/breadth` | `features/breadth/BreadthWorkspace.tsx` | 799 | `/breadth`, `/breadth/latest` | IMPLEMENTED |
| `/rs-matrix` | `features/rs/RSMatrix.tsx` | 760 | `/rs/matrix`, `/rs/compute` | IMPLEMENTED |
| `/scanners` | `features/scanners/Scanners.tsx` | 621 | 11 scanner endpoints | IMPLEMENTED |
| `/backtest` | `features/backtest/Backtest.tsx` | 526 | 7 backtest endpoints | IMPLEMENTED |
| `/research` | `features/research/Research.tsx` | 370 | 5 research endpoints | PARTIAL — context only, no model |
| `/data` | `features/data/DataManagement.tsx` | 1,117 | reference CRUD (34 endpoints) | IMPLEMENTED |
| `/imports` | `features/imports/Imports.tsx` | 772 | 11 ingestion endpoints | IMPLEMENTED |
| `/trades` | `features/trades/Trades.tsx` | 1,385 | 24 trade endpoints | IMPLEMENTED |
| `/alerts` | `features/alerts/Alerts.tsx` | 592 | `/alerts`, `/alerts/events`, `/insider` | PARTIAL — no alert evaluation backend |
| `/cohorts` | `features/cohorts/Cohorts.tsx` | 646 | 4 cohort endpoints | IMPLEMENTED |
| `/settings` | `features/settings/Settings.tsx` | 365 | `GET/PUT /admin/settings` | **BROKEN (404)** |
| `/admin/users` | `features/admin/Users.tsx` | 329 | `/users` list works; `/users/:id` | **BROKEN (detail 404)** |
| `/admin/jobs` | `features/admin/Jobs.tsx` | 360 | `/admin/jobs` works; `/:id`, `/:id/attempts` | **BROKEN (detail 404)** |
| `/admin/audit` | `features/admin/Audit.tsx` | 579 | `/admin/audit-events`, `/admin/security-events` | **BROKEN (404)** |
| Login/Signup/Forgot/Reset | `features/auth/*` | 1,600+ | 10 auth endpoints | IMPLEMENTED |
| Group builder | `features/groups/GroupBuilder.tsx` | 296 | `/groups`, `/groups/:id/members` | IMPLEMENTED |

## 3. Requirement mapping — 13 specified navigation groups

| Required item | Present? | Where | Gap |
| :--- | :---: | :--- | :--- |
| Dashboard | Yes | `/dashboard` | — |
| Market Overview | Partial | `/markets` (heatmap + snapshots) | No dedicated overview screen |
| Charts | Yes | `/charts` | — |
| Technical Indicators | **No** | indicators only as chart overlays | No screen, no nav item, no indicator catalogue API |
| Renko | Yes | `/renko` | Shares one workspace with Charts (acceptable, but no independent layout) |
| Sector Analysis | Yes | `/sectors` renders `BreadthWorkspace` in sectors view (`App.tsx:850`) | Shares one component with Breadth |
| Market Breadth | Yes | `/breadth` | — |
| RS Matrix | Yes | `/rs-matrix` | — |
| Scanners | Yes | `/scanners` | — |
| Backtesting | Yes | `/backtest` | — |
| AI Research | Partial | `/research` | Deterministic context only; nothing "AI" runs |
| Data Management & Imports | Yes | `/data`, `/imports` | Two screens, both complete |
| System Administration | Partial | `/admin/users`, `/admin/jobs`, `/admin/audit`, `/settings` | Four entries, three of which call unregistered endpoints |

`apps/web/src/lib/nav.ts` includes `/sectors` with permission `sector:read`, but `App.tsx`'s render switch has no `/sectors` case shown in the audited region; the nav item therefore risks a fallback screen. Verify in a browser before shipping.

## 4. Findings

| ID | Severity | Finding | Evidence |
| :--- | :--- | :--- | :--- |
| FE-01 | **Critical** | Four admin screens and the account section call 21 unregistered endpoints; they render 404s | `App.tsx`, `features/admin/*`, `features/settings/Settings.tsx`; §API_AUDIT 2.1 |
| FE-02 | High | No standalone Technical Indicators screen or indicator catalogue | `lib/nav.ts` (absent), `routes-analytics.ts` (fixed set only) |
| FE-03 | High | "AI Research" implies a model; the screen is a deterministic context viewer | no model client anywhere in `apps/web` or API |
| FE-04 | Low | Sector Analysis and Breadth share one 799-line workspace (`BreadthWorkspace` with `initialView`); a sector change can regress breadth and there are no view-level tests | `App.tsx:847-851`, `features/breadth/BreadthWorkspace.tsx` |
| FE-05 | Medium | Reserved-feature screens (alerts) present rules but no events can be produced | `trades/alerts.ts` has no evaluator |
| FE-06 | Medium | Oversized components: `Trades.tsx` 1,385, `DataManagement.tsx` 1,117, `ChartWorkspace.tsx` 815 | line counts |
| FE-07 | Medium | No E2E/browser tests; 8 unit files cover 28 assertions for 19 screens | `apps/web/test/*` |
| FE-08 | Low | Manual router duplicates URL-state logic; no deep-link tests | `App.tsx` |
| FE-09 | Low | Accessibility not audited; labels/focus styles exist but contrast and keyboard paths are unverified | source inspection only |
| FE-10 | Low | Bundle is a single 719 kB chunk (199 kB gzip); code-splitting absent | last `vite build` |
| FE-11 | Info | Auth client design is sound: token in memory, single-flight refresh, cross-tab lock, CSRF header | `lib/api.ts:1-60` |

## 5. Frontend test coverage

| File | Tests | Covers |
| :--- | ---: | :--- |
| `api.test.ts` | 4 | refresh, CSRF, problem parsing |
| `chart.test.ts` | 3 | scale/series maths |
| `chart-markers.test.ts` | 10 | marker placement |
| `chart-workspace.test.ts` | 1 | workspace assembly |
| `dashboard.test.ts` | 5 | dashboard shaping |
| `breadth.test.ts` | 3 | breadth view data |
| `rs.test.ts` | 1 | RS layout |
| `scanners.test.ts` | 1 | scanner list |

No screen-render tests (React Testing Library) and no route/permission tests. Permission gating is only proven by reading `visibleNav`.

## 6. Verification status

- 394 unit tests pass, including the 28 web tests (this run).
- `vite build` previously produced a working bundle; the audit did not rebuild the SPA.
- No browser was opened; **no screen was visually verified**. The 404 defects are inferred from the route table and the client calls, not observed in a running app.
