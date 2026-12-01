import { Decimal, round8 } from '../decimal.ts';
import type {
  BaseWindowPrices,
  MemberWindowPrices,
  RSMemberScoreOutput,
  RSTrend,
  RSWindow,
  RSWindowResult,
} from './types.ts';

export const RS_TREND_EPSILON = new Decimal('0.0005');
export const RS_MIN_SLOPE_SAMPLES = 20;

/**
 * Computes simple ratio-of-returns and percentage outperformance score (04 §7.1).
 * R_a = P_a(t) / P_a(t - W)
 * R_b = P_b(t) / P_b(t - W)
 * ratio = R_a / R_b
 * score = (ratio - 1) * 100
 */
export function computeRatioAndScore(
  memberCurrent: Decimal | string,
  memberAnchor: Decimal | string,
  baseCurrent: Decimal | string,
  baseAnchor: Decimal | string,
): { ratio: Decimal; score: Decimal } {
  const Pa_t = new Decimal(memberCurrent);
  const Pa_t0 = new Decimal(memberAnchor);
  const Pb_t = new Decimal(baseCurrent);
  const Pb_t0 = new Decimal(baseAnchor);

  if (Pa_t0.isZero() || Pb_t0.isZero() || Pb_t.isZero()) {
    throw new Error('Zero divisor in RS calculation');
  }

  const Ra = Pa_t.dividedBy(Pa_t0);
  const Rb = Pb_t.dividedBy(Pb_t0);
  const ratio = Ra.dividedBy(Rb);
  const score = ratio.minus(1).times(100);

  return { ratio, score };
}

/**
 * Computes the OLS slope of ln(ratio_k) against session index k (04 §7.6).
 * Requires at least 20 valid pairs in the window.
 * Returns slope (8 dp) and trend ('UP' | 'DOWN' | 'FLAT') using threshold epsilon = 0.0005.
 */
export function computeRSLineSlopeAndTrend(
  memberSeries?: readonly { sessionDate: string; close: Decimal | string }[],
  baseSeries?: readonly { sessionDate: string; close: Decimal | string }[],
  minSamples = RS_MIN_SLOPE_SAMPLES,
  epsilon = RS_TREND_EPSILON,
): { slope: Decimal | null; trend: RSTrend | null } {
  if (!memberSeries || !baseSeries || memberSeries.length === 0 || baseSeries.length === 0) {
    return { slope: null, trend: null };
  }

  // Create lookup for base closes by sessionDate
  const baseMap = new Map<string, Decimal>();
  for (const b of baseSeries) {
    baseMap.set(b.sessionDate, new Decimal(b.close));
  }

  // Find paired dates present in both series
  interface Pair {
    k: number;
    Pa: Decimal;
    Pb: Decimal;
  }
  const pairs: Pair[] = [];
  let k = 0;
  for (const m of memberSeries) {
    const pb = baseMap.get(m.sessionDate);
    if (pb && !pb.isZero()) {
      const pa = new Decimal(m.close);
      if (!pa.isZero()) {
        pairs.push({ k, Pa: pa, Pb: pb });
      }
    }
    k++;
  }

  if (pairs.length < minSamples) {
    return { slope: null, trend: null };
  }

  const anchor = pairs[0]!;
  if (anchor.Pa.isZero() || anchor.Pb.isZero()) {
    return { slope: null, trend: null };
  }

  const Pa_t0 = anchor.Pa;
  const Pb_t0 = anchor.Pb;

  // y_k = ln( [Pa_k / Pa_t0] / [Pb_k / Pb_t0] )
  // x_k = k
  const points: { x: Decimal; y: Decimal }[] = [];
  let sumX = new Decimal(0);
  let sumY = new Decimal(0);

  for (const p of pairs) {
    const Ra_k = p.Pa.dividedBy(Pa_t0);
    const Rb_k = p.Pb.dividedBy(Pb_t0);
    const ratio_k = Ra_k.dividedBy(Rb_k);
    if (ratio_k.isZero() || ratio_k.isNegative()) continue;

    const y_k = ratio_k.ln();
    const x_k = new Decimal(p.k);

    points.push({ x: x_k, y: y_k });
    sumX = sumX.plus(x_k);
    sumY = sumY.plus(y_k);
  }

  const m = points.length;
  if (m < minSamples) {
    return { slope: null, trend: null };
  }

  const mDec = new Decimal(m);
  const meanX = sumX.dividedBy(mDec);
  const meanY = sumY.dividedBy(mDec);

  let numerator = new Decimal(0);
  let denominator = new Decimal(0);

  for (const pt of points) {
    const dx = pt.x.minus(meanX);
    const dy = pt.y.minus(meanY);
    numerator = numerator.plus(dx.times(dy));
    denominator = denominator.plus(dx.times(dx));
  }

  if (denominator.isZero()) {
    return { slope: new Decimal(0), trend: 'FLAT' };
  }

  const slope = numerator.dividedBy(denominator);
  let trend: RSTrend = 'FLAT';
  if (slope.greaterThan(epsilon)) {
    trend = 'UP';
  } else if (slope.lessThan(epsilon.negated())) {
    trend = 'DOWN';
  }

  return { slope: round8(slope), trend };
}

const percentileCache = new Map<number, readonly string[]>();

/**
 * Precomputes or retrieves cached exact percentile strings for ranks 1..n (04 §7.5).
 * percentile = (n - rank) / (n - 1) for n > 1, 1.0 for n = 1
 */
export function getPercentileTable(n: number): readonly string[] {
  let table = percentileCache.get(n);
  if (!table) {
    const arr = new Array<string>(n);
    if (n === 1) {
      arr[0] = '1.000000';
    } else if (n > 1) {
      const nMinus1Dec = new Decimal(n - 1);
      for (let r = 1; r <= n; r++) {
        arr[r - 1] = new Decimal(n - r).dividedBy(nMinus1Dec).toFixed(6);
      }
    }
    table = arr;
    percentileCache.set(n, table);
  }
  return table;
}

/**
 * Computes RS scores, ordinal ranks, percentiles, leaders, and laggards for a single window (04 §7.5).
 */
export function computeRSWindow(
  windowDays: RSWindow,
  members: readonly MemberWindowPrices[],
  base: BaseWindowPrices,
): RSWindowResult {
  const baseCurrent =
    base.currentPrice instanceof Decimal ? base.currentPrice : new Decimal(base.currentPrice);
  const baseAnchor = base.anchorPrice instanceof Decimal ? base.anchorPrice : new Decimal(base.anchorPrice);

  if (baseAnchor.isZero() || baseCurrent.isZero()) {
    throw new Error('Base instrument price cannot be zero');
  }

  // Precompute base return multiple once for the entire window (04 §7.1)
  const Rb = baseCurrent.dividedBy(baseAnchor);

  interface ScoredCandidate {
    member: MemberWindowPrices;
    ratio: Decimal;
    score: Decimal;
    scoreNum: number;
    slope: Decimal | null;
    trend: RSTrend | null;
    turnoverNum: number | null;
  }

  const scored: ScoredCandidate[] = [];
  const insufficient: RSMemberScoreOutput[] = [];

  for (const m of members) {
    if (m.insufficientHistory || m.currentPrice === null || m.anchorPrice === null) {
      insufficient.push({
        instrumentId: m.instrumentId,
        symbol: m.symbol,
        name: m.name,
        sectorCode: m.sectorCode,
        close: m.currentPrice
          ? typeof m.currentPrice === 'string'
            ? m.currentPrice
            : m.currentPrice.toString()
          : '0',
        ratio: null,
        score: null,
        rank: null,
        percentile: null,
        rsLineSlope: null,
        trend: null,
        isLeader: false,
        isLaggard: false,
        insufficientHistory: true,
      });
      continue;
    }

    const Pa_t = m.currentPrice instanceof Decimal ? m.currentPrice : new Decimal(m.currentPrice);
    const Pa_t0 = m.anchorPrice instanceof Decimal ? m.anchorPrice : new Decimal(m.anchorPrice);

    if (Pa_t0.isZero() || Pa_t.isZero()) {
      insufficient.push({
        instrumentId: m.instrumentId,
        symbol: m.symbol,
        name: m.name,
        sectorCode: m.sectorCode,
        close: typeof m.currentPrice === 'string' ? m.currentPrice : Pa_t.toString(),
        ratio: null,
        score: null,
        rank: null,
        percentile: null,
        rsLineSlope: null,
        trend: null,
        isLeader: false,
        isLaggard: false,
        insufficientHistory: true,
      });
      continue;
    }

    const Ra = Pa_t.dividedBy(Pa_t0);
    const ratio = Ra.dividedBy(Rb);
    const score = ratio.minus(1).times(100);

    const { slope, trend } =
      m.windowSeries && base.windowSeries
        ? computeRSLineSlopeAndTrend(m.windowSeries, base.windowSeries)
        : { slope: null, trend: null };

    const turnoverNum =
      m.turnover !== undefined && m.turnover !== null
        ? typeof m.turnover === 'number'
          ? m.turnover
          : Number(m.turnover)
        : null;

    scored.push({
      member: m,
      ratio,
      score,
      scoreNum: score.toNumber(),
      slope,
      trend,
      turnoverNum,
    });
  }

  // Sort scored candidates: ORDER BY score DESC, turnover DESC NULLS LAST, symbol ASC (04 §7.5)
  // Fast numeric comparison path with exact Decimal tiebreak fallback
  scored.sort((a, b) => {
    // 1. score DESC
    if (b.scoreNum !== a.scoreNum) {
      return b.scoreNum - a.scoreNum;
    }
    const cmpScore = b.score.comparedTo(a.score);
    if (cmpScore !== 0) return cmpScore;

    // 2. turnover DESC NULLS LAST
    if (a.turnoverNum !== null && b.turnoverNum !== null) {
      if (b.turnoverNum !== a.turnoverNum) {
        return b.turnoverNum - a.turnoverNum;
      }
      const aDec = a.member.turnover instanceof Decimal ? a.member.turnover : new Decimal(a.member.turnover!);
      const bDec = b.member.turnover instanceof Decimal ? b.member.turnover : new Decimal(b.member.turnover!);
      const cmpTurnover = bDec.comparedTo(aDec);
      if (cmpTurnover !== 0) return cmpTurnover;
    } else if (a.turnoverNum !== null && b.turnoverNum === null) {
      return -1;
    } else if (a.turnoverNum === null && b.turnoverNum !== null) {
      return 1;
    }

    // 3. symbol ASC
    return a.member.symbol < b.member.symbol ? -1 : a.member.symbol > b.member.symbol ? 1 : 0;
  });

  const n = scored.length;
  const leaderCount = n >= 1 ? Math.max(1, Math.ceil(0.1 * n)) : 0;
  const laggardThreshold = n - leaderCount;
  const percentileStrings = getPercentileTable(n);

  const scoredOutputs: RSMemberScoreOutput[] = [];

  for (let idx = 0; idx < n; idx++) {
    const item = scored[idx]!;
    const rank = idx + 1; // 1-based ordinal rank

    // Leaders and laggards (both false when n < 2)
    const isLeader = n >= 2 && rank <= leaderCount;
    const isLaggard = n >= 2 && rank > laggardThreshold;

    const closeStr =
      typeof item.member.currentPrice === 'string'
        ? item.member.currentPrice
        : item.member.currentPrice instanceof Decimal
          ? item.member.currentPrice.toString()
          : new Decimal(item.member.currentPrice!).toString();

    scoredOutputs.push({
      instrumentId: item.member.instrumentId,
      symbol: item.member.symbol,
      name: item.member.name,
      sectorCode: item.member.sectorCode,
      close: closeStr,
      ratio: item.ratio.toFixed(8),
      score: item.score.toFixed(6),
      rank,
      percentile: percentileStrings[idx]!,
      rsLineSlope: item.slope ? item.slope.toFixed(8) : null,
      trend: item.trend,
      isLeader,
      isLaggard,
      insufficientHistory: false,
    });
  }

  // Insufficient history rows are sorted after scored members, ordered by symbol ASC
  insufficient.sort((a, b) => a.symbol.localeCompare(b.symbol));

  const totalMembers = scoredOutputs.length + insufficient.length;

  return {
    windowDays,
    memberCount: totalMembers,
    scoredCount: n,
    leaderCount: n >= 2 ? leaderCount : 0,
    laggardCount: n >= 2 ? leaderCount : 0,
    members: [...scoredOutputs, ...insufficient],
  };
}
