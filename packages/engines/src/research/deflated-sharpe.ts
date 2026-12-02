import { Decimal, round4, round6 } from '../decimal.ts';

const ZERO = new Decimal(0);
const ONE = new Decimal(1);
const TWO = new Decimal(2);
const THREE = new Decimal(3);
const FOUR = new Decimal(4);
const HALF = new Decimal('0.5');
const EULER_MASCHERONI = new Decimal('0.57721566490153286');
const SQRT_2 = Decimal.sqrt(TWO);

/**
 * Standard normal CDF Φ(z) using Abramowitz & Stegun 7.1.26 erf approximation
 * implemented strictly in decimal.js (max error < 1.5e-7).
 */
export function normalCdf(z: Decimal | string | number): Decimal {
  const x = new Decimal(z);
  if (!x.isFinite()) throw new RangeError('z must be finite');
  if (x.isZero()) return HALF;

  const sign = x.isNegative() ? -1 : 1;
  const absX = x.abs().dividedBy(SQRT_2);

  // If |x|/sqrt(2) > 10, Φ is saturated at 0 or 1 within decimal precision.
  if (absX.greaterThan(10)) {
    return sign > 0 ? ONE : ZERO;
  }

  const p = new Decimal('0.3275911');
  const a1 = new Decimal('0.254829592');
  const a2 = new Decimal('-0.284496736');
  const a3 = new Decimal('1.421413741');
  const a4 = new Decimal('-1.453152027');
  const a5 = new Decimal('1.061405429');

  const t = ONE.dividedBy(ONE.plus(p.times(absX)));
  const poly = t
    .times(a1)
    .plus(t.pow(2).times(a2))
    .plus(t.pow(3).times(a3))
    .plus(t.pow(4).times(a4))
    .plus(t.pow(5).times(a5));

  const erfApprox = ONE.minus(poly.times(absX.pow(2).negated().exp()));
  return HALF.times(ONE.plus(erfApprox.times(sign)));
}

/**
 * Inverse standard normal CDF Φ⁻¹(p) via Acklam's rational approximation in decimal.js.
 */
export function inverseNormalCdf(prob: Decimal | string | number): Decimal {
  const p = new Decimal(prob);
  if (!p.isFinite() || p.lte(ZERO) || p.gte(ONE)) {
    throw new RangeError('Probability must be strictly within (0, 1)');
  }

  const a1 = new Decimal('-3.969683028665376e+01');
  const a2 = new Decimal('2.209460984245205e+02');
  const a3 = new Decimal('-2.759285104469687e+02');
  const a4 = new Decimal('1.383577518672690e+02');
  const a5 = new Decimal('-3.066479806614716e+01');
  const a6 = new Decimal('2.506628277459239e+00');

  const b1 = new Decimal('-5.447609879822406e+01');
  const b2 = new Decimal('1.615858368580409e+02');
  const b3 = new Decimal('-1.556989798598866e+02');
  const b4 = new Decimal('6.680131188771972e+01');
  const b5 = new Decimal('-1.328068155288572e+01');

  const c1 = new Decimal('-7.784894002430293e-03');
  const c2 = new Decimal('-3.223964580411365e-01');
  const c3 = new Decimal('-2.400758277161838e+00');
  const c4 = new Decimal('-2.549732539343734e+00');
  const c5 = new Decimal('4.374664141464968e+00');
  const c6 = new Decimal('2.938163982698783e+00');

  const d1 = new Decimal('7.784695709041462e-03');
  const d2 = new Decimal('3.224671290700398e-01');
  const d3 = new Decimal('2.445134137142996e+00');
  const d4 = new Decimal('3.754408661907416e+00');

  const pLow = new Decimal('0.02425');
  const pHigh = ONE.minus(pLow);

  if (p.lt(pLow)) {
    const q = p.ln().times(-2).sqrt();
    const num = c1.times(q).plus(c2).times(q).plus(c3).times(q).plus(c4).times(q).plus(c5).times(q).plus(c6);
    const den = d1.times(q).plus(d2).times(q).plus(d3).times(q).plus(d4).times(q).plus(ONE);
    return num.dividedBy(den);
  }

  if (p.lte(pHigh)) {
    const q = p.minus(HALF);
    const r = q.pow(2);
    const num = a1
      .times(r)
      .plus(a2)
      .times(r)
      .plus(a3)
      .times(r)
      .plus(a4)
      .times(r)
      .plus(a5)
      .times(r)
      .plus(a6)
      .times(q);
    const den = b1.times(r).plus(b2).times(r).plus(b3).times(r).plus(b4).times(r).plus(b5).times(r).plus(ONE);
    return num.dividedBy(den);
  }

  const q = ONE.minus(p).ln().times(-2).sqrt();
  const num = c1.times(q).plus(c2).times(q).plus(c3).times(q).plus(c4).times(q).plus(c5).times(q).plus(c6);
  const den = d1.times(q).plus(d2).times(q).plus(d3).times(q).plus(d4).times(q).plus(ONE);
  return num.dividedBy(den).negated();
}

export interface ReturnMoments {
  readonly sampleSize: number;
  readonly meanReturn: Decimal;
  readonly stdDev: Decimal;
  readonly perPeriodSharpe: Decimal;
  readonly annualizedSharpe: Decimal;
  readonly skewness: Decimal;
  readonly kurtosis: Decimal;
}

/**
 * Computes sample return moments and Sharpe ratio from periodic returns.
 */
export function computeSharpeAndMoments(
  returns: readonly (Decimal | string | number)[],
  periodsPerYear = 252,
): ReturnMoments {
  if (!Number.isInteger(periodsPerYear) || periodsPerYear < 1) {
    throw new RangeError('periodsPerYear must be a positive integer');
  }
  const n = returns.length;
  if (n < 2) {
    return {
      sampleSize: n,
      meanReturn: ZERO,
      stdDev: ZERO,
      perPeriodSharpe: ZERO,
      annualizedSharpe: ZERO,
      skewness: ZERO,
      kurtosis: THREE,
    };
  }

  const decReturns = returns.map((r) => {
    const d = new Decimal(r);
    if (!d.isFinite()) throw new RangeError('Return observation must be finite');
    return d;
  });

  const decN = new Decimal(n);
  const mean = decReturns.reduce((acc, r) => acc.plus(r), ZERO).dividedBy(decN);

  let sumSq = ZERO;
  for (const r of decReturns) {
    sumSq = sumSq.plus(r.minus(mean).pow(2));
  }
  const variance = sumSq.dividedBy(n - 1);
  const stdDev = variance.sqrt();

  if (stdDev.isZero()) {
    return {
      sampleSize: n,
      meanReturn: mean,
      stdDev: ZERO,
      perPeriodSharpe: ZERO,
      annualizedSharpe: ZERO,
      skewness: ZERO,
      kurtosis: THREE,
    };
  }

  const perPeriodSharpe = mean.dividedBy(stdDev);
  const annualizedSharpe = perPeriodSharpe.times(new Decimal(periodsPerYear).sqrt());

  let m3 = ZERO;
  let m4 = ZERO;
  for (const r of decReturns) {
    const z = r.minus(mean).dividedBy(stdDev);
    m3 = m3.plus(z.pow(3));
    m4 = m4.plus(z.pow(4));
  }
  const skewness = m3.dividedBy(decN);
  const kurtosis = m4.dividedBy(decN);

  return {
    sampleSize: n,
    meanReturn: mean,
    stdDev,
    perPeriodSharpe,
    annualizedSharpe,
    skewness,
    kurtosis,
  };
}

export interface DeflatedSharpeInput {
  /** Periodic returns from the out-of-sample equity curve (e.g. (eq[t] - eq[t-1]) / eq[t-1]). */
  readonly returns: readonly (Decimal | string | number)[];
  /** Total number of parameter combinations / trials tested during research sweep. */
  readonly trialsCount: number;
  /** Per-period Sharpe ratios of the tested trials (used for exact cross-sectional variance). */
  readonly trialPerPeriodSharpes?: readonly (Decimal | string | number)[] | undefined;
  /** Fallback per-period trial Sharpe std dev when trialPerPeriodSharpes is omitted (default '0.05'). */
  readonly fallbackTrialStdDev?: Decimal | string | number | undefined;
  /** Annualization factor (default 252 for 1D). */
  readonly periodsPerYear?: number | undefined;
}

export interface DeflatedSharpeResult {
  readonly observedAnnualizedSharpe: Decimal;
  readonly observedPerPeriodSharpe: Decimal;
  readonly expectedMaxPerPeriodSharpe: Decimal;
  readonly trialSharpeVariance: Decimal;
  readonly sharpeStandardError: Decimal;
  readonly zScore: Decimal;
  /** Probability in [0, 1] that the true Sharpe exceeds the multiple-testing hurdle SR*. */
  readonly dsr: Decimal;
  /** 1 - dsr; promotion requires pValue <= 0.05. */
  readonly pValue: Decimal;
  readonly moments: ReturnMoments;
}

/**
 * Bailey & López de Prado (2014) Deflated Sharpe Ratio.
 * Accounts for non-normality (skewness, kurtosis) and multiple-testing selection bias across N trials.
 */
export function computeDeflatedSharpe(input: DeflatedSharpeInput): DeflatedSharpeResult {
  if (!Number.isInteger(input.trialsCount) || input.trialsCount < 1) {
    throw new RangeError('trialsCount must be a positive integer');
  }
  const periodsPerYear = input.periodsPerYear ?? 252;
  const moments = computeSharpeAndMoments(input.returns, periodsPerYear);

  if (moments.sampleSize < 3 || moments.stdDev.isZero()) {
    return {
      observedAnnualizedSharpe: round4(moments.annualizedSharpe),
      observedPerPeriodSharpe: round6(moments.perPeriodSharpe),
      expectedMaxPerPeriodSharpe: ZERO,
      trialSharpeVariance: ZERO,
      sharpeStandardError: ZERO,
      zScore: ZERO,
      dsr: ZERO,
      pValue: ONE,
      moments,
    };
  }

  let trialSharpeVariance = ZERO;
  if (input.trialsCount > 1) {
    if (input.trialPerPeriodSharpes && input.trialPerPeriodSharpes.length >= 2) {
      const vals = input.trialPerPeriodSharpes.map((v) => new Decimal(v));
      const meanTrial = vals.reduce((acc, v) => acc.plus(v), ZERO).dividedBy(vals.length);
      const sumSq = vals.reduce((acc, v) => acc.plus(v.minus(meanTrial).pow(2)), ZERO);
      trialSharpeVariance = sumSq.dividedBy(vals.length - 1);
    } else {
      const fallbackStd = new Decimal(input.fallbackTrialStdDev ?? '0.05');
      trialSharpeVariance = fallbackStd.pow(2);
    }
  }

  let expectedMaxPerPeriodSharpe = ZERO;
  if (input.trialsCount > 1 && trialSharpeVariance.gt(ZERO)) {
    const decN = new Decimal(input.trialsCount);
    const p1 = ONE.minus(ONE.dividedBy(decN));
    const p2 = ONE.minus(ONE.dividedBy(decN.times(ONE.exp())));
    const z1 = inverseNormalCdf(p1);
    const z2 = inverseNormalCdf(p2);
    const maxZ = ONE.minus(EULER_MASCHERONI).times(z1).plus(EULER_MASCHERONI.times(z2));
    expectedMaxPerPeriodSharpe = trialSharpeVariance.sqrt().times(maxZ);
  }

  const sr0 = moments.perPeriodSharpe;
  const numeratorVar = ONE.minus(moments.skewness.times(sr0)).plus(
    moments.kurtosis.minus(ONE).dividedBy(FOUR).times(sr0.pow(2)),
  );
  const safeVar = Decimal.max(new Decimal('1e-12'), numeratorVar);
  const sharpeStandardError = safeVar.dividedBy(moments.sampleSize - 1).sqrt();

  const zScore = sr0.minus(expectedMaxPerPeriodSharpe).dividedBy(sharpeStandardError);
  const dsr = normalCdf(zScore);
  const pValue = ONE.minus(dsr);

  return {
    observedAnnualizedSharpe: round4(moments.annualizedSharpe),
    observedPerPeriodSharpe: round6(sr0),
    expectedMaxPerPeriodSharpe: round6(expectedMaxPerPeriodSharpe),
    trialSharpeVariance: round6(trialSharpeVariance),
    sharpeStandardError: round6(sharpeStandardError),
    zScore: round4(zScore),
    dsr: round6(dsr),
    pValue: round6(pValue),
    moments,
  };
}
