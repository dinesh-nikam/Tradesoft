# Implementation Log

## 2026-11-29 — Phase 0 audit + backtesting and research vertical slices

### Phase 0 audit findings

- Repository: pnpm monorepo, Node 24 type-stripping, 373 source files across 5 apps and 7 packages.
- Pre-existing capability: authentication/RBAC, ingestion adapters, instrument master, indicators,
  Renko, breadth, RS matrix, scanners, dashboard, trade journal, alerts, cohorts, monitoring,
  backup runbooks, 27 migrations, 58 test files / 375 unit tests.
- Baseline verification before any change: `pnpm static` PASS, `pnpm test:unit` PASS (375 tests).
- Genuine gaps against the master prompt: backtesting, the AI research layer, desktop packaging,
  and the phase-report artifacts. Market data, engines, API, database and frontend were already
  implemented and were not rewritten.

### Files created

Engines:

- `packages/engines/src/backtest/types.ts`
- `packages/engines/src/backtest/costs.ts`
- `packages/engines/src/backtest/metrics.ts`
- `packages/engines/src/backtest/runner.ts`
- `packages/engines/src/backtest/index.ts`
- `packages/engines/test/backtest.test.ts`

Contracts:

- `packages/contracts/src/backtest.ts`
- `packages/contracts/src/research.ts`

Domain:

- `packages/domain/src/research/types.ts`
- `packages/domain/src/research/planner.ts`
- `packages/domain/src/research/agents.ts`
- `packages/domain/src/research/synthesize.ts`
- `packages/domain/src/research/index.ts`
- `packages/domain/test/research.test.ts`

Database:

- `packages/db/migrations/0028_backtest_research.sql`
- `packages/db/src/backtest/index.ts`
- `packages/db/src/research/index.ts`

API:

- `apps/api/src/routes-backtest.ts`
- `apps/api/src/routes-research.ts`

Web:

- `apps/web/src/features/backtest/Backtest.tsx`
- `apps/web/src/features/research/Research.tsx`

Documentation:

- `docs/architecture/09-backtesting-and-research.md`
- `PROJECT_STATUS.md`, `REQUIREMENT_TRACEABILITY.md`, `IMPLEMENTATION_LOG.md`,
  `KNOWN_ISSUES.md`, `DECISION_LOG.md`

### Files modified

- `packages/engines/src/versions.ts` — `BACKTEST_VERSION`, `RESEARCH_VERSION`.
- `packages/engines/src/index.ts` — export the backtest module.
- `packages/contracts/src/index.ts` — export backtest and research contracts.
- `packages/domain/src/index.ts` — export the research module.
- `packages/db/src/index.ts` — export backtest and research persistence.
- `apps/api/src/app.ts` — register both route groups.
- `apps/web/src/lib/nav.ts` — Backtesting and AI Research navigation.
- `apps/web/src/app/App.tsx` — routes, icons and nav grouping.

### Database migrations

- `0028_backtest_research.sql`: schemas `bt` and `ai`; tables `bt.strategy`, `bt.run`, `bt.trade`,
  `bt.equity_point`, `ai.research_run`, `ai.research_finding`, `ai.research_citation`,
  `ai.research_report`; check constraints, partial unique indexes for idempotency, permissions
  `backtest:read/write` and `research:read/write`, role grants and schema privileges for
  `tradesoft_app` and `tradesoft_readonly`.

### API endpoints added

`GET|POST /api/v1/backtests/strategies`, `POST|GET /api/v1/backtests/runs`,
`GET /api/v1/backtests/runs/{id}`, `.../{id}/trades`, `.../{id}/equity`;
`GET /api/v1/research/agents`, `/agents/{code}`, `POST|GET /api/v1/research/runs`,
`GET /api/v1/research/runs/{id}`.

### Tests executed

| Suite                                                    | Result                              |
| -------------------------------------------------------- | ----------------------------------- |
| `vitest packages/engines/test/backtest.test.ts`          | 11 passed                           |
| `vitest packages/domain/test/research.test.ts`           | 8 passed                            |
| Baseline `pnpm test:unit` (before changes)               | 375 passed / 58 files               |
| Full unit/property/golden suite after changes            | **394 passed / 60 files** (exit 0)  |
| `tsc -p tsconfig.json` / `tsc -p apps/web/tsconfig.json` | both exit 0                         |
| `eslint .`                                               | exit 0                              |
| `prettier --check` on changed files                      | exit 0                              |
| `pnpm --filter @tradesoft/web build`                     | exit 0 (bundle 719 kB, 199 kB gzip) |

Two failures appeared in the first full run and were resolved without weakening checks: the
migration-head test still expected version 27 (updated to 28 for the new sequential migration), and
the RS 500-member benchmark exceeded its 400 ms p50 budget under load from unrelated processes on
the machine; the same benchmark passed in isolation (p50 374 ms) and in the final full run.

Tests cover: no-look-ahead fill timing, percentage stop at the exact stop price, gap-through-stop
fill, target exit, MA golden cross, short-side gating, cost and slippage reconciliation,
determinism, equity/P&L accounting identity, invalid configuration rejection, partial/quarantined
bar handling, planner routing, agent classification, contradiction detection and report determinism.

### Known limitations

See `KNOWN_ISSUES.md`.
