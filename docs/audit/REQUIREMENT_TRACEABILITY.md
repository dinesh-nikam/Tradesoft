# TradeSoft — Requirement Traceability (Phase 0 Audit)

Baseline: the TradeSoft Master Execution Requirements, cross-checked against the approved specification set (`docs/architecture/00`–`09`). Every requirement is classified against code that exists today.

Classification key: **NOT_IMPLEMENTED**, **PARTIALLY_IMPLEMENTED**, **IMPLEMENTED**, **TESTED**, **VERIFIED**, **BLOCKED**.

> No requirement is **VERIFIED** in this audit. Verification requires a running PostgreSQL instance and a started API; the audit host has neither (`psql` absent, no Docker, `TEST_DATABASE_URL` unset). **TESTED** means the unit/contract suites that cover it pass on this host. Integration suites are skipped by `describe.skipIf(!url)` (`packages/testing/src/database.ts`).

## 1. Platform, architecture and constraints

| ID | Requirement | Status | Evidence | Gap |
| :--- | :--- | :--- | :--- | :--- |
| R-ARCH-01 | Monorepo with strict package boundaries; pure engines/domain | IMPLEMENTED | `pnpm-workspace.yaml`, `packages/engines` has no DB import | `routes-admin.ts` shared utilities (A-06) |
| R-ARCH-02 | TypeScript everywhere, ESM, `.ts` import extensions | IMPLEMENTED | 0 violations in inspected files | — |
| R-ARCH-03 | No `enum`, `namespace`, parameter properties | IMPLEMENTED | static scan: 0 occurrences | — |
| R-ARCH-04 | Decimal arithmetic for money; no binary floats | IMPLEMENTED | `decimal.js`; 0 float columns in 28 migrations | `parseFloat`/`toFixed` occurrences (144) are display/parsing, not storage; needs review in `feeds` |
| R-ARCH-05 | PostgreSQL 16, forward-only checksummed migrations | IMPLEMENTED | `packages/db/src/migrate.ts`, 28 files, advisory lock | Runtime unverified |
| R-ARCH-06 | Production deployment topology (Caddy, api, worker, scheduler, migrate) | IMPLEMENTED | `infra/compose/docker-compose.prod.yml`, `Caddyfile` | Image build stage absent from CI |
| R-ARCH-07 | Desktop (Electron) client | NOT_IMPLEMENTED | no Electron dependency, no builder config | Whole requirement missing |
| R-ARCH-08 | Backend language mandated as TypeScript/Fastify (ADR-021) | IMPLEMENTED | `apps/api` Fastify | — |

## 2. Authentication, authorisation, security

| ID | Requirement | Status | Evidence | Gap |
| :--- | :--- | :--- | :--- | :--- |
| R-SEC-01 | Argon2id password hashing, policy, lockout | IMPLEMENTED | `packages/db/src/identity/`, config policy | Runtime unverified |
| R-SEC-02 | JWT access tokens with rotation, revocation, key rotation | IMPLEMENTED | `identity/tokens.ts`, `RevocationSet`, keyring | — |
| R-SEC-03 | Refresh token in HttpOnly cookie + CSRF double submit | IMPLEMENTED | `platform.ts` `setSessionCookies`, `requireCsrf`; used at `routes.ts:441,454` | Cookie is always `Secure` — local HTTP dev flows need HTTPS or a flag |
| R-SEC-04 | TOTP MFA, encrypted at rest, recovery | PARTIALLY_IMPLEMENTED | enrol/verify registered; `DELETE /auth/mfa` unregistered | MFA cannot be disabled |
| R-SEC-05 | Session listing and revocation | PARTIALLY_IMPLEMENTED | `routes-admin.ts` unregistered | API 404 |
| R-SEC-06 | RBAC: permission catalogue, role matrix, enforcement | PARTIALLY_IMPLEMENTED | `0012` seeds; per-route `config.permission`; boot-time enforcement | Role editing endpoints unregistered |
| R-SEC-07 | API keys with scoped permissions | IMPLEMENTED | `identity/api-key.ts`, `/api-keys` | — |
| R-SEC-08 | Every route declares access (fail-closed at boot) | IMPLEMENTED | `platform.ts` `onReady` hook | Hook is only as good as registration; admin module misses it entirely |
| R-SEC-09 | Rate limiting on reads/writes and auth buckets | PARTIALLY_IMPLEMENTED | `MemoryLimiter` + `hitShared` | Per-process limits; shared counter only for auth |
| R-SEC-10 | Security headers on all responses | IMPLEMENTED | `SECURITY_HEADERS` in `platform.ts`; Caddy duplicates HSTS/CSP | — |
| R-SEC-11 | CSP suitable for the SPA | PARTIALLY_IMPLEMENTED | API sends `default-src 'none'`; Caddy sends SPA CSP with `style-src 'unsafe-inline'` | Two different CSPs; requires review |
| R-SEC-12 | CSRF on all cookie-authenticated mutations | PARTIALLY_IMPLEMENTED | only refresh/logout use cookies, both guarded | Documented risk if cookies are extended |
| R-SEC-13 | Audit trail hash-chained and verifiable | PARTIALLY_IMPLEMENTED | `packages/db/src/audit.ts`, `verify` endpoint registered | Read endpoint unregistered; verification unrun |
| R-SEC-14 | Security event recording (denied access, login failures) | IMPLEMENTED | `recordSecurityEvent` in `preHandler` | Read surface missing |
| R-SEC-15 | No secrets in repository | PARTIALLY_IMPLEMENTED | `.env` ignored, only `.env.example` tracked | `jwt_key.pem` (real Ed25519 key) untracked but present and not git-ignored |
| R-SEC-16 | Secret validation and production hardening | IMPLEMENTED | `packages/config/src/index.ts` | — |
| R-SEC-17 | Upload hardening (streaming, size caps, type checks) | PARTIALLY_IMPLEMENTED | `apps/api/src/multipart.ts` (field caps, single file), body cap 1 MiB / Caddy 20 MB | No MIME/extension allow-list or CSV structural pre-check at transport |
| R-SEC-18 | SQL injection resistance | IMPLEMENTED | parameterised SQL; dynamic fragments are whitelisted builders (`set.sql`, `where`) | Needs one review pass over `scanners.ts` EXPLAIN interpolation (constant only) |

## 3. Reference and market data

| ID | Requirement | Status | Evidence | Gap |
| :--- | :--- | :--- | :--- | :--- |
| R-REF-01 | Exchange, calendar, special sessions | IMPLEMENTED | `ref.exchange`, `ref.trading_calendar`, `routes-reference.ts` | — |
| R-REF-02 | Instrument master with identifiers and lot data | IMPLEMENTED | `ref.instrument`, 34 reference endpoints | — |
| R-REF-03 | Sector/industry hierarchy | IMPLEMENTED | `ref.sector`, CRUD | — |
| R-REF-04 | Corporate actions and price adjustment | IMPLEMENTED | `ref.corporate_action`, canonical adjustment | Adjustment maths unverified against data |
| R-REF-05 | Dynamic market groups | IMPLEMENTED | `analytics/dynamic-groups.ts`, `GroupBuilder.tsx` | — |
| R-DATA-01 | CSV/EOD upload with batch lifecycle | IMPLEMENTED | `routes-ingestion.ts` (11), `ingestion/batches.ts` | — |
| R-DATA-02 | Validation: schema, duplicates, calendar, OHLC, outliers | IMPLEMENTED | `ingestion/pipeline.ts` | Tests are integration-only → BLOCKED here |
| R-DATA-03 | Rejects, reprocess, reconcile, correction batches | IMPLEMENTED | endpoints + `md.import_reject` | — |
| R-DATA-04 | Canonical series with partial-bar semantics | IMPLEMENTED | `canonical/`, `md.market_bar.is_partial` | — |
| R-DATA-05 | Provider/live feeds integrated through validation | PARTIALLY_IMPLEMENTED | 6 adapters + 6 CLIs write `md.market_bar` directly | Bypasses validation; 6 hardcoded dev DSNs |
| R-DATA-06 | Licensed sources only, documented | PARTIALLY_IMPLEMENTED | `docs/release/data-sources.md` lists exchange EOD only | Yahoo/TradingView/Moneycontrol/NSE polling absent from register; agreement numbers unverifiable |
| R-DATA-07 | Data freshness surfaced to the user | IMPLEMENTED | `GET /dashboard/freshness`, `md.data_quality` | `md.dashboard_cache` unused |
| R-DATA-08 | Bars API with pagination and limits | IMPLEMENTED | `/market-data/bars`, `/charts/:instrumentId` | Duplicate read paths (D-01) |

## 4. Analytics

| ID | Requirement | Status | Evidence | Gap |
| :--- | :--- | :--- | :--- | :--- |
| R-AN-01 | Standard indicator set exactly as specified | IMPLEMENTED / TESTED | `indicators/standard.ts`, golden vectors | — |
| R-AN-02 | Extended indicators (MACD, VWAP, Stochastic, Supertrend, OBV…) | NOT_IMPLEMENTED | no implementations | Product nav requires "Technical Indicators" |
| R-AN-03 | Incremental indicator persistence with state | IMPLEMENTED | `an.indicator_value`, `indicator_snapshot` | — |
| R-AN-04 | ZigZag pivots | IMPLEMENTED / TESTED | `indicators/zigzag.ts`, endpoint | — |
| R-AN-05 | Renko bricks (percentage and ATR) with sets | IMPLEMENTED / TESTED | `engines/src/renko`, `/renko`, `/renko/sets` | — |
| R-AN-06 | Renko persisted and charted | IMPLEMENTED | `an.renko_*` tables, `ChartWorkspace` | — |
| R-AN-07 | Breadth metrics and breadth SMA | IMPLEMENTED / TESTED | `engines/src/breadth`, `analytics/breadth.ts` | — |
| R-AN-08 | Breadth API (series, latest, sectors) | IMPLEMENTED | `routes-breadth.ts` (4) | No `/sectors/:id/breadth` endpoint as specified |
| R-AN-09 | RS matrix, rankings, leaders/laggards | PARTIALLY_IMPLEMENTED | `routes-rs.ts`: `/rs/matrix`, `/rs/compute` | Missing compare/rankings/leaders endpoints |
| R-AN-10 | Scanner DSL with validation and compilation | IMPLEMENTED / TESTED | `scanners/{compiler,validator,types}.ts`, 6 groups | — |
| R-AN-11 | Scanner execution, results, CSV export, cancel | IMPLEMENTED | 14 endpoints, `scan.run` | Execution requires DB |
| R-AN-12 | System scanners seeded and scheduled | PARTIALLY_IMPLEMENTED | `scanners/system-scanners.ts` | Scheduling broken (A-02) |
| R-AN-13 | Dashboard summary, movers, sector overview, data health | PARTIALLY_IMPLEMENTED | `/dashboard` (summary+limitMovers), `/dashboard/freshness` | No `/dashboard/market-movers`, `/sector-overview`, `/data-health` as specified |
| R-AN-14 | Dashboard caching layer | NOT_IMPLEMENTED | `md.dashboard_cache` unused | — |

## 5. Trading, research and coaching

| ID | Requirement | Status | Evidence | Gap |
| :--- | :--- | :--- | :--- | :--- |
| R-TRD-01 | Trade import (generic CSV, broker formats) | IMPLEMENTED | `/trades/import`, `/trades/import-broker` | — |
| R-TRD-02 | FIFO P&L, R-multiples, MFE/MAE enrichment | IMPLEMENTED / TESTED | `trades/fifo.ts`, `mfe.ts`, `domain/trade-audit.ts` | — |
| R-TRD-03 | Edge audit and expectancy metrics | IMPLEMENTED | `/trades/audit`, `/trades/audit/latest` | — |
| R-TRD-04 | Journal with chart context | IMPLEMENTED | `trades/journal*.ts`, `journal/chart/:tradeId` | — |
| R-TRD-05 | Portfolio risk | IMPLEMENTED | `domain/portfolio-risk.ts`, `/portfolio/risk` | — |
| R-TRD-06 | Anomaly detection and insider data | IMPLEMENTED | `/anomalies`, `/insider` | Insider source refresh not scheduled |
| R-TRD-07 | Alert rules CRUD | IMPLEMENTED | `/alerts` | — |
| R-TRD-08 | Alert evaluation and notification delivery | NOT_IMPLEMENTED | no evaluator, no job, no outbox route | Alerts never fire |
| R-TRD-09 | Cohorts and cohort reports | IMPLEMENTED | `trades/cohorts.ts`, `/cohorts/:id/report` | — |
| R-TRD-10 | Backtesting engine with costs and metrics | IMPLEMENTED / TESTED | `engines/src/backtest`, `bt.*`, `routes-backtest.ts` | — |
| R-TRD-11 | Backtest run persistence and UI | IMPLEMENTED | `features/backtest/Backtest.tsx` (526) | — |
| R-RES-01 | Research context assembly (deterministic, no fabricated insight) | IMPLEMENTED | `domain/src/research`, `db/src/research` | — |
| R-RES-02 | AI/LLM-assisted research | NOT_IMPLEMENTED | no model client anywhere | Product calls the screen "AI Research" |
| R-RES-03 | MCP server exposing analytics tools | PARTIALLY_IMPLEMENTED | `apps/mcp` (6 tools) | Orphaned, separate auth, untested |

## 6. API surface

| ID | Requirement | Status | Evidence | Gap |
| :--- | :--- | :--- | :--- | :--- |
| R-API-01 | Versioned `/api/v1` REST with problem+json errors | IMPLEMENTED | 133 registered declarations across 14 modules | — |
| R-API-02 | Admin/account API | **BLOCKED (not served)** | `apps/api/src/app.ts:4,38` commented out; 21 endpoints in `routes-admin.ts` | 404 at runtime |
| R-API-03 | `/api/v1/meta` build/version endpoint | **BLOCKED (not served)** | defined in `routes-admin.ts` | 404 |
| R-API-04 | Health/readiness/metrics | IMPLEMENTED | `/healthz`, `/readyz`, `/metrics` | — |
| R-API-05 | Contract tests for response shapes | IMPLEMENTED / TESTED | `packages/contracts`, `test:contract` (3 tests) | Coverage is narrow |
| R-API-06 | OpenAPI document | NOT_IMPLEMENTED | no generator or spec file | Requirement gap |

## 7. Frontend

| ID | Requirement | Status | Evidence | Gap |
| :--- | :--- | :--- | :--- | :--- |
| R-FE-01 | 13 specified navigation groups/screens | PARTIALLY_IMPLEMENTED | 19 nav items in `lib/nav.ts` | No standalone "Technical Indicators"; "System Administration" not grouped as specified; "AI Research" is context-only |
| R-FE-02 | Permission-aware navigation | IMPLEMENTED | `visibleNav`, per-route permissions | — |
| R-FE-03 | Session handling, silent refresh, route guards | IMPLEMENTED | `app/App.tsx`, auth context | — |
| R-FE-04 | Charts (price, volume, indicators, markers, Renko) | IMPLEMENTED | `features/chart/*` | — |
| R-FE-05 | Markets overview, treemap, sector performance | IMPLEMENTED | `Markets.tsx`, `Heatmap.tsx` | — |
| R-FE-06 | Scanner builder and results | IMPLEMENTED | `Scanners.tsx` (621) | — |
| R-FE-07 | Data management and imports | IMPLEMENTED | `DataManagement.tsx`, `Imports.tsx` | — |
| R-FE-08 | Admin screens functional | **BROKEN** | Settings/Audit/Users-detail/Jobs-detail call unregistered endpoints | A-01 |
| R-FE-09 | Accessibility, keyboard, responsive | PARTIALLY_IMPLEMENTED | semantic labels and focus styles present | No audit performed; not claimable |
| R-FE-10 | Frontend unit tests | IMPLEMENTED / TESTED | 8 files, 28 tests | Screen-level E2E absent |

## 8. Operations, quality and delivery

| ID | Requirement | Status | Evidence | Gap |
| :--- | :--- | :--- | :--- | :--- |
| R-OPS-01 | Job queue with retries, backoff, reaper | IMPLEMENTED | `jobs.ts`, worker loops | — |
| R-OPS-02 | Scheduler drives cron schedules | **BROKEN** | empty registry, `apps/scheduler/src/main.ts:7` | A-02 |
| R-OPS-03 | Partition rollover automated | PARTIALLY_IMPLEMENTED | function in `0011`; no registered job | Relies on manual run |
| R-OPS-04 | Observability: metrics, logs, redaction | IMPLEMENTED / TESTED | `packages/observability` | — |
| R-OPS-05 | Runbooks | IMPLEMENTED (documents) | `docs/runbooks/*` | Execution evidence unverifiable |
| R-OPS-06 | Backups, restore drills | BLOCKED | external infrastructure | No verifiable artefact |
| R-OPS-07 | Production readiness gate | **UNSUPPORTED** | `docs/release/gate-v1.0.0.md` claims PASS | Missing cross-check and pentest reports; fabricated digest |
| R-TEST-01 | Unit suite green | TESTED | `pnpm test:unit` (this run) | — |
| R-TEST-02 | Contract suite green | TESTED | 3 passed | — |
| R-TEST-03 | Integration suite green | BLOCKED | requires PostgreSQL | 28 integration files skipped |
| R-TEST-04 | E2E / browser suite | NOT_IMPLEMENTED | no Playwright/Cypress | — |
| R-TEST-05 | Performance budgets asserted | PARTIALLY_IMPLEMENTED | k6 script; `rs.property.test.ts` p50 budget | No baseline artefacts; property test is load-sensitive |
| R-TEST-06 | Security scanning in CI (SAST/deps/DAST) | NOT_IMPLEMENTED | CI has 4 stages | — |
| R-DOC-01 | Architecture/API/DB/security docs current | PARTIALLY_IMPLEMENTED | `docs/architecture/00`–`09` detailed | Release docs contradict code |

## 9. Aggregate scorecard

| Status | Count |
| :--- | ---: |
| NOT_IMPLEMENTED | 8 |
| BLOCKED (not served / external) | 5 |
| PARTIALLY_IMPLEMENTED | 24 |
| IMPLEMENTED | 33 |
| TESTED | 9 |
| VERIFIED | 0 |

The concentration of defects is not in the analytical core — that part is unusually complete — but in the **wiring**: one unregistered router and one empty registry disable whole product areas.
