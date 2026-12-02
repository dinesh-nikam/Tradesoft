// Pure cross-strategy correlation & portfolio heat evaluator. Zero I/O, decimal.js only.
import { Decimal } from 'decimal.js';

export interface ActiveRiskExposure {
  readonly strategyCode: string;
  readonly correlationGroup: string;
  readonly openRiskPct: Decimal | string | number;
  readonly direction: 'LONG' | 'SHORT';
}

export interface PortfolioHeatCheckInput {
  readonly activeExposures: readonly ActiveRiskExposure[];
  readonly candidateCorrelationGroup: string;
  readonly candidateDirection: 'LONG' | 'SHORT';
  readonly candidateRiskPct: Decimal | string | number;
  readonly maxPortfolioHeatPct: Decimal | string | number;
  readonly maxCorrelatedGroupRiskPct: Decimal | string | number;
}

export interface PortfolioHeatVerdict {
  readonly allowed: boolean;
  readonly totalOpenRiskPct: string;
  readonly correlatedGroupRiskPct: string;
  readonly remainingPortfolioHeatPct: string;
  readonly remainingCorrelatedGroupPct: string;
  readonly effectiveAllowedRiskPct: string;
  readonly reason: string;
}

const ZERO = new Decimal(0);

/**
 * Prevents multiple correlated strategies (e.g. 4 NIFTY directional bots) from stacking
 * excessive directional delta and enforces the global portfolio open-risk cap.
 */
export function evaluatePortfolioHeat(input: PortfolioHeatCheckInput): PortfolioHeatVerdict {
  const maxHeat = new Decimal(input.maxPortfolioHeatPct);
  const maxCorr = new Decimal(input.maxCorrelatedGroupRiskPct);
  const candidateRisk = new Decimal(input.candidateRiskPct);

  if (!maxHeat.isFinite() || !maxCorr.isFinite() || !candidateRisk.isFinite()) {
    throw new RangeError('Portfolio heat inputs must be finite');
  }
  if (maxHeat.lte(ZERO) || maxCorr.lte(ZERO) || candidateRisk.isNegative()) {
    throw new RangeError('maxPortfolioHeatPct and maxCorrelatedGroupRiskPct must be positive');
  }

  let totalOpenRisk = ZERO;
  let correlatedRisk = ZERO;

  for (const exp of input.activeExposures) {
    const risk = new Decimal(exp.openRiskPct);
    if (risk.isNegative() || !risk.isFinite()) {
      throw new RangeError(`Invalid openRiskPct for ${exp.strategyCode}`);
    }
    totalOpenRisk = totalOpenRisk.plus(risk);
    if (
      exp.correlationGroup === input.candidateCorrelationGroup &&
      exp.direction === input.candidateDirection
    ) {
      correlatedRisk = correlatedRisk.plus(risk);
    }
  }

  const remainingPortfolio = Decimal.max(ZERO, maxHeat.minus(totalOpenRisk));
  const remainingCorrelated = Decimal.max(ZERO, maxCorr.minus(correlatedRisk));
  const headroom = Decimal.min(remainingPortfolio, remainingCorrelated);
  const effectiveAllowed = Decimal.min(candidateRisk, headroom);

  const allowed = effectiveAllowed.gt(ZERO);
  const reason = !allowed
    ? remainingPortfolio.isZero()
      ? `Portfolio heat cap reached (${totalOpenRisk.toFixed(2)}% / ${maxHeat.toFixed(2)}%)`
      : `Correlated ${input.candidateDirection} exposure cap for ${input.candidateCorrelationGroup} reached (${correlatedRisk.toFixed(2)}% / ${maxCorr.toFixed(2)}%)`
    : effectiveAllowed.lessThan(candidateRisk)
      ? `Candidate risk capped from ${candidateRisk.toFixed(2)}% to ${effectiveAllowed.toFixed(2)}% by portfolio heat/correlation limits`
      : 'Within portfolio heat and correlation limits';

  return {
    allowed,
    totalOpenRiskPct: totalOpenRisk.toFixed(4),
    correlatedGroupRiskPct: correlatedRisk.toFixed(4),
    remainingPortfolioHeatPct: remainingPortfolio.toFixed(4),
    remainingCorrelatedGroupPct: remainingCorrelated.toFixed(4),
    effectiveAllowedRiskPct: effectiveAllowed.toFixed(4),
    reason,
  };
}
