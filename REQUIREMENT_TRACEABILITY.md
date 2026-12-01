# Requirement Traceability

Master-prompt requirement → where it is implemented → status. "Verified" means this session ran
the named check; "tested" means a test exists but needs PostgreSQL to run here.

| #    | Requirement                                                    | Implementation                                                                                | Status                                                      |
| ---- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 1–4  | Modular monolith, separated domains, independent backend       | `apps/api`, `packages/*`, `docs/architecture/00`                                              | Verified (`pnpm static`)                                    |
| 5.1  | Market data: exchanges, CSV import, adapters, reconciliation   | `packages/db/src/ingestion/*`, `reference/*`, `routes-ingestion.ts`                           | Tested (integration)                                        |
| 5.2  | Instrument master, mappings, calendar, membership history      | `ref.*` schema, `packages/db/src/reference/*`                                                 | Tested (integration)                                        |
| 5.3  | Historical OHLCV, timeframes, UTC, session boundaries          | `engines/src/time-series/*`, `md.market_bar` partitions                                       | Verified (unit + golden)                                    |
| 5.4  | Technical indicators                                           | `engines/src/indicators/*`                                                                    | Verified (`engines/test/*`)                                 |
| 5.5  | Renko engine                                                   | `engines/src/renko/*`                                                                         | Verified (04 §5.10 worked example)                          |
| 5.6  | Chart APIs (candles, renko, indicators, volume)                | `apps/api/src/routes-charts.ts`                                                               | Implemented; integration-tested                             |
| 5.7  | Sector breadth                                                 | `engines/src/breadth/*`, `db/src/analytics/breadth.ts`                                        | Verified (unit)                                             |
| 5.8  | RS matrix                                                      | `engines/src/rs/*`, `db/src/analytics/rs.ts`                                                  | Verified (unit + property)                                  |
| 5.9  | Scanner engine                                                 | `engines/src/scanners/*`, `db/src/analytics/scanners.ts`                                      | Verified (unit + property)                                  |
| 5.10 | Dashboard                                                      | `apps/web/src/features/dashboard/Dashboard.tsx`, `db/src/analytics/dashboard.ts`              | Tested                                                      |
| 6    | Custom REST API under `/api/v1`, auth, RBAC, problem details   | `apps/api/src/*.ts`, `packages/contracts`                                                     | Verified typecheck; route enforcement tests exist           |
| 7    | Normalized PostgreSQL schema, migrations, partitioning         | `packages/db/migrations/0001–0028`                                                            | Tested (`schema-head.test.ts`)                              |
| 8    | AI agent architecture                                          | `packages/domain/src/research/*`, `packages/db/src/research/*`, `routes-research.ts`          | Verified (unit) + implemented                               |
| 9    | Backtesting foundation                                         | `packages/engines/src/backtest/*`, `packages/db/src/backtest/*`, `routes-backtest.ts`         | Verified (unit) + implemented                               |
| 10   | Background jobs, retries, dead letter, outbox                  | `packages/db/src/jobs.ts`, `apps/worker`                                                      | Tested (unit: backoff, jobs)                                |
| 11   | Security: JWT, refresh rotation, RBAC, rate limits, audit      | `packages/db/src/identity/*`, `platform.ts`                                                   | Tested (unit + integration)                                 |
| 12   | Frontend terminal with real API pages                          | `apps/web/src/features/*` (19 screens incl. Backtesting, AI Research)                         | Implemented; not browser-checked this session               |
| 13   | Testing strategy (unit, integration, contract, security, perf) | `**/test/*`, `infra/k6`                                                                       | Unit + property + golden verified; integration/perf not run |
| 14   | Documentation set                                              | `docs/architecture/00–09`, `docs/runbooks`, this set                                          | Implemented                                                 |
| 15   | Phase execution (audit first, then implement)                  | This session: audit → backtesting + research vertical slices                                  | Done                                                        |
| 16   | Agent delegation discipline                                    | Single-agent execution with explicit module ownership                                         | Done                                                        |
| 17   | Status reporting artifacts                                     | `PROJECT_STATUS.md`, this file, `IMPLEMENTATION_LOG.md`, `KNOWN_ISSUES.md`, `DECISION_LOG.md` | Done                                                        |
| 18   | Production acceptance gate                                     | `PROJECT_STATUS.md` gate table                                                                | **Not met** (integration/perf/restore unverified)           |
| 19   | Phase 0 audit first                                            | Audit performed; see `IMPLEMENTATION_LOG.md`                                                  | Done                                                        |

## Explicitly not delivered

| Requirement            | Reason                                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Electron desktop shell | Electron is not installed in this workspace; adding a packaging toolchain without being able to build or run it would be an unverified claim.    |
| Live market feed       | Requires an authorised data provider and credentials. Provider interfaces already exist (`LiveMarketDataProvider` adapters).                     |
| Python/FastAPI backend | The repository is a mature TypeScript/Fastify monolith with passing checks; `DECISION_LOG.md` ADR-021 records retaining it instead of rewriting. |
