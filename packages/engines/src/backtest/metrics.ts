import { Decimal, round2, round4 } from '../decimal.ts';
import type { BacktestMetrics, BacktestTrade, EquityPoint } from './types.ts';

const HUNDRED = new Decimal(100);
const DAYS_PER_YEAR = new Decimal('365.25');

/**
 * Performance metrics over the closed trades and the marked-to-market equity curve
 * (04 §8.6, BT-8). No metric is annualised from fewer than one day of data: `cagrPct`
 * is null when the window collapses to zero elapsed time.
 */
export function computeMetrics(
  trades: readonly BacktestTrade[],
  equityCurve: readonly EquityPoint[],
  initialCapital: Decimal,
): BacktestMetrics {
  const winCount = trades.filter((t) => t.netPnl.isPositive()).length;
  const lossCount = trades.filter((t) => t.netPnl.isNegative()).length;
  // A flat trade is neither a win nor a loss, so it is excluded from both averages.
  const decided = winCount + lossCount;

  let grossProfit = new Decimal(0);
  let grossLoss = new Decimal(0);
  let totalCosts = new Decimal(0);
  for (const t of trades) {
    totalCosts = totalCosts.plus(t.costs);
    if (t.netPnl.isPositive()) grossProfit = grossProfit.plus(t.netPnl);
    else if (t.netPnl.isNegative()) grossLoss = grossLoss.plus(t.netPnl.abs());
  }

  const averageWin = winCount > 0 ? grossProfit.dividedBy(winCount) : new Decimal(0);
  const averageLoss = lossCount > 0 ? grossLoss.dividedBy(lossCount) : new Decimal(0);

  const finalEquity = equityCurve.length > 0 ? equityCurve[equityCurve.length - 1]!.equity : initialCapital;
  const totalReturnPct = initialCapital.isZero()
    ? new Decimal(0)
    : finalEquity.minus(initialCapital).dividedBy(initialCapital).times(HUNDRED);

  let maxDrawdownPct = new Decimal(0);
  let peak = initialCapital;
  for (const p of equityCurve) {
    if (p.equity.greaterThan(peak)) peak = p.equity;
    if (peak.isPositive()) {
      const dd = peak.minus(p.equity).dividedBy(peak).times(HUNDRED);
      if (dd.greaterThan(maxDrawdownPct)) maxDrawdownPct = dd;
    }
  }

  const inMarketBars = equityCurve.filter((p) => p.inMarket).length;
  const exposurePct =
    equityCurve.length > 0
      ? new Decimal(inMarketBars).dividedBy(equityCurve.length).times(HUNDRED)
      : new Decimal(0);

  let cagrPct: Decimal | null = null;
  if (equityCurve.length >= 2) {
    const first = equityCurve[0]!.bucketStart.getTime();
    const last = equityCurve[equityCurve.length - 1]!.bucketStart.getTime();
    const years = new Decimal(last - first).dividedBy(86_400_000).dividedBy(DAYS_PER_YEAR);
    if (years.isPositive() && initialCapital.isPositive() && finalEquity.isPositive()) {
      const growth = finalEquity.dividedBy(initialCapital);
      cagrPct = growth.pow(new Decimal(1).dividedBy(years)).minus(1).times(HUNDRED);
    }
  }

  return {
    tradeCount: trades.length,
    winCount,
    lossCount,
    winRatePct: round4(
      decided > 0 ? new Decimal(winCount).dividedBy(decided).times(HUNDRED) : new Decimal(0),
    ),
    grossProfit: round2(grossProfit),
    grossLoss: round2(grossLoss),
    profitFactor:
      grossLoss.isPositive() && !grossLoss.isZero() ? round4(grossProfit.dividedBy(grossLoss)) : null,
    averageWin: round2(averageWin),
    averageLoss: round2(averageLoss),
    riskRewardRatio:
      averageLoss.isPositive() && !averageLoss.isZero() ? round4(averageWin.dividedBy(averageLoss)) : null,
    expectancy: round2(trades.length > 0 ? netTotal(trades).dividedBy(trades.length) : new Decimal(0)),
    totalReturnPct: round4(totalReturnPct),
    cagrPct: cagrPct === null ? null : round4(cagrPct),
    maxDrawdownPct: round4(maxDrawdownPct),
    exposurePct: round4(exposurePct),
    totalCosts: round2(totalCosts),
  };
}

function netTotal(trades: readonly BacktestTrade[]): Decimal {
  return trades.reduce((acc, t) => acc.plus(t.netPnl), new Decimal(0));
}
