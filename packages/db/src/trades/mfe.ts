import type { PoolClient } from 'pg';
import { computeMfeMetrics } from '@tradesoft/domain';

export interface MfeResult {
  tradeId: string;
  mfe: string | null;
  mae: string | null;
  exitEfficiency: string | null;
}

export async function enrichMfeForUser(client: PoolClient, userId: string): Promise<{ updated: number }> {
  const { rows: trades } = await client.query(
    `select id, instrument_id, instrument_symbol, side, quantity, entry_price, exit_price,
            entry_timestamp, exit_timestamp
       from trd.completed_trade
      where user_id = $1 and mfe_computed_at is null`,
    [userId],
  );
  let updated = 0;
  for (const t of trades) {
    // resolve instrument_id if missing
    let instrumentId = t.instrument_id;
    if (!instrumentId) {
      const { rows: inst } = await client.query('select id from ref.instrument where symbol = $1 limit 1', [
        t.instrument_symbol,
      ]);
      instrumentId = inst[0]?.id ?? null;
    }
    if (!instrumentId) continue;

    const { rows: bars } = await client.query(
      `select high, low, close from md.market_bar
        where instrument_id = $1 and bucket_start >= $2 and bucket_start <= $3
        order by bucket_start asc`,
      [instrumentId, t.entry_timestamp, t.exit_timestamp],
    );
    if (bars.length === 0) continue;

    const { mfe, mae, exitEfficiency } = computeMfeMetrics({
      side: t.side as 'LONG' | 'SHORT',
      entryPrice: String(t.entry_price),
      exitPrice: String(t.exit_price),
      bars: bars.map((b: Record<string, unknown>) => ({ high: String(b.high), low: String(b.low) })),
    });

    await client.query(
      `update trd.completed_trade
         set mfe = $2, mae = $3, exit_efficiency = $4, mfe_computed_at = now()
       where id = $1`,
      [t.id, mfe, mae, exitEfficiency],
    );
    updated += 1;
  }
  return { updated };
}

export async function getPnlCalendar(
  client: PoolClient,
  userId: string,
): Promise<{ date: string; pnl: string; tradeCount: number }[]> {
  const { rows } = await client.query(
    `select exit_timestamp::date as d, sum(net_pnl)::text as pnl, count(*)::int as cnt
       from trd.completed_trade
      where user_id = $1
      group by exit_timestamp::date
      order by d asc`,
    [userId],
  );
  return rows.map((r: Record<string, unknown>) => ({
    date: new Date(String(r.d)).toISOString().slice(0, 10),
    pnl: String(r.pnl),
    tradeCount: Number(r.cnt),
  }));
}
