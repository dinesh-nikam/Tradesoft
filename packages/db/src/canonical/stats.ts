import type pg from 'pg';
import { Decimal, compute52wStats as calc52w, type Stat52wInputBar } from '@tradesoft/engines';
import { advanceWatermark } from './watermark.ts';

export interface StatsResult {
  statsWritten: number;
}

/**
 * Compute 52-week statistics for instruments on a session date (04 §3.10, 02 §5.3).
 * Populates md.instrument_stat_52w when sessions_used >= 60.
 * Advances an.analytics_watermark for dataset = 'STATS_52W'.
 */
export async function compute52wStats(
  client: pg.ClientBase | pg.Pool,
  sessionDate: string,
): Promise<StatsResult> {
  // Fetch instruments with a 1D bar on sessionDate
  const { rows: todayInstruments } = await client.query<{ instrument_id: string }>(
    `select distinct instrument_id
       from md.market_bar
      where timeframe = '1D' and session_date = $1`,
    [sessionDate],
  );

  if (todayInstruments.length === 0) return { statsWritten: 0 };

  let written = 0;
  for (const item of todayInstruments) {
    // Read up to 252 complete 1D bars ending at sessionDate
    const { rows: historyBars } = await client.query<{
      session_date: string;
      high: string;
      low: string;
      close: string;
      is_partial: boolean;
    }>(
      `select to_char(session_date, 'YYYY-MM-DD') as session_date,
              high::text, low::text, close::text, is_partial
         from md.market_bar
        where instrument_id = $1 and timeframe = '1D' and session_date <= $2
        order by session_date desc
        limit 252`,
      [item.instrument_id, sessionDate],
    );

    // Order ascending for computation
    const inputBars: Stat52wInputBar[] = historyBars.reverse().map((r) => ({
      sessionDate: r.session_date,
      high: new Decimal(r.high),
      low: new Decimal(r.low),
      close: new Decimal(r.close),
      isPartial: r.is_partial,
    }));

    const result = calc52w(sessionDate, inputBars);
    if (!result) continue; // sessions_used < 60 per 04 §3.10

    await client.query(
      `insert into md.instrument_stat_52w (
         instrument_id, as_of_date, high_252, low_252, close,
         pct_from_high, pct_from_low, sessions_used, computed_at
       ) values (
         $1, $2, $3, $4, $5,
         $6, $7, $8, now()
       )
       on conflict (instrument_id, as_of_date)
       do update set
         high_252 = excluded.high_252,
         low_252 = excluded.low_252,
         close = excluded.close,
         pct_from_high = excluded.pct_from_high,
         pct_from_low = excluded.pct_from_low,
         sessions_used = excluded.sessions_used,
         computed_at = now()`,
      [
        item.instrument_id,
        sessionDate,
        result.high252.toFixed(4),
        result.low252.toFixed(4),
        result.close.toFixed(4),
        result.pctFromHigh.toFixed(4),
        result.pctFromLow.toFixed(4),
        result.sessionsUsed,
      ],
    );

    // Advance watermark (as_of_date at midnight UTC)
    const asOfInstant = new Date(`${sessionDate}T00:00:00.000Z`);
    await advanceWatermark(client, item.instrument_id, '1D', 'STATS_52W', asOfInstant);

    written++;
  }

  return { statsWritten: written };
}
