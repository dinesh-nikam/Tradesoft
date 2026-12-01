// Pure trade-audit calculations. No I/O, no clock, no randomness.
// All financial math uses decimal.js; wire values remain decimal strings.
//
// Differentiation vs commodity journals: this module adds statistical
// significance testing, risk-adjusted metrics, trade-quality scoring, and
// pattern detection that standard journaling tools do not provide.

import { Decimal } from 'decimal.js';

export interface CompletedTradeInput {
  side: 'LONG' | 'SHORT';
  quantity: string;
  entryPrice: string;
  exitPrice: string;
  entryTimestamp: string;
  exitTimestamp: string;
  grossPnl: string;
  charges: string;
  netPnl: string;
  rMultiple?: string | null;
  setupCode?: string | null;
  mfe?: string | null;
  mae?: string | null;
  exitEfficiency?: string | null;
}

export interface EdgeAuditResult {
  tradeCount: number;
  winCount: number;
  lossCount: number;
  winRate: string | null;
  avgWin: string | null;
  avgLoss: string | null;
  expectancy: string | null;
  profitFactor: string | null;
  payoffRatio: string | null;
  maxDrawdown: string | null;
  avgR: string | null;
  consecutiveLosses: number | null;
  consecutiveWins: number | null;
  recoveryFactor: string | null;
  // Risk-adjusted metrics (differentiation)
  sharpeRatio: string | null;
  sortinoRatio: string | null;
  calmarRatio: string | null;
  // Statistical significance
  expectancyCI: { lower: string; upper: string } | null;
  statisticalSignificance: 'NOT_SIGNIFICANT' | 'MARGINAL' | 'SIGNIFICANT';
  // Trade quality
  avgTradeQuality: string | null;
  // Confidence
  confidenceLevel: 'LOW' | 'MODERATE' | 'HIGH';
}

function D(v: string | null | undefined): Decimal {
  return new Decimal(v ?? '0');
}

function sum(values: Decimal[]): Decimal {
  return values.reduce((acc, v) => acc.plus(v), new Decimal(0));
}

function fmt(value: Decimal | null, places = 4): string | null {
  return value === null ? null : value.toFixed(places);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  }
  return sorted[mid] ?? 0;
}

// Bootstrap confidence interval for expectancy (percentile method, 1000 resamples).
// Uses deterministic seeded pseudo-random for reproducibility (no Math.random).
function bootstrapCI(pnls: Decimal[], iterations = 1000): { lower: Decimal; upper: Decimal } | null {
  if (pnls.length < 5) return null;
  const n = pnls.length;
  const means: Decimal[] = [];

  // Deterministic LCG for reproducibility
  let seed = 42;
  function rng(): number {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  }

  for (let iter = 0; iter < iterations; iter++) {
    let s = new Decimal(0);
    for (let i = 0; i < n; i++) {
      const idx = Math.floor(rng() * n);
      s = s.plus(pnls[idx]!);
    }
    means.push(s.div(n));
  }

  means.sort((a, b) => (a.lt(b) ? -1 : 1));
  const lowerIdx = Math.floor(iterations * 0.025);
  const upperIdx = Math.floor(iterations * 0.975);
  return {
    lower: means[lowerIdx] ?? means[0]!,
    upper: means[upperIdx] ?? means[means.length - 1]!,
  };
}

// Approximate t-test p-value for H0: mean P&L = 0.
// Returns 'SIGNIFICANT' if p < 0.05, 'MARGINAL' if p < 0.10, else 'NOT_SIGNIFICANT'.
function significanceTest(pnls: Decimal[]): 'NOT_SIGNIFICANT' | 'MARGINAL' | 'SIGNIFICANT' {
  const n = pnls.length;
  if (n < 5) return 'NOT_SIGNIFICANT';

  const mean = sum(pnls).div(n);
  const variance = sum(pnls.map((p) => p.minus(mean).pow(2))).div(n - 1);
  const stdDev = variance.sqrt();
  const se = stdDev.div(new Decimal(n).sqrt());
  if (se.isZero()) return mean.isZero() ? 'NOT_SIGNIFICANT' : 'SIGNIFICANT';

  const t = mean.div(se).abs();
  // Approximate critical values for two-tailed t-test
  // t > 2.0 ≈ p < 0.05 for moderate n; t > 1.7 ≈ p < 0.10
  if (t.gte(2.0)) return 'SIGNIFICANT';
  if (t.gte(1.7)) return 'MARGINAL';
  return 'NOT_SIGNIFICANT';
}

export function computeEdgeAudit(trades: CompletedTradeInput[]): EdgeAuditResult {
  const n = trades.length;
  if (n === 0) {
    return {
      tradeCount: 0,
      winCount: 0,
      lossCount: 0,
      winRate: null,
      avgWin: null,
      avgLoss: null,
      expectancy: null,
      profitFactor: null,
      payoffRatio: null,
      maxDrawdown: null,
      avgR: null,
      consecutiveLosses: null,
      consecutiveWins: null,
      recoveryFactor: null,
      sharpeRatio: null,
      sortinoRatio: null,
      calmarRatio: null,
      expectancyCI: null,
      statisticalSignificance: 'NOT_SIGNIFICANT',
      avgTradeQuality: null,
      confidenceLevel: 'LOW',
    };
  }

  const pnls = trades.map((t) => D(t.netPnl));
  const wins = pnls.filter((p) => p.gt(0));
  const losses = pnls.filter((p) => p.lt(0));
  const grossProfit = sum(wins);
  const grossLoss = sum(losses.map((p) => p.abs()));

  const winRate = new Decimal(wins.length).div(n);
  const avgWin = wins.length > 0 ? grossProfit.div(wins.length) : new Decimal(0);
  const avgLoss = losses.length > 0 ? grossLoss.div(losses.length) : new Decimal(0);
  const expectancy = sum(pnls).div(n);
  const profitFactor = grossLoss.gt(0) ? grossProfit.div(grossLoss) : null;
  const payoffRatio = avgLoss.gt(0) ? avgWin.div(avgLoss) : null;

  // Max drawdown on the cumulative net P&L sequence in chronological order.
  const sorted = [...trades].sort((a, b) => (a.entryTimestamp < b.entryTimestamp ? -1 : 1));
  let peak = new Decimal(0);
  let cum = new Decimal(0);
  let maxDd = new Decimal(0);
  for (const t of sorted) {
    cum = cum.plus(D(t.netPnl));
    if (cum.gt(peak)) peak = cum;
    const dd = peak.minus(cum);
    if (dd.gt(maxDd)) maxDd = dd;
  }

  const rs = trades.filter((t) => t.rMultiple != null).map((t) => D(t.rMultiple));
  const avgR = rs.length > 0 ? sum(rs).div(rs.length) : null;

  // Consecutive losses and wins in chronological order.
  let curLoss = 0;
  let maxConsecLoss = 0;
  let curWin = 0;
  let maxConsecWin = 0;
  for (const t of sorted) {
    if (D(t.netPnl).lt(0)) {
      curLoss += 1;
      if (curLoss > maxConsecLoss) maxConsecLoss = curLoss;
      curWin = 0;
    } else if (D(t.netPnl).gt(0)) {
      curWin += 1;
      if (curWin > maxConsecWin) maxConsecWin = curWin;
      curLoss = 0;
    } else {
      curLoss = 0;
      curWin = 0;
    }
  }

  const recoveryFactor = maxDd.gt(0) ? cum.div(maxDd) : null;

  // Risk-adjusted metrics
  // Sharpe ratio: mean return / std dev of returns (annualized not possible without timeframe, so raw)
  const meanReturn = expectancy;
  const variance = sum(pnls.map((p) => p.minus(meanReturn).pow(2))).div(n);
  const stdDev = variance.sqrt();
  const sharpeRatio = stdDev.gt(0) ? meanReturn.div(stdDev) : null;

  // Sortino ratio: mean return / downside deviation
  const downsideReturns = pnls.filter((p) => p.lt(0));
  const downsideVariance =
    downsideReturns.length > 0
      ? sum(downsideReturns.map((p) => p.pow(2))).div(downsideReturns.length)
      : new Decimal(0);
  const downsideDev = downsideVariance.sqrt();
  const sortinoRatio = downsideDev.gt(0) ? meanReturn.div(downsideDev) : null;

  // Calmar ratio: annualized return / max drawdown (using raw since no annualization available)
  const calmarRatio = maxDd.gt(0) ? meanReturn.div(maxDd) : null;

  // Bootstrap confidence interval for expectancy
  const ci = bootstrapCI(pnls);
  const expectancyCI = ci ? { lower: ci.lower.toFixed(4), upper: ci.upper.toFixed(4) } : null;

  // Statistical significance
  const statSig = significanceTest(pnls);

  // Trade quality: average MFE/MAE efficiency if available
  const qualities = trades
    .filter((t) => t.mfe != null && t.mae != null)
    .map((t) => {
      const mfe = D(t.mfe);
      const mae = D(t.mae);
      const totalRange = mfe.plus(mae.abs());
      if (totalRange.isZero()) return new Decimal(0);
      return mfe.div(totalRange);
    });
  const avgTradeQuality = qualities.length > 0 ? sum(qualities).div(qualities.length) : null;

  let confidenceLevel: 'LOW' | 'MODERATE' | 'HIGH' = 'LOW';
  if (n >= 100) confidenceLevel = 'HIGH';
  else if (n >= 30) confidenceLevel = 'MODERATE';

  return {
    tradeCount: n,
    winCount: wins.length,
    lossCount: losses.length,
    winRate: fmt(winRate),
    avgWin: fmt(avgWin),
    avgLoss: fmt(avgLoss),
    expectancy: fmt(expectancy),
    profitFactor: fmt(profitFactor, 6),
    payoffRatio: fmt(payoffRatio, 6),
    maxDrawdown: fmt(maxDd),
    avgR: fmt(avgR, 6),
    consecutiveLosses: maxConsecLoss,
    consecutiveWins: maxConsecWin,
    recoveryFactor: fmt(recoveryFactor, 6),
    sharpeRatio: fmt(sharpeRatio, 6),
    sortinoRatio: fmt(sortinoRatio, 6),
    calmarRatio: fmt(calmarRatio, 6),
    expectancyCI,
    statisticalSignificance: statSig,
    avgTradeQuality: fmt(avgTradeQuality, 4),
    confidenceLevel,
  };
}

export interface BehavioralFlag {
  code: string;
  title: string;
  evidence: string;
  occurrences: number;
  confidence: 'LOW' | 'MODERATE' | 'HIGH';
  recommendation: string;
}

export function detectBehavioralFlags(trades: CompletedTradeInput[]): BehavioralFlag[] {
  const flags: BehavioralFlag[] = [];
  if (trades.length < 5) return flags;

  const sorted = [...trades].sort((a, b) => (a.entryTimestamp < b.entryTimestamp ? -1 : 1));

  // Revenge trading: re-entry within 5 minutes after a losing exit.
  let revenge = 0;
  const revengeInstances: string[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const cur = sorted[i]!;
    if (D(prev.netPnl).lt(0)) {
      const gapMs = Date.parse(cur.entryTimestamp) - Date.parse(prev.exitTimestamp);
      if (gapMs >= 0 && gapMs <= 5 * 60 * 1000) {
        revenge += 1;
        revengeInstances.push(cur.entryTimestamp);
      }
    }
  }
  if (revenge >= 3) {
    flags.push({
      code: 'REVENGE_TRADING',
      title: 'Potential rapid re-entry after losses',
      evidence: `${revenge} trades opened within 5 minutes of a losing exit.`,
      occurrences: revenge,
      confidence: revenge >= 6 ? 'HIGH' : 'MODERATE',
      recommendation:
        'Review these instances to determine if they were planned re-entries or emotional reactions. Consider a mandatory cool-down period after losses.',
    });
  }

  // Size escalation after losses: position risk (quantity × entry price) increased >25% after a loss.
  let escalations = 0;
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const cur = sorted[i]!;
    if (D(prev.netPnl).lt(0)) {
      const prevRisk = D(prev.quantity).mul(D(prev.entryPrice));
      const curRisk = D(cur.quantity).mul(D(cur.entryPrice));
      if (prevRisk.gt(0) && curRisk.gt(prevRisk.mul('1.25'))) {
        escalations += 1;
      }
    }
  }
  if (escalations >= 3) {
    flags.push({
      code: 'SIZE_ESCALATION',
      title: 'Position risk increased after losing trades',
      evidence: `${escalations} instances of position risk >1.25x following a loss.`,
      occurrences: escalations,
      confidence: escalations >= 6 ? 'HIGH' : 'MODERATE',
      recommendation:
        'Increasing position risk after losses is a common pattern that accelerates drawdowns. Consider fixed position sizing rules (e.g., 1% risk per trade).',
    });
  }

  // Overtrading: more than 2x median daily trade count on any day.
  const byDay = new Map<string, number>();
  for (const t of sorted) {
    const day = t.entryTimestamp.slice(0, 10);
    byDay.set(day, (byDay.get(day) ?? 0) + 1);
  }
  const counts = [...byDay.values()].sort((a, b) => a - b);
  const med = median(counts);
  const overDays = [...byDay.entries()].filter(([, c]) => med > 0 && c > med * 2);
  if (overDays.length >= 2) {
    flags.push({
      code: 'OVERTRADING',
      title: 'Trade frequency spikes above personal baseline',
      evidence: `${overDays.length} sessions exceeded 2x the median daily trade count (median ${med.toFixed(1)} trades/day).`,
      occurrences: overDays.length,
      confidence: overDays.length >= 4 ? 'HIGH' : 'MODERATE',
      recommendation:
        'Trading significantly more than your baseline on certain days may indicate overconfidence or chasing. Review those sessions for quality.',
    });
  }

  // Time-of-day weakness: negative expectancy in a specific hour bucket (IST).
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  const byHour = new Map<number, Decimal[]>();
  for (const t of sorted) {
    const hour = new Date(Date.parse(t.entryTimestamp) + IST_OFFSET_MS).getUTCHours();
    const arr = byHour.get(hour) ?? [];
    arr.push(D(t.netPnl));
    byHour.set(hour, arr);
  }
  const weakHours: number[] = [];
  for (const [hour, vals] of byHour) {
    if (vals.length >= 5 && sum(vals).div(vals.length).lt(0)) weakHours.push(hour);
  }
  if (weakHours.length > 0) {
    flags.push({
      code: 'TIME_OF_DAY_WEAKNESS',
      title: 'Negative expectancy in specific hours (IST)',
      evidence: `IST hours with >=5 trades and negative average P&L: ${weakHours.map((h) => `${h}:00`).join(', ')}.`,
      occurrences: weakHours.length,
      confidence: weakHours.length <= 3 ? 'MODERATE' : 'HIGH',
      recommendation:
        'Consistently negative results in specific hours suggest a time-based edge gap. Consider avoiding those hours or adjusting strategy.',
    });
  }

  // Consecutive loss streak detection
  let maxLossStreak = 0;
  let currentStreak = 0;
  for (const t of sorted) {
    if (D(t.netPnl).lt(0)) {
      currentStreak += 1;
      if (currentStreak > maxLossStreak) maxLossStreak = currentStreak;
    } else {
      currentStreak = 0;
    }
  }
  if (maxLossStreak >= 5) {
    flags.push({
      code: 'LOSS_STREAK',
      title: 'Extended losing streak detected',
      evidence: `Maximum consecutive losing trades: ${maxLossStreak}.`,
      occurrences: maxLossStreak,
      confidence: maxLossStreak >= 8 ? 'HIGH' : 'MODERATE',
      recommendation:
        'Extended losing streaks can indicate strategy degradation or market regime change. Review whether market conditions shifted during this period.',
    });
  }

  // Performance decay: recent 20 trades vs first 20 trades
  if (trades.length >= 40) {
    const first20 = sorted.slice(0, 20).map((t) => D(t.netPnl));
    const last20 = sorted.slice(-20).map((t) => D(t.netPnl));
    const firstExp = sum(first20).div(20);
    const lastExp = sum(last20).div(20);
    if (firstExp.gt(0) && lastExp.lt(0)) {
      flags.push({
        code: 'PERFORMANCE_DECAY',
        title: 'Recent performance degraded vs earlier period',
        evidence: `First 20 trades expectancy: ${firstExp.toFixed(4)}, last 20 trades expectancy: ${lastExp.toFixed(4)}.`,
        occurrences: 1,
        confidence: 'MODERATE',
        recommendation:
          'Your recent performance has degraded compared to your earlier trading. This may indicate strategy decay, market regime change, or emotional fatigue.',
      });
    }
  }

  // Weekend effect: trades on Friday with negative expectancy
  const fridayTrades = sorted.filter((t) => {
    const day = new Date(Date.parse(t.entryTimestamp)).getUTCDay();
    return day === 5; // Friday
  });
  if (fridayTrades.length >= 5) {
    const fridayPnl = fridayTrades.map((t) => D(t.netPnl));
    const fridayExp = sum(fridayPnl).div(fridayPnl.length);
    if (fridayExp.lt(0)) {
      flags.push({
        code: 'FRIDAY_WEAKNESS',
        title: 'Negative expectancy on Fridays',
        evidence: `${fridayTrades.length} Friday trades with average P&L: ${fridayExp.toFixed(4)}.`,
        occurrences: fridayTrades.length,
        confidence: fridayTrades.length >= 10 ? 'MODERATE' : 'LOW',
        recommendation:
          'Consistently negative Friday performance may indicate reduced focus or weekend risk aversion. Consider reducing Friday exposure.',
      });
    }
  }

  return flags;
}

export interface SetupAnalytics {
  setupCode: string;
  tradeCount: number;
  winRate: string;
  expectancy: string;
  avgR: string | null;
  sharpeRatio: string | null;
}

export function computeSetupAnalytics(trades: CompletedTradeInput[]): SetupAnalytics[] {
  const groups = new Map<string, CompletedTradeInput[]>();
  for (const t of trades) {
    const key = t.setupCode && t.setupCode.trim() ? t.setupCode.trim() : 'UNCLASSIFIED';
    const arr = groups.get(key) ?? [];
    arr.push(t);
    groups.set(key, arr);
  }

  const out: SetupAnalytics[] = [];
  for (const [code, ts] of groups) {
    const n = ts.length;
    const pnl = ts.map((t) => D(t.netPnl));
    const wins = pnl.filter((p) => p.gt(0)).length;
    const exp = sum(pnl).div(n);
    const rs = ts.filter((t) => t.rMultiple != null).map((t) => D(t.rMultiple));
    const avgR = rs.length > 0 ? sum(rs).div(rs.length).toFixed(6) : null;

    // Sharpe ratio per setup
    const variance = sum(pnl.map((p) => p.minus(exp).pow(2))).div(n);
    const stdDev = variance.sqrt();
    const sharpe = stdDev.gt(0) ? exp.div(stdDev) : null;

    out.push({
      setupCode: code,
      tradeCount: n,
      winRate: new Decimal(wins).div(n).toFixed(4),
      expectancy: exp.toFixed(4),
      avgR,
      sharpeRatio: sharpe ? sharpe.toFixed(6) : null,
    });
  }
  return out.sort((a, b) => b.tradeCount - a.tradeCount);
}

// Data quality assessment function
export interface DataQualityReport {
  totalTrades: number;
  dateRange: { earliest: string; latest: string } | null;
  distinctTradingDays: number;
  setupsClassified: number;
  setupsUnclassified: number;
  tradesWithRMultiple: number;
  tradesMissingMFE: number;
  tradesMissingMAE: number;
  averageTradesPerDay: number;
  dataCompleteness: 'LOW' | 'MODERATE' | 'HIGH';
  warnings: string[];
}

export function assessDataQuality(trades: CompletedTradeInput[]): DataQualityReport {
  const warnings: string[] = [];
  const n = trades.length;

  if (n === 0) {
    return {
      totalTrades: 0,
      dateRange: null,
      distinctTradingDays: 0,
      setupsClassified: 0,
      setupsUnclassified: 0,
      tradesWithRMultiple: 0,
      tradesMissingMFE: 0,
      tradesMissingMAE: 0,
      averageTradesPerDay: 0,
      dataCompleteness: 'LOW',
      warnings: ['No trades available for analysis.'],
    };
  }

  const sorted = [...trades].sort((a, b) => (a.entryTimestamp < b.entryTimestamp ? -1 : 1));
  const earliest = sorted[0]!.entryTimestamp;
  const latest = sorted[sorted.length - 1]!.entryTimestamp;

  const distinctDays = new Set(trades.map((t) => t.entryTimestamp.slice(0, 10))).size;
  const setupsClassified = trades.filter((t) => t.setupCode && t.setupCode.trim()).length;
  const setupsUnclassified = n - setupsClassified;
  const tradesWithRMultiple = trades.filter((t) => t.rMultiple != null).length;
  const tradesMissingMFE = trades.filter((t) => t.mfe == null).length;
  const tradesMissingMAE = trades.filter((t) => t.mae == null).length;

  const avgTradesPerDay = distinctDays > 0 ? n / distinctDays : 0;

  if (n < 30)
    warnings.push(
      `Only ${n} trades — metrics may be unreliable. Aim for 30+ trades for moderate confidence.`,
    );
  if (n < 100) warnings.push('Fewer than 100 trades — statistical significance is limited.');
  if (setupsUnclassified > n * 0.5)
    warnings.push('More than 50% of trades lack setup classification — setup analytics will be less useful.');
  if (tradesMissingMFE > n * 0.5)
    warnings.push('More than 50% of trades lack MFE data — trade quality scoring is limited.');
  if (distinctDays < 5)
    warnings.push('Trades span fewer than 5 distinct days — behavioral patterns may not be representative.');

  let dataCompleteness: 'LOW' | 'MODERATE' | 'HIGH' = 'LOW';
  if (n >= 100 && setupsUnclassified < n * 0.2 && tradesMissingMFE < n * 0.2) dataCompleteness = 'HIGH';
  else if (n >= 30 && setupsUnclassified < n * 0.5) dataCompleteness = 'MODERATE';

  return {
    totalTrades: n,
    dateRange: { earliest, latest },
    distinctTradingDays: distinctDays,
    setupsClassified,
    setupsUnclassified,
    tradesWithRMultiple,
    tradesMissingMFE,
    tradesMissingMAE,
    averageTradesPerDay: Math.round(avgTradesPerDay * 100) / 100,
    dataCompleteness,
    warnings,
  };
}
