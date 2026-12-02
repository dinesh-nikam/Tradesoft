# 11 — Autonomous Execution, Risk Sizing & Strategy Lifecycle

This document specifies the autonomous trading subsystems added across `packages/engines`, `packages/domain`, `packages/db`, `packages/execution`, `apps/worker`, `apps/api`, and `apps/web`.

## 1. True-Friction 2026 Indian Statutory Cost Engine (`packages/engines/src/costs`)

Resolves `K-8`: `computeIndiaStatutoryCosts` replaces representative flat rates with exact 2026 segment schedules (`NSE_EQUITY_DELIVERY`, `BSE_EQUITY_DELIVERY`, `NSE_EQUITY_INTRADAY`, `BSE_EQUITY_INTRADAY`, `NFO_FUTURES`, `NFO_OPTIONS`, `MCX_FUTURES`, `MCX_OPTIONS`):

- **NFO Futures:** STT `0.05%` on sell value, Exchange Txn `0.00173%` (NSE), SEBI `0.0001%`, Stamp Duty `0.002%` on buy, GST `18%` on (`brokerage + exchangeTxn + sebi`).
- **NFO Options:** STT `0.15%` on sell premium (and `0.15%` on intrinsic value when `isExercised = true`), Exchange Txn `0.03503%` (NSE premium), SEBI `0.0001%`, Stamp Duty `0.003%` on buy, GST `18%` on (`brokerage + exchangeTxn + sebi`).
- **Dynamic Slippage (`computeDynamicSlippageBps`):** `max(baseSlippageBps, halfSpreadBps + impactCoefficientBps * sqrt(orderQty / barVolume))`, applying `illiquidFallbackBps` when `barVolume <= 0`.

## 2. Causal Market Regime Classifier & WFO Overfitting Gate (`packages/engines/src/regime`, `packages/engines/src/research`)

- `classifyRegimes` tags every bar strictly causally (`0..i` only) with `trendState` (`TRENDING_UP`, `TRENDING_DOWN`, `MEAN_REVERTING`) via Wilder ADX + Kaufman Efficiency Ratio, and `volatilityState` (`LOW_VOL`, `NORMAL_VOL`, `VOLATILITY_EXPANSION`) via mid-rank causal ATR percentile + optional India VIX thresholds.
- `runWalkForward` supports both `ANCHORED` and `UNANCHORED` rolling windows with explicit `purgeBars` and `embargoBars`, expands deterministic parameter grids (`expandGrid`), and computes OOS Walk-Forward Efficiency, OOS Net Sharpe, Profit Factor, Max Drawdown, and Bailey–López de Prado **Deflated Sharpe Ratio (`computeDeflatedSharpe`)**.
- `evaluateGraduationGate` blocks promotion unless `OOS Net Sharpe >= 1.2`, `OOS Profit Factor >= 1.35`, `DSR p-value <= 0.05`, and `OOS Trades >= 100`.

## 3. Volatility-Scaled Capital Allocator & Strategy Lifecycle (`packages/domain`)

- `computeTargetPositionSize` (`packages/domain/src/allocation/kelly-allocator.ts`) computes Quarter-Kelly (`0.25 * f*`) capped by per-trade risk budget, scaled by `1.5x ATR` stop distance, throttled by `evaluateDrawdownThrottle` (`< 1.0x` DD: `100%`, `1.0x–1.5x`: `50%`, `>= 1.5x`: `PAUSED_DRAWDOWN_LOCK`), capped by `evaluatePortfolioHeat` across correlation groups, and floored strictly to exchange `lotSize` (`0` lots if risk budget cannot afford 1 lot).
- `transitionStrategyLifecycle` (`packages/domain/src/strategy-lifecycle.ts`) governs `RESEARCH_DRAFT -> WFO_VERIFIED -> SHADOW_LIVE -> CANARY_LIVE (10%) -> PRODUCTION_LIVE (100%)` plus `PAUSED_DRAWDOWN_LOCK` and `RETIRED`. `evaluateProductionWatchdog` auto-demotes to `SHADOW_LIVE` when 10-trade rolling slippage exceeds `1.5x` or win rate diverges by `> 20%`.

## 4. SEBI-2026 Compliant Atomic Execution (`packages/execution`, `packages/db/migrations/0035`–`0036`)

- `StaticIpVerifier`: verifies outbound IP against `APPROVED_STATIC_IP` and fails closed (engaging `GLOBAL` kill-switch on drift/error).
- `PreMarketReadinessService`: `08:45 AM IST` scheduled verification (`execution.premarket_readiness`) using RFC 6238 TOTP (`BROKER_TOTP_SEED`) and `exec.broker_session`.
- `ExchangeTokenBucketRateLimiter`: strictly `<= 8` OPS per exchange (below SEBI's 10 OPS threshold) with priority queuing for exit/hedge orders (`isExitPriority = true`).
- `ShadowOrderBookSimulator`: matches live L1 bid/ask quotes against `exec.shadow_order`, measuring Implementation Shortfall and Signal Parity before risking real capital.
- `OrderExecutionService`: TOCTOU-safe pipeline (`Idempotency-Key` + SHA-256 fingerprint -> `pg_advisory_xact_lock` -> 6-breaker `evaluatePreTradeRisk` -> freeze-limit slicing -> durable `SUBMITTING` persistence prior to broker I/O -> optimistic `version` update -> `exec.fill` & `exec.position`).
- `MultiLegExecutionRouter`: dispatches protective `BUY` wings before `SELL` legs; if a subsequent leg fails after Leg 1 fills, triggers an emergency flatten within `250ms` and engages a `STRATEGY` kill-switch if hedge recovery fails.
- `PositionReconciliationService`: reconciles `exec.position` vs broker `/positions` on a 15-second loop and engages `PRINCIPAL` kill-switch on drift.

## 5. Post-Market Attribution & Control Plane (`apps/worker`, `apps/api`, `apps/web`)

- `execution.daily_attribution` runs at `15:45 IST` weekdays (`Asia/Kolkata`) to decompose filled trades into Gross Alpha, Implementation Shortfall, 2026 Statutory Friction, and Net Realized Alpha in `exec.trade_attribution`.
- `/execution/funnel` in `apps/web` presents the Strategy Graduation Funnel, Implementation Shortfall drift meters, daily net-of-tax attribution, and the persistent two-step Emergency Kill-Switch.
