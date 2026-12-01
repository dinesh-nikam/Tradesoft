import type { PoolClient } from 'pg';

export interface DataQualityReport {
  totalTrades: number;
  firstTrade: string | null;
  lastTrade: string | null;
  distinctTradingDays: number;
  classifiedTrades: number;
  unclassifiedTrades: number;
  tradesWithRMultiple: number;
  tradesWithMFE: number;
  tradesWithMAE: number;
  dataQualityNotes: string[];
}

function isoTimestamp(value: unknown): string | null {
  return value == null ? null : new Date(String(value)).toISOString();
}

/**
 * Completeness of the user's stored trade history. Shared by the HTTP surface and the MCP data
 * provider so both report the same thresholds and the same user-scoped counts.
 */
export async function getDataQualityForUser(client: PoolClient, userId: string): Promise<DataQualityReport> {
  const { rows } = await client.query(
    `select
       count(*)::int as total_trades,
       min(entry_timestamp) as first_trade,
       max(exit_timestamp) as last_trade,
       count(distinct entry_timestamp::date)::int as distinct_days,
       count(*) filter (where setup_code is not null and setup_code != '')::int as classified_trades,
       count(*) filter (where r_multiple is not null)::int as trades_with_r,
       count(*) filter (where mfe is not null)::int as trades_with_mfe,
       count(*) filter (where mae is not null)::int as trades_with_mae
     from trd.completed_trade where user_id = $1`,
    [userId],
  );
  const r = (rows[0] ?? {}) as Record<string, unknown>;
  const totalTrades = Number(r.total_trades ?? 0);
  const classifiedTrades = Number(r.classified_trades ?? 0);
  const tradesWithMFE = Number(r.trades_with_mfe ?? 0);

  const dataQualityNotes: string[] = [];
  if (totalTrades < 30) {
    dataQualityNotes.push(
      'WARNING: Fewer than 30 trades. Edge audit metrics have LOW confidence. Behavioral flags may not trigger.',
    );
  }
  if (classifiedTrades < totalTrades * 0.5) {
    dataQualityNotes.push(
      'WARNING: Less than 50% of trades have setup codes. Setup analytics are unreliable.',
    );
  }
  if (tradesWithMFE < totalTrades * 0.5) {
    dataQualityNotes.push(
      'NOTE: Less than 50% of trades have MFE/MAE enrichment. Exit efficiency analysis is incomplete.',
    );
  }

  return {
    totalTrades,
    firstTrade: isoTimestamp(r.first_trade),
    lastTrade: isoTimestamp(r.last_trade),
    distinctTradingDays: Number(r.distinct_days ?? 0),
    classifiedTrades,
    unclassifiedTrades: totalTrades - classifiedTrades,
    tradesWithRMultiple: Number(r.trades_with_r ?? 0),
    tradesWithMFE,
    tradesWithMAE: Number(r.trades_with_mae ?? 0),
    dataQualityNotes,
  };
}
