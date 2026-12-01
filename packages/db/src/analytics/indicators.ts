import type pg from 'pg';
import {
  Decimal,
  STANDARD_PARAMS_HASH,
  computeStandardIndicators,
  type StandardBarInput,
  type StandardIndicatorStates,
} from '@tradesoft/engines';
import { advanceWatermark, getWatermark } from '../canonical/watermark.ts';

export interface ComputeIndicatorsOptions {
  instrumentId: string;
  timeframe: string;
  fromBucket?: string | Date | undefined;
  paramsHash?: string | undefined;
}

export interface IndicatorsResult {
  barsEvaluated: number;
  valuesWritten: number;
  computedThrough: Date | null;
}

interface PendingIndicatorValue {
  instrumentId: string;
  timeframe: string;
  bucketStart: Date;
  indicatorCode: string;
  paramsHash: string;
  value: string;
}

async function flushIndicatorValues(
  client: pg.ClientBase | pg.Pool,
  items: PendingIndicatorValue[],
): Promise<number> {
  if (items.length === 0) return 0;
  const count = items.length;

  const instrumentIds: string[] = [];
  const timeframes: string[] = [];
  const bucketStarts: Date[] = [];
  const indicatorCodes: string[] = [];
  const paramsHashes: string[] = [];
  const values: string[] = [];

  for (const it of items) {
    instrumentIds.push(it.instrumentId);
    timeframes.push(it.timeframe);
    bucketStarts.push(it.bucketStart);
    indicatorCodes.push(it.indicatorCode);
    paramsHashes.push(it.paramsHash);
    values.push(it.value);
  }

  await client.query(
    `insert into an.indicator_value (
       instrument_id, timeframe, bucket_start, indicator_code, params_hash, value, computed_at
     )
     select u.instrument_id, u.timeframe, u.bucket_start, u.indicator_code, u.params_hash, u.value, now()
       from unnest(
         $1::uuid[],
         $2::text[],
         $3::timestamptz[],
         $4::text[],
         $5::text[],
         $6::numeric[]
       ) as u(instrument_id, timeframe, bucket_start, indicator_code, params_hash, value)
     on conflict (instrument_id, timeframe, bucket_start, indicator_code, params_hash)
     do update set value = excluded.value, computed_at = now()`,
    [instrumentIds, timeframes, bucketStarts, indicatorCodes, paramsHashes, values],
  );

  items.length = 0;
  return count;
}

/**
 * Computes standard indicator series and persists into an.indicator_value (04 §3, §3.12).
 * Advances an.analytics_watermark for dataset = 'INDICATORS'.
 */
export async function computeIndicatorsForInstrument(
  client: pg.ClientBase | pg.Pool,
  options: ComputeIndicatorsOptions,
): Promise<IndicatorsResult> {
  const { instrumentId, timeframe } = options;
  const paramsHash = options.paramsHash ?? STANDARD_PARAMS_HASH;

  // 1. Advisory lock per instrument & timeframe (03 §5.3)
  await client.query(`select pg_advisory_xact_lock(hashtext($1))`, [
    `tradesoft:indicators:${instrumentId}:${timeframe}`,
  ]);

  // 2. Read watermark (04 §1.6)
  const watermark = await getWatermark(client, instrumentId, timeframe, 'INDICATORS', paramsHash);
  const cutoff = options.fromBucket ? new Date(options.fromBucket) : watermark;

  // 3. Load state if resuming incrementally (04 §1.6.1)
  let initialStates: StandardIndicatorStates | undefined;
  if (cutoff) {
    const { rows: stateRows } = await client.query<{
      indicator_code: string;
      state_data: unknown;
    }>(
      `select indicator_code, state_data
         from an.indicator_state
        where instrument_id = $1 and timeframe = $2 and params_hash = $3`,
      [instrumentId, timeframe, paramsHash],
    );

    if (stateRows.length > 0) {
      initialStates = {};
      for (const r of stateRows) {
        const d = r.state_data as Record<string, string>;
        if (r.indicator_code === 'EMA_20' && d.lastEma) {
          initialStates.ema20 = new Decimal(d.lastEma);
        } else if (r.indicator_code === 'EMA_50' && d.lastEma) {
          initialStates.ema50 = new Decimal(d.lastEma);
        } else if (r.indicator_code === 'RSI_14' && d.avgGain && d.avgLoss) {
          initialStates.rsi14 = {
            avgGain: new Decimal(d.avgGain),
            avgLoss: new Decimal(d.avgLoss),
          };
        } else if (r.indicator_code === 'ATR_14' && d.lastAtr) {
          initialStates.atr14 = new Decimal(d.lastAtr);
        } else if (r.indicator_code === 'ADX_14' && d.sumTR) {
          initialStates.adx14 = {
            sumPlusDM: new Decimal(d.sumPlusDM!),
            sumMinusDM: new Decimal(d.sumMinusDM!),
            sumTR: new Decimal(d.sumTR),
            adx: d.adx ? new Decimal(d.adx) : null,
            adxInitialized: Boolean(d.adxInitialized),
          };
        }
      }
    }
  }

  // 4. Load complete bars (04 §1.8: never reads quarantined or partial bars for series)
  const { rows: barRows } = await client.query<{
    bucket_start: Date;
    session_date: string;
    open: string;
    high: string;
    low: string;
    close: string;
    volume: string;
    delivery_pct: string | null;
  }>(
    `select bucket_start, to_char(session_date, 'YYYY-MM-DD') as session_date,
            open::text, high::text, low::text, close::text, volume::text, delivery_pct::text
       from md.market_bar
      where instrument_id = $1 and timeframe = $2 and is_partial = false and quality_status <> 'QUARANTINED'
      order by bucket_start asc`,
    [instrumentId, timeframe],
  );

  if (barRows.length === 0) {
    return { barsEvaluated: 0, valuesWritten: 0, computedThrough: null };
  }

  const bars: StandardBarInput[] = barRows.map((b) => ({
    bucketStart: b.bucket_start,
    sessionDate: b.session_date,
    open: new Decimal(b.open),
    high: new Decimal(b.high),
    low: new Decimal(b.low),
    close: new Decimal(b.close),
    volume: BigInt(b.volume),
    deliveryPct: b.delivery_pct ? new Decimal(b.delivery_pct) : null,
    isPartial: false,
  }));

  // 5. Run pure indicator computation
  const { series, states } = computeStandardIndicators(bars, initialStates);

  // 6. Collect non-null values for persistence (04 §3.12: null values are NOT stored)
  const pending: PendingIndicatorValue[] = [];
  let totalWritten = 0;

  const indicatorOutputs: Array<[code: string, values: (Decimal | null)[]]> = [
    ['SMA_20', series.sma20],
    ['SMA_50', series.sma50],
    ['SMA_200', series.sma200],
    ['EMA_20', series.ema20],
    ['EMA_50', series.ema50],
    ['RSI_14', series.rsi14],
    ['ADX_14', series.adx14],
    ['DI_PLUS_14', series.diPlus14],
    ['DI_MINUS_14', series.diMinus14],
    ['ATR_14', series.atr14],
    ['BB_UPPER_20_2', series.bbUpper20_2],
    ['BB_MIDDLE_20_2', series.bbMiddle20_2],
    ['BB_LOWER_20_2', series.bbLower20_2],
    ['AVG_VOLUME_5', series.avgVolume5],
    ['AVG_VOLUME_10', series.avgVolume10],
    ['AVG_VOLUME_20', series.avgVolume20],
    ['AVG_VOLUME_50', series.avgVolume50],
  ];

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i]!;
    // Only write bars strictly after cutoff if cutoff was provided
    if (cutoff && bar.bucketStart <= cutoff) continue;

    for (const [code, valSeries] of indicatorOutputs) {
      const val = valSeries[i];
      if (val !== null && val !== undefined) {
        pending.push({
          instrumentId,
          timeframe,
          bucketStart: bar.bucketStart,
          indicatorCode: code,
          paramsHash,
          value: val.toFixed(6),
        });

        if (pending.length >= 5000) {
          totalWritten += await flushIndicatorValues(client, pending);
        }
      }
    }
  }

  if (pending.length > 0) {
    totalWritten += await flushIndicatorValues(client, pending);
  }

  // 7. Save recursive filter states into an.indicator_state (04 §1.6.1)
  const latestBucket = bars[bars.length - 1]!.bucketStart;
  const stateEntries: Array<[code: string, data: object]> = [];

  if (states.ema20) {
    stateEntries.push(['EMA_20', { lastEma: states.ema20.toFixed(18) }]);
  }
  if (states.ema50) {
    stateEntries.push(['EMA_50', { lastEma: states.ema50.toFixed(18) }]);
  }
  if (states.rsi14) {
    stateEntries.push([
      'RSI_14',
      { avgGain: states.rsi14.avgGain.toFixed(18), avgLoss: states.rsi14.avgLoss.toFixed(18) },
    ]);
  }
  if (states.atr14) {
    stateEntries.push(['ATR_14', { lastAtr: states.atr14.toFixed(18) }]);
  }
  if (states.adx14) {
    stateEntries.push([
      'ADX_14',
      {
        sumPlusDM: states.adx14.sumPlusDM.toFixed(18),
        sumMinusDM: states.adx14.sumMinusDM.toFixed(18),
        sumTR: states.adx14.sumTR.toFixed(18),
        adx: states.adx14.adx ? states.adx14.adx.toFixed(18) : null,
        adxInitialized: states.adx14.adxInitialized,
      },
    ]);
  }

  for (const [code, data] of stateEntries) {
    await client.query(
      `insert into an.indicator_state (
         instrument_id, timeframe, as_of_bucket, indicator_code, params_hash, state_data, updated_at
       ) values ($1, $2, $3, $4, $5, $6, now())
       on conflict (instrument_id, timeframe, indicator_code, params_hash)
       do update set as_of_bucket = excluded.as_of_bucket,
                     state_data = excluded.state_data,
                     updated_at = now()`,
      [instrumentId, timeframe, latestBucket, code, paramsHash, JSON.stringify(data)],
    );
  }

  // 8. Advance watermark (04 §1.6)
  await advanceWatermark(client, instrumentId, timeframe, 'INDICATORS', latestBucket, paramsHash);

  return {
    barsEvaluated: bars.length,
    valuesWritten: totalWritten,
    computedThrough: latestBucket,
  };
}
