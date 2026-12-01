# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

TradeSoft is a market analysis platform for Indian exchanges (NSE, BSE, MCX, NCDEX, NFO). It is a pnpm
monorepo (Node 24, TypeScript, ESM). Project rules also live in `AGENTS.md`.

## Commands

pnpm is pinned (`packageManager: pnpm@10.34.9`). Without a global install, prefix commands with
`npx pnpm@10.34.9`.

```bash
pnpm install
pnpm static              # typecheck (root + apps/web) + eslint + prettier --check — CI stage 1
pnpm test:unit           # vitest, excludes *.contract.test.ts and *.integration.test.ts — CI stage 2
pnpm test:contract       # code checked against docs/architecture — CI stage 3
TEST_DATABASE_URL=postgres://… pnpm test:integration   # CI stage 4, runs files serially
pnpm format              # prettier --write (printWidth 110, single quotes)
pnpm build:web           # vite build of apps/web
```

Run a single test file or test: `pnpm vitest run packages/engines/test/<file>.test.ts` or
`pnpm vitest run -t "<test name>"`. Vitest picks up `packages/*/test/**`, `apps/*/test/**` and
`tooling/**/*.test.js` (see `vitest.config.ts`; 60 s timeouts).

Integration tests need a PostgreSQL 16 role that can create databases and roles. Each test gets a
throwaway `ts_test_*` database with `infra/postgres/roles.sql` applied (`packages/testing/src/database.ts`).
When `TEST_DATABASE_URL` is unset they are skipped locally, but they fail in CI.

Local database and services:

```bash
docker compose -f infra/compose/docker-compose.dev.yml up -d   # Postgres 16, runs roles.sql + dev-passwords.sql
MIGRATOR_DATABASE_URL=… pnpm db:migrate
NODE_ENV=development SEED_ALLOW=true DATABASE_URL=… pnpm db:seed:dev   # prints dev passwords once
pnpm db:import:reference
pnpm --filter @tradesoft/api start        # Fastify on PORT (3000)
pnpm --filter @tradesoft/worker start
pnpm --filter @tradesoft/scheduler start
pnpm --filter @tradesoft/web dev          # Vite on 5173, proxies /api to localhost:3000
```

Apps run TypeScript directly with `node src/main.ts` (type stripping). There is no compile step except for
the web build. For this reason, the base tsconfig sets `erasableSyntaxOnly` and `allowImportingTsExtensions`:
do not use enums, namespaces or parameter properties, and import local files with the `.ts` extension.
Environment variables are documented in `.env.example`. Config and secrets load through
`@tradesoft/config`, which refuses placeholder values in production.

## Architecture

### Packages and dependency direction

Every package exports only `src/index.ts`. ESLint (`eslint.config.js`) enforces the boundaries:

- `contracts`: the leaf package. It holds Zod schemas and types for the API wire format and imports no
  workspace package. The web app consumes it through a path alias.
- `engines`: pure, deterministic analytics (indicators, Renko, breadth, RS matrix, time-series
  aggregation), with golden tests in `test/golden`. `versions.ts` versions engine output.
- `domain`: business rules, invariants, state machines and auth logic. Also pure.
- `db`: all PostgreSQL access. It also holds the job system and the job handlers that connect engines to
  data, grouped by area (`ingestion/`, `canonical/`, `analytics/`, `identity/`, `reference/`).
- `config`, `observability` (pino logging), `testing` (scratch-database helpers).

`domain` and `engines` must not import `pg`, `fastify`, `fs`, `http`, `net`, `child_process`, `db`,
`config` or `observability`. They must not call `Date.now()`, `new Date()` or `Math.random()`: inject a
clock or randomness instead. Deep imports (`@tradesoft/x/y`) and relative imports into another package
are lint errors.

### Processes

- `apps/api`: Fastify. `buildApp(deps)` in `app.ts` calls one `register*Routes(app, deps)` per
  `routes-*.ts` file. `platform.ts` holds the shared hooks: request IDs, auth and error handling (Problem
  Details from `contracts/problem.ts`). Integration tests build the app against a scratch database.
- `apps/worker`: claims jobs from the Postgres queue (`db/src/jobs.ts`: `FOR UPDATE SKIP LOCKED`,
  heartbeats, retry with backoff, dead letter, `RetryableError` and `PermanentError`). It dispatches the
  transactional outbox and sends mail.
- `apps/scheduler`: a single instance, held by a session advisory lock. It enqueues due scheduled jobs.
- `apps/web`: React 19 + Vite SPA with `lightweight-charts`. Code is grouped by feature in
  `src/features/*`, shared UI is in `src/components`, the API client is `src/lib/api.ts`, and theme
  tokens are in `src/styles/theme.css`. No router or state library is installed.

### Data flow

Only ingestion writes `market_bar`. Imports produce canonical bars (adjustments, composites, higher
timeframes, watermarks). Derived analytics (indicators, breadth, RS, Renko, snapshots) are produced only by
jobs. The API reads the stored results; it does not compute analytics per request.

### Database migrations

The migrations are plain SQL in `packages/db/migrations/NNNN_name.sql`. They run with a custom runner
(`packages/db/src/migrate.ts`), not Flyway. The runner records a SHA-256 checksum for each applied file
in `ops.schema_migration`. It refuses to run if an applied file changed or was removed, or if a new file
is numbered below the newest applied file. Never edit an existing migration. Add the next number. Start a
file with `-- migrate:no-transaction` to run it outside a transaction. The schemas are `iam`, `ref`, `md`,
`an`, `scan`, `ops` and `audit`. Writes go through the `tradesoft_app` role. Migrations run as
`tradesoft_migrator` (see `infra/postgres/roles.sql`).

## Invariants

- Prices, volumes, ratios and other `numeric` or `bigint` values are decimal **strings** on the wire,
  and `decimal.js` handles them in code. Never use a JS `number`. The custom lint rule
  `tradesoft/decimal-discipline` (`tooling/eslint-plugin-tradesoft`) rejects `z.number()` or `number`
  types on fields with names such as `close`, `*Price`, `*Pct` or `sma*` in `contracts`.
- All timestamps are `timestamptz` in UTC. Exchange-local dates are `session_date`, resolved through
  `trading_calendar`.
- Integration tests need real PostgreSQL. The schema depends on `numeric`, range partitioning,
  `ON CONFLICT`, advisory locks and `SKIP LOCKED`.

## Design docs

`docs/architecture/00`–`08` and `DIAGRAMS.md` are the specification. Code comments cite them as
`00 §7` or `ADR-005`. Read the cited section before you change behavior. Contract tests check the code
against these docs. The phase release notes are in `docs/release/phases/`, and the production-readiness
gate is in `07-operations.md` §13.
