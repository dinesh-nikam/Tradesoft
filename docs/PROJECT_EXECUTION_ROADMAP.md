# TradeSoft — Project Execution Roadmap

- **Status:** approved for execution after the Phase 0 audit (2026-11-29)
- **Supersedes:** the sequencing assumption in `docs/architecture/08-implementation-plan.md` §4, which treats Phases 1–15 as complete. The audit found the code far more complete than the verification: the specification set describes phases as done, but two wiring defects disable whole areas and **no integration, API, scheduler or browser check has reproducible evidence in the repository.**

## 1. Where the project actually stands

| Area | Reality |
| :--- | :--- |
| Analytical core (indicators, Renko, breadth, RS, scanners, backtests) | Genuinely implemented, decimal-correct, unit-tested (394 tests) |
| Data model | 28 migrations, 10 schemas, 0 float columns, partitioning and audit chain in place |
| API | 133 endpoints registered and permission-declared; 21 written endpoints unregistered |
| Jobs | Queue, retries, outbox and worker are implemented; **scheduler cannot enqueue anything** |
| Screens | 19 screens, 4 of them calling unregistered endpoints |
| Verification | Static + unit + contract green; integration/E2E/load/restore all absent or unverifiable |
| Release evidence | Claims PASS for gates that have no artefacts; must be rebuilt, not trusted |

**Verdict: not production-ready, and not verifiable as-is.** The problem is no longer "build the features"; it is "connect, verify and be honest about what runs".

## 2. Sequencing rules

1. **Make it run before making it better.** Registration and scheduling defects come before any feature work.
2. **Prove with a database.** Every phase after 0.2 must produce integration evidence against a scratch PostgreSQL, because that is the layer that has never been exercised.
3. **Data correctness outranks surface area.** Feeds and ingestion before new screens.
4. **Security fixes are cheap now and expensive later.** Credentials and keys first.
5. **No gate claim without an artefact** committed in the repository.

## 3. Roadmap

### Phase 0.1 — Restore the admin and account API (first task, S)

Register the existing router; prove all 154 declarations are served.

- Files: `apps/api/src/app.ts` (uncomment import + call), new `apps/api/test/route-registration.test.ts`.
- Acceptance: `buildApp()` + `app.ready()` exposes 154 routes; `/api/v1/meta`, `/admin/audit-events`, `/admin/settings`, `/users/:id`, `/admin/jobs/:id` appear in `app.printRoutes()`/route table; boot-time access-declaration hook still passes; `admin.integration.test.ts` runs green against a scratch DB.
- Tests: new registration test (no DB); `pnpm test:unit`; `TEST_DATABASE_URL=… pnpm test:integration -- admin`.
- Unblocks: audit reading, settings, MFA disable, sessions, user/role administration.

### Phase 0.2 — Restore the scheduled-job spine (M)

Give the scheduler the same job definitions the worker has, provision the schedules, and let operators create them.

- Files: `packages/db/src/jobs.ts` (export a `schedulerRegistry()`/definition list), `apps/scheduler/src/main.ts`, `apps/scheduler/package.json` (no new runtime dep if definitions stay in `@tradesoft/db`), `packages/db/migrations/0029_job_schedules.sql` (seed `ops.job_schedule` rows for rollover, indicators, snapshot, Renko, breadth, RS, cross-check, dynamic groups), `apps/api/src/routes-admin.ts` (add `POST /admin/job-schedules`).
- Acceptance: with an empty `ops.job`, running the scheduler one tick enqueues the due job types with no `unknownTypes`; a disabled schedule enqueues nothing; cron validation rejects bad expressions; schedule rows survive re-migration.
- Tests: `jobs.integration.test.ts` extensions (due/disabled/catch-up), a new scheduler unit test with a fake registry, migration test head bump to 29.
- Unblocks: nightly freshness, partition rollover, invariant verifier, scanner scheduling.

### Phase 0.3 — Verification environment (M)

Make the unverified layer verifiable on any workstation and in CI.

- Files: `docker-compose` dev profile or documented `TEST_DATABASE_URL` bootstrap; `README`/runbook section; CI integration job already exists — confirm it runs all 28 files and fails loudly.
- Acceptance: fresh clone → migrate → seed → `pnpm test:integration` green in one documented command; CI status required.
- Tests: the integration suite itself.

### Phase 1.1 — Route feeds through the ingestion pipeline (L)

- Files: `packages/db/src/ingestion/{yahoo-feed,live-feed,nse-polling-feed,tradingview-feed,moneycontrol-feed,multi-feed}.ts`, `pipeline.ts`, CLI wrappers.
- Work: create a synthetic `md.import_batch` per provider poll, submit bars through validation, record rejects, disable `autoCreateInstruments` (require a mapped instrument or create a *pending* instrument), remove hardcoded DSNs, add provider allowlist and timeouts.
- Acceptance: a feed bar is indistinguishable from a CSV bar in provenance; invalid bars land in `md.import_reject`; unknown symbols do not create approved instruments; licence register covers every enabled feed.
- Tests: adapter contract tests, pipeline parity test (feed vs CSV produces identical canonical rows), reject-path tests.

### Phase 1.2 — Alert evaluation and delivery (M)

- Files: `packages/db/src/trades/alerts.ts`, new job type in `packages/db/src/analytics/handlers.ts`, worker registry, `trd.alert_event`, mail/outbox route.
- Acceptance: a rule evaluates on new bars, writes exactly one event per crossing, delivers once, is idempotent on retry, and respects user preferences; the Alerts screen shows real events.
- Tests: evaluator unit tests (crossing, cooldown, no-retrigger), integration test with two users proving isolation.

### Phase 2.1 — Secrets and credentials (S)

- Remove `jwt_key.pem` from the working tree; add `*.pem`, `*.key`, `.env*` to `.gitignore`; replace feed DSN fallbacks with `loadConfig`-validated configuration; rotate any key ever used; add a pre-commit secret scan.
- Acceptance: `git status` clean of keys; a grep for `tradesoft_dev_app_pw` returns nothing; config validation fails fast when `DATABASE_URL` is missing.

### Phase 2.2 — CI security stages (M)

Add dependency audit, secret scan, SAST and a container scan; make each fail the build.

### Phase 3.1 — API contract completion (M)

- Add OpenAPI generation from the route schemas; add the missing required endpoints (`/sectors/:id/breadth`, `/sectors/rankings`, `/rs-matrix/{compare,rankings,leaders,laggards}`, `/dashboard/{sector-overview,data-health}`, `/system/status`) or formally amend the requirement.
- Retire duplicates (`GET /scanners/run`, one of the two bar read models).
- Acceptance: published spec matches the registered route table exactly; contract tests cover every response family.

### Phase 3.2 — Operational data lifecycle (M)

Retention jobs for import files/rejects, partition rollover schedule, `md.dashboard_cache` either used or dropped, backup/restore drill with committed artefacts.

### Phase 4.1 — Frontend completion (L)

- Add the Technical Indicators screen (catalogue + per-instrument series) and an indicator API that is not a fixed set, or amend the requirement.
- Add the Sectors screen; make `/sectors` render deterministically.
- Make Settings/Audit/Users-detail/Jobs-detail work against the restored endpoints (Phase 0.1) and cover them with screen tests.
- Split `Trades.tsx` and `DataManagement.tsx`.
- Acceptance: every nav item renders a screen whose data loads without 404s; permission gating proven by test.

### Phase 4.2 — E2E and accessibility (L)

Playwright against a seeded scratch stack: login → dashboard → chart → scanner run → backtest → trade import → audit. Accessibility pass on the five primary screens.

### Phase 5.1 — Documentation integrity (M)

Rewrite `docs/release/gate-v1.0.0.md`, `docs/release/phases/*` and `docs/release/data-sources.md`: every PASS must cite a committed artefact (test output, query result, signed report). Remove the fabricated OCI digest and unsupported licence numbers. Add phases 16–18 for trade/coach/backtest/research, which exist in code and nav.

### Phase 5.2 — Production readiness re-run (L)

Re-evaluate PRG-01…PRG-27 with the new artefacts; performance baselines on a real host; 10-day invariant and 20-day parallel-ingestion evidence; restore drills; then decide on cutover.

## 4. Dependency graph

```
0.1 admin router ──► 4.1 admin screens
0.2 scheduler ──► 3.2 rollover/retention ──► 5.2 readiness
0.3 verification env ──► every phase's evidence
1.1 feeds ──► 1.2 alerts (needs fresh bars) ──► 5.2
2.1 secrets ──► 2.2 CI security ──► 5.2
3.1 contract ──► 4.1 indicators/sectors screens
```

## 5. Effort and calendar

| Phase | Effort | Depends on |
| :--- | :--- | :--- |
| 0.1 | S (≤ 0.5 d) | — |
| 0.2 | M (2–3 d) | 0.3 for proof |
| 0.3 | M (1–2 d) | — |
| 1.1 | L (1–2 wk) | 0.3 |
| 1.2 | M (3–5 d) | 0.2, 1.1 |
| 2.1 | S | — |
| 2.2 | M | 2.1 |
| 3.1 | M | 0.3 |
| 3.2 | M | 0.2 |
| 4.1 | L | 0.1, 3.1 |
| 4.2 | L | 0.3, 4.1 |
| 5.1 | M | — |
| 5.2 | L | all |

Total ≈ 9–11 engineering weeks for one senior engineer, excluding the elapsed-time evidence (10 clean invariant days, 20 parallel-ingestion trading days) which cannot be compressed.

## 6. Definition of done for every phase

1. Code merged with tests that fail before and pass after.
2. `pnpm static` and `pnpm test:unit` green.
3. Integration evidence attached for any SQL/HTTP change.
4. No new unregistered route, no new `TODO`, no new hardcoded credential.
5. `PROJECT_STATUS.md` updated with the phase's verified state and its limits.
6. Any claim added to `docs/release/*` links to a committed artefact.

## 7. Risk register

| Risk | Likelihood | Impact | Mitigation |
| :--- | :---: | :---: | :--- |
| Registering the admin router exposes a latent bug in 21 endpoints never exercised | Medium | Medium | Registration test + full admin integration suite before enabling in production |
| Scheduler activates jobs that assume data the seed does not contain | Medium | High | Provision schedules disabled by default, enable per environment, dry-run one tick |
| Feed removal breaks the only working data path for the user | Medium | High | Keep feeds behind the batch pipeline with identical canonical output; feature-flag per provider |
| Integration environment drifts from production | Medium | High | Same PostgreSQL version (16), same migrations, seeded scratch DB per run |
| Release documentation remains overstated | High | High | Phase 5.1 gate: no PASS without artefact |
