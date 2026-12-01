# TradeSoft — Project Status

- **Last updated:** 2026-11-29 (Phase 0.1 and 0.2 complete)
- **Head:** `84cfd53` + the audit documents + Phase 0.1–0.2 changes
- **Overall verdict:** **Feature-rich, under-wired, unverified.** The analytical core is real; two wiring defects disable whole product areas and the claimed production-readiness evidence does not exist in the repository.

## 1. What is verified, right now

| Check                   | Command                                           | Result                                                                                 |
| :---------------------- | :------------------------------------------------ | :------------------------------------------------------------------------------------- |
| TypeScript (root + web) | `pnpm typecheck`                                  | **pass**, exit 0                                                                       |
| ESLint                  | `pnpm lint`                                       | **pass**, exit 0, 0 warnings                                                           |
| Unit tests              | `pnpm test:unit`                                  | **pass**, 67 files / 436 tests (worktree was edited concurrently; 60/394 at the audit) |
| Contract tests          | `pnpm test:contract`                              | **pass**, 1 file / 3 tests                                                             |
| Prettier                | `pnpm exec prettier --check` on this document set | **pass**                                                                               |
| HTTP route surface      | `apps/api/test/route-registration.test.ts`        | **169 routes registered**, unique, all access-declared                                 |
| Integration tests       | `TEST_DATABASE_URL=… pnpm test:integration`       | **not run** — no PostgreSQL on the audit host                                          |
| API runtime             | `pnpm start` equivalent                           | **not run** — API requires a database to start                                         |
| SPA in a browser        | —                                                 | **not run** — no screen was clicked or screenshotted                                   |

Everything below is source-verified, not runtime-verified, except where the table above says otherwise.

## 2. Implemented and credible

| Area                                                                                                           | State                              |
| :------------------------------------------------------------------------------------------------------------- | :--------------------------------- |
| Monorepo, TypeScript, decimal discipline, no floats in schema                                                  | Complete                           |
| PostgreSQL 28 migrations, 10 schemas, partitioning, audit chain, grants                                        | Complete by inspection             |
| Auth: Argon2id, Ed25519 JWT, refresh cookies, CSRF, MFA, API keys                                              | Complete by inspection             |
| RBAC with boot-time fail-closed route declarations                                                             | Complete and enforced              |
| Reference data (34 endpoints)                                                                                  | Complete                           |
| CSV ingestion with batches, validation, rejects, reconcile, reprocess                                          | Complete                           |
| Indicators (standard set), ZigZag, Renko, breadth, RS, scanners                                                | Complete, 394 unit tests           |
| Chart workspace, markets/heatmap, breadth, RS matrix, scanners, trade audit, cohorts, data management, imports | 15 screens wired to live endpoints |
| Backtesting engine + persistence + screen                                                                      | Complete                           |
| Research context (deterministic, no model)                                                                     | Complete as a data view            |
| Job queue, retries, outbox, reaper, worker                                                                     | Complete                           |
| Observability: metrics, structured logs, redaction, health/readiness                                           | Complete                           |

## 3. Broken or missing — ranked

|   # | Defect                                                                                                                                                                 | Impact                                                                                                                                                                                  | Reference            |
| --: | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------- |
|   1 | ~~**Admin/account router not registered**~~ — **fixed in Phase 0.1**: router registered, all admin/account routes served, boot guard still fail-closed                 | Runtime table is **169 endpoints**: 166 at the 0.1 fix, 168 before this phase's new route (two trade routes were added to the worktree after 0.1), 169 with `POST /admin/job-schedules` | TD-01, API-01        |
|   2 | ~~**Scheduler has an empty registry and no schedule rows**~~ — **fixed in Phase 0.2**: 16-type shared registry, seeded weekly cross-check, `POST /admin/job-schedules` | A schedule can no longer name a job type no process executes; remaining scheduler gap is the missing maintenance job types (TD-09/TD-10)                                                | TD-02, TD-03         |
|   3 | **Feeds bypass validation and write `md.market_bar` directly**, auto-create instruments, use unofficial providers                                                      | Unvalidated prices in analytics; legal/licence exposure                                                                                                                                 | TD-04, TD-08, SEC-03 |
|   4 | **Alerts never evaluate or deliver**                                                                                                                                   | Feature is inert                                                                                                                                                                        | TD-07                |
|   5 | **Real private key `jwt_key.pem` in repo root**, not git-ignored; six CLIs hardcode a dev DSN password                                                                 | Credential/key exposure                                                                                                                                                                 | SEC-01, SEC-02       |
|   6 | **No standalone Technical Indicators screen**; extended indicators absent                                                                                              | Requirement gap; only standard set, chart overlays                                                                                                                                      | R-AN-02, FE-02       |
|   7 | AI Research has no model                                                                                                                                               | Name overstates capability                                                                                                                                                              | TD-07, FE-03         |
|   8 | Release docs claim PASS for gates with no artefacts (pentest, cross-check, OCI digest, licence agreements)                                                             | Untrustworthy gate record                                                                                                                                                               | TD-28, SEC-15        |
|   9 | Integration/E2E/load/restore evidence absent                                                                                                                           | Cannot certify anything end-to-end                                                                                                                                                      | §1                   |
|  10 | Missing required endpoints: sector breadth/rankings, RS compare/rankings/leaders, dashboard sector overview/data health, system status, indicator catalogue            | Client contract gaps                                                                                                                                                                    | API-08               |

Full detail: `docs/audit/TECHNICAL_DEBT.md`, `docs/audit/SECURITY_AUDIT.md`, `docs/audit/API_AUDIT.md`.

## 4. Duplicate or divergent paths

| Duplicate                                                                     | Risk                                         |
| :---------------------------------------------------------------------------- | :------------------------------------------- |
| `/charts/:instrumentId` vs `/market-data/bars`                                | Two candle implementations, different limits |
| CSV batch ingestion vs live feed adapters                                     | Identical destination, different guarantees  |
| API RBAC vs `apps/mcp` permission map                                         | Divergent authorisation, MCP bypasses audit  |
| Scanner run via `/scanners/:id/runs` vs `GET /scanners/run`                   | Legacy path retains execution semantics      |
| `/dashboard` summary vs `/dashboard/freshness` vs unused `md.dashboard_cache` | Three freshness notions, one dead table      |

## 5. Data integrity position

- No float columns; money `numeric(18,4)`, ratios `numeric(18,6)`.
- 106 FKs, 133 checks, 102 indexes, monthly partitions for bars, indicators, bar history and audit.
- Development seed is deterministic synthetic data and is gated by `NODE_ENV=development` **and** `SEED_ALLOW=true`. No runtime API or UI fabricates business data.
- The integrity risk is not the schema — it is the feed path that writes around it (defect 3).

## 6. Security position

Strong foundations: Argon2id, Ed25519, HttpOnly/SameSite=Strict refresh cookies, CSRF double-submit, per-route permissions with boot-time fail-closed check, security headers, no CORS surface, no `innerHTML`, parameterised SQL, streamed uploads with random filenames, token-gated metrics.

Weak points: the key file, hardcoded DSNs, unvalidated feed path, per-process rate limiting, MCP bypass, no CI security stages, and an unearned penetration-test claim.

## 7. What must happen next

**Phase 0.1 — done (2026-11-29).** `registerAdminRoutes` is registered in `apps/api/src/app.ts`; `apps/api/test/route-registration.test.ts` proves the full runtime table (169 routes), uniqueness, an access declaration on every route, 401/403 instead of 404 on ten formerly dead paths, and that an undeclared route still refuses to boot. The audit's static count of 154 was an undercount (template-literal auth routes and multi-line declarations were missed); the runtime table is authoritative.

**Phase 0.2 — done (2026-11-29).**

- `packages/db/src/job-definitions.ts`: one catalogue (`CORE_JOB_TYPES`, 16 types) used by both `apps/scheduler` and `apps/worker`.
- `packages/db/migrations/0031_scheduled_jobs.sql`: seeds the weekly `analytics.cross_check_external` schedule. 0029 already seeded the alert evaluator, so 0029 was not free to edit (checksummed); 0031 is the next version.
- `packages/db/src/analytics/handlers.ts`: the cross-check payload now derives `sessionDate` from the scheduler's `scheduledFor`, so weekly runs get distinct idempotency keys.
- `POST /api/v1/admin/job-schedules` (permission `settings:write`): validates code, registered job type, cron and time zone, inserts with `next_run_at = null`, audits `job_schedule.created`, returns 201 + `location`; duplicate code → `409 JOB_SCHEDULE_EXISTS`.
- Tests: `packages/db/test/job-definitions.test.ts` (catalogue, seeded types all registered), `apps/api/test/job-schedules.test.ts` (permission, 201, audit, validation, 409).

**Next — Phase 0.3: a verification environment.** Start PostgreSQL, run `TEST_DATABASE_URL=… pnpm test:integration`, exercise `GET /readyz` and the admin routes against a live API, and only then trust the 28 skipped integration files. Then 1.1 (feeds through the pipeline), 1.2 (alerts). See `docs/PROJECT_EXECUTION_ROADMAP.md`.

## 8. Honest limitation statement

No database, browser, scheduler, worker or feed was executed during this audit. The 394 passing tests exercise engines, domain rules, config, contracts and a small part of the web client — they do not prove that any endpoint, migration or screen works. Everything in this document is either a passing command (table §1) or a file-level observation; where the two conflict, the command wins.

## 9. Audit document set

| Document                                 | Content                                                                                                                |
| :--------------------------------------- | :--------------------------------------------------------------------------------------------------------------------- |
| `docs/audit/EXISTING_ARCHITECTURE.md`    | Runtime topology, request lifecycle, data flows, architectural problems                                                |
| `docs/audit/FEATURE_INVENTORY.md`        | Every feature and screen with status and file anchors                                                                  |
| `docs/audit/REQUIREMENT_TRACEABILITY.md` | Requirement-by-requirement classification                                                                              |
| `docs/audit/DATABASE_AUDIT.md`           | Migration ledger, schema inventory, DB findings, verification checklist                                                |
| `docs/audit/API_AUDIT.md`                | Full 154-endpoint inventory (static, pre-Phase-0.2 snapshot), registration reality, contract gaps, frontend mismatches |
| `docs/audit/FRONTEND_AUDIT.md`           | Screen inventory, nav mapping, broken screens, test coverage                                                           |
| `docs/audit/SECURITY_AUDIT.md`           | Controls, findings by severity, unsubstantiated claims, remediation order                                              |
| `docs/audit/TECHNICAL_DEBT.md`           | Prioritised debt register with effort and verification                                                                 |
| `docs/PROJECT_EXECUTION_ROADMAP.md`      | Phases 0.1 → 5.2, dependencies, acceptance criteria, risk register                                                     |
| `PROJECT_STATUS.md`                      | This document                                                                                                          |
