# TradeSoft — Technical Debt Register (Phase 0)

Ordered by the cost of leaving it in place: financial correctness first, then security, then operability, then maintainability. Every item has a file-level anchor and a verification step.

Effort scale: **S** ≤ half a day, **M** 1–3 days, **L** 1–2 weeks, **XL** > 2 weeks.

## 1. Blocking defects (fix before any Phase 1 work)

| ID | Item | Severity | Effort | Evidence | Why it blocks |
| :--- | :--- | :---: | :---: | :--- | :--- |
| TD-01 | ~~Admin/account router is never registered — 21 endpoints, 5 screens dead~~ **RESOLVED (Phase 0.1, 2026-11-29)** | Critical | S | `apps/api/src/app.ts:4,38`; `routes-admin.ts` | Fixed: `registerAdminRoutes` is registered; `apps/api/test/route-registration.test.ts` proves 169 unique routes, an access declaration on each, and 401/403 instead of 404 on the formerly dead paths |
| TD-02 | ~~Scheduler registry is empty, so no scheduled job is ever enqueued~~ **RESOLVED (Phase 0.2, 2026-11-29)** | Critical | M | `apps/scheduler/src/main.ts`; `packages/db/src/job-definitions.ts` | Fixed: scheduler builds its registry from the same 16-type catalogue as the worker; `packages/db/test/job-definitions.test.ts` pins the catalogue and fails if a seeded schedule names an unknown type |
| TD-03 | ~~No `ops.job_schedule` rows are provisioned and no endpoint creates them~~ **PARTIALLY RESOLVED (Phase 0.2)** | Critical | S | `0031_scheduled_jobs.sql`; `POST /api/v1/admin/job-schedules` | Seeded: alert evaluator (0029) and weekly cross-check (0031). Created: schedule-create endpoint with registered-type validation. Still missing: handlers and seeds for rollover/purge/dataquality (TD-09/TD-10), so those schedules cannot be created yet |
| TD-04 | Feed adapters bypass the ingestion pipeline and write market data directly | Critical | L | `packages/db/src/ingestion/yahoo-feed.ts:183,212,320` + 5 other adapters | Unvalidated prices, auto-created instruments, no batch audit |
| TD-05 | Real Ed25519 private key in the repository root; `.pem` not ignored | High | S | `jwt_key.pem`, `.gitignore:4-5` | Accidental key publication |
| TD-06 | Six CLIs hardcode a development DSN with password | High | S | `packages/db/src/*-feed-cli.ts`, `*-cli.ts` | Credential exposure and mis-targeted writes |
| TD-07 | Alert rules never evaluate or deliver | High | M | `packages/db/src/trades/alerts.ts` has insert/read only; no job type | A headline feature is inert |
| TD-08 | No licence basis for scraped feeds | High | M | `docs/release/data-sources.md` vs feed adapters | Legal exposure; PRG-21 is unearned |

## 2. Correctness and operability

| ID | Item | Severity | Effort | Evidence |
| :--- | :--- | :---: | :---: | :--- |
| TD-09 | Partition rollover not scheduled | High | S | `0011_partitions.sql`; no job type |
| TD-10 | Retention/purge of import files and rejects not implemented | Medium | M | job registry has mail/ingestion/canonical/analytics only |
| TD-11 | Rate limits per process only; shared counter only for auth | Medium | M | `platform.ts` `MemoryLimiter` |
| TD-12 | `md.dashboard_cache` dead table; dashboard recomputes | Medium | S (drop) / M (use) | zero references |
| TD-13 | Two bar read models with different limits | Medium | M | `routes-charts.ts` vs `routes-market-data.ts` |
| TD-14 | Legacy `GET /scanners/run` duplicates scanner execution | Medium | S | `routes-dashboard.ts:309` |
| TD-15 | Integration suite un-runnable without an external DB; CI is the only place it runs | Medium | M | 28 `*.integration.test.ts` skipped locally |
| TD-16 | No E2E/browser coverage for 19 screens | Medium | L | no Playwright/Cypress |
| TD-17 | No OpenAPI document; contracts cover 3 shapes | Medium | M | `packages/contracts` single module |

## 3. Security hardening

| ID | Item | Severity | Effort | Evidence |
| :--- | :--- | :---: | :---: | :--- |
| TD-18 | MCP server bypasses API auth/audit | High | M (delete) / L (rework) | `apps/mcp/src/{index,permissions}.ts` |
| TD-19 | No SAST/DAST/dependency/secret scanning in CI | Medium | M | `.github/workflows/ci.yml` (4 jobs) |
| TD-20 | Two divergent CSP policies; `unsafe-inline` styles in Caddy | Low | S | `platform.ts`, `Caddyfile` |
| TD-21 | Unconditional `Secure` cookie blocks HTTP local deployments | Low | S | `setSessionCookies` |
| TD-22 | No RLS; user isolation by predicate | Medium | L | all queries |

## 4. Maintainability

| ID | Item | Severity | Effort | Evidence |
| :--- | :--- | :---: | :---: | :--- |
| TD-23 | `routes-admin.ts` doubles as a utility module (`inTx`, `actor`, `userOf`) imported by five route modules | Medium | S | imports in `routes-{reference,ingestion,breadth,backtest,research}.ts` |
| TD-24 | Oversized files: `Trades.tsx` 1,385, `DataManagement.tsx` 1,117, `ChartWorkspace.tsx` 815 | Low | L | line counts |
| TD-25 | 144 `parseFloat`/`toFixed`/`number` occurrences in money-adjacent code need a decimal audit | Medium | M | `packages/db/src`, `packages/engines/src` |
| TD-26 | Breadth and Sectors share one 799-line workspace component with no view-level tests | Low | S | `App.tsx:847-851`, `features/breadth/BreadthWorkspace.tsx` |
| TD-27 | Unused feed scripts and MCP package are not in any docs, compose file or CI job | Low | S | root `package.json`, `docker-compose.prod.yml` |
| TD-28 | Release documentation contains fabricated evidence (gate PASS rows, OCI digest, missing pentest/cross-check reports, licence numbers) | High (integrity) | M | `docs/release/gate-v1.0.0.md`, `docs/release/data-sources.md`, `docs/release/phases/*` |
| TD-29 | Release phase docs stop at Phase 15 while trade/coach/backtest/research screens are labelled phases 16–18 | Low | S | `docs/release/phases/`, `lib/nav.ts` |
| TD-30 | Property/performance tests are load-sensitive (`rs.property` p50 budget) and can fail on a busy workstation | Low | S | earlier audit run: pass in isolation, fail under load |

## 5. Verification baseline (updated after Phase 0.1–0.2, 2026-11-29)

| Check | Result |
| :--- | :--- |
| `pnpm typecheck` | **exit 0** |
| `pnpm lint` | **exit 0** |
| `pnpm test:unit` | **67 files, 436 tests passed**, exit 0 (Phase 0.1 baseline was 60 files / 394 tests; unrelated files were added to the worktree between runs) |
| `pnpm test:contract` | **1 file, 3 tests passed**, exit 0 |
| `pnpm test:integration` | **not run** — no PostgreSQL, `TEST_DATABASE_URL` unset |
| `pnpm format:check` | run after this audit's documents were written (see §6) |
| `vite build` | not re-run in this audit; last known 719 kB / 199 kB gzip |

The green static/unit signals are real but narrow: they do not exercise SQL, HTTP, the scheduler, the feeds or any screen.

## 6. Debt-to-roadmap mapping

| Roadmap task | Debt retired |
| :--- | :--- |
| 0.1 Register admin/account router — **done** | TD-01, part of TD-23 |
| 0.2 Scheduler spine (registry + schedule seeds + create endpoint) — **done for TD-02/TD-03**; TD-09 needs the rollover handler | TD-02, TD-03; TD-09 still open |
| 1.1 Feed ingestion through the pipeline | TD-04, TD-08, part of TD-25 |
| 1.2 Alert evaluation and delivery | TD-07 |
| 2.1 Secret and credential cleanup | TD-05, TD-06 |
| 2.2 CI security stages | TD-19 |
| 3.1 Contract completion and OpenAPI | TD-17, TD-13, TD-14 |
| 3.2 Operational data lifecycle (retention, rollover) | TD-10, TD-12 |
| 4.1 Frontend completion (indicators, sectors, admin screens) | TD-24, TD-26 |
| 4.2 E2E suite | TD-16 |
| 5.1 Documentation integrity rewrite | TD-28, TD-29 |
