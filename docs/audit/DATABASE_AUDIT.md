# TradeSoft — Database Audit (Phase 0)

- **Audit date:** 2026-11-29
- **Scope:** `packages/db/migrations/0001`–`0028`, `packages/db/src/**`, `infra/postgres/`
- **Runtime status:** **BLOCKED** — no PostgreSQL client, no Docker, `TEST_DATABASE_URL` unset on the audit host. All statements below are read from DDL and SQL-bearing TypeScript, not from a live catalog.

## 1. Migration ledger (28 files, checksummed, forward-only)

| Version | File | Purpose |
| ---: | :--- | :--- |
| 0001 | `0001_schemas.sql` | Creates `iam, ref, md, an, scan, trd, bt, ai, ops, audit` |
| 0002 | `0002_functions.sql` | Shared SQL functions (timestamps, guards) |
| 0003 | `0003_iam.sql` | Users, roles, permissions, sessions, API keys |
| 0004 | `0004_ref.sql` | Exchanges, calendars, instruments, sectors, groups, corporate actions |
| 0005 | `0005_md.sql` | Market bars, history, snapshots, import batches/rejects, sources |
| 0006 | `0006_an.sql` | Indicator values/snapshots, Renko sets, breadth, RS, dashboard cache |
| 0007 | `0007_scan.sql` | Scanner definitions, runs, results |
| 0008 | `0008_ops.sql` | Jobs, attempts, schedules, outbox, settings, rate-limit counters, schema_migration |
| 0009 | `0009_audit.sql` | Audit event chain, security events |
| 0010 | `0010_integrity.sql` | Cross-table integrity constraints/triggers |
| 0011 | `0011_partitions.sql` | Monthly partitioning helper + initial partitions |
| 0012 | `0012_structural_seed.sql` | Timeframes, permission catalogue, role matrix, settings |
| 0013 | `0013_grants.sql` | Role grants for application/migrator roles |
| 0014 | `0014_audit_chain_utc.sql` | UTC-normalised audit chaining |
| 0015 | `0015_identity.sql` | Password/MFA/session identity columns |
| 0016 | `0016_import_batch_timeframe.sql` | Timeframe on import batches |
| 0017 | `0017_audit_corrections.sql` | Correction audit trail |
| 0018 | `0018_higher_timeframe_integrity.sql` | Higher-timeframe aggregate consistency |
| 0019 | `0019_indicator_state.sql` | Recursive indicator state persistence |
| 0020 | `0020_trd_audit.sql` | Edge audit, completed trades |
| 0021 | `0021_trade_journal.sql` | Journal entries |
| 0022 | `0022_alerts.sql` | Alert rules and events |
| 0023 | `0023_insider.sql` | Insider transactions |
| 0024 | `0024_v3_foundations.sql` | Portfolio, anomalies, cohorts |
| 0025 | `0025_mfe_pnl_calendar.sql` | MFE/MAE enrichment, P&L calendar |
| 0026 | `0026_trade_permissions.sql` | Trade/coach permission codes |
| 0027 | `0027_coach_permissions.sql` | Cohort permission codes |
| 0028 | `0028_backtest_research.sql` | `bt.*` (strategies, runs, trades, equity) and `ai.*` (agents, runs) |

Head assertion: `HEAD_MIGRATION_VERSION === 28` is asserted by a test (`packages/db/test/migrations*.test.ts`), so the next migration **must** be `0029_*.sql`. No applied migration may be edited (checksums in `ops.schema_migration`).

## 2. Schema inventory

| Schema | Tables (approx.) | Content |
| :--- | ---: | :--- |
| `iam` | 11 | `app_user`, `role`, `permission`, `role_permission`, `user_role`, `session`, `refresh_token`, `api_key`, `mfa_secret`, `password_reset`, `login_attempt` |
| `ref` | 12 | `exchange`, `trading_calendar`, `special_session`, `timeframe`, `instrument`, `instrument_alias`, `sector`, `sector_membership`, `market_group`, `market_group_member`, `corporate_action`, `index_constituent` |
| `md` | 10+ | `market_bar` (partitioned), `market_bar_history`, `bar_snapshot`, `import_batch`, `import_reject`, `import_file`, `data_source`, `data_quality`, `correction`, `dashboard_cache` |
| `an` | 8 | `indicator_value` (partitioned), `indicator_snapshot`, `renko_set`, `renko_brick`, `breadth_snapshot`, `rs_snapshot`, `zigzag_pivot`, `analytics_watermark` |
| `scan` | 4 | `scanner`, `scan_run`, `scan_result`, `scan_condition_meta` |
| `trd` | 12 | `trade`, `completed_trade`, `edge_audit`, `trade_journal_entry`, `alert_rule`, `alert_event`, `insider_transaction`, `anomaly`, `cohort`, `cohort_member`, `portfolio_snapshot`, `mfe_enrichment` |
| `bt` | 4 | `strategy`, `backtest_run`, `backtest_trade`, `backtest_equity` |
| `ai` | 4 | `agent`, `research_run`, `research_finding`, `research_source` |
| `ops` | 5 | `job`, `job_attempt`, `job_schedule`, `domain_event` (outbox), `system_setting`, plus unlogged `rate_limit_counter`, `schema_migration` |
| `audit` | 2 | `audit_event` (partitioned, hash-chained), `security_event` |

## 3. Structural quality (evidence from the 28 migrations)

| Property | Result | Evidence |
| :--- | :--- | :--- |
| Monetary/price precision | `numeric(18,4)` — 62 columns; ratios `numeric(18,6)` — 27; percentages `numeric(9,4)` — 14 | migration scan; **no** `float4/float8/real/double precision` anywhere |
| Foreign keys | 106 | `references` scan |
| Check constraints | 133 | `check (` scan |
| Indexes | 102 explicit | `create index` scan |
| Partitioning | `md.market_bar`, `md.market_bar_history`, `an.indicator_value`, `audit.audit_event` by UTC month | `0011_partitions.sql` |
| Forward runway | current month + 3 months, helper creates idempotently | `ops.ensure_monthly_partitions()` |
| Backfill reach | bars and indicators from 2015-01 | `0011` calls with `date '2015-01-01'` |
| Audit chain | hash-chained with UTC normalisation and verification function | `0009`, `0014`, `packages/db/src/audit.ts` |
| Timezone discipline | `timestamptz` for instants, `date` for sessions | `0005`, `0018` |
| Deletion policy | Append-only history tables plus correction records | `0017` |

## 4. Findings

| ID | Severity | Finding | Evidence | Impact |
| :--- | :--- | :--- | :--- | :--- |
| DB-01 | **High** | Feed adapters write `md.market_bar` and `ref.instrument` **outside** the batch pipeline; no `import_batch`, validation, rejects or audit | `packages/db/src/ingestion/yahoo-feed.ts:183,212,320`; `live-feed.ts`, `nse-polling-feed.ts`, `tradingview-feed.ts`, `moneycontrol-feed.ts` | Unvalidated OHLC/volume and vendor-symbol instruments can reach every analytical surface; no provenance for reconciliation |
| DB-02 | **High** | Instrument and trading-calendar rows are auto-created from vendor symbols | `yahoo-feed.ts` (`autoCreateInstruments: true`, calendar insert at `:212`) | Reference-data integrity; duplicate/invalid instruments; corporate-action mismatches |
| DB-03 | Medium | `md.dashboard_cache` exists but is never read or written | zero references in `packages/db/src` and `apps/api/src` | Dead table; the dashboard recomputes per request |
| DB-04 | Medium | No retention/purge job exists for import files, rejects or raw feeds | job registry contains only mail/ingestion/canonical/analytics jobs (`apps/worker/src/main.ts`) | Documented 24-month retention is unenforced; unbounded growth |
| DB-05 | Medium | Partition rollover is never scheduled | function in `0011`; no job type for `maintenance.partition_rollover`; scheduler registry empty | Inserts fail once the runway is exhausted |
| DB-06 | Medium | `ops.rate_limit_counter` is `unlogged` and shared-counter based; a crash resets limits | `0008_ops.sql:99` | Acceptable trade-off, but combined with per-process limits it is the only cross-replica control |
| DB-07 | Medium | No row-level security; isolation relies entirely on application predicates | `0013_grants.sql`, all queries filter by `user_id` | One missed `where` clause leaks another user's journal/trades |
| DB-08 | Low | `bt`/`ai` schemas added in `0028` but no retention or archival policy | `0028_backtest_research.sql` | Growth with heavy backtesting |
| DB-09 | Low | Scale mismatch risk: `numeric(18,4)` prices vs `numeric(18,6)` ratios; Penny stocks and crypto-like instruments need review | migrations | Rounding decisions must match engine rounding (`04` §2) |
| DB-10 | Informational | Index sufficiency and partition pruning cannot be asserted without a database | — | `02` §11 plan assertions remain unverified |

## 5. Data-integrity functions present

- `0010_integrity.sql` and `0018_higher_timeframe_integrity.sql` encode cross-row rules (OHLC ordering, higher-timeframe aggregation consistency, session membership).
- `packages/domain/src/invariants.ts` mirrors 20+ invariants for the nightly verifier; registering that verifier requires the scheduler fix (A-02).
- Correction batches are audited (`0017`) and require justification permission `marketdata:correct`.

## 6. Seeding

| Seed | Nature | Guard |
| :--- | :--- | :--- |
| `0012_structural_seed.sql` | Required reference data (timeframes, permissions, roles, settings) | idempotent `on conflict do nothing` |
| `packages/db/src/seed-dev.ts` | Deterministic synthetic market/trade history (fixed PRNG, fixed timestamps) | refuses unless `NODE_ENV=development` **and** `SEED_ALLOW=true` (`seed-dev-cli.ts`) |

The development seed is the only synthetic data path and is correctly gated; no production code inserts fabricated market data.

## 7. Verification checklist (must be executed once PostgreSQL is available)

1. `pnpm db:migrate` from empty → head 28; re-run is a no-op; checksum mismatch is rejected.
2. `TEST_DATABASE_URL=… pnpm test:integration` (28 integration files currently skipped).
3. Partition pruning for the `02` §11 bar-read queries (`explain`).
4. Audit chain verification endpoint against a mutated row.
5. Constraint behaviour: duplicate bar, inverted OHLC, calendar-missing session, cross-schema FK.
6. Feed ingestion into a scratch DB **with** validation enabled (currently impossible — DB-01).
