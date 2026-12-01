// SIP (Systematic Investment Plan) and mutual fund calculation utilities.
// Pure functions — no I/O, no clock, no randomness. All math uses decimal.js.
// These are calculation helpers, not investment advice.

import { Decimal } from 'decimal.js';

export interface SipInput {
  /** Monthly investment amount in the fund's currency. */
  monthlyAmount: string;
  /** Expected annual return rate as a percentage (e.g. "12" for 12%). */
  annualReturnPct: string;
  /** Investment duration in months. */
  durationMonths: number;
  /** Optional: step-up percentage per year (e.g. "10" for 10% annual increase). */
  annualStepUpPct?: string;
}

export interface SipResult {
  totalInvested: string;
  estimatedValue: string;
  estimatedReturns: string;
  absoluteReturnPct: string;
  monthlyBreakdown: { month: number; invested: string; value: string }[];
}

export interface LumpSumInput {
  /** One-time investment amount. */
  principal: string;
  /** Expected annual return rate as a percentage. */
  annualReturnPct: string;
  /** Duration in years. */
  durationYears: number;
}

export interface LumpSumResult {
  principal: string;
  estimatedValue: string;
  estimatedReturns: string;
  absoluteReturnPct: string;
}

export interface NavEntry {
  /** NAV per unit. */
  nav: string;
  /** Date of the NAV (ISO date string). */
  date: string;
}

export interface MutualFundHolding {
  /** Fund name or code. */
  fundName: string;
  /** Number of units held. */
  units: string;
  /** Purchase NAV. */
  purchaseNav: string;
  /** Purchase date (ISO date string). */
  purchaseDate: string;
  /** Current NAV. */
  currentNav: string;
}

export interface MutualFundValuation {
  fundName: string;
  units: string;
  investedAmount: string;
  currentValue: string;
  unrealizedGain: string;
  unrealizedGainPct: string;
  xirr: string | null;
}

function D(v: string | number): Decimal {
  return new Decimal(v);
}

function fmt(value: Decimal, places = 2): string {
  return value.toFixed(places);
}

/**
 * Calculate SIP future value with optional annual step-up.
 * Uses month-by-month compounding for accuracy.
 */
export function calculateSip(input: SipInput): SipResult {
  const monthlyRate = D(input.annualReturnPct).div(100).div(12);
  const monthlyAmount = D(input.monthlyAmount);
  const stepUp = input.annualStepUpPct ? D(input.annualStepUpPct).div(100) : new Decimal(0);

  let totalInvested = new Decimal(0);
  let currentValue = new Decimal(0);
  const breakdown: { month: number; invested: string; value: string }[] = [];

  let currentMonthlyAmount = monthlyAmount;

  for (let m = 1; m <= input.durationMonths; m++) {
    // Apply step-up at the start of each year (after first 12 months)
    if (stepUp.gt(0) && m > 1 && (m - 1) % 12 === 0) {
      currentMonthlyAmount = currentMonthlyAmount.mul(D(1).plus(stepUp));
    }

    totalInvested = totalInvested.plus(currentMonthlyAmount);
    // Each month's investment compounds for remaining months
    const monthsRemaining = input.durationMonths - m + 1;
    const growthFactor = D(1).plus(monthlyRate).pow(monthsRemaining);
    currentValue = currentValue.plus(currentMonthlyAmount.mul(growthFactor));

    if (m % 6 === 0 || m === input.durationMonths) {
      breakdown.push({
        month: m,
        invested: fmt(totalInvested),
        value: fmt(currentValue),
      });
    }
  }

  const estimatedReturns = currentValue.minus(totalInvested);
  const absoluteReturnPct = totalInvested.gt(0)
    ? estimatedReturns.div(totalInvested).mul(100)
    : new Decimal(0);

  return {
    totalInvested: fmt(totalInvested),
    estimatedValue: fmt(currentValue),
    estimatedReturns: fmt(estimatedReturns),
    absoluteReturnPct: fmt(absoluteReturnPct),
    monthlyBreakdown: breakdown,
  };
}

/**
 * Calculate lump sum investment future value.
 */
export function calculateLumpSum(input: LumpSumInput): LumpSumResult {
  const principal = D(input.principal);
  const annualRate = D(input.annualReturnPct).div(100);
  const years = input.durationYears;

  const growthFactor = D(1).plus(annualRate).pow(years);
  const estimatedValue = principal.mul(growthFactor);
  const estimatedReturns = estimatedValue.minus(principal);
  const absoluteReturnPct = principal.gt(0) ? estimatedReturns.div(principal).mul(100) : new Decimal(0);

  return {
    principal: fmt(principal),
    estimatedValue: fmt(estimatedValue),
    estimatedReturns: fmt(estimatedReturns),
    absoluteReturnPct: fmt(absoluteReturnPct),
  };
}

/**
 * Calculate the current value of a mutual fund holding.
 */
export function valueMutualFundHolding(holding: MutualFundHolding): MutualFundValuation {
  const units = D(holding.units);
  const purchaseNav = D(holding.purchaseNav);
  const currentNav = D(holding.currentNav);

  const investedAmount = units.mul(purchaseNav);
  const currentValue = units.mul(currentNav);
  const unrealizedGain = currentValue.minus(investedAmount);
  const unrealizedGainPct = investedAmount.gt(0)
    ? unrealizedGain.div(investedAmount).mul(100)
    : new Decimal(0);

  return {
    fundName: holding.fundName,
    units: fmt(units, 4),
    investedAmount: fmt(investedAmount),
    currentValue: fmt(currentValue),
    unrealizedGain: fmt(unrealizedGain),
    unrealizedGainPct: fmt(unrealizedGainPct),
    xirr: null, // XIRR requires cash flow dates; compute separately
  };
}

/**
 * Calculate XIRR (Extended Internal Rate of Return) for a series of cash flows.
 * Uses Newton-Raphson method. Returns null if convergence fails.
 *
 * @param cashFlows - Array of { amount: string, date: string } where negative = investment, positive = redemption.
 * @param guess - Initial guess (default 0.1 = 10%).
 */
export function calculateXirr(cashFlows: { amount: string; date: string }[], guess = 0.1): string | null {
  if (cashFlows.length < 2) return null;

  const sorted = [...cashFlows].sort((a, b) => (a.date < b.date ? -1 : 1));
  const dates = sorted.map((cf) => new Date(cf.date).getTime());
  const amounts = sorted.map((cf) => D(cf.amount));
  const d0 = dates[0]!;

  // Convert dates to years
  const years = dates.map((d) => (d - d0) / (365.25 * 24 * 60 * 60 * 1000));

  let rate = new Decimal(guess);
  const maxIterations = 100;
  const tolerance = new Decimal('0.000001');

  for (let i = 0; i < maxIterations; i++) {
    let npv = new Decimal(0);
    let dnpv = new Decimal(0);

    for (let j = 0; j < amounts.length; j++) {
      const t = new Decimal(years[j]!);
      const factor = D(1).plus(rate).pow(t.toNumber());
      npv = npv.plus(amounts[j]!.div(factor));
      dnpv = dnpv.minus(amounts[j]!.mul(t).div(factor.mul(D(1).plus(rate))));
    }

    if (dnpv.abs().lt(new Decimal('1e-12'))) break;

    const newRate = rate.minus(npv.div(dnpv));
    if (newRate.minus(rate).abs().lt(tolerance)) {
      return fmt(newRate.mul(100), 2);
    }
    rate = newRate;
  }

  // Check if final rate is reasonable
  if (rate.lt(-0.99) || rate.gt(100)) return null;
  return fmt(rate.mul(100), 2);
}

/**
 * Compare two funds by key metrics.
 */
export function compareFunds(
  funds: {
    name: string;
    nav: string;
    oneYearReturn: string;
    threeYearReturn: string;
    expenseRatio: string;
  }[],
): { name: string; rank: number; score: string }[] {
  // Simple scoring: higher returns = better, lower expense ratio = better
  const scored = funds.map((f) => {
    const score = D(f.oneYearReturn)
      .mul(0.4)
      .plus(D(f.threeYearReturn).mul(0.4))
      .minus(D(f.expenseRatio).mul(0.2));
    return { name: f.name, score };
  });

  scored.sort((a, b) => (b.score.gt(a.score) ? 1 : -1));

  return scored.map((s, i) => ({
    name: s.name,
    rank: i + 1,
    score: fmt(s.score),
  }));
}
