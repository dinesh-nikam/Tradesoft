# Decision Log

## ADR-021 — Retain the existing TypeScript/Fastify stack

**Context.** The master prompt proposes Python/FastAPI. The repository already contains a working,
verified TypeScript implementation of market data, engines, API, database and frontend (375 unit
tests, clean static checks) under its own architecture rules (`AGENTS.md`), which state that
existing implementations must be preserved and unnecessary technologies not introduced.

**Decision.** Continue on the existing stack. Python/FastAPI would be a full rewrite of verified
functionality with no business benefit and would break the package boundaries and CI gates.

**Consequences.** The delivered modules are TypeScript. The prompt's _functional_ requirements
(independent API, migrations, decimal discipline, pure engines, RBAC) are met.

## ADR-022 — Backtests execute synchronously and are bounded

**Context.** The prompt asks for reliable background jobs, but a backtest is a deterministic
computation over a bounded bar set and must return trades, metrics and an equity curve.

**Decision.** Execute in the request over stored canonical bars, persist run/trades/equity, and
record `FAILED` with a safe message on error. The equity curve is sampled to at most 20 000 points.
Long-running sweeps are client-side loops over runs.

**Consequences.** No queue dependency for correctness; a very large intraday range can produce a
long request (K-3). Moving execution behind `ops.job` later does not change the engine or storage.

## ADR-023 — Research agents are deterministic; no LLM in the numeric path

**Context.** The prompt forbids LLMs inventing financial values and requires traceable outputs.

**Decision.** Agents are pure functions over facts collected by the backend from stored analytics
tables. Planning is keyword-based and deterministic; synthesis is template-based Markdown from
findings and names contradictions explicitly. No LLM is called, so reports cannot hallucinate a
price.

**Consequences.** Reports are reproducible and citable. A future LLM narrative layer must consume
findings, not raw data, and cannot alter metrics.

## ADR-024 — New `bt` and `ai` schemas instead of extending `an`

**Context.** A backtest is a reproducible experiment with inputs, trades and an equity curve; a
research run is an auditable orchestration record. Neither is a market-data derivative of a single
instrument/day.

**Decision.** Add `bt.*` and `ai.*` in migration `0028`, with check constraints, partial unique
indexes for idempotency keys and explicit grants for `tradesoft_app` and `tradesoft_readonly`.

**Consequences.** Clean ownership and retention; no change to existing `md`, `an` or `scan` tables.

## ADR-025 — Idempotency for runs

**Context.** Retrying a POST after a lost response must not create duplicate runs.

**Decision.** Honour an `Idempotency-Key` header; otherwise derive a SHA-256 over the resolved
request inputs and the caller. A repeat returns the stored run with HTTP 200.

**Consequences.** Deterministic behaviour for identical inputs; a deliberately different run needs
a changed input or a new idempotency key.

## ADR-026 — 2026 Indian Statutory Costs, Causal WFO Gate & SEBI-Compliant OMS

**Context.** TradeSoft previously used flat representative cost approximations (`K-8`), lacked an
out-of-sample overfitting gate for parameter sweeps, and had incomplete OMS drafts in
`packages/execution` plus syntactically invalid SQL drafts in migrations `0034` and `0035`
(which could not execute against PostgreSQL).

**Decision.**

1. Repair the SQL syntax of unapplied migrations `0034_backtest_sweep.sql` and `0035_exec_schema.sql`,
   and introduce `0036_autonomous_trading.sql` (`strat.deployment`, `strat.deployment_transition`,
   `exec.shadow_order`, `exec.multi_leg_basket`, `exec.broker_session`, `exec.trade_attribution`,
   plus scheduled jobs at `08:45 IST` and `15:45 IST`).
2. Implement exact 2026 Indian statutory cost schedules and dynamic spread/sqrt-participation
   slippage in `packages/engines/src/costs`, causal regime tagging in `packages/engines/src/regime`,
   and anchored/unanchored Walk-Forward + Deflated Sharpe Ratio gating in `packages/engines/src/research`.
3. Implement Quarter-Kelly ATR sizing, drawdown throttling (`1.0x` -> `50%`, `1.5x` -> `PAUSED_DRAWDOWN_LOCK`),
   portfolio heat/correlation caps, and the 4-stage lifecycle state machine in `packages/domain`.
4. Implement `ShadowOrderBookSimulator`, SEBI-2026 compliance guards (Static IP fail-closed verifier,
   RFC 6238 TOTP pre-market readiness, `< 8 OPS` priority rate limiter, mandatory `algoId`),
   TOCTOU-safe `OrderExecutionService`, `MultiLegExecutionRouter` (long wings before short legs + 250ms
   emergency flatten), and 15-second `PositionReconciliationService` in `packages/execution`.

**Consequences.** Strategies cannot enter live capital without clearing OOS Sharpe/PF/DSR and Shadow
slippage parity gates, all order intent state transitions are durable before network I/O, and daily
post-market PnL attribution decomposes alpha net of exact Indian statutory taxes.
