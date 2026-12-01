import type { PoolClient } from 'pg';
import { computeEdgeAudit, detectBehavioralFlags, computeSetupAnalytics } from '@tradesoft/domain';
import { computePortfolioRiskForUser } from './portfolio.ts';

export interface AnalystContext {
  tradeCount: number;
  edgeAudit: ReturnType<typeof computeEdgeAudit>;
  behavioralFlags: ReturnType<typeof detectBehavioralFlags>;
  setupAnalytics: ReturnType<typeof computeSetupAnalytics>;
  portfolioRisk: Awaited<ReturnType<typeof computePortfolioRiskForUser>>;
  recentJournal: { id: string; thesis: string | null; postTradeReview: string | null }[];
}

export async function getAnalystContext(client: PoolClient, userId: string): Promise<AnalystContext> {
  const { rows } = await client.query(
    `select side, quantity, entry_price, exit_price, entry_timestamp, exit_timestamp, gross_pnl, charges, net_pnl, r_multiple, setup_code
       from trd.completed_trade where user_id = $1 order by entry_timestamp asc`,
    [userId],
  );
  const trades = rows.map((r: Record<string, unknown>) => ({
    side: String(r.side) as 'LONG' | 'SHORT',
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
  const edgeAudit = computeEdgeAudit(trades);
  const behavioralFlags = detectBehavioralFlags(trades);
  const setupAnalytics = computeSetupAnalytics(trades);
  const portfolioRisk = await computePortfolioRiskForUser(client, userId);

  const { rows: jRows } = await client.query(
    `select id, thesis, post_trade_review from trd.trade_journal_entry where user_id = $1 order by created_at desc limit 10`,
    [userId],
  );
  const recentJournal = jRows.map((r: Record<string, unknown>) => ({
    id: String(r.id),
    thesis: r.thesis != null ? String(r.thesis) : null,
    postTradeReview: r.post_trade_review != null ? String(r.post_trade_review) : null,
  }));

  return {
    tradeCount: trades.length,
    edgeAudit,
    behavioralFlags,
    setupAnalytics,
    portfolioRisk,
    recentJournal,
  };
}
