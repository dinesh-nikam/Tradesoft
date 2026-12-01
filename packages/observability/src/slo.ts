// 07 §4.9: Service Level Objectives (SLOs), SLI calculations, and error budget policies.

export interface SliReport {
  sliName: string;
  targetPercent: number;
  actualPercent: number;
  window: string;
  errorBudgetTotal: number;
  errorBudgetConsumed: number;
  errorBudgetRemainingPercent: number;
  status: 'HEALTHY' | 'DEGRADED' | 'EXHAUSTED' | 'BREACHED';
  actionPolicy: string;
}

export interface SloEvaluationInput {
  // 1. API Availability: non-5xx authenticated GET requests
  apiRequestsTotal: number;
  apiRequests5xxTotal: number;

  // 2. API Latency: chart, RS, and scanner requests under hard budgets
  analyticalRequestsTotal: number;
  analyticalRequestsWithinBudget: number;

  // 3. EOD Freshness: trading days where INDICATORS, SNAPSHOT, RENKO current by 20:30 IST
  eodTradingDaysTotal: number;
  eodTradingDaysSuccessful: number;

  // 4. Intraday Freshness: 15m buckets current within 10m of bucket close
  intradayBucketsTotal: number;
  intradayBucketsCurrentWithin10m: number;

  // 5. Correctness: unresolved INV-01..INV-20 and INV-D1..INV-D5 violations
  unresolvedInvariantViolations: number;
  unreconciledBarsServed: number;
}

export class SloEvaluator {
  evaluate(input: SloEvaluationInput): SliReport[] {
    const reports: SliReport[] = [];

    // 1. API Availability (99.5% over 30 days)
    const availActual =
      input.apiRequestsTotal > 0
        ? ((input.apiRequestsTotal - input.apiRequests5xxTotal) / input.apiRequestsTotal) * 100
        : 100;
    const availAllowedFailed = Math.floor(input.apiRequestsTotal * (1 - 0.995));
    const availBudgetConsumed = input.apiRequests5xxTotal;
    const availBudgetRemaining =
      availAllowedFailed > 0
        ? Math.max(0, ((availAllowedFailed - availBudgetConsumed) / availAllowedFailed) * 100)
        : availBudgetConsumed === 0
          ? 100
          : 0;

    reports.push({
      sliName: 'API Availability',
      targetPercent: 99.5,
      actualPercent: Number(availActual.toFixed(3)),
      window: '30 days',
      errorBudgetTotal: availAllowedFailed,
      errorBudgetConsumed: availBudgetConsumed,
      errorBudgetRemainingPercent: Number(availBudgetRemaining.toFixed(2)),
      status: availActual >= 99.5 ? 'HEALTHY' : availBudgetRemaining === 0 ? 'EXHAUSTED' : 'DEGRADED',
      actionPolicy:
        availActual < 99.5
          ? 'Budget exhausted → no deploys except fixes until restored (07 §4.9)'
          : 'None (within budget)',
    });

    // 2. API Latency (99% over 7 days)
    const latActual =
      input.analyticalRequestsTotal > 0
        ? (input.analyticalRequestsWithinBudget / input.analyticalRequestsTotal) * 100
        : 100;
    const latAllowedBreaches = Math.floor(input.analyticalRequestsTotal * (1 - 0.99));
    const latBreaches = input.analyticalRequestsTotal - input.analyticalRequestsWithinBudget;
    const latRemaining =
      latAllowedBreaches > 0
        ? Math.max(0, ((latAllowedBreaches - latBreaches) / latAllowedBreaches) * 100)
        : latBreaches === 0
          ? 100
          : 0;

    reports.push({
      sliName: 'API Latency',
      targetPercent: 99.0,
      actualPercent: Number(latActual.toFixed(3)),
      window: '7 days',
      errorBudgetTotal: latAllowedBreaches,
      errorBudgetConsumed: latBreaches,
      errorBudgetRemainingPercent: Number(latRemaining.toFixed(2)),
      status: latActual >= 99.0 ? 'HEALTHY' : 'DEGRADED',
      actionPolicy:
        latActual < 99.0
          ? 'Investigate before the second consecutive breach (07 §4.9, RB-01)'
          : 'None (within budget)',
    });

    // 3. EOD Freshness (100% over 30 trading days)
    const eodActual =
      input.eodTradingDaysTotal > 0
        ? (input.eodTradingDaysSuccessful / input.eodTradingDaysTotal) * 100
        : 100;
    const eodMisses = input.eodTradingDaysTotal - input.eodTradingDaysSuccessful;

    reports.push({
      sliName: 'EOD Freshness',
      targetPercent: 100.0,
      actualPercent: Number(eodActual.toFixed(2)),
      window: '30 trading days',
      errorBudgetTotal: 0, // 100% target = 0 budget
      errorBudgetConsumed: eodMisses,
      errorBudgetRemainingPercent: eodMisses === 0 ? 100 : 0,
      status: eodMisses === 0 ? 'HEALTHY' : 'BREACHED',
      actionPolicy:
        eodMisses > 0
          ? 'Any miss is a P1 and written cause; 2 in a month → pipeline work pre-empts features (07 §4.9)'
          : 'None (perfect record)',
    });

    // 4. Intraday Freshness (98% over 7 days)
    const intraActual =
      input.intradayBucketsTotal > 0
        ? (input.intradayBucketsCurrentWithin10m / input.intradayBucketsTotal) * 100
        : 100;
    const intraAllowed = Math.floor(input.intradayBucketsTotal * (1 - 0.98));
    const intraMisses = input.intradayBucketsTotal - input.intradayBucketsCurrentWithin10m;
    const intraRemaining =
      intraAllowed > 0
        ? Math.max(0, ((intraAllowed - intraMisses) / intraAllowed) * 100)
        : intraMisses === 0
          ? 100
          : 0;

    reports.push({
      sliName: 'Intraday Freshness',
      targetPercent: 98.0,
      actualPercent: Number(intraActual.toFixed(2)),
      window: '7 days',
      errorBudgetTotal: intraAllowed,
      errorBudgetConsumed: intraMisses,
      errorBudgetRemainingPercent: Number(intraRemaining.toFixed(2)),
      status: intraActual >= 98.0 ? 'HEALTHY' : intraActual < 95.0 ? 'BREACHED' : 'DEGRADED',
      actionPolicy:
        intraActual < 95.0
          ? 'Below 95% → RB-05 investigation (07 §4.9)'
          : intraActual < 98.0
            ? 'Degraded within 95-98% band; monitor closely'
            : 'None (within budget)',
    });

    // 5. Correctness (100% continuous, zero error budget)
    const violations = input.unresolvedInvariantViolations + input.unreconciledBarsServed;
    reports.push({
      sliName: 'Correctness',
      targetPercent: 100.0,
      actualPercent: violations === 0 ? 100.0 : 0.0,
      window: 'Continuous',
      errorBudgetTotal: 0,
      errorBudgetConsumed: violations,
      errorBudgetRemainingPercent: violations === 0 ? 100 : 0,
      status: violations === 0 ? 'HEALTHY' : 'BREACHED',
      actionPolicy:
        violations > 0
          ? 'Correctness has no error budget. Any violation is P1; release that introduced it is reverted (07 §4.9)'
          : 'Zero invariant violations; all invariants hold',
    });

    return reports;
  }
}

export const defaultSloEvaluator = new SloEvaluator();
