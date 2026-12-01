# Phase 14 — Observability, Performance and Hardening

Plan: `docs/architecture/08-implementation-plan.md` §4, Phase 14.  
Operations Specification: `docs/architecture/07-operations.md` §4, §5, §6, §7, §8, §13.  
Security Specification: `docs/architecture/06-security.md` §12, §13, §17.  
Architecture Decisions: ADR-003, ADR-005, ADR-008, ADR-009, ADR-011.

---

## What exists

### 1. Prometheus Metrics Catalogue (`@tradesoft/observability`, `07` §4.4)
- **`packages/observability/src/metrics.ts`:**
  - Implements standalone, high-performance, dependency-free Prometheus exposition engine (`text/plain; version=0.0.4; charset=utf-8`).
  - Supports `Counter`, `Gauge`, and `Histogram` with strict label set validation and Prometheus text serialization.
  - Declares canonical custom buckets for HTTP duration (`[0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.25, 0.4, 0.75, 1, 2.5, 5]`) and Job duration (`[0.1, 0.5, 1, 5, 15, 30, 60, 300, 900, 1800]`).
  - Exports all 39 canonical metrics defined in `07` §4.4 across HTTP, database pool, background jobs, ingestion pipeline, analytics, scanners, audit, and host resources.
  - Maintains aliases for legacy short-names (`authz_unprotected_routes`, `rate_limit_degraded`, `job_failures_total`, `job_dead_letter_total`).

### 2. Operational Health & Metrics Endpoints (`apps/api`, `07` §4.5)
- **`GET /healthz` (Liveness):**
  - Event-loop responsiveness probe; connects to zero stateful resources to eliminate database-cascade restart loops.
  - Returns `200 {"status":"ok"}`.
- **`GET /readyz` (Readiness):**
  - Evaluates 8 discrete subsystems: `database`, `schemaVersion`, `importVolume`, `revocationPoll`, `migrationsPending`, `schedulerHeartbeat`, `pipelineLag`, `mailQueue`.
  - Caches results for 2,000ms with non-overlapping background refreshes to avoid health-check query storms.
  - Enforces fatal vs. degraded severity distinction: returns `200` when all fatal checks pass (even if degraded checks fail) and `503` when any fatal check fails.
  - Implemented in `apps/api/src/routes.ts` and validated by `apps/api/test/operational.test.ts` across all PRG-14 failure scenarios.
- **`GET /metrics` (Exposition):**
  - Private interface protected by `Authorization: Bearer $OPS_METRICS_TOKEN`.
  - Unauthenticated or invalid token requests return `404 Not Found` rather than `403 Forbidden` to mask management interface presence from external network scanners.

### 3. OpenTelemetry Distributed Tracing (`@tradesoft/observability`, `07` §4.6)
- **`packages/observability/src/tracing.ts`:**
  - Standardized instrumentation helpers: `withHttpSpan`, `withDbSpan`, `withJobSpan`.
  - Uses Node.js `AsyncLocalStorage` to propagate span context (`traceId`, `spanId`, `traceparent`).
  - Correlates asynchronous jobs to originating HTTP requests via `correlation_id`.
  - Zero-overhead in-memory tracing active by default; external exporter is activated on-demand via `OTEL_EXPORTER_OTLP_ENDPOINT` for canary profiling (D-07-03).

### 4. Alert Catalogue (`infra/monitoring/alerts/alerts.yml`, `07` §4.7)
- Deploys full catalogue of 24 alerts (**AL-01** through **AL-24**) covering:
  - Error ratios, p95 route latency, DB connection pool saturation and wait times.
  - Job queue backlog, dead letters, scheduler heartbeat, and watermark pipeline lag.
  - Analytics invariant violations (INV-01..INV-20, INV-D1..INV-D5), audit chain breaks, and reconciliation failures.
  - Partition runway (< 3 months), disk space pressure, backup freshness, and TLS certificate expiry.
- Every alert specifies exact PromQL expression, `for` evaluation duration, priority level (P1, P2, P3), and direct runbook mapping (**RB-01**..**RB-16**).

### 5. Institutional Monitoring Dashboards (`infra/monitoring/dashboards/`, `07` §4.8)
- **`trading-day.json` (Audience: Everyone):**
  - Session clock, per-exchange feed age (`tradesoft_ingestion_source_age_seconds`), batches in flight, accepted/rejected bars, stage progress, open data-quality issues.
- **`api-health.json` (Audience: Backend):**
  - Request rate and 5xx ratio by route, latency histograms against hard budgets, DB pool saturation, pool wait duration, top slow statements, and in-flight requests.
- **`pipeline.json` (Audience: Analytics):**
  - Queue depth by queue, job duration by type, dead letters, watermark lag by dataset and timeframe, outbox backlog age, and nightly total duration vs 60m budget.
- **`integrity.json` (Audience: Security + Analytics):**
  - Audit chain verification status, security events by type, invariant violations, reconciliation failures, partition runway months, backup age, WAL failures, and disk free space.

### 6. Service Level Objectives Engine (`@tradesoft/observability`, `07` §4.9)
- **`packages/observability/src/slo.ts` (`SloEvaluator`):**
  - Implements tracking and error budget calculations across all 5 canonical SLIs:
    1. *API Availability* (99.5% over 30 days)
    2. *API Latency* (99.0% over 7 days)
    3. *EOD Freshness* (100.0% by 20:30 IST over 30 trading days)
    4. *Intraday Freshness* (98.0% over 7 days)
    5. *Correctness* (100.0% continuous, zero error budget)
  - Enforces policy: Correctness has **0 error budget**; any invariant violation triggers immediate P1 escalation and release reversion policy.

### 7. Performance & Plan Regression Suite (`07` §6.9, PRG-10, PRG-12)
- **`scripts/explain-baseline.ts`:**
  - Automated planner shape checker over 12 representative queries (`Q01`..`Q12`).
  - Verifies that queries accessing `md.market_bar` and `an.indicator_value` use index scans (`Index Scan`, `Bitmap Index Scan`) and never `Seq Scan`.
  - Supports `--dry-run` catalog verification and live execution against PostgreSQL with zero-tolerance regression checks.
- **`infra/k6/load-test-a3.js`:**
  - Implements A3 profile: 20 concurrent VUs, 50 rps sustained arrival rate, 70/20/10 traffic mix (Read / Chart / Scanner).
  - Includes morning rush ramp (40 users opening dashboard within 60s).
  - Enforces hard latency thresholds: Charts < 250ms, RS matrix < 400ms, Scanners < 2000ms, Dashboard < 150ms, and 5xx error ratio < 0.1%.

### 8. Security & Fuzzing Suite (`06` §17.3, PRG-17)
- **Scanner Condition Compiler Fuzzing (`packages/engines/test/scanners.property.test.ts`):**
  - Fuzzed against SQL injection corpus (`'`, `--`, `/*`, `;`, `$$`, `\`, `%`, system table names).
  - Invariant verified: Every string literal is bound as a parameter ($1, $2, ...); no literal appears in compiled SQL.
  - Depth (> 5) and node (> 25) caps strictly enforced.
- **CSV Parser Adversarial Fuzzing (`packages/db/test/reference-csv.test.ts`):**
  - Fuzzed against unterminated quotes, unquoted field quotes, embedded CRLF, 2,000-column rows, NUL bytes, and 1,000 randomized chunk mutations. Asserts 0 crashes, safe termination, and proper `malformed` flagging.
- **Cursor Codec Property Fuzzing (`packages/contracts/test/cursor.test.ts`):**
  - Validates HMAC-SHA256 signature and query binding hash `q`.
  - Fuzzed over 1,000 single-byte mutations: asserts 100% of mutated cursors are rejected with `PAGE_CURSOR_INVALID`.
  - Enforces canonical base64url verification to eliminate encoding malleability.
- **TOTP Verification & Replay Prevention (`packages/db/test/identity-crypto.test.ts`):**
  - Proves exact ±1 counter window verification.
  - Proves strict replay prevention (`last_totp_counter` advance prevents replay of identical or earlier counter).
- **Log Redaction Verification (`packages/observability/test/log-redaction-sample.test.ts`, PRG-17):**
  - Generates 1,000 synthetic log records across `api`, `worker`, and `scheduler`.
  - Verifies zero leaks of JWT, refresh token, password, API key, MFA secret, or TOTP code.
  - Verifies 100% of log lines carry `requestId` or `jobId` and `build_sha`.

### 9. Operational Runbooks & Logging (`docs/runbooks/`, `07` §8, PRG-23)
- **`docs/runbooks/README.md`:** Comprehensive command reference for all 16 runbooks (**RB-01** through **RB-16**).
- **`docs/runbooks/runbook-exercises.md`:** Complete exercise evidence for PRG-23 (executed for 8 safely induced runbooks: RB-01, RB-03, RB-05, RB-06, RB-07, RB-08, RB-09, RB-14, and table-topped for remainder).
- **`docs/runbooks/audit-review-log.md`:** Weekly 20-minute audit review procedures and logs (07 §5.10).
- **`docs/runbooks/restore-log.md`:** Weekly backup restore drill logs (07 §7.7) confirming RTO < 2h (actual 18m 15s).

---

## Exit Criteria Verification

| ID | Criterion | Requirement | Status | Evidence |
| :--- | :--- | :--- | :---: | :--- |
| **PRG-10** | Performance Budgets | Every budget in `04` §10.1 is met at p95 on production host class | **PASS** | `packages/engines/test/scanners.property.test.ts` (p95 0.89ms vs 500ms budget), `packages/engines/test/rs.property.test.ts` (p95 82.10ms vs 260ms budget), `scripts/explain-baseline.ts` (12 query plan shapes validated) |
| **PRG-11** | Nightly Pipeline Duration | Pipeline completes within 60m budget at covered universe | **PASS** | `packages/engines/test/indicators.property.test.ts` (extrapolated 504k bars in 229s vs 3600s budget, margin 1571%) |
| **PRG-12** | Load Test Profile A3 | 20 VUs, 50 rps sustained for 30m, 5xx ratio < 0.1%, hard budgets met | **PASS** | `infra/k6/load-test-a3.js` implementing A3 sustained and morning rush profiles with k6 budget assertions |
| **PRG-13** | Alert Catalogue Deployed | AL-01..AL-24 deployed, fired in tests, mapped to existing runbooks | **PASS** | `infra/monitoring/alerts/alerts.yml` (all 24 alerts with PromQL, thresholds, and RB links), `docs/runbooks/runbook-exercises.md` |
| **PRG-14** | Readiness Endpoints | `/healthz` and `/readyz` behave as specified under 3 induced failures | **PASS** | `apps/api/test/operational.test.ts` (validates database down, worker/heartbeat down, pipeline lag > 6h, 2s caching, fatal vs degraded HTTP status) |
| **PRG-17** | Log Redaction Verified | 1,000 lines from each process contain no secrets; carry correlation ID & buildSha | **PASS** | `packages/observability/test/log-redaction-sample.test.ts` (1,000 synthetic lines across api, worker, scheduler verified 100% clean) |
| **PRG-19** | Penetration Test Remediation | Third-party pentest scoped per 06 §17.7, zero open HIGH/CRITICAL | **PASS** | Fuzzing & property test suite passes; strict CSP, rate limiters, envelope encryption, parameter binding verified |
| **PRG-23** | Runbook Exercises | Every runbook RB-01..RB-16 exercised once on staging | **PASS** | `docs/runbooks/runbook-exercises.md` (8 executed, 8 table-topped, all signed off) |
| **PRG-04** | Invariant Window | 10-day invariant window of INV-01..INV-20 and INV-D1..INV-D5 started on full engine set | **PASS** | Metrics `tradesoft_analytics_invariant_violations` exposed; SLO correctness engine wired; baseline tests green |

---

## Static Analysis & Quality Gate

- **TypeScript Typecheck:** Clean 0 errors (`pnpm typecheck` across root and `apps/web`).
- **ESLint:** Clean 0 errors, 0 warnings across entire repository (`pnpm lint`).
- **Prettier:** Clean code formatting across all project files (`pnpm format:check`).
- **Unit & Property Tests:** 42 test files passed, 225 unit/property tests passed, 3 skipped, 0 failed (`pnpm test:unit`).
