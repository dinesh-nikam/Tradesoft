// Pure automated equity-curve drawdown throttle. Zero I/O, no clock, decimal.js only.
import { Decimal } from 'decimal.js';

export type DrawdownThrottleAction = 'FULL_SIZE' | 'HALF_SIZE' | 'PAUSED_DRAWDOWN_LOCK';

export interface DrawdownThrottleInput {
  readonly currentEquity: Decimal | string | number;
  readonly peakEquity: Decimal | string | number;
  /** Expected maximum drawdown percentage from WFO/backtest (e.g., '10' = 10%). */
  readonly expectedMaxDrawdownPct: Decimal | string | number;
}

export interface DrawdownThrottleResult {
  readonly currentDrawdownPct: string;
  readonly drawdownMultiple: string;
  readonly allocationMultiplier: string;
  readonly action: DrawdownThrottleAction;
  readonly reason: string;
}

const ZERO = new Decimal(0);
const HUNDRED = new Decimal(100);

/**
 * Self-healing equity-curve throttle:
 * - DD < 1.0x expectedMaxDD  -> 1.00 (100% allocation)
 * - 1.0x <= DD < 1.5x        -> 0.50 (50% half-size)
 * - DD >= 1.5x expectedMaxDD -> 0.00 (PAUSED_DRAWDOWN_LOCK; requires human review)
 */
export function evaluateDrawdownThrottle(input: DrawdownThrottleInput): DrawdownThrottleResult {
  const current = new Decimal(input.currentEquity);
  const peak = new Decimal(input.peakEquity);
  const expectedMaxDd = new Decimal(input.expectedMaxDrawdownPct);

  if (!current.isFinite() || !peak.isFinite() || !expectedMaxDd.isFinite()) {
    throw new RangeError('Drawdown throttle inputs must be finite');
  }
  if (peak.lte(ZERO) || expectedMaxDd.lte(ZERO)) {
    throw new RangeError('peakEquity and expectedMaxDrawdownPct must be positive');
  }

  const rawDd = peak.minus(current);
  const currentDrawdownPct = rawDd.gt(ZERO) ? rawDd.dividedBy(peak).times(HUNDRED) : ZERO;
  const drawdownMultiple = currentDrawdownPct.dividedBy(expectedMaxDd);

  if (drawdownMultiple.greaterThanOrEqualTo('1.5')) {
    return {
      currentDrawdownPct: currentDrawdownPct.toFixed(4),
      drawdownMultiple: drawdownMultiple.toFixed(4),
      allocationMultiplier: '0',
      action: 'PAUSED_DRAWDOWN_LOCK',
      reason: `Drawdown ${currentDrawdownPct.toFixed(2)}% reached ${drawdownMultiple.toFixed(2)}x expected max DD (${expectedMaxDd.toFixed(2)}%); strategy locked for human review`,
    };
  }

  if (drawdownMultiple.greaterThanOrEqualTo('1.0')) {
    return {
      currentDrawdownPct: currentDrawdownPct.toFixed(4),
      drawdownMultiple: drawdownMultiple.toFixed(4),
      allocationMultiplier: '0.5',
      action: 'HALF_SIZE',
      reason: `Drawdown ${currentDrawdownPct.toFixed(2)}% is ${drawdownMultiple.toFixed(2)}x expected max DD; allocation throttled to 50%`,
    };
  }

  return {
    currentDrawdownPct: currentDrawdownPct.toFixed(4),
    drawdownMultiple: drawdownMultiple.toFixed(4),
    allocationMultiplier: '1',
    action: 'FULL_SIZE',
    reason: `Drawdown ${currentDrawdownPct.toFixed(2)}% is within 1.0x expected max DD; full allocation active`,
  };
}
