// Pure 4-stage Strategy Lifecycle State Machine & Auto-Demotion Watchdog.
// Zero I/O, no clock (timestamps injected), decimal.js only.
import { Decimal } from 'decimal.js';
import type { StrategyLifecycleStage } from '@tradesoft/contracts';

export class StrategyLifecycleError extends Error {
  override readonly name = 'StrategyLifecycleError';
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface StrategyLifecycleSnapshot {
  readonly stage: StrategyLifecycleStage;
  readonly capitalMultiplier: string;
  readonly oosNetSharpe: string | null;
  readonly oosProfitFactor: string | null;
  readonly dsrPValue: string | null;
  readonly oosTrades: number;
  readonly shadowTrades: number;
  readonly shadowTradingDays: number;
  readonly shadowSlippageRatio: string | null;
  readonly signalParityPct: string | null;
  readonly canaryTrades: number;
  readonly rolling10SlippageRatio: string | null;
  readonly rolling10WinRatePct: string | null;
  readonly expectedWinRatePct: string | null;
  readonly currentDrawdownPct: string;
  readonly expectedMaxDrawdownPct: string;
  readonly updatedAt: string;
  readonly lastTransitionReason: string | null;
}

export interface LifecycleThresholds {
  readonly minOosNetSharpe: string;
  readonly minOosProfitFactor: string;
  readonly maxDsrPValue: string;
  readonly minOosTrades: number;
  readonly minShadowTrades: number;
  readonly minShadowTradingDays: number;
  readonly maxShadowSlippageRatio: string;
  readonly minSignalParityPct: string;
  readonly minCanaryTrades: number;
  readonly maxWatchdogSlippageRatio: string;
  readonly maxWinRateDivergencePct: string;
}

export const DEFAULT_LIFECYCLE_THRESHOLDS: LifecycleThresholds = {
  minOosNetSharpe: '1.2',
  minOosProfitFactor: '1.35',
  maxDsrPValue: '0.05',
  minOosTrades: 100,
  minShadowTrades: 20,
  minShadowTradingDays: 5,
  maxShadowSlippageRatio: '1.25',
  minSignalParityPct: '95',
  minCanaryTrades: 15,
  maxWatchdogSlippageRatio: '1.50',
  maxWinRateDivergencePct: '20',
};

export type StrategyLifecycleEvent =
  | { readonly kind: 'VERIFY_WFO'; readonly reason: string; readonly at: string }
  | { readonly kind: 'START_SHADOW'; readonly reason: string; readonly at: string }
  | { readonly kind: 'PROMOTE_CANARY'; readonly reason: string; readonly at: string }
  | { readonly kind: 'PROMOTE_PRODUCTION'; readonly reason: string; readonly at: string }
  | { readonly kind: 'DEMOTE_TO_SHADOW'; readonly reason: string; readonly at: string }
  | { readonly kind: 'LOCK_DRAWDOWN'; readonly reason: string; readonly at: string }
  | { readonly kind: 'UNLOCK_TO_SHADOW'; readonly reason: string; readonly at: string }
  | { readonly kind: 'RETIRE'; readonly reason: string; readonly at: string };

const STAGE_CAPITAL_MULTIPLIER: Readonly<Record<StrategyLifecycleStage, string>> = {
  RESEARCH_DRAFT: '0.0000',
  WFO_VERIFIED: '0.0000',
  SHADOW_LIVE: '0.0000',
  CANARY_LIVE: '0.1000', // 10% of target Kelly allocation
  PRODUCTION_LIVE: '1.0000', // 100% target allocation
  PAUSED_DRAWDOWN_LOCK: '0.0000',
  RETIRED: '0.0000',
};

export function capitalMultiplierForStage(stage: StrategyLifecycleStage): string {
  return STAGE_CAPITAL_MULTIPLIER[stage];
}

function requireValidWfo(s: StrategyLifecycleSnapshot, t: LifecycleThresholds): void {
  if (s.oosNetSharpe === null || s.oosProfitFactor === null || s.dsrPValue === null) {
    throw new StrategyLifecycleError('WFO_METRICS_MISSING', 'WFO metrics (Sharpe, PF, DSR) are required');
  }
  if (new Decimal(s.oosNetSharpe).lt(t.minOosNetSharpe)) {
    throw new StrategyLifecycleError(
      'WFO_SHARPE_BELOW_GATE',
      `OOS Net Sharpe ${s.oosNetSharpe} < required ${t.minOosNetSharpe}`,
    );
  }
  if (new Decimal(s.oosProfitFactor).lt(t.minOosProfitFactor)) {
    throw new StrategyLifecycleError(
      'WFO_PF_BELOW_GATE',
      `OOS Profit Factor ${s.oosProfitFactor} < required ${t.minOosProfitFactor}`,
    );
  }
  if (new Decimal(s.dsrPValue).gt(t.maxDsrPValue)) {
    throw new StrategyLifecycleError(
      'WFO_DSR_OVERFIT',
      `DSR p-value ${s.dsrPValue} > max allowed ${t.maxDsrPValue}`,
    );
  }
  if (s.oosTrades < t.minOosTrades) {
    throw new StrategyLifecycleError(
      'WFO_SAMPLE_TOO_SMALL',
      `OOS trade count ${s.oosTrades} < minimum ${t.minOosTrades}`,
    );
  }
}

function requireValidShadow(s: StrategyLifecycleSnapshot, t: LifecycleThresholds): void {
  if (s.shadowTrades < t.minShadowTrades && s.shadowTradingDays < t.minShadowTradingDays) {
    throw new StrategyLifecycleError(
      'SHADOW_SAMPLE_INSUFFICIENT',
      `Shadow requires >= ${t.minShadowTrades} trades or >= ${t.minShadowTradingDays} trading days`,
    );
  }
  if (s.shadowSlippageRatio === null || new Decimal(s.shadowSlippageRatio).gt(t.maxShadowSlippageRatio)) {
    throw new StrategyLifecycleError(
      'SHADOW_SLIPPAGE_DRIFT',
      `Shadow slippage ratio ${s.shadowSlippageRatio ?? 'null'} exceeds ${t.maxShadowSlippageRatio}x backtest assumption`,
    );
  }
  if (s.signalParityPct === null || new Decimal(s.signalParityPct).lt(t.minSignalParityPct)) {
    throw new StrategyLifecycleError(
      'SHADOW_PARITY_LOW',
      `Shadow signal parity ${s.signalParityPct ?? 'null'}% below ${t.minSignalParityPct}%`,
    );
  }
}

/**
 * Transitions a strategy deployment across the 4-stage pipeline with hard quantitative gates.
 */
export function transitionStrategyLifecycle(
  current: StrategyLifecycleSnapshot,
  event: StrategyLifecycleEvent,
  thresholds: LifecycleThresholds = DEFAULT_LIFECYCLE_THRESHOLDS,
): StrategyLifecycleSnapshot {
  if (current.stage === 'RETIRED') {
    throw new StrategyLifecycleError(
      'STRATEGY_RETIRED',
      'RETIRED strategy is terminal and cannot transition',
    );
  }

  let nextStage: StrategyLifecycleStage;

  switch (event.kind) {
    case 'VERIFY_WFO': {
      if (current.stage !== 'RESEARCH_DRAFT') {
        throw new StrategyLifecycleError('INVALID_TRANSITION', `VERIFY_WFO invalid from ${current.stage}`);
      }
      requireValidWfo(current, thresholds);
      nextStage = 'WFO_VERIFIED';
      break;
    }
    case 'START_SHADOW': {
      if (current.stage !== 'WFO_VERIFIED') {
        throw new StrategyLifecycleError(
          'INVALID_TRANSITION',
          `START_SHADOW requires WFO_VERIFIED, got ${current.stage}`,
        );
      }
      requireValidWfo(current, thresholds);
      nextStage = 'SHADOW_LIVE';
      break;
    }
    case 'PROMOTE_CANARY': {
      if (current.stage !== 'SHADOW_LIVE') {
        throw new StrategyLifecycleError(
          'INVALID_TRANSITION',
          `PROMOTE_CANARY requires SHADOW_LIVE, got ${current.stage}`,
        );
      }
      requireValidWfo(current, thresholds);
      requireValidShadow(current, thresholds);
      nextStage = 'CANARY_LIVE';
      break;
    }
    case 'PROMOTE_PRODUCTION': {
      if (current.stage !== 'CANARY_LIVE') {
        throw new StrategyLifecycleError(
          'INVALID_TRANSITION',
          `PROMOTE_PRODUCTION requires CANARY_LIVE, got ${current.stage}`,
        );
      }
      if (current.canaryTrades < thresholds.minCanaryTrades) {
        throw new StrategyLifecycleError(
          'CANARY_SAMPLE_INSUFFICIENT',
          `Canary trades ${current.canaryTrades} < minimum ${thresholds.minCanaryTrades}`,
        );
      }
      if (
        current.shadowSlippageRatio !== null &&
        new Decimal(current.shadowSlippageRatio).gt(thresholds.maxShadowSlippageRatio)
      ) {
        throw new StrategyLifecycleError('CANARY_SLIPPAGE_DRIFT', 'Slippage ratio exceeds 1.25x gate');
      }
      nextStage = 'PRODUCTION_LIVE';
      break;
    }
    case 'DEMOTE_TO_SHADOW': {
      if (current.stage !== 'CANARY_LIVE' && current.stage !== 'PRODUCTION_LIVE') {
        throw new StrategyLifecycleError(
          'INVALID_TRANSITION',
          `DEMOTE_TO_SHADOW invalid from ${current.stage}`,
        );
      }
      nextStage = 'SHADOW_LIVE';
      break;
    }
    case 'LOCK_DRAWDOWN': {
      if (
        current.stage !== 'SHADOW_LIVE' &&
        current.stage !== 'CANARY_LIVE' &&
        current.stage !== 'PRODUCTION_LIVE'
      ) {
        throw new StrategyLifecycleError('INVALID_TRANSITION', `LOCK_DRAWDOWN invalid from ${current.stage}`);
      }
      nextStage = 'PAUSED_DRAWDOWN_LOCK';
      break;
    }
    case 'UNLOCK_TO_SHADOW': {
      if (current.stage !== 'PAUSED_DRAWDOWN_LOCK') {
        throw new StrategyLifecycleError(
          'INVALID_TRANSITION',
          `UNLOCK_TO_SHADOW requires PAUSED_DRAWDOWN_LOCK, got ${current.stage}`,
        );
      }
      if (event.reason.trim().length < 5) {
        throw new StrategyLifecycleError(
          'REVIEW_REASON_REQUIRED',
          'Human review justification required to unlock drawdown lock',
        );
      }
      nextStage = 'SHADOW_LIVE';
      break;
    }
    case 'RETIRE': {
      nextStage = 'RETIRED';
      break;
    }
  }

  return {
    ...current,
    stage: nextStage,
    capitalMultiplier: capitalMultiplierForStage(nextStage),
    updatedAt: event.at,
    lastTransitionReason: event.reason,
  };
}

export interface WatchdogVerdict {
  readonly shouldDemote: boolean;
  readonly reason: string | null;
}

/**
 * Continuous Auto-Demotion Watchdog for PRODUCTION_LIVE / CANARY_LIVE strategies.
 * Demotes back to SHADOW_LIVE if 10-trade rolling slippage or win-rate diverges statistically.
 */
export function evaluateProductionWatchdog(
  snapshot: StrategyLifecycleSnapshot,
  thresholds: LifecycleThresholds = DEFAULT_LIFECYCLE_THRESHOLDS,
): WatchdogVerdict {
  if (snapshot.stage !== 'PRODUCTION_LIVE' && snapshot.stage !== 'CANARY_LIVE') {
    return { shouldDemote: false, reason: null };
  }

  if (snapshot.rolling10SlippageRatio !== null) {
    const ratio = new Decimal(snapshot.rolling10SlippageRatio);
    if (ratio.gt(thresholds.maxWatchdogSlippageRatio)) {
      return {
        shouldDemote: true,
        reason: `Auto-demotion watchdog: 10-trade rolling slippage ${ratio.toFixed(2)}x exceeds ${thresholds.maxWatchdogSlippageRatio}x limit`,
      };
    }
  }

  if (snapshot.rolling10WinRatePct !== null && snapshot.expectedWinRatePct !== null) {
    const drop = new Decimal(snapshot.expectedWinRatePct).minus(new Decimal(snapshot.rolling10WinRatePct));
    if (drop.gt(thresholds.maxWinRateDivergencePct)) {
      return {
        shouldDemote: true,
        reason: `Auto-demotion watchdog: 10-trade win rate (${snapshot.rolling10WinRatePct}%) dropped ${drop.toFixed(2)}% below expected (${snapshot.expectedWinRatePct}%)`,
      };
    }
  }

  return { shouldDemote: false, reason: null };
}
