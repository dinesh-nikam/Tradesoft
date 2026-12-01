import { describe, expect, it } from 'vitest';
import { defaultSloEvaluator } from '../src/index.ts';

describe('Phase 14: SLO Reporting & Error Budget Policies (07 §4.9)', () => {
  it('evaluates healthy state when all SLIs are within error budgets', () => {
    const report = defaultSloEvaluator.evaluate({
      apiRequestsTotal: 100_000,
      apiRequests5xxTotal: 100, // 99.9% availability > 99.5%
      analyticalRequestsTotal: 50_000,
      analyticalRequestsWithinBudget: 49_800, // 99.6% > 99.0%
      eodTradingDaysTotal: 30,
      eodTradingDaysSuccessful: 30, // 100%
      intradayBucketsTotal: 500,
      intradayBucketsCurrentWithin10m: 495, // 99% > 98%
      unresolvedInvariantViolations: 0,
      unreconciledBarsServed: 0,
    });

    expect(report.length).toBe(5);

    const [avail, latency, eod, intraday, correctness] = report;
    expect(avail!.status).toBe('HEALTHY');
    expect(avail!.actualPercent).toBeGreaterThanOrEqual(99.5);

    expect(latency!.status).toBe('HEALTHY');
    expect(latency!.actualPercent).toBeGreaterThanOrEqual(99.0);

    expect(eod!.status).toBe('HEALTHY');
    expect(eod!.actualPercent).toBe(100.0);

    expect(intraday!.status).toBe('HEALTHY');
    expect(intraday!.actualPercent).toBeGreaterThanOrEqual(98.0);

    expect(correctness!.status).toBe('HEALTHY');
    expect(correctness!.actualPercent).toBe(100.0);
  });

  it('triggers deploy freeze policy when API availability budget is exhausted', () => {
    const report = defaultSloEvaluator.evaluate({
      apiRequestsTotal: 100_000,
      apiRequests5xxTotal: 800, // 99.2% < 99.5% target
      analyticalRequestsTotal: 1000,
      analyticalRequestsWithinBudget: 995,
      eodTradingDaysTotal: 30,
      eodTradingDaysSuccessful: 30,
      intradayBucketsTotal: 100,
      intradayBucketsCurrentWithin10m: 99,
      unresolvedInvariantViolations: 0,
      unreconciledBarsServed: 0,
    });

    const avail = report.find((r) => r.sliName === 'API Availability')!;
    expect(avail.status).toBe('EXHAUSTED');
    expect(avail.actionPolicy).toContain('no deploys except fixes until restored');
  });

  it('flags Correctness as immediately BREACHED on even 1 invariant violation (zero error budget)', () => {
    const report = defaultSloEvaluator.evaluate({
      apiRequestsTotal: 1000,
      apiRequests5xxTotal: 0,
      analyticalRequestsTotal: 1000,
      analyticalRequestsWithinBudget: 1000,
      eodTradingDaysTotal: 30,
      eodTradingDaysSuccessful: 30,
      intradayBucketsTotal: 100,
      intradayBucketsCurrentWithin10m: 100,
      unresolvedInvariantViolations: 1, // INV violation
      unreconciledBarsServed: 0,
    });

    const correctness = report.find((r) => r.sliName === 'Correctness')!;
    expect(correctness.status).toBe('BREACHED');
    expect(correctness.errorBudgetTotal).toBe(0);
    expect(correctness.actionPolicy).toContain('Correctness has no error budget');
  });
});
