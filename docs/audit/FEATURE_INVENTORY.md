# TradeSoft — Feature Inventory (Phase 0 Audit)

Every row records what exists in code, where, and how far it can be trusted. Classifications:

- **NOT_IMPLEMENTED** — no code found.
- **PARTIALLY_IMPLEMENTED** — code exists but a required capability, wiring or validation is missing.
- **IMPLEMENTED** — code present and internally consistent by inspection.
- **TESTED** — unit/contract tests exercise it and pass on this host.
- **VERIFIED** — exercised against a real database/API on this host.
- **BLOCKED** — cannot be assessed because a dependency (PostgreSQL, credentials, provider) is unavailable.

No row is **VERIFIED** in this audit: the audit host has no PostgreSQL client, no Docker and no `TEST_DATABASE_URL`.

## 1. Platform and identity

| Feature | Status | Evidence | Notes |
| :--- | :--- | :--- | :--- |
| Password login, Argon2id, lockout | IMPLEMENTED / TESTED | `packages/db/src/identity/`, `apps/api/src/routes.ts` auth block, `packages/db/test/identity.integration.test.ts` (skipped without DB) | Unit-level crypto tested; HTTP flow unverified |
| Access token (Ed25519 JWT), refresh rotation, revocation | IMPLEMENTED | `packages/db/src/identity/*`, `platform.ts` `authenticate()` | Revocation set checked on every request |
| TOTP MFA enrol/verify, encrypted secret | PARTIALLY_IMPLEMENTED | `routes.ts` (`/auth/mfa/*` registered), `routes-admin.ts` (`DELETE /auth/mfa` **unregistered**) | Cannot disable MFA from the product |
| Sessions list / revoke | PARTIALLY_IMPLEMENTED | handlers in `routes-admin.ts` (unregistered) | UI cannot list or revoke sessions |
| Password change (authenticated) | PARTIALLY_IMPLEMENTED | `POST /auth/password/change` in `routes-admin.ts` (unregistered) | Reset-by-token works; in-app change does not |
| Password reset by email token | IMPLEMENTED | `routes.ts`, `apps/worker/src/mail.ts`, `sendEmailJob` | Delivery uses SMTP in prod, console transport in dev |
| API keys with scopes | IMPLEMENTED | `routes.ts` `/api-keys`, `identity/api-key.ts` | Scope → permission mapping exists |
| RBAC roles/permissions | PARTIALLY_IMPLEMENTED | catalogue + seeds in `0012_structural_seed.sql`; role editing (`PUT /roles/:id/permissions`) unregistered | Role matrix is read-only in the product |
| User administration (list/create) | IMPLEMENTED | `routes.ts` `/users` | Detail, edit, deactivate, role assignment unregistered |
| Audit trail (hash-chained) | PARTIALLY_IMPLEMENTED | `packages/db/src/audit.ts`, `audit.audit_event`; `GET /admin/audit-events` unregistered; `/admin/audit-events/verify` registered | UI cannot read the log it displays |
| Security events screen | PARTIALLY_IMPLEMENTED | `recordSecurityEvent` writes rows; `GET /admin/security-events` unregistered | Writes happen, reads 404 |
| Settings administration | PARTIALLY_IMPLEMENTED | `ops.system_setting` + `GET/PUT /admin/settings` in `routes-admin.ts` (unregistered) | Settings screen calls a 404 |
| CSRF double-submit | IMPLEMENTED | `platform.ts` `requireCsrf`, used on refresh/logout (`routes.ts:441,454`) | Access token is header-based, so exposure is limited to cookie endpoints |

## 2. Reference and market data

| Feature | Status | Evidence | Notes |
| :--- | :--- | :--- | :--- |
| Exchanges, calendars, special sessions | IMPLEMENTED | `ref.*` schema, `routes-reference.ts` (34 endpoints), `ref.trading_calendar` | Runtime unverified |
| Instrument master, symbols, ISIN, lot size | IMPLEMENTED | `routes-reference.ts`, `packages/db/src/reference/` | |
| Sectors/industries hierarchy | IMPLEMENTED | `routes-reference.ts` CRUD for `ref.sector` | |
| Market groups incl. dynamic rules | IMPLEMENTED | `packages/db/src/analytics/dynamic-groups.ts`, `routes-reference.ts`, `features/groups/GroupBuilder.tsx` | |
| Corporate actions | IMPLEMENTED | `ref.corporate_action`, adjustment logic in `canonical/` | Adjustment correctness unverified |
| CSV/EOD ingestion batches, rejects, reconcile, reprocess | IMPLEMENTED / TESTED (unit) | `routes-ingestion.ts` (11), `packages/db/src/ingestion/{batches,pipeline,storage}.ts`, `packages/db/test/ingestion.integration.test.ts` (skipped) | Upload path streams multipart (`apps/api/src/multipart.ts`) |
| Validation rules (calendar, OHLC, duplicates, outliers) | IMPLEMENTED | `packages/db/src/ingestion/pipeline.ts` | |
| Live/EOD provider feeds (Yahoo, NSE poll, TradingView, Moneycontrol, multi) | PARTIALLY_IMPLEMENTED | 6 CLIs in `packages/db/src/*-cli.ts`, adapters in `ingestion/*-feed.ts` | Bypass batch validation; unofficial sources; licence register omits them; not scheduled |
| Instrument auto-creation from feeds | PARTIALLY_IMPLEMENTED (risky) | `yahoo-feed.ts:183` `autoCreateInstruments: true` | No review gate |
| Canonical time-series storage, partial bars | IMPLEMENTED | `packages/db/src/canonical/`, partitioned `md.market_bar` | |
| Bar history / corrections | IMPLEMENTED | `md.market_bar_history`, `POST /market-data/corrections` | |
| Market data reads (bars, snapshots, 52w) | IMPLEMENTED | `routes-market-data.ts` (4) | Overlaps chart payloads (D-01) |
| Live quotes | PARTIALLY_IMPLEMENTED | `GET /market/quotes` in `routes-dashboard.ts` | Polls stored data; no streaming/websocket |

## 3. Analytics engines

| Feature | Status | Evidence | Notes |
| :--- | :--- | :--- | :--- |
| Standard indicator set (SMA/EMA/RSI/ATR/ADX/BB/volume SMAs) | IMPLEMENTED / TESTED | `packages/engines/src/indicators/{standard,sma,ema,rsi,atr,adx,bollinger}.ts`, golden tests | Exactly the standard hash `a4f9b2c8e10d3715` |
| Non-standard indicators (MACD, VWAP, Stochastic, Supertrend, OBV) | NOT_IMPLEMENTED | no source files; `04` §7 defers them to on-demand | Requirement gap for "Technical Indicators" product item |
| ZigZag | IMPLEMENTED / TESTED | `indicators/zigzag.ts`, `GET /instruments/:id/zigzag` | |
| Indicator persistence + snapshots | IMPLEMENTED | `an.indicator_value` (partitioned), `an.indicator_snapshot` | |
| Indicator API (series, latest) | IMPLEMENTED | `routes-analytics.ts:38,105` | No standalone UI screen |
| Renko engine (brick %, ATR bricks) | IMPLEMENTED / TESTED | `packages/engines/src/renko/`, `GET /instruments/:id/renko`, `/renko/sets` | |
| Renko UI | IMPLEMENTED | `features/chart/ChartWorkspace.tsx`, nav `/renko` | |
| Breadth engine (constituent aggregation, SMA of breadth) | IMPLEMENTED / TESTED | `packages/engines/src/breadth/{calculator,sma}.ts`, `packages/db/src/analytics/breadth.ts` | |
| Breadth API + workspace | IMPLEMENTED | `routes-breadth.ts` (4), `features/breadth/BreadthWorkspace.tsx` | |
| RS matrix (multi-timeframe rankings) | IMPLEMENTED | `packages/engines/src/rs/`, `routes-rs.ts` (2), `features/rs/RSMatrix.tsx` | Only 2 endpoints for the required matrix/rankings/leaders/laggards surfaces |
| Scanner compiler/validator, condition groups | IMPLEMENTED | `packages/engines/src/scanners/{compiler,validator,types}.ts` (6 groups) | |
| System scanners | IMPLEMENTED | `scanners/system-scanners.ts` | Definitions only; scheduling blocked by A-02 |
| Scanner CRUD, runs, results, CSV export | IMPLEMENTED | `routes-scanners.ts` (14), `scan.*` schema | |
| Scanner legacy run endpoint | DUPLICATE | `GET /scanners/run` in `routes-dashboard.ts` | D-06 |
| Backtest engine (costs, slippage, metrics, equity) | IMPLEMENTED / TESTED | `packages/engines/src/backtest/{runner,metrics,costs,types}.ts`, `packages/engines/test/backtest*` | Built in the previous phase |
| Backtest persistence + API + UI | IMPLEMENTED | `bt.*` schema (`0028`), `routes-backtest.ts` (7), `features/backtest/Backtest.tsx` | |
| Research layer (deterministic context, no LLM) | PARTIALLY_IMPLEMENTED | `packages/domain/src/research/`, `packages/db/src/research/`, `routes-research.ts` (5), `features/research/Research.tsx` | "AI Research" contains no model call: `grep openai/anthropic/fetch` → 0 hits |

## 4. Trading, coaching and alerts

| Feature | Status | Evidence | Notes |
| :--- | :--- | :--- | :--- |
| Trade import (CSV + broker formats) | IMPLEMENTED | `routes-trades.ts` `/trades/import`, `/trades/import-broker`; `trades/{import,broker-import}.ts` | |
| FIFO P&L, R-multiples, MFE/MAE | IMPLEMENTED / TESTED | `trades/fifo.ts`, `trades/mfe.ts`, `domain/trade-audit.ts` | |
| Edge audit / expectancy / drawdown | IMPLEMENTED | `trades/audit.ts`, `GET /trades/audit`, `/trades/audit/latest` | |
| Journal entries + journal chart | IMPLEMENTED | `trades/journal.ts`, `journal-chart.ts`, `routes-trades.ts` | |
| Portfolio risk | IMPLEMENTED | `domain/portfolio-risk.ts`, `trades/portfolio.ts` | |
| Anomalies / insider transactions | IMPLEMENTED | `trades/anomaly.ts`, `trades/insider.ts`, `GET /anomalies`, `/insider` | |
| Alerts: rule CRUD | IMPLEMENTED | `trades/alerts.ts`, `POST/GET /alerts`, `features/alerts/Alerts.tsx` | |
| Alerts: evaluation and delivery | NOT_IMPLEMENTED | no evaluator, no job, no outbox route; `alert_event` insert exists but has no caller | Rules never fire; the screen shows a static/seed-empty event list |
| Cohorts (groups of traders, reports) | IMPLEMENTED | `trades/cohorts.ts`, `domain/cohort.ts`, `routes-trades.ts` (3), `features/cohorts/Cohorts.tsx` | |
| Saved views | IMPLEMENTED | `routes-saved-views.ts` (5) | |
| MCP data provider | PARTIALLY_IMPLEMENTED / ORPHANED | `apps/mcp/src/index.ts` (6 tools) | Not referenced by scripts, docs, compose or CI; separate auth model |

## 5. Presentation

| Screen | Nav / permission | Status | Evidence |
| :--- | :--- | :--- | :--- |
| Dashboard | `/dashboard` `dashboard:read` | IMPLEMENTED | `features/dashboard/Dashboard.tsx` (476), `GET /dashboard` |
| Markets + treemap/heatmap | `/markets` `instrument:read` | IMPLEMENTED | `features/markets/{Markets,Heatmap}.tsx` |
| Charts | `/charts` `chart:read` | IMPLEMENTED | `ChartWorkspace.tsx` (815) |
| Renko | `/renko` `chart:read` | IMPLEMENTED | same workspace, Renko mode |
| Sectors | `/sectors` `sector:read` | IMPLEMENTED | `features/breadth/BreadthWorkspace.tsx` `initialView="sectors"` (`App.tsx:850`) |

| Breadth | `/breadth` `breadth:read` | IMPLEMENTED | `BreadthWorkspace.tsx` (799) |
| RS Matrix | `/rs-matrix` `rs:read` | IMPLEMENTED | `RSMatrix.tsx` (760) |
| Scanners | `/scanners` `scanner:read` | IMPLEMENTED | `Scanners.tsx` (621) |
| Backtesting | `/backtest` `backtest:read` | IMPLEMENTED | `Backtest.tsx` (526) |
| AI Research | `/research` `research:read` | PARTIALLY_IMPLEMENTED | context only, no model |
| Data Management | `/data` `instrument:write` | IMPLEMENTED | `DataManagement.tsx` (1,117) |
| Imports | `/imports` `ingestion:read` | IMPLEMENTED | `Imports.tsx` (772) |
| Trade Audit | `/trades` `trade:read` | IMPLEMENTED | `Trades.tsx` (1,385) |
| Alerts & Insider | `/alerts` `alert:read` | PARTIALLY_IMPLEMENTED | no alert evaluation backend |
| Cohorts | `/cohorts` `coach:read` | IMPLEMENTED | `Cohorts.tsx` (646) |
| Settings | `/settings` `settings:read` | **BROKEN** | calls `GET/PUT /admin/settings` — unregistered (A-01) |
| Users | `/admin/users` `user:read` | **BROKEN** (detail) | list works via `/users`; detail calls `GET /users/:id` — unregistered |
| Jobs | `/admin/jobs` `job:read` | **BROKEN** (detail) | list via `/admin/jobs`; `GET /admin/jobs/:id`, `/attempts` unregistered |
| Audit | `/admin/audit` `audit:read` | **BROKEN** | `GET /admin/audit-events`, `/admin/security-events` unregistered |
| Login / Signup / Forgot / Reset | public | IMPLEMENTED | `features/auth/*` (1,600+ lines) |
| Technical Indicators (standalone) | — | NOT_IMPLEMENTED | no nav item, no screen |
| Market Overview (separate) | — | PARTIAL | covered by `/markets`; no dedicated screen |
| System Administration (grouped) | — | PARTIAL | three admin screens (`/admin/users`, `/admin/jobs`, `/admin/audit`) plus `/settings`; no single administration section, and three of the four call unregistered endpoints |

## 6. Operations

| Feature | Status | Evidence | Notes |
| :--- | :--- | :--- | :--- |
| `/healthz`, `/readyz` | IMPLEMENTED | `routes.ts:84,96` | Public routes, no auth |
| Prometheus `/metrics` | IMPLEMENTED | `packages/observability`, platform hooks | Bearer `OPS_METRICS_TOKEN` |
| Structured logs + redaction | IMPLEMENTED / TESTED | `packages/observability/test/log-redaction-sample.test.ts` | |
| Job queue, retries, reaper, outbox | IMPLEMENTED | `packages/db/src/jobs.ts`, worker loops | |
| Scheduler | **BROKEN** | empty registry, A-02 | |
| Partition rollover | PARTIALLY_IMPLEMENTED | function exists in `0011`; schedule not enqueued | |
| Backups / restore | BLOCKED (external) | `infra/postgres/`, `docs/runbooks/restore-log.md` (claims a drill) | No artefact verifiable from repo |
| Desktop (Electron) packaging | NOT_IMPLEMENTED | no Electron dependency, no `electron-builder` config | Requirement unaddressed |
| Load test | PARTIALLY_IMPLEMENTED | `infra/k6/load-test-a3.js` | No results committed; gate claims PASS |
| CI stages 5–9 (build/E2E/security/nightly) | NOT_IMPLEMENTED | `.github/workflows/ci.yml` (4 jobs) | File header itself says "later phases add" |

## 7. Fake, seeded or synthetic data

| Item | Classification | Evidence |
| :--- | :--- | :--- |
| Development seed (users, instruments, 800 daily + 400 intraday sessions, Renko sets, trades) | Deterministic synthetic, gated | `packages/db/src/seed-dev.ts`; refuses unless `NODE_ENV=development` **and** `SEED_ALLOW=true` (`seed-dev-cli.ts`) |
| Reference seed (timeframes, permissions, roles, settings) | Legitimate structural seed | `0012_structural_seed.sql` |
| UI placeholder/marketing copy | Cosmetic, not data | `placeholder=` attributes, auth layout imagery |
| Hard-coded sample numbers in screens | None found | dashboards render API payloads; empty states handled |
| Gate/verification documents stating production PASS | **Unsupported claims** | `docs/release/gate-v1.0.0.md`, `docs/release/phases/phase-15.md` |

**Conclusion on fake data:** the application does not fabricate business data in the API or UI; synthetic data is confined to an explicitly gated development seed. The unsupported claims live in documentation, not in runtime data.
