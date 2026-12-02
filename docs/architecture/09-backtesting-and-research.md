# 09 — Backtesting and the Research Layer

Two modules added after Phase 13. Both follow the existing invariants: the analytics are pure
functions in `packages/engines`, the pure orchestration lives in `packages/domain`, persistence is
owned by `packages/db`, and clients reach them only through versioned REST routes.

- Backtesting engine: `packages/engines/src/backtest/`
- Research planner/agents/synthesis: `packages/domain/src/research/`
- Persistence: `packages/db/src/backtest/`, `packages/db/src/research/`
- Routes: `apps/api/src/routes-backtest.ts`, `apps/api/src/routes-research.ts`
- Migration: `packages/db/migrations/0028_backtest_research.sql`

## 1. Backtesting methodology

### 1.1 Inputs and eligibility

A run loads canonical bars from `md.market_bar` for one instrument, one timeframe and an inclusive
`session_date` range. Eligibility rules (enforced in `prepareBars`):

| Rule                 | Behaviour                                                                     |
| -------------------- | ----------------------------------------------------------------------------- |
| `is_partial = true`  | Excluded; a developing bar is never a historical decision point.              |
| `quality_status = QUARANTINED` | The series stops there; the gap is not silently skipped.            |
| Non-finite / negative OHLC | `RangeError`; corrupt data is never averaged into a result.             |
| `high < low` or OHLC inconsistency | `RangeError`.                                              |
| `close = 0`          | Row dropped; unpriceable.                                                     |

### 1.2 Signal rules

Entry rules (`EntryRule`): `MA_CROSSOVER` (SMA/EMA, bullish or bearish cross), `RSI_THRESHOLD`
(Wilder RSI crossing a threshold), `PRICE_BREAKOUT` (close beyond the prior *n* bars' extreme) and
`RENKO_DIRECTION` (the Renko brick direction in force at that close).

Exit rules (`ExitRule`): the same crossover and RSI rules plus `NONE`. Protective exits
(`stopLossPct`, `targetPct`) and `maxBarsInTrade` are independent of the exit rule.

A rule evaluated on the close of bar *i* only sees bars `0..i`. Indicator warm-up is respected: an
indicator that returns `null` at *i* produces no signal.

### 1.3 Execution and bias controls

| Control | Implementation |
| --- | --- |
| BT-2 no look-ahead | `executionDelayBars >= 1` is validated; a signal at *i* fills at `open[i + delay]`. Protective stops are evaluated only on bars after the entry bar. |
| BT-3 no survivorship selection | The engine evaluates exactly the supplied bars; it never removes an instrument. Historical membership is the caller's responsibility (`ref.market_group_member` history). |
| BT-4 reproducibility | No clock, randomness or I/O; identical inputs produce identical trades and metrics. |
| BT-6 realistic costs | Brokerage, exchange transaction, STT, stamp duty, SEBI charges, GST and slippage are charged per leg. |

Gap handling: if a bar opens beyond the stop, the fill is the **open**, not the stop price
(unfavourable gaps are not hidden). If open and stop are not gapped but the bar's range spans both
stop and target, the **stop** is taken (conservative tie-break). A position still open at the last
bar is closed at that bar's close and marked `END_OF_DATA`.

### 1.4 Cost model

All rates are basis points except `gstPct` (a percentage of brokerage + exchange charges).
Defaults: brokerage 3 bps, slippage 5 bps, STT 10 bps on sells, exchange 0.297 bps, GST 18 %,
stamp duty 1.5 bps on buys, SEBI 0.01 bps. Slippage is applied to the price before notional is
computed and always moves against the aggressor.

### 1.5 Metrics

Computed in `metrics.ts` from closed trades and the marked-to-market equity curve: total return,
CAGR (365.25-day years; `null` when the window has no elapsed time), maximum drawdown, win rate,
profit factor, average win/loss, risk/reward, expectancy, exposure and total costs. `profitFactor`
and `riskRewardRatio` are `null`, never `Infinity`, when the denominator is zero.

Accounting identity verified by tests: with zero costs, `finalEquity = initialCapital + Σ netPnl`.
Exposure counts bar closes during which a position is open, so a trade opened and stopped on the
following bar contributes one bar.

## 2. Research layer

### 2.1 Agents

| Agent | Reads | Finds |
| --- | --- | --- |
| MARKET | `md.instrument_daily_snapshot`, `an.breadth_snapshot` | index direction, advance/decline, aggregate breadth |
| SECTOR | `md.market_bar`, `an.breadth_snapshot`, `ref.sector` | sector ranking, strong/weak counts |
| TECHNICAL | `an.indicator_snapshot`, `an.renko_brick` | trend classification, RSI zone, ADX regime, DMI bias, Renko direction |
| SCANNER | `scan.scanner_run`, `scan.scanner_run_result` | latest completed scans and their matches |
| RELATIVE_STRENGTH | `an.rs_snapshot`, `an.rs_value` | leaders, laggards, fading leaders |
| BACKTEST | `bt.run` | realised returns, drawdown, statistical thinness |
| DATA_QUALITY | `md.instrument_daily_snapshot`, `ops.job`, `md.market_bar` | completeness, failed jobs, quarantined bars, stale datasets |

The planner (`planResearch`) is keyword-driven and deterministic; `DATA_QUALITY` is always
appended. An explicit agent list is honoured, deduplicated and also gets `DATA_QUALITY`.

Each finding carries `confidence` derived from coverage, a `metrics` map of decimal **strings** and
citations naming the dataset. Agents never query the database themselves: `packages/db` collects
facts and passes them in, so the agents are pure and unit-testable without PostgreSQL.

### 2.2 Synthesis

`synthesizeResearch` produces a Markdown report with one section per finding, its measurements,
its provenance and a confidence line, followed by caveats. Contradictions are named explicitly
rather than averaged: index breadth strong while no sector reaches 60 %, weak breadth against
majority uptrends, and falling RS leaders while more indices advanced than declined.

Reports always end with the disclaimer that the output is analytical, not investment advice.

### 2.3 Provenance and storage

| Table | Purpose |
| --- | --- |
| `bt.strategy` | reusable strategy spec, owner, sharing |
| `bt.run` | one reproducible experiment: spec, config, engine version, metrics, idempotency key |
| `bt.trade` | realised trades, one row per closed position |
| `bt.equity_point` | marked-to-market equity, capped at 20 000 sampled points |
| `ai.research_run` | question, planned agents and rationale, as-of date, status |
| `ai.research_finding` | per-agent output, metrics, confidence |
| `ai.research_citation` | dataset, as-of and computed-at per finding |
| `ai.research_report` | headline, Markdown, detected conflicts |

Both modules accept an `Idempotency-Key` header; without one, a deterministic hash of the resolved
inputs is used, so repeating a request returns the stored run instead of creating a duplicate.

## 3. API

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/api/v1/backtests/strategies` | `backtest:read` |
| POST | `/api/v1/backtests/strategies` | `backtest:write` |
| POST | `/api/v1/backtests/runs` | `backtest:write` |
| GET | `/api/v1/backtests/runs` | `backtest:read` |
| GET | `/api/v1/backtests/runs/{id}` | `backtest:read` |
| GET | `/api/v1/backtests/runs/{id}/trades` | `backtest:read` |
| GET | `/api/v1/backtests/runs/{id}/equity` | `backtest:read` |
| GET | `/api/v1/research/agents` | `research:read` |
| GET | `/api/v1/research/agents/{code}` | `research:read` |
| POST | `/api/v1/research/runs` | `research:write` |
| GET | `/api/v1/research/runs` | `research:read` |
| GET | `/api/v1/research/runs/{id}` | `research:read` |

Backtest execution is bounded and synchronous: it runs inside the request with a bar cap enforced
by the date range and reports `FAILED` with a safe machine-readable message when the strategy
cannot be evaluated. A worker handler for long runs is a listed follow-up, not a stub.

## 4. Known limitations

- Short selling assumes intraday-style margin; delivery-only accounts cannot short.
- Costs are configurable and default to the equity delivery schedule; exact 2026 segment schedules (`NFO_FUTURES`, `NFO_OPTIONS`, `NSE_EQUITY_INTRADAY`, `NSE_EQUITY_DELIVERY`, `MCX_*`) and dynamic slippage live in `packages/engines/src/costs/india-statutory-costs.ts` (see `11-autonomous-execution.md`).
- CAGR uses calendar time between the first and last bar.
- Walk-forward optimization (`runWalkForward`), Deflated Sharpe Ratio (`computeDeflatedSharpe`), and the Research Graduation Gate (`evaluateGraduationGate`) live in `packages/engines/src/research/`.
