# TradeSoft — Existing Architecture (Phase 0 Audit)

- **Audit date:** 2026-11-29
- **Commit audited:** working tree on `main`, head `84cfd53` + uncommitted audit work
- **Auditor:** repository inspection (read-only; no application code changed)
- **Baseline for comparison:** `docs/architecture/00`–`09` (approved specification set) and the TradeSoft Master Execution Requirements

## 1. Method and limits

Every statement below comes from reading the file named next to it. Counts were produced by static scans of the repository; no database was reachable on the audit host (`psql` absent, no Docker, `TEST_DATABASE_URL` unset), so migration/DDL claims are read from SQL and integration behaviour is classified as **BLOCKED** rather than assumed.

Verification actually executed on this machine:

| Check | Command | Result |
| :--- | :--- | :--- |
| TypeScript (root + web) | `pnpm typecheck` | see §12 (recorded in this audit run) |
| ESLint | `pnpm lint` | see §12 |
| Unit suite | `pnpm test:unit` | see §12 |
| Contract suite | `pnpm test:contract` | see §12 |
| Integration / DB | `pnpm test:integration` | **BLOCKED** — no PostgreSQL, `TEST_DATABASE_URL` unset |

## 2. Repository map

pnpm workspace monorepo, Node 24 ESM, TypeScript with explicit `.ts` import extensions.

| Path | Role | Source files |
| :--- | :--- | ---: |
| `apps/api` | Fastify HTTP API, 15 route modules, platform hooks | 19 |
| `apps/web` | React 19 SPA (Vite), 19 screens | 38 |
| `apps/worker` | Job runner: mail, ingestion, canonical, analytics, outbox, reaper | 2 |
| `apps/scheduler` | Cron → `ops.job_schedule` → `ops.job` enqueue | 1 |
| `apps/mcp` | stdio MCP "data provider" over the same DB | 2 |
| `packages/db` | SQL access, migrations (28), services, seed, feed adapters | 69 |
| `packages/engines` | Pure indicator / Renko / breadth / RS / scanner / backtest maths | 38 |
| `packages/domain` | State machines, invariants, trade audit, cohort, research rules | 16 |
| `packages/config` | Zod config schema, `Secret`, production hardening rules | 1 |
| `packages/contracts` | Shared API contract schemas | 1 |
| `packages/observability` | Logger, redaction, Prometheus metrics | — |
| `packages/testing` | Scratch databases, fixtures | — |

Dependencies (root): TypeScript, ESLint, Prettier, Vitest. Runtime: `fastify`, `pg` 8.23.1, `zod`, `decimal.js`, `jose`, `argon2`, `croner`, `prom-client`, React 19 + Vite. PostgreSQL 16 (`infra/compose/docker-compose.dev.yml`).

## 3. Runtime topology

```
browser ── Caddy :443 ──┬── /api/*  → api:3000 (Fastify)
                        ├── /healthz, /readyz, /metrics → api:3000
                        └── *       → static SPA (try_files → index.html)

api ─────────────► PostgreSQL 16 (schemas: iam, ref, md, an, scan, trd, bt, ai, ops, audit)
worker ──────────► same DB; pg queues default|ingestion|analytics|maintenance; outbox + reaper loops
scheduler ───────► same DB; advisory lock; scheduleDue() → ops.job
mcp (optional) ──► same DB, direct SQL through @tradesoft/db
```

Evidence: `infra/compose/docker-compose.prod.yml`, `infra/compose/Caddyfile`, `apps/worker/src/main.ts`, `apps/scheduler/src/main.ts`, `apps/mcp/src/index.ts`.

## 4. Backend layering

- **Transport:** `apps/api/src/routes*.ts` — validation (zod), permission declaration per route, response shaping.
- **Services:** `packages/db/src/{analytics,ingestion,canonical,reference,trades,backtest,research,identity}` — SQL and transaction boundaries.
- **Pure logic:** `packages/engines`, `packages/domain` — no I/O, decimal maths, versioned (`VERSION` constants).
- **Platform:** `apps/api/src/platform.ts` — auth, authorisation, rate limiting, cookies/CSRF, security headers, problem+json error mapping, metrics.

Every route declares `config.public`, `config.authenticated` or `config.permission`; an `onReady` hook throws at boot if any route declares none (`platform.ts`, "Routes without an access declaration"). This is a strong architectural invariant and it is enforced at process start, not in tests alone.

## 5. Request lifecycle (verified order)

1. `onRequest` — correlation id (`uuidv7`), `x-request-id` echo, in-flight gauge.
2. `preHandler` — `authenticate()` (Bearer access token via `jose` keyring + revocation set, or `x-api-key`), permission check with `audit.security_event` `PERMISSION_DENIED` record, then per-principal rate limit.
3. Handler — route-level zod parsing.
4. `onSend` — security headers on **every** response, `cache-control: no-store` default.
5. `onResponse` — Prometheus counters/histograms, request body bytes.

Errors map to RFC-7807-style problems: `ApiError`, `ZodError`, `DomainError`, Fastify body errors, otherwise `INTERNAL_ERROR` with the detail logged, never returned.

**Rate limiting:** `MemoryLimiter` per process (read 300/min, write 60/min, per principal) plus a shared `ops.rate_limit_counter` path for auth buckets (`hitShared`). Multi-instance deployments therefore do not share the general limits — see `TECHNICAL_DEBT.md` TD-07.

## 6. Data flows — and the duplication between them

**Primary (specified) path**

```
CSV upload → md.import_batch → validation (schema, duplicates, calendar, OHLC, outliers)
          → md.import_reject → canonical bars (md.market_bar) → analytics jobs
          → an.indicator_snapshot / an.breadth_snapshot / scan.run → API → SPA
```

Evidence: `packages/db/src/ingestion/{batches,pipeline,storage}.ts`, `packages/db/src/canonical/`, `packages/db/src/analytics/handlers.ts`.

**Secondary (unspecified) path — live/scraped feeds**

`packages/db/src/ingestion/{yahoo-feed,live-feed,nse-polling-feed,tradingview-feed,moneycontrol-feed,multi-feed}.ts` write **directly** into `ref.instrument` (with `autoCreateInstruments: true`) and `md.market_bar` (`yahoo-feed.ts:183`, `:320`), bypassing `md.import_batch`, validation, rejects, reconciliation and audit. Six CLIs in `packages/db` hardcode a development fallback DSN (`postgresql://tradesoft_app:tradesoft_dev_app_pw@localhost:5432/tradesoft`).

**Third path**

`apps/mcp/src/index.ts` reads `@tradesoft/db` services directly over `pg` with no HTTP layer, deriving identity from the `TRADESOFT_USER_ID` environment variable and a local permission map (`apps/mcp/src/permissions.ts`). It duplicates the API's authorisation model outside the platform hooks.

## 7. Job runtime

- `packages/db/src/jobs.ts`: `ops.job` queue with `for update skip locked`, attempts, backoff, `enqueue()`, `runWorker()`, `reclaimStale()`, `scheduleDue()`, `jobRegistry()`.
- `apps/worker/src/main.ts` builds a registry from `sendEmail`, `ingestionJobs()`, `canonicalJobs()`, `analyticsJobs()` and runs four queues plus two interval loops (outbox 10 s, reaper 60 s).
- `apps/scheduler/src/main.ts` **constructs an empty registry**: `const registry: JobRegistry = new Map();` and calls `scheduleDue(client, registry)`. `scheduleDue` ignores any schedule whose `job_type` is absent from the registry (`jobs.ts:434-437`) and reports it as `unknownTypes`. **No scheduled job can ever be enqueued by the scheduler as shipped.**

## 8. Frontend architecture

- React 19 + Vite SPA, hand-rolled path router in `apps/web/src/app/App.tsx` (switch on `location.pathname`, history API), auth context, `api.request()` wrapper with CSRF header, in-memory access token.
- `apps/web/src/lib/nav.ts` — 19 items, each gated by the permission its API requires; `NAV_GROUPS` groups them into five sidebar sections.
- Charts are custom SVG components (`features/chart/PriceChart.tsx`, `ChartWorkspace.tsx`, `ChartTooltip.tsx`), no third-party chart library.
- Screen sizes: `Trades.tsx` 1,385 lines, `DataManagement.tsx` 1,117, `ChartWorkspace.tsx` 815, `BreadthWorkspace.tsx` 799, `Imports.tsx` 772, `RSMatrix.tsx` 760.
- Web tests: 8 files / 28 `it` blocks covering chart markers, breadth, dashboard, scanners, RS, API client.

## 9. Database architecture

- 28 forward-only migrations (head `0028_backtest_research.sql`), checksummed, applied under advisory lock (`packages/db/src/migrate.ts`).
- Schemas: `iam` (11 tables), `ref` (12), `md` (10+), `an` (8), `scan` (4), `trd` (12), `bt` (4), `ai` (4), `ops` (5), `audit` (2).
- 106 foreign keys, 133 check constraints, 102 indexes; **zero `float`/`real`/`double precision` columns** — money and prices are `numeric(18,4)`, ratios `numeric(18,6)`.
- Monthly range partitioning for `md.market_bar`, `an.indicator_value`, `md.market_bar_history`, `audit.audit_event` with an idempotent `ops.ensure_monthly_partitions()` (`0011_partitions.sql`), plus a `maintenance.partition_rollover` function referenced as a daily schedule.
- Audit: append-only hash-chained `audit.audit_event` with verification endpoint.

## 10. Configuration and secrets

`packages/config/src/index.ts`: zod schema, `Secret` wrapper that redacts on `toJSON`/`toString`, production-only rules — HTTPS `PUBLIC_ORIGIN`, no debug logs, secrets read from `/run/secrets`, rejection of placeholder values, ≥32-character random secrets, PEM Ed25519 JWT keys. `.env.example` documents 26 keys; `.env` is git-ignored and not committed. `jwt_key.pem` (a real Ed25519 private key) sits **untracked** in the repository root and is not covered by `.gitignore` rules for `*.pem`.

## 11. CI and deployment

`.github/workflows/ci.yml` currently defines 4 stages: static (`pnpm static`), unit, contract, integration (PostgreSQL service). Stages 5–9 named in the file's own header (build, E2E, security, nightly) do not exist yet. `infra/compose/docker-compose.prod.yml` defines `caddy`, `api`, `worker`, `scheduler`, `migrate`; Caddy sets HSTS/CSP and proxies `/api/*` with a 20 MB body cap.

## 12. Verification results (this audit run)

| Command | Exit | Evidence |
| :--- | :---: | :--- |
| `pnpm typecheck` | 0 | root + `apps/web` projects |
| `pnpm lint` | 0 | `eslint .`, 0 warnings |
| `pnpm test:unit` | 0 | 60 files, 394 tests (143.8 s) |
| `pnpm test:contract` | 0 | 3 tests passed |
| `pnpm test:integration` | **not run** | no PostgreSQL on host |

## 13. Architectural problems

| ID | Problem | Evidence | Impact |
| :--- | :--- | :--- | :--- |
| A-01 | Admin/auth-account router is written but **not registered**; 21 endpoints are unreachable | `apps/api/src/app.ts:4,38` (`// disabled for now`), `apps/api/src/routes-admin.ts:59` | Audit log, security events, user detail/deactivation, settings, job detail, sessions/MFA/password change all 404; five SPA screens call them |
| A-02 | Scheduler has an empty job registry; scheduled jobs are never enqueued | `apps/scheduler/src/main.ts:7,37`; `packages/db/src/jobs.ts:410-437` | Nightly indicator/Renko/breadth/RS/scanner/rollover work never runs automatically; freshness depends on manual CLI/job triggers |
| A-03 | Two ingestion paths with different guarantees; feeds bypass validation, reconciliation and batch audit | `packages/db/src/ingestion/yahoo-feed.ts:183,320`; `pipeline.ts` | Financial correctness: unvalidated bars can reach charts and analytics |
| A-04 | Feeds auto-create instruments and trading calendars from vendor symbols | `yahoo-feed.ts:183,212` | Reference-data integrity; no corporate-action or symbol-mapping review |
| A-05 | The MCP server reimplements authorisation and DB access outside the API | `apps/mcp/src/index.ts`, `apps/mcp/src/permissions.ts` | Divergent security model; permission drift; no audit trail |
| A-06 | `routes-admin.ts` is both a route module and the shared home of `inTx()`/`actor()` | imported by `routes-reference.ts`, `routes-ingestion.ts`, `routes-breadth.ts`, `routes-backtest.ts`, `routes-research.ts` | Layering violation; keeps dead module load-bearing |
| A-07 | Per-process rate limiter only | `platform.ts` `new MemoryLimiter()` | Limits multiply per API replica |
| A-08 | Documentation asserts production verification that the repository cannot support | `docs/release/gate-v1.0.0.md` (PRG-01…PRG-23 PASS, fabricated OCI digest `sha256:7f9a…`), `docs/release/data-sources.md` (agreement numbers), missing `docs/release/{cross-check-report-2026-11.md,pentest-v1-report.md}` | Auditability: false confidence; gate record cannot be trusted |
| A-09 | Two bar read models: `/charts/:instrumentId` embeds bars+indicators+Renko in one payload, `/market-data/bars` returns bars | `routes-charts.ts`, `routes-market-data.ts` | Duplicate query logic and divergent pagination/limits |
| A-10 | `md.dashboard_cache` exists in the schema but no code reads or writes it | `grep -rn dashboard_cache packages/db/src apps/api/src` → 0 hits | Dead table, misleading design doc |
| A-11 | Unused `apps/mcp` and feed CLIs are not referenced by any package script for MCP, docs, compose or CI | root `package.json` has no `mcp` script; `grep -rn "@tradesoft/mcp"` → 0 | Orphaned surface, untested |
| A-12 | Sidebar "Administration" mixes Settings with admin screens; no standalone Technical Indicators screen | `apps/web/src/lib/nav.ts`, `NAV_GROUPS` | Requirement gaps; indicators only visible inside chart overlay |

## 14. Duplicate functionality

| ID | Duplicate | Where | Consequence |
| :--- | :--- | :--- | :--- |
| D-01 | Candle serving | `/api/v1/charts/:instrumentId` vs `/api/v1/market-data/bars` | Two code paths for the same read; chart limits differ from API contract |
| D-02 | Indicator compute | `packages/engines` (pure) and `packages/db/src/analytics` recompute path, plus on-the-fly compute in `routes-analytics.ts` | Risk of drift between stored and served values |
| D-03 | Ingestion | CSV batch pipeline vs live feed adapters | Different validation and audit guarantees |
| D-04 | Authorisation | API platform hooks vs `apps/mcp/src/permissions.ts` | Two permission models |
| D-05 | Dashboard | `/api/v1/dashboard` (single payload) vs `/api/v1/dashboard/freshness` vs `md.dashboard_cache` (unused) | Three freshness concepts, one dead |
| D-06 | Scanner execution | `/api/v1/scanners/:id/runs`, `/api/v1/scanner-runs`, and legacy `GET /api/v1/scanners/run` in `routes-dashboard.ts` | Same operation exposed under three paths |

## 15. Compliance with project rules

| Rule (AGENTS.md) | Status | Evidence |
| :--- | :--- | :--- |
| No `enum`, `namespace`, parameter properties | PASS | 0 `enum`/`namespace` declarations in `apps/` and `packages/` |
| Explicit `.ts` import extensions | PASS | all relative imports inspected end in `.ts`/`.tsx` |
| Decimal arithmetic, no binary floats for money | PASS (data layer) | no float columns in 28 migrations; `decimal.js` used across `packages/engines` and money paths |
| Package boundaries (engines/domain pure) | PASS | `packages/engines` imports no DB/pg |
| Never edit applied migrations | PASS | 28 checksummed migrations, head `0028` |
| Tests run before claims | PARTIAL | unit/contract clean; integration unverifiable on this host |

## 16. What this audit could not verify

1. Any SQL behaviour: migration application, constraint enforcement, partition pruning, scanner query plans, audit-chain verification.
2. Any API behaviour end-to-end: the API cannot start without a database, so auth, RBAC, CSRF, uploads, pagination and export paths were read, not exercised.
3. Claimed production evidence (gate record, licence register, restore drill, load test) — the artefacts are either missing or self-referential.
4. Worker/scheduler execution, including the A-02 defect's runtime signature.
5. Electron/desktop packaging (no Electron dependency exists in the repository; the requirement is unaddressed).
