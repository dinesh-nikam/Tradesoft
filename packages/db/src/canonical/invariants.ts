import type pg from 'pg';

export interface InvariantVerificationResult {
  clean: boolean;
  violations: Record<string, number>;
}

/**
 * Nightly Invariant Verifier for canonical market data (04 §11.3).
 * Asserts INV-D1, INV-D2, INV-D3, INV-01, INV-02, INV-03 and table-level constraints.
 */
export async function verifyCanonicalInvariants(
  client: pg.ClientBase | pg.Pool,
): Promise<InvariantVerificationResult> {
  const queries: Array<{ key: string; sql: string }> = [
    // INV-D1a: derived timeframes must have import_batch_id is null
    {
      key: 'inv_d1a',
      sql: `select count(*)::int as cnt from md.market_bar
             where timeframe in ('60m','75m','120m','240m','1W','1M','3M','1Y')
               and import_batch_id is not null`,
    },
    // INV-D1b: non-synthetic ingestion timeframes must have import_batch_id is not null
    {
      key: 'inv_d1b',
      sql: `select count(*)::int as cnt from md.market_bar b
             join ref.instrument i on i.id = b.instrument_id
            where b.timeframe in ('15m','1D')
              and b.import_batch_id is null
              and not i.is_synthetic`,
    },
    // INV-D2: synthetic instruments are the only engine-written 1D series
    {
      key: 'inv_d2',
      sql: `select count(*)::int as cnt from md.market_bar b
             join ref.instrument i on i.id = b.instrument_id
            where b.timeframe = '1D'
              and b.import_batch_id is null
              and not i.is_synthetic`,
    },
    // INV-D3: no 1W bar exists for a period with no source 1D bars
    {
      key: 'inv_d3',
      sql: `select count(*)::int as cnt from md.market_bar d
            where d.timeframe = '1W'
              and not exists (
                select 1 from md.market_bar s
                 where s.instrument_id = d.instrument_id
                   and s.timeframe = '1D'
                   and s.session_date between d.bucket_start::date and d.session_date
              )`,
    },
    // INV-01 & INV-02: OHLC sanity
    {
      key: 'inv_ohlc',
      sql: `select count(*)::int as cnt from md.market_bar
             where high < low or high < open or high < close
                or low > open or low > close
                or open <= 0 or high <= 0 or low <= 0 or close <= 0`,
    },
    // INV-03: Volume and delivery volume sanity
    {
      key: 'inv_volume',
      sql: `select count(*)::int as cnt from md.market_bar
             where volume < 0
                or (delivery_volume is not null and (delivery_volume < 0 or delivery_volume > volume))`,
    },
    // Adjustment factors positive
    {
      key: 'inv_adjustment_factor',
      sql: `select count(*)::int as cnt from md.bar_adjustment_factor where factor <= 0`,
    },
    // Daily snapshot sanity
    {
      key: 'inv_daily_snapshot',
      sql: `select count(*)::int as cnt from md.instrument_daily_snapshot
             where high < low or high < open or high < close or low > open or low > close
                or open <= 0 or high <= 0 or low <= 0 or close <= 0`,
    },
    // 52-week stats sanity
    {
      key: 'inv_stat_52w',
      sql: `select count(*)::int as cnt from md.instrument_stat_52w
             where high_252 < low_252 or high_252 <= 0
                or sessions_used <= 0 or sessions_used > 252`,
    },
    // INV-D4: brick_count matches the row count in an.renko_brick (04 §11.3)
    {
      key: 'inv_d4',
      sql: `select count(*)::int as cnt from an.renko_brick_set s
             where s.brick_count <> (select count(*) from an.renko_brick b where b.brick_set_id = s.id)`,
    },
    // INV-D5: snapshot as_of_bucket is never ahead of its indicator series (04 §11.3)
    {
      key: 'inv_d5',
      sql: `select count(*)::int as cnt from an.indicator_snapshot sn
              join an.analytics_watermark w
                on w.instrument_id = sn.instrument_id and w.timeframe = sn.timeframe and w.dataset = 'INDICATORS'
             where sn.as_of_bucket > w.computed_through`,
    },
  ];

  const violations: Record<string, number> = {};
  let clean = true;

  for (const q of queries) {
    const { rows } = await client.query<{ cnt: number }>(q.sql);
    const count = Number(rows[0]?.cnt ?? 0);
    violations[q.key] = count;
    if (count > 0) clean = false;
  }

  return { clean, violations };
}
