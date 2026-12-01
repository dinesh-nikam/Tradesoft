import type { PoolClient } from 'pg';
import {
  computeEdgeAudit,
  detectBehavioralFlags,
  computeSetupAnalytics,
  assessDataQuality,
} from '@tradesoft/domain';
import type { CompletedTradeInput } from '@tradesoft/domain';

export interface AuditRunResult {
  auditId: string;
  tradeCount: number;
  confidenceLevel: string;
}

export async function runEdgeAudit(
  client: PoolClient,
  userId: string,
  batchId?: string,
): Promise<AuditRunResult> {
  const params: unknown[] = [userId];
  let where = 'where user_id = $1';
  if (batchId) {
    params.push(batchId);
    where += ' and batch_id = $2';
  }
  const { rows } = await client.query(
    `select id, side, quantity, entry_price, exit_price, entry_timestamp, exit_timestamp,
            gross_pnl, charges, net_pnl, r_multiple, setup_code
       from trd.completed_trade ${where} order by entry_timestamp asc`,
    params,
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

  const result = computeEdgeAudit(trades);
  const flags = detectBehavioralFlags(trades);
  const setups = computeSetupAnalytics(trades);
  const quality = assessDataQuality(trades);

  const { rows: ins } = await client.query(
    `insert into trd.edge_audit
       (user_id, batch_id, trade_count, win_count, loss_count, win_rate, avg_win, avg_loss,
        expectancy, profit_factor, payoff_ratio, max_drawdown, avg_r, consecutive_losses,
        recovery_factor, confidence_level, report_json)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning id`,
    [
      userId,
      batchId ?? null,
      result.tradeCount,
      result.winCount,
      result.lossCount,
      result.winRate,
      result.avgWin,
      result.avgLoss,
      result.expectancy,
      result.profitFactor,
      result.payoffRatio,
      result.maxDrawdown,
      result.avgR,
      result.consecutiveLosses,
      result.recoveryFactor,
      result.confidenceLevel,
      JSON.stringify({
        flags,
        setups,
        riskAdjusted: {
          sharpeRatio: result.sharpeRatio,
          sortinoRatio: result.sortinoRatio,
          calmarRatio: result.calmarRatio,
        },
        statisticalSignificance: result.statisticalSignificance,
        expectancyCI: result.expectancyCI,
        avgTradeQuality: result.avgTradeQuality,
        consecutiveWins: result.consecutiveWins,
        dataQuality: quality,
      }),
    ],
  );
  return { auditId: ins[0].id, tradeCount: result.tradeCount, confidenceLevel: result.confidenceLevel };
}
