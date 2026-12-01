import type pg from 'pg';
import { STANDARD_PARAMS_HASH } from '@tradesoft/engines';

export interface Watermark {
  instrumentId: string;
  timeframe: string;
  dataset: 'INDICATORS' | 'RENKO' | 'SNAPSHOT' | 'STATS_52W';
  paramsHash: string;
  computedThrough: Date;
  updatedAt: Date;
}

export async function getWatermark(
  client: pg.ClientBase | pg.Pool,
  instrumentId: string,
  timeframe: string,
  dataset: 'INDICATORS' | 'RENKO' | 'SNAPSHOT' | 'STATS_52W',
  paramsHash: string = STANDARD_PARAMS_HASH,
): Promise<Date | null> {
  const { rows } = await client.query<{ computed_through: Date }>(
    `select computed_through from an.analytics_watermark
      where instrument_id = $1 and timeframe = $2 and dataset = $3 and params_hash = $4`,
    [instrumentId, timeframe, dataset, paramsHash],
  );
  return rows[0]?.computed_through ?? null;
}

export async function advanceWatermark(
  client: pg.ClientBase | pg.Pool,
  instrumentId: string,
  timeframe: string,
  dataset: 'INDICATORS' | 'RENKO' | 'SNAPSHOT' | 'STATS_52W',
  computedThrough: Date,
  paramsHash: string = STANDARD_PARAMS_HASH,
): Promise<void> {
  await client.query(
    `insert into an.analytics_watermark (instrument_id, timeframe, dataset, params_hash, computed_through, updated_at)
     values ($1, $2, $3, $4, $5, now())
     on conflict (instrument_id, timeframe, dataset, params_hash)
     do update set computed_through = greatest(an.analytics_watermark.computed_through, excluded.computed_through),
                   updated_at = now()`,
    [instrumentId, timeframe, dataset, paramsHash, computedThrough],
  );
}

export async function resetWatermark(
  client: pg.ClientBase | pg.Pool,
  instrumentId: string,
  timeframe: string,
  dataset: 'INDICATORS' | 'RENKO' | 'SNAPSHOT' | 'STATS_52W',
  resetTo: Date,
  paramsHash: string = STANDARD_PARAMS_HASH,
): Promise<void> {
  await client.query(
    `delete from an.analytics_watermark
      where instrument_id = $1 and timeframe = $2 and dataset = $3 and params_hash = $4`,
    [instrumentId, timeframe, dataset, paramsHash],
  );
  await client.query(
    `insert into an.analytics_watermark (instrument_id, timeframe, dataset, params_hash, computed_through, updated_at)
     values ($1, $2, $3, $4, $5, now())`,
    [instrumentId, timeframe, dataset, paramsHash, resetTo],
  );
}
