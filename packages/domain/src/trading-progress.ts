// Pure trading-progress calculations. No I/O, no clock, no randomness.
// Tracks improvement/regression over time to create retention value.

import { Decimal } from 'decimal.js';
import type { CompletedTradeInput } from './trade-audit.ts';

function D(v: string | null | undefined): Decimal {
  return new Decimal(v ?? '0');
}

function sum(values: Decimal[]): Decimal {
  return values.reduce((acc, v) => acc.plus(v), new Decimal(0));
}

export interface ProgressPeriod {
  label: string;
  tradeCount: number;
  winRate: string;
  expectancy: string;
  profitFactor: string | null;
  maxDrawdown: string;
  avgR: string | null;
}

export interface TradingProgress {
  periods: ProgressPeriod[];
  trend: 'IMPROVING' | 'STABLE' | 'DECLINING';
  improvementScore: number; // -100 to +100
  insights: string[];
  riskManagementScore: number; // 0 to 100
}

function computePeriod(trades: CompletedTradeInput[], label: string): ProgressPeriod {
  const n = trades.length;
  if (n === 0) {
    return {
      label,
      tradeCount: 0,
      winRate: '0.0000',
      expectancy: '0.0000',
      profitFactor: null,
      maxDrawdown: '0.0000',
      avgR: null,
    };
  }
  const pnls = trades.map((t) => D(t.netPnl));
  const wins = pnls.filter((p) => p.gt(0));
  const grossProfit = sum(wins);
  const grossLoss = sum(pnls.filter((p) => p.lt(0)).map((p) => p.abs()));
  const pf = grossLoss.gt(0) ? grossProfit.div(grossLoss) : null;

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
  const avgR = rs.length > 0 ? sum(rs).div(rs.length).toFixed(6) : null;

  return {
    label,
    tradeCount: n,
    winRate: new Decimal(wins.length).div(n).toFixed(4),
    expectancy: sum(pnls).div(n).toFixed(4),
    profitFactor: pf ? pf.toFixed(6) : null,
    maxDrawdown: maxDd.toFixed(4),
    avgR,
  };
}

export function computeTradingProgress(trades: CompletedTradeInput[], periodSize = 20): TradingProgress {
  const sorted = [...trades].sort((a, b) => (a.entryTimestamp < b.entryTimestamp ? -1 : 1));
  const insights: string[] = [];

  if (sorted.length < periodSize * 2) {
    return {
      periods: [computePeriod(sorted, 'All trades')],
      trend: 'STABLE',
      improvementScore: 0,
      insights: ['Need at least ' + periodSize * 2 + ' trades to compute progress trends.'],
      riskManagementScore: 50,
    };
  }

  // Split into periods
  const periods: ProgressPeriod[] = [];
  for (let i = 0; i < sorted.length; i += periodSize) {
    const chunk = sorted.slice(i, i + periodSize);
    if (chunk.length >= 5) {
      periods.push(computePeriod(chunk, `Period ${Math.floor(i / periodSize) + 1}`));
    }
  }

  // Compute trend: compare last period expectancy to first
  const firstExp = new Decimal(periods[0]?.expectancy ?? '0');
  const lastExp = new Decimal(periods[periods.length - 1]?.expectancy ?? '0');

  let trend: 'IMPROVING' | 'STABLE' | 'DECLINING' = 'STABLE';
  let improvementScore = 0;

  if (lastExp.gt(firstExp.mul('1.1'))) {
    trend = 'IMPROVING';
    improvementScore = Math.min(
      100,
      lastExp.minus(firstExp).div(firstExp.abs().plus(0.0001)).times(100).toNumber(),
    );
  } else if (lastExp.lt(firstExp.mul('0.9'))) {
    trend = 'DECLINING';
    improvementScore = Math.max(
      -100,
      lastExp.minus(firstExp).div(firstExp.abs().plus(0.0001)).times(100).toNumber(),
    );
  }

  // Insights
  if (trend === 'IMPROVING') {
    insights.push('Your expectancy has improved over time — your strategy is evolving positively.');
  } else if (trend === 'DECLINING') {
    insights.push('Your expectancy has declined — review recent changes to your approach.');
  } else {
    insights.push('Your performance is stable — consistent but not improving.');
  }

  // Risk management score (0-100)
  let riskScore = 50;
  // Factor 1: Max drawdown relative to total P&L
  const totalPnl = sum(sorted.map((t) => D(t.netPnl)));
  const lastPeriod = periods[periods.length - 1];
  const maxDd = new Decimal(lastPeriod?.maxDrawdown ?? '0');
  if (maxDd.gt(0) && totalPnl.gt(0)) {
    const ddRatio = maxDd.div(totalPnl.abs().plus(1));
    if (ddRatio.lt(0.3)) riskScore += 20;
    else if (ddRatio.lt(0.5)) riskScore += 10;
    else riskScore -= 10;
  }
  // Factor 2: Win rate consistency
  const winRates = periods.map((p) => new Decimal(p.winRate));
  const avgWinRate = sum(winRates).div(winRates.length);
  if (avgWinRate.gt(0.5)) riskScore += 15;
  else if (avgWinRate.gt(0.4)) riskScore += 5;
  else riskScore -= 5;
  // Factor 3: Consecutive loss management (no 8+ streak in recent period)
  let maxStreak = 0;
  let cur = 0;
  for (const t of sorted.slice(-periodSize)) {
    if (D(t.netPnl).lt(0)) {
      cur += 1;
      if (cur > maxStreak) maxStreak = cur;
    } else {
      cur = 0;
    }
  }
  if (maxStreak <= 3) riskScore += 15;
  else if (maxStreak <= 5) riskScore += 5;
  else riskScore -= 15;

  riskScore = Math.max(0, Math.min(100, riskScore));

  if (riskScore >= 70) {
    insights.push('Strong risk management — your position sizing and drawdown control are effective.');
  } else if (riskScore >= 40) {
    insights.push('Moderate risk management — consider tightening position sizing rules.');
  } else {
    insights.push(
      'Weak risk management — large drawdowns relative to returns suggest position sizing issues.',
    );
  }

  return {
    periods,
    trend,
    improvementScore: Math.round(improvementScore),
    insights,
    riskManagementScore: riskScore,
  };
}
