import type pg from 'pg';
import { Decimal, round4, calculateChangePct } from '@tradesoft/engines';

export interface SnapshotResult {
  snapshotsWritten: number;
}

/**
 * Refresh daily snapshot for instruments for a given session date (04 §2.9, 02 §5.3).
 * Populates md.instrument_daily_snapshot with prev_close and change_pct.
 */
export async function refreshDailySnapshot(
  client: pg.ClientBase | pg.Pool,
  sessionDate: string,
): Promise<SnapshotResult> {
  // Fetch all 1D bars for the session date
  const { rows: todayBars } = await client.query<{
    instrument_id: string;
    session_date: string;
    open: string;
    high: string;
    low: string;
    close: string;
    volume: string;
    turnover: string | null;
    delivery_pct: string | null;
    open_interest: string | null;
  }>(
    `select instrument_id, to_char(session_date, 'YYYY-MM-DD') as session_date,
            open::text, high::text, low::text, close::text, volume::text,
            turnover::text, delivery_pct::text, open_interest::text
       from md.market_bar
      where timeframe = '1D' and session_date = $1`,
    [sessionDate],
  );

  if (todayBars.length === 0) return { snapshotsWritten: 0 };

  let count = 0;
  for (const bar of todayBars) {
    // Find the immediately preceding 1D bar close
    const { rows: prevRows } = await client.query<{ close: string }>(
      `select close::text
         from md.market_bar
        where instrument_id = $1 and timeframe = '1D' and session_date < $2
        order by session_date desc
        limit 1`,
      [bar.instrument_id, sessionDate],
    );

    const prevClose = prevRows[0] ? new Decimal(prevRows[0].close) : null;
    const close = new Decimal(bar.close);
    const changePct = calculateChangePct(close, prevClose);

    await client.query(
      `insert into md.instrument_daily_snapshot (
         instrument_id, session_date, open, high, low, close,
         prev_close, volume, turnover, delivery_pct, open_interest,
         change_pct, computed_at
       ) values (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10, $11,
         $12, now()
       )
       on conflict (instrument_id, session_date)
       do update set
         open = excluded.open,
         high = excluded.high,
         low = excluded.low,
         close = excluded.close,
         prev_close = excluded.prev_close,
         volume = excluded.volume,
         turnover = excluded.turnover,
         delivery_pct = excluded.delivery_pct,
         open_interest = excluded.open_interest,
         change_pct = excluded.change_pct,
         computed_at = now()`,
      [
        bar.instrument_id,
        sessionDate,
        round4(new Decimal(bar.open)).toFixed(4),
        round4(new Decimal(bar.high)).toFixed(4),
        round4(new Decimal(bar.low)).toFixed(4),
        round4(close).toFixed(4),
        prevClose !== null ? round4(prevClose).toFixed(4) : null,
        bar.volume,
        bar.turnover !== null ? round4(new Decimal(bar.turnover)).toFixed(4) : null,
        bar.delivery_pct !== null ? round4(new Decimal(bar.delivery_pct)).toFixed(4) : null,
        bar.open_interest,
        changePct !== null ? round4(changePct).toFixed(4) : null,
      ],
    );
    count++;
  }

  return { snapshotsWritten: count };
}
