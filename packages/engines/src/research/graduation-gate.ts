import { Decimal } from '../decimal.ts';

export interface GraduationThresholds {
  readonly minOosNetSharpe: string;
  readonly minOosProfitFactor: string;
  readonly maxDsrPValue: string;
  readonly minOosTrades: number;
}

export const DEFAULT_GRADUATION_THRESHOLDS: GraduationThresholds = {
  minOosNetSharpe: '1.2',
  minOosProfitFactor: '1.35',
  maxDsrPValue: '0.05',
  minOosTrades: 100,
};

export interface GraduationGateInput {
  readonly oosNetSharpe: Decimal | string | number;
  /** Null when grossLoss === 0 (handled via grossProfit > 0 check). */
  readonly oosProfitFactor: Decimal | string | number | null;
  readonly oosGrossProfit: Decimal | string | number;
  readonly dsrPValue: Decimal | string | number;
  readonly oosTradeCount: number;
}

export interface GraduationCheck {
  readonly rule: 'OOS_NET_SHARPE' | 'OOS_PROFIT_FACTOR' | 'DSR_P_VALUE' | 'MIN_OOS_TRADES';
  readonly passed: boolean;
  readonly observed: string;
  readonly threshold: string;
  readonly message: string;
}

export interface GraduationGateVerdict {
  readonly passed: boolean;
  readonly checks: GraduationCheck[];
  readonly summary: string;
}

/**
 * Hard Research Graduation Gate: prevents overfit strategies from entering Shadow Live.
 */
export function evaluateGraduationGate(
  input: GraduationGateInput,
  thresholds: GraduationThresholds = DEFAULT_GRADUATION_THRESHOLDS,
): GraduationGateVerdict {
  const sharpe = new Decimal(input.oosNetSharpe);
  const minSharpe = new Decimal(thresholds.minOosNetSharpe);

  const pf = input.oosProfitFactor !== null ? new Decimal(input.oosProfitFactor) : null;
  const grossProfit = new Decimal(input.oosGrossProfit);
  const minPf = new Decimal(thresholds.minOosProfitFactor);

  const dsrP = new Decimal(input.dsrPValue);
  const maxDsrP = new Decimal(thresholds.maxDsrPValue);

  const sharpePassed = sharpe.greaterThanOrEqualTo(minSharpe);
  const pfPassed =
    pf !== null ? pf.greaterThanOrEqualTo(minPf) : grossProfit.gt(0) && input.oosTradeCount > 0;
  const dsrPassed = dsrP.lessThanOrEqualTo(maxDsrP);
  const tradesPassed = input.oosTradeCount >= thresholds.minOosTrades;

  const checks: GraduationCheck[] = [
    {
      rule: 'OOS_NET_SHARPE',
      passed: sharpePassed,
      observed: sharpe.toFixed(4),
      threshold: `>= ${minSharpe.toFixed(2)}`,
      message: sharpePassed
        ? `OOS Net Sharpe ${sharpe.toFixed(4)} meets minimum ${minSharpe.toFixed(2)}`
        : `OOS Net Sharpe ${sharpe.toFixed(4)} below minimum ${minSharpe.toFixed(2)}`,
    },
    {
      rule: 'OOS_PROFIT_FACTOR',
      passed: pfPassed,
      observed: pf !== null ? pf.toFixed(4) : grossProfit.gt(0) ? 'INF' : '0',
      threshold: `>= ${minPf.toFixed(2)}`,
      message: pfPassed
        ? `OOS Profit Factor meets minimum ${minPf.toFixed(2)}`
        : `OOS Profit Factor below minimum ${minPf.toFixed(2)}`,
    },
    {
      rule: 'DSR_P_VALUE',
      passed: dsrPassed,
      observed: dsrP.toFixed(6),
      threshold: `<= ${maxDsrP.toFixed(2)}`,
      message: dsrPassed
        ? `DSR p-value ${dsrP.toFixed(6)} within ${maxDsrP.toFixed(2)} threshold`
        : `DSR p-value ${dsrP.toFixed(6)} exceeds ${maxDsrP.toFixed(2)} multiple-testing limit`,
    },
    {
      rule: 'MIN_OOS_TRADES',
      passed: tradesPassed,
      observed: String(input.oosTradeCount),
      threshold: `>= ${thresholds.minOosTrades}`,
      message: tradesPassed
        ? `OOS trade sample ${input.oosTradeCount} meets minimum ${thresholds.minOosTrades}`
        : `OOS trade sample ${input.oosTradeCount} below minimum ${thresholds.minOosTrades}`,
    },
  ];

  const passed = checks.every((c) => c.passed);
  const failedRules = checks.filter((c) => !c.passed).map((c) => c.rule);
  const summary = passed
    ? 'Strategy passed all WFO and Deflated Sharpe graduation gates'
    : `Strategy blocked at graduation gate: failed ${failedRules.join(', ')}`;

  return { passed, checks, summary };
}
