import { describe, expect, it } from 'vitest';
import {
  computeTargetPositionSize,
  evaluateDrawdownThrottle,
  evaluatePortfolioHeat,
  evaluateProductionWatchdog,
  StrategyLifecycleError,
  transitionStrategyLifecycle,
  type StrategyLifecycleSnapshot,
} from '../src/index.ts';

function baseSnapshot(overrides: Partial<StrategyLifecycleSnapshot> = {}): StrategyLifecycleSnapshot {
  return {
    stage: 'RESEARCH_DRAFT',
    capitalMultiplier: '0.0000',
    oosNetSharpe: '1.45',
    oosProfitFactor: '1.60',
    dsrPValue: '0.02',
    oosTrades: 120,
    shadowTrades: 25,
    shadowTradingDays: 7,
    shadowSlippageRatio: '1.10',
    signalParityPct: '98.0',
    canaryTrades: 20,
    rolling10SlippageRatio: '1.05',
    rolling10WinRatePct: '54',
    expectedWinRatePct: '55',
    currentDrawdownPct: '2.0',
    expectedMaxDrawdownPct: '10.0',
    updatedAt: '2026-12-01T09:15:00.000Z',
    lastTransitionReason: null,
    ...overrides,
  };
}

describe('Volatility-Scaled Capital Allocator & Drawdown Throttle', () => {
  it('computes Quarter-Kelly ATR position size floored strictly to exchange lotSize', () => {
    const res = computeTargetPositionSize({
      accountEquity: '2000000',
      strategyStats: {
        winRate: '0.55',
        avgWin: '15000',
        avgLoss: '10000',
        currentEquity: '2000000',
        peakEquity: '2000000',
        expectedMaxDrawdownPct: '10',
      },
      currentPrice: '250',
      currentAtr: '20',
      lotSize: 75,
      freezeLimit: 1800,
      portfolioHeat: {
        currentOpenRiskPct: '0.5',
        maxPortfolioHeatPct: '5.0',
      },
    });

    // Full Kelly = 0.55 - 0.45 / 1.5 = 0.25 => Quarter-Kelly = 6.25%, capped at 1.0% risk per trade.
    // Risk budget = 2,000,000 * 1% = 20,000. Stop = 1.5 * 20 = 30.
    // Raw units = 20,000 / 30 = 666.67 => floor to 75 lots = 8 lots = 600 units.
    expect(res.fullKellyFraction).toBe('0.250000');
    expect(res.quarterKellyRiskPct).toBe('1.0000');
    expect(res.stopDistance).toBe('30.0000');
    expect(res.targetLots).toBe(8);
    expect(res.targetQuantity).toBe('600');
    expect(res.freezeSliceCount).toBe(1);
    expect(res.blockedReason).toBeNull();
  });

  it('returns 0 lots when risk budget cannot afford even 1 lot (never forces minimum lot)', () => {
    const res = computeTargetPositionSize({
      accountEquity: '100000',
      strategyStats: {
        winRate: '0.55',
        avgWin: '15000',
        avgLoss: '10000',
        currentEquity: '100000',
        peakEquity: '100000',
        expectedMaxDrawdownPct: '10',
      },
      currentPrice: '500',
      currentAtr: '50',
      lotSize: 75,
      freezeLimit: 1800,
      portfolioHeat: { currentOpenRiskPct: '0', maxPortfolioHeatPct: '5' },
    });

    // Risk budget = 1,000; stop = 75 => raw = 13.3 units < 1 lot (75) => 0 lots.
    expect(res.targetLots).toBe(0);
    expect(res.targetQuantity).toBe('0');
    expect(res.blockedReason).toContain('cannot afford 1 lot');
  });

  it('throttles allocation at 1.0x DD and locks at 1.5x DD', () => {
    const normal = evaluateDrawdownThrottle({
      currentEquity: '950000',
      peakEquity: '1000000',
      expectedMaxDrawdownPct: '10',
    });
    expect(normal.action).toBe('FULL_SIZE');
    expect(normal.allocationMultiplier).toBe('1');

    const half = evaluateDrawdownThrottle({
      currentEquity: '880000',
      peakEquity: '1000000',
      expectedMaxDrawdownPct: '10',
    });
    expect(half.action).toBe('HALF_SIZE');
    expect(half.allocationMultiplier).toBe('0.5');

    const locked = evaluateDrawdownThrottle({
      currentEquity: '840000',
      peakEquity: '1000000',
      expectedMaxDrawdownPct: '10',
    });
    expect(locked.action).toBe('PAUSED_DRAWDOWN_LOCK');
    expect(locked.allocationMultiplier).toBe('0');
  });

  it('caps correlated directional exposure and total portfolio heat', () => {
    const verdict = evaluatePortfolioHeat({
      activeExposures: [
        { strategyCode: 'NIFTY_A', correlationGroup: 'NIFTY_DELTA', openRiskPct: '1.0', direction: 'LONG' },
        { strategyCode: 'NIFTY_B', correlationGroup: 'NIFTY_DELTA', openRiskPct: '1.0', direction: 'LONG' },
      ],
      candidateCorrelationGroup: 'NIFTY_DELTA',
      candidateDirection: 'LONG',
      candidateRiskPct: '1.0',
      maxPortfolioHeatPct: '6.0',
      maxCorrelatedGroupRiskPct: '2.0',
    });

    expect(verdict.allowed).toBe(false);
    expect(verdict.effectiveAllowedRiskPct).toBe('0.0000');
  });
});

describe('Strategy Lifecycle State Machine & Watchdog', () => {
  it('progresses cleanly across RESEARCH_DRAFT -> WFO_VERIFIED -> SHADOW_LIVE -> CANARY_LIVE -> PRODUCTION_LIVE', () => {
    const s0 = baseSnapshot();
    const s1 = transitionStrategyLifecycle(s0, {
      kind: 'VERIFY_WFO',
      reason: 'WFO passed',
      at: '2026-12-01T09:16:00.000Z',
    });
    expect(s1.stage).toBe('WFO_VERIFIED');
    expect(s1.capitalMultiplier).toBe('0.0000');

    const s2 = transitionStrategyLifecycle(s1, {
      kind: 'START_SHADOW',
      reason: 'Start shadow',
      at: '2026-12-01T09:17:00.000Z',
    });
    expect(s2.stage).toBe('SHADOW_LIVE');

    const s3 = transitionStrategyLifecycle(s2, {
      kind: 'PROMOTE_CANARY',
      reason: 'Shadow slippage within 1.25x',
      at: '2026-12-01T09:18:00.000Z',
    });
    expect(s3.stage).toBe('CANARY_LIVE');
    expect(s3.capitalMultiplier).toBe('0.1000');

    const s4 = transitionStrategyLifecycle(s3, {
      kind: 'PROMOTE_PRODUCTION',
      reason: 'Canary verified',
      at: '2026-12-01T09:19:00.000Z',
    });
    expect(s4.stage).toBe('PRODUCTION_LIVE');
    expect(s4.capitalMultiplier).toBe('1.0000');
  });

  it('rejects promotion to CANARY_LIVE when shadow slippage exceeds 1.25x', () => {
    const shadow = baseSnapshot({ stage: 'SHADOW_LIVE', shadowSlippageRatio: '1.40' });
    expect(() =>
      transitionStrategyLifecycle(shadow, {
        kind: 'PROMOTE_CANARY',
        reason: 'Attempt promote',
        at: '2026-12-01T09:18:00.000Z',
      }),
    ).toThrow(StrategyLifecycleError);
  });

  it('auto-demotes PRODUCTION_LIVE when 10-trade rolling slippage or win-rate diverges', () => {
    const prodBadSlip = baseSnapshot({ stage: 'PRODUCTION_LIVE', rolling10SlippageRatio: '1.65' });
    const v1 = evaluateProductionWatchdog(prodBadSlip);
    expect(v1.shouldDemote).toBe(true);

    const prodBadWin = baseSnapshot({
      stage: 'PRODUCTION_LIVE',
      rolling10SlippageRatio: '1.05',
      expectedWinRatePct: '55',
      rolling10WinRatePct: '30',
    });
    const v2 = evaluateProductionWatchdog(prodBadWin);
    expect(v2.shouldDemote).toBe(true);
  });
});
