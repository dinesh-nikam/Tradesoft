import type { PoolClient } from 'pg';
import { computeTradingProgress } from '@tradesoft/domain';
import type { CompletedTradeInput } from '@tradesoft/domain';

export interface TradingProgressResult {
  periods: Array<{
    label: string;
    tradeCount: number;
    winRate: string;
    expectancy: string;
    profitFactor: string | null;
    maxDrawdown: string;
    avgR: string | null;
  }>;
  trend: 'IMPROVING' | 'STABLE' | 'DECLINING';
  improvementScore: number;
  insights: string[];
  riskManagementScore: number;
}

export async function getTradingProgressForUser(
  client: PoolClient,
  userId: string,
): Promise<TradingProgressResult> {
  const { rows } = await client.query(
    `select side, quantity, entry_price, exit_price, entry_timestamp, exit_timestamp,
            gross_pnl, charges, net_pnl, r_multiple, setup_code
       from trd.completed_trade where user_id = $1 order by entry_timestamp asc`,
    [userId],
  );
  const trades: CompletedTradeInput[] = rows.map((r: Record<string, unknown>) => ({
    side: r.side as 'LONG' | 'SHORT',
    quantity: String(r.quantity),
    entryPrice: String(r.entry_price),
    exitPrice: String(r.exit_price),
    entryTimestamp: new Date(String(r.entry_timestamp)).toISOString(),
    exitTimestamp: new Date(String(r.exit_timestamp)).toISOString(),
    grossPnl: String(r.gross_pnl),
    charges: String(r.charges),
    netPnl: String(r.net_pnl),
    rMultiple: r.r_multiple != null ? String(r.r_multiple) : null,
    setupCode: r.setup_code != null ? String(r.setup_code) : null,
  }));
  const result = computeTradingProgress(trades);
  return {
    periods: result.periods,
    trend: result.trend,
    improvementScore: result.improvementScore,
    insights: result.insights,
    riskManagementScore: result.riskManagementScore,
  };
}
