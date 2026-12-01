import type pg from 'pg';

export interface LevelsBarRow {
  sessionDate: string;
  high: string;
  low: string;
  close: string;
}

/**
 * Read the stored daily bars a levels plan is built from, newest-first in SQL then reversed so
 * the engine receives ascending time. Partial and quarantined bars are excluded, matching the
 * cross-check and chart read paths.
 */
export async function loadBarsForLevels(
  client: pg.ClientBase | pg.Pool,
  instrumentId: string,
  timeframe: string,
  limit: number,
): Promise<LevelsBarRow[]> {
  const { rows } = await client.query<LevelsBarRow>(
    `select to_char(session_date, 'YYYY-MM-DD') as "sessionDate",
            high::text  as high,
            low::text   as low,
            close::text as close
       from md.market_bar
      where instrument_id = $1::uuid
        and timeframe = $2
        and is_partial = false
        and quality_status <> 'QUARANTINED'
      order by session_date desc
      limit $3`,
    [instrumentId, timeframe, limit],
  );
  return rows.reverse();
}
