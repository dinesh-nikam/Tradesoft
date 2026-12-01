// Pure cohort/coach analytics. No I/O, no clock, no randomness.
// Financial values are decimal strings; all math uses decimal.js.

import { Decimal } from 'decimal.js';

export interface MemberPerformance {
  userId: string;
  displayName: string;
  tradeCount: number;
  winRate: string;
  expectancy: string;
  avgR: string | null;
  maxDrawdown: string;
  profitFactor: string | null;
}

export interface CohortReport {
  cohortName: string;
  memberCount: number;
  aggregateTradeCount: number;
  aggregateWinRate: string;
  aggregateExpectancy: string;
  topPerformer: string | null;
  bottomPerformer: string | null;
  members: MemberPerformance[];
  spreadExpectancy: string;
}

function D(v: string | null | undefined): Decimal {
  return new Decimal(v ?? '0');
}

function fmt(v: Decimal): string {
  return v.toFixed(6);
}

export function computeCohortReport(cohortName: string, members: MemberPerformance[]): CohortReport {
  if (members.length === 0) {
    return {
      cohortName,
      memberCount: 0,
      aggregateTradeCount: 0,
      aggregateWinRate: '0',
      aggregateExpectancy: '0',
      topPerformer: null,
      bottomPerformer: null,
      members: [],
      spreadExpectancy: '0',
    };
  }

  const totalTrades = members.reduce((s, m) => s + m.tradeCount, 0);
  const weight = (m: MemberPerformance) => new Decimal(m.tradeCount);
  const weightedWinRate =
    totalTrades > 0
      ? members.reduce((acc, m) => acc.plus(D(m.winRate).mul(weight(m))), new Decimal(0)).div(totalTrades)
      : new Decimal(0);
  const weightedExpectancy =
    totalTrades > 0
      ? members.reduce((acc, m) => acc.plus(D(m.expectancy).mul(weight(m))), new Decimal(0)).div(totalTrades)
      : new Decimal(0);

  const sorted = [...members].sort((a, b) => D(b.expectancy).cmp(D(a.expectancy)));
  const expectancies = members.map((m) => D(m.expectancy));
  const spreadExpectancy =
    expectancies.length > 0
      ? Decimal.max(...expectancies).minus(Decimal.min(...expectancies))
      : new Decimal(0);

  return {
    cohortName,
    memberCount: members.length,
    aggregateTradeCount: totalTrades,
    aggregateWinRate: fmt(weightedWinRate),
    aggregateExpectancy: fmt(weightedExpectancy),
    topPerformer: sorted[0]?.displayName ?? null,
    bottomPerformer: sorted[sorted.length - 1]?.displayName ?? null,
    members: sorted,
    spreadExpectancy: fmt(spreadExpectancy),
  };
}
