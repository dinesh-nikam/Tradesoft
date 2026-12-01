import type pg from 'pg';
import {
  Decimal,
  STANDARD_PARAMS_HASH,
  computeStandardIndicators,
  type StandardBarInput,
} from '@tradesoft/engines';
import { advanceWatermark } from '../canonical/watermark.ts';

export interface ComputeSnapshotOptions {
  instrumentId: string;
  timeframe: string;
  paramsHash?: string | undefined;
}

export interface IndicatorSnapshotResult {
  snapshotWritten: boolean;
  asOfBucket: Date | null;
}

/**
 * Computes and upserts an.indicator_snapshot for an instrument & timeframe (04 §3.11).
 * Advances an.analytics_watermark for dataset = 'SNAPSHOT'.
 */
export async function computeIndicatorSnapshot(
  client: pg.ClientBase | pg.Pool,
  options: ComputeSnapshotOptions,
): Promise<IndicatorSnapshotResult> {
  const { instrumentId, timeframe } = options;
  const paramsHash = options.paramsHash ?? STANDARD_PARAMS_HASH;

  // 1. Advisory lock per instrument & timeframe (03 §5.3)
  await client.query(`select pg_advisory_xact_lock(hashtext($1))`, [
    `tradesoft:snapshot:${instrumentId}:${timeframe}`,
  ]);

  // 2. Fetch recent bars for this instrument & timeframe (ordered by bucket_start asc)
  // Need up to 300 complete bars to satisfy SMA-200 / 52w stats warmup + latest (possibly partial) bar
  const { rows: barRows } = await client.query<{
    bucket_start: Date;
    session_date: string;
    open: string;
    high: string;
    low: string;
    close: string;
    volume: string;
    delivery_pct: string | null;
    is_partial: boolean;
  }>(
    `select bucket_start, to_char(session_date, 'YYYY-MM-DD') as session_date,
            open::text, high::text, low::text, close::text, volume::text,
            delivery_pct::text, is_partial
       from md.market_bar
      where instrument_id = $1 and timeframe = $2 and quality_status <> 'QUARANTINED'
      order by bucket_start asc`,
    [instrumentId, timeframe],
  );

  if (barRows.length === 0) {
    return { snapshotWritten: false, asOfBucket: null };
  }

  // 3. Separate complete bars (for indicator calculations) and latest bar
  // 04 §3.11 rule 5: open, high, low, close, volume, delivery_pct come from the latest bar regardless of is_partial
  // Indicator series are computed over complete bars (is_partial = false) per 04 §2.6, §3.11
  const completeBars = barRows.filter((b) => !b.is_partial);
  const latestAnyBar = barRows[barRows.length - 1]!;
  const prevAnyBar = barRows.length > 1 ? barRows[barRows.length - 2] : null;

  // Use complete bars for standard indicator computation (if none exist, use all)
  const calculationBars = completeBars.length > 0 ? completeBars : barRows;
  const standardBars: StandardBarInput[] = calculationBars.map((b) => ({
    bucketStart: b.bucket_start,
    sessionDate: b.session_date,
    open: new Decimal(b.open),
    high: new Decimal(b.high),
    low: new Decimal(b.low),
    close: new Decimal(b.close),
    volume: BigInt(b.volume),
    deliveryPct: b.delivery_pct ? new Decimal(b.delivery_pct) : null,
    isPartial: b.is_partial,
  }));

  const { snapshot: computedSnapshot } = computeStandardIndicators(standardBars);
  if (!computedSnapshot) {
    return { snapshotWritten: false, asOfBucket: null };
  }

  // 4. Upsert an.indicator_snapshot
  const asOfBucket = latestAnyBar.bucket_start;
  const sessionDate = latestAnyBar.session_date;
  const latestOpen = new Decimal(latestAnyBar.open).toFixed(4);
  const latestHigh = new Decimal(latestAnyBar.high).toFixed(4);
  const latestLow = new Decimal(latestAnyBar.low).toFixed(4);
  const latestClose = new Decimal(latestAnyBar.close).toFixed(4);
  const prevClose = prevAnyBar ? new Decimal(prevAnyBar.close).toFixed(4) : null;
  const latestVolume = latestAnyBar.volume;
  const prevVolume = prevAnyBar ? prevAnyBar.volume : null;
  const deliveryPct = latestAnyBar.delivery_pct ? new Decimal(latestAnyBar.delivery_pct).toFixed(4) : null;

  await client.query(
    `insert into an.indicator_snapshot (
       instrument_id, timeframe, as_of_bucket, session_date, params_hash,
       open, high, low, close, prev_close, volume, prev_volume, delivery_pct,
       sma_20, sma_50, sma_200, prev_sma_50, prev_sma_200,
       ema_20, ema_50, prev_ema_20,
       rsi_14, adx_14, di_plus_14, di_minus_14, atr_14,
       bb_upper_20_2, bb_middle_20_2, bb_lower_20_2,
       avg_volume_5, avg_volume_10, avg_volume_20, avg_volume_50,
       high_252, low_252, pct_from_high_252, pct_from_low_252,
       extra, computed_at
     ) values (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9, $10, $11, $12, $13,
       $14, $15, $16, $17, $18,
       $19, $20, $21,
       $22, $23, $24, $25, $26,
       $27, $28, $29,
       $30, $31, $32, $33,
       $34, $35, $36, $37,
       $38, now()
     )
     on conflict (instrument_id, timeframe)
     do update set
       as_of_bucket = excluded.as_of_bucket,
       session_date = excluded.session_date,
       params_hash = excluded.params_hash,
       open = excluded.open,
       high = excluded.high,
       low = excluded.low,
       close = excluded.close,
       prev_close = excluded.prev_close,
       volume = excluded.volume,
       prev_volume = excluded.prev_volume,
       delivery_pct = excluded.delivery_pct,
       sma_20 = excluded.sma_20,
       sma_50 = excluded.sma_50,
       sma_200 = excluded.sma_200,
       prev_sma_50 = excluded.prev_sma_50,
       prev_sma_200 = excluded.prev_sma_200,
       ema_20 = excluded.ema_20,
       ema_50 = excluded.ema_50,
       prev_ema_20 = excluded.prev_ema_20,
       rsi_14 = excluded.rsi_14,
       adx_14 = excluded.adx_14,
       di_plus_14 = excluded.di_plus_14,
       di_minus_14 = excluded.di_minus_14,
       atr_14 = excluded.atr_14,
       bb_upper_20_2 = excluded.bb_upper_20_2,
       bb_middle_20_2 = excluded.bb_middle_20_2,
       bb_lower_20_2 = excluded.bb_lower_20_2,
       avg_volume_5 = excluded.avg_volume_5,
       avg_volume_10 = excluded.avg_volume_10,
       avg_volume_20 = excluded.avg_volume_20,
       avg_volume_50 = excluded.avg_volume_50,
       high_252 = excluded.high_252,
       low_252 = excluded.low_252,
       pct_from_high_252 = excluded.pct_from_high_252,
       pct_from_low_252 = excluded.pct_from_low_252,
       extra = excluded.extra,
       computed_at = now()`,
    [
      instrumentId,
      timeframe,
      asOfBucket,
      sessionDate,
      paramsHash,
      latestOpen,
      latestHigh,
      latestLow,
      latestClose,
      prevClose,
      latestVolume,
      prevVolume,
      deliveryPct,
      computedSnapshot.sma20 ? computedSnapshot.sma20.toFixed(6) : null,
      computedSnapshot.sma50 ? computedSnapshot.sma50.toFixed(6) : null,
      computedSnapshot.sma200 ? computedSnapshot.sma200.toFixed(6) : null,
      computedSnapshot.prevSma50 ? computedSnapshot.prevSma50.toFixed(6) : null,
      computedSnapshot.prevSma200 ? computedSnapshot.prevSma200.toFixed(6) : null,
      computedSnapshot.ema20 ? computedSnapshot.ema20.toFixed(6) : null,
      computedSnapshot.ema50 ? computedSnapshot.ema50.toFixed(6) : null,
      computedSnapshot.prevEma20 ? computedSnapshot.prevEma20.toFixed(6) : null,
      computedSnapshot.rsi14 ? computedSnapshot.rsi14.toFixed(6) : null,
      computedSnapshot.adx14 ? computedSnapshot.adx14.toFixed(6) : null,
      computedSnapshot.diPlus14 ? computedSnapshot.diPlus14.toFixed(6) : null,
      computedSnapshot.diMinus14 ? computedSnapshot.diMinus14.toFixed(6) : null,
      computedSnapshot.atr14 ? computedSnapshot.atr14.toFixed(6) : null,
      computedSnapshot.bbUpper20_2 ? computedSnapshot.bbUpper20_2.toFixed(6) : null,
      computedSnapshot.bbMiddle20_2 ? computedSnapshot.bbMiddle20_2.toFixed(6) : null,
      computedSnapshot.bbLower20_2 ? computedSnapshot.bbLower20_2.toFixed(6) : null,
      computedSnapshot.avgVolume5 ? computedSnapshot.avgVolume5.toFixed(2) : null,
      computedSnapshot.avgVolume10 ? computedSnapshot.avgVolume10.toFixed(2) : null,
      computedSnapshot.avgVolume20 ? computedSnapshot.avgVolume20.toFixed(2) : null,
      computedSnapshot.avgVolume50 ? computedSnapshot.avgVolume50.toFixed(2) : null,
      computedSnapshot.high252 ? computedSnapshot.high252.toFixed(4) : null,
      computedSnapshot.low252 ? computedSnapshot.low252.toFixed(4) : null,
      computedSnapshot.pctFromHigh252 ? computedSnapshot.pctFromHigh252.toFixed(4) : null,
      computedSnapshot.pctFromLow252 ? computedSnapshot.pctFromLow252.toFixed(4) : null,
      JSON.stringify(computedSnapshot.extra),
    ],
  );

  // 5. Advance watermark (04 §1.6)
  await advanceWatermark(client, instrumentId, timeframe, 'SNAPSHOT', asOfBucket, paramsHash);

  return { snapshotWritten: true, asOfBucket };
}
