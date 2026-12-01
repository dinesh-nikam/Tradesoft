import { createHash } from 'node:crypto';
import type pg from 'pg';
import {
  Decimal,
  generateRenko,
  type RenkoBarInput,
  type RenkoConfig,
  type RenkoState,
} from '@tradesoft/engines';
import { advanceWatermark, getWatermark } from '../canonical/watermark.ts';
import { PermanentError } from '../jobs.ts';

export interface ComputeRenkoOptions {
  instrumentId: string;
  sourceTimeframe?: string | undefined; // default '1D'
  brickPct: number; // e.g. 1.0 (must be one of 0.1, 0.15, 0.25, 0.5, 1, 2, 3, 5)
  reversalBricks?: number | undefined; // default 2 (1..5)
  priceSource?: 'CLOSE' | 'HIGH_LOW' | undefined; // default 'CLOSE'
  forceRebuild?: boolean | undefined;
}

export interface RenkoDbResult {
  brickSetId: string;
  brickCount: number;
  bricksEmitted: number;
  rebuilt: boolean;
  revision: number;
}

export function computeRenkoParamsHash(
  brickPct: number | Decimal,
  reversalBricks = 2,
  priceSource: 'CLOSE' | 'HIGH_LOW' = 'CLOSE',
): string {
  const normPct = new Decimal(brickPct).toFixed(4);
  const payload = JSON.stringify({ brickPct: normPct, reversalBricks, priceSource });
  return createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

/**
 * Computes or incrementally updates a Renko brick series in the database (04 §5).
 * Detects rebuild triggers (04 §5.12) and invalidates downstream breadth (04 §5.14).
 */
export async function computeRenkoForInstrument(
  client: pg.ClientBase | pg.Pool,
  options: ComputeRenkoOptions,
): Promise<RenkoDbResult> {
  const { instrumentId } = options;
  const sourceTimeframe = options.sourceTimeframe ?? '1D';
  const brickPct = options.brickPct;
  const reversalBricks = options.reversalBricks ?? 2;
  const priceSource = options.priceSource ?? 'CLOSE';
  const paramsHash = computeRenkoParamsHash(brickPct, reversalBricks, priceSource);

  // 1. Parameter validation against specification (04 §5.1, 02 §5.4)
  const allowedPercentages = [0.1, 0.15, 0.25, 0.5, 1, 2, 3, 5];
  if (!allowedPercentages.includes(brickPct)) {
    throw new Error(`Invalid brickPct ${brickPct}. Must be one of: ${allowedPercentages.join(', ')}`);
  }
  if (reversalBricks < 1 || reversalBricks > 5) {
    throw new Error(`Invalid reversalBricks ${reversalBricks}. Must be between 1 and 5`);
  }
  if (priceSource !== 'CLOSE' && priceSource !== 'HIGH_LOW') {
    throw new Error(`Invalid priceSource ${priceSource}. Must be CLOSE or HIGH_LOW`);
  }

  // 2. Advisory lock per set (03 §5.3, 04 §5.12)
  const lockKey = `tradesoft:renko:${instrumentId}:${sourceTimeframe}:${brickPct}:${reversalBricks}:${priceSource}`;
  await client.query(`select pg_advisory_xact_lock(ops.lock_key_64($1))`, [lockKey]);

  // 3. Lookup instrument tick size
  const { rows: instRows } = await client.query<{ tick_size: string }>(
    `select tick_size::text from ref.instrument where id = $1`,
    [instrumentId],
  );
  if (instRows.length === 0) {
    throw new Error(`Instrument ${instrumentId} not found`);
  }
  const tickSize = new Decimal(instRows[0]!.tick_size || '0.05');

  // 4. Query existing set header
  const { rows: setRows } = await client.query<{
    id: string;
    revision: number;
    brick_count: number;
    last_brick_close: string | null;
    last_brick_at: Date | null;
    anchor_price: string;
    anchor_bucket: Date;
    brick_size_abs: string;
    computed_at: Date | null;
  }>(
    `select id::text, revision, brick_count, last_brick_close::text, last_brick_at,
            anchor_price::text, anchor_bucket, brick_size_abs::text, computed_at
       from an.renko_brick_set
      where instrument_id = $1 and source_timeframe = $2
        and brick_pct = $3 and reversal_bricks = $4 and price_source = $5
      for update`,
    [instrumentId, sourceTimeframe, brickPct, reversalBricks, priceSource],
  );

  const existingHeader = setRows[0];

  // 5. Query first eligible bar to detect anchor change (04 §5.12)
  const { rows: firstBarRows } = await client.query<{
    bucket_start: Date;
    close: string;
  }>(
    `select bucket_start, close::text
       from md.market_bar
      where instrument_id = $1 and timeframe = $2
        and is_partial = false and quality_status <> 'QUARANTINED' and close > 0
      order by bucket_start asc
      limit 1`,
    [instrumentId, sourceTimeframe],
  );

  if (firstBarRows.length === 0) {
    // No eligible bars exist
    return {
      brickSetId: existingHeader?.id ?? '',
      brickCount: 0,
      bricksEmitted: 0,
      rebuilt: false,
      revision: existingHeader?.revision ?? 1,
    };
  }

  const firstBar = firstBarRows[0]!;

  // 6. Check rebuild triggers (04 §5.12)
  let needsRebuild = options.forceRebuild ?? false;
  if (!existingHeader) {
    needsRebuild = true;
  } else {
    // Trigger A: Anchor changed (history extended backwards or first bar corrected)
    if (existingHeader.anchor_bucket.toISOString() !== firstBar.bucket_start.toISOString()) {
      needsRebuild = true;
    }

    // Trigger B: A source bar at or before last_brick_at was corrected or quarantined
    if (!needsRebuild && existingHeader.last_brick_at) {
      const { rows: checkRows } = await client.query<{ count: string }>(
        `select count(*)::text as count
           from md.market_bar
          where instrument_id = $1 and timeframe = $2
            and bucket_start <= $3
            and (quality_status in ('CORRECTED', 'QUARANTINED')
                 or (updated_at > $4))`,
        [
          instrumentId,
          sourceTimeframe,
          existingHeader.last_brick_at,
          existingHeader.computed_at ?? new Date(0),
        ],
      );
      if (Number(checkRows[0]?.count ?? 0) > 0) {
        needsRebuild = true;
      }
    }
  }

  const config: RenkoConfig = {
    brickPct,
    reversalBricks,
    priceSource,
    tickSize,
  };

  // 7. Full Rebuild Path (04 §5.12)
  if (needsRebuild) {
    const { rows: allBarRows } = await client.query<{
      bucket_start: Date;
      session_date: string;
      open: string;
      high: string;
      low: string;
      close: string;
      is_partial: boolean;
      quality_status: string;
    }>(
      `select bucket_start, to_char(session_date, 'YYYY-MM-DD') as session_date,
              open::text, high::text, low::text, close::text, is_partial, quality_status
         from md.market_bar
        where instrument_id = $1 and timeframe = $2
          and is_partial = false and quality_status <> 'QUARANTINED'
        order by bucket_start asc`,
      [instrumentId, sourceTimeframe],
    );

    const inputBars: RenkoBarInput[] = allBarRows.map((b) => ({
      bucketStart: b.bucket_start,
      sessionDate: b.session_date,
      open: new Decimal(b.open),
      high: new Decimal(b.high),
      low: new Decimal(b.low),
      close: new Decimal(b.close),
      isPartial: b.is_partial,
      qualityStatus: b.quality_status,
    }));

    const genResult = generateRenko(inputBars, config);
    let brickSetId: string;
    let newRevision: number;

    if (!existingHeader) {
      const { rows: insSetRows } = await client.query<{ id: string }>(
        `insert into an.renko_brick_set (
           instrument_id, source_timeframe, brick_pct, reversal_bricks, price_source,
           brick_size_abs, anchor_price, anchor_bucket, revision,
           brick_count, last_brick_close, last_brick_at, computed_at
         ) values (
           $1, $2, $3, $4, $5,
           $6, $7, $8, 1,
           $9, $10, $11, now()
         ) returning id::text`,
        [
          instrumentId,
          sourceTimeframe,
          brickPct,
          reversalBricks,
          priceSource,
          genResult.state.brickSizeAbs.toFixed(4),
          genResult.state.anchorPrice.toFixed(4),
          genResult.state.anchorBucket,
          genResult.state.brickCount,
          genResult.state.lastBrickClose ? genResult.state.lastBrickClose.toFixed(4) : null,
          genResult.state.lastBrickAt,
        ],
      );
      brickSetId = insSetRows[0]!.id;
      newRevision = 1;
    } else {
      brickSetId = existingHeader.id;
      newRevision = existingHeader.revision + 1;

      // Discard previous series in the set (04 §5.12)
      await client.query(`delete from an.renko_brick where brick_set_id = $1`, [brickSetId]);

      // Reset set header with revision + 1
      await client.query(
        `update an.renko_brick_set
            set revision = $2,
                brick_count = $3,
                last_brick_close = $4,
                last_brick_at = $5,
                anchor_price = $6,
                anchor_bucket = $7,
                brick_size_abs = $8,
                computed_at = now(),
                updated_at = now()
          where id = $1`,
        [
          brickSetId,
          newRevision,
          genResult.state.brickCount,
          genResult.state.lastBrickClose ? genResult.state.lastBrickClose.toFixed(4) : null,
          genResult.state.lastBrickAt,
          genResult.state.anchorPrice.toFixed(4),
          genResult.state.anchorBucket,
          genResult.state.brickSizeAbs.toFixed(4),
        ],
      );
    }

    // Bulk insert newly computed bricks
    await insertBricksBatch(client, brickSetId, genResult.bricks);

    // Update watermark
    const latestBucket = inputBars[inputBars.length - 1]?.bucketStart;
    if (latestBucket) {
      await advanceWatermark(client, instrumentId, sourceTimeframe, 'RENKO', latestBucket, paramsHash);
    }

    // Invalidate downstream breadth from earliest affected session (04 §5.14)
    const earliestSession = inputBars[0]?.sessionDate;
    if (earliestSession) {
      await client.query(
        `delete from an.breadth_snapshot
          where timeframe = $1 and brick_pct = $2 and session_date >= $3::date
            and group_id in (
              select group_id from ref.market_group_member where instrument_id = $4
            )`,
        [sourceTimeframe, brickPct, earliestSession, instrumentId],
      );
    }

    return {
      brickSetId,
      brickCount: genResult.state.brickCount,
      bricksEmitted: genResult.bricks.length,
      rebuilt: true,
      revision: newRevision,
    };
  }

  // 8. Incremental Append Path (04 §5.11)
  if (!existingHeader) {
    throw new PermanentError('Invariant violation: existingHeader must be defined for incremental append');
  }
  const header = existingHeader;
  const brickSetId = header.id;
  const watermark = await getWatermark(client, instrumentId, sourceTimeframe, 'RENKO', paramsHash);

  // Read direction of latest brick from db to resume state correctly
  const { rows: latestBrickRows } = await client.query<{ direction: 'UP' | 'DOWN' }>(
    `select direction
       from an.renko_brick
      where brick_set_id = $1
      order by seq desc
      limit 1`,
    [brickSetId],
  );
  const lastDirection = latestBrickRows[0]?.direction ?? 'NONE';

  const resumedState: RenkoState = {
    anchorPrice: new Decimal(header.anchor_price),
    anchorBucket: header.anchor_bucket,
    brickSizeAbs: new Decimal(header.brick_size_abs),
    lastClose: header.last_brick_close
      ? new Decimal(header.last_brick_close)
      : new Decimal(header.anchor_price),
    direction: lastDirection,
    seq: header.brick_count,
    lastBrickAt: header.last_brick_at,
    lastBrickClose: header.last_brick_close ? new Decimal(header.last_brick_close) : null,
    brickCount: header.brick_count,
  };

  // Load new bars strictly after watermark
  const { rows: newBarRows } = await client.query<{
    bucket_start: Date;
    session_date: string;
    open: string;
    high: string;
    low: string;
    close: string;
    is_partial: boolean;
    quality_status: string;
  }>(
    `select bucket_start, to_char(session_date, 'YYYY-MM-DD') as session_date,
            open::text, high::text, low::text, close::text, is_partial, quality_status
       from md.market_bar
      where instrument_id = $1 and timeframe = $2
        and ($3::timestamptz is null or bucket_start > $3::timestamptz)
        and is_partial = false and quality_status <> 'QUARANTINED'
      order by bucket_start asc`,
    [instrumentId, sourceTimeframe, watermark],
  );

  if (newBarRows.length === 0) {
    return {
      brickSetId,
      brickCount: header.brick_count,
      bricksEmitted: 0,
      rebuilt: false,
      revision: header.revision,
    };
  }

  const newBars: RenkoBarInput[] = newBarRows.map((b) => ({
    bucketStart: b.bucket_start,
    sessionDate: b.session_date,
    open: new Decimal(b.open),
    high: new Decimal(b.high),
    low: new Decimal(b.low),
    close: new Decimal(b.close),
    isPartial: b.is_partial,
    qualityStatus: b.quality_status,
  }));

  const incResult = generateRenko(newBars, config, resumedState);

  if (incResult.bricks.length > 0) {
    await insertBricksBatch(client, brickSetId, incResult.bricks);

    await client.query(
      `update an.renko_brick_set
          set brick_count = $2,
              last_brick_close = $3,
              last_brick_at = $4,
              updated_at = now()
        where id = $1`,
      [
        brickSetId,
        incResult.state.brickCount,
        incResult.state.lastBrickClose ? incResult.state.lastBrickClose.toFixed(4) : null,
        incResult.state.lastBrickAt,
      ],
    );
  }

  const latestBucket = newBars[newBars.length - 1]!.bucketStart;
  await advanceWatermark(client, instrumentId, sourceTimeframe, 'RENKO', latestBucket, paramsHash);

  return {
    brickSetId,
    brickCount: incResult.state.brickCount,
    bricksEmitted: incResult.bricks.length,
    rebuilt: false,
    revision: header.revision,
  };
}

async function insertBricksBatch(
  client: pg.ClientBase | pg.Pool,
  brickSetId: string,
  bricks: readonly {
    seq: number;
    direction: 'UP' | 'DOWN';
    open: Decimal;
    high: Decimal;
    low: Decimal;
    close: Decimal;
    brickSize: Decimal;
    isReversal: boolean;
    sourceBucketStart: Date;
    sourceSessionDate: string;
  }[],
): Promise<void> {
  if (bricks.length === 0) return;

  const BATCH_SIZE = 1000;
  for (let offset = 0; offset < bricks.length; offset += BATCH_SIZE) {
    const chunk = bricks.slice(offset, offset + BATCH_SIZE);
    const seqs: number[] = [];
    const dirs: string[] = [];
    const opens: string[] = [];
    const highs: string[] = [];
    const lows: string[] = [];
    const closes: string[] = [];
    const sizes: string[] = [];
    const reversals: boolean[] = [];
    const bucketStarts: Date[] = [];
    const sessionDates: string[] = [];

    for (const b of chunk) {
      seqs.push(b.seq);
      dirs.push(b.direction);
      opens.push(b.open.toFixed(4));
      highs.push(b.high.toFixed(4));
      lows.push(b.low.toFixed(4));
      closes.push(b.close.toFixed(4));
      sizes.push(b.brickSize.toFixed(4));
      reversals.push(b.isReversal);
      bucketStarts.push(b.sourceBucketStart);
      sessionDates.push(b.sourceSessionDate);
    }

    await client.query(
      `insert into an.renko_brick (
         brick_set_id, seq, direction, open, high, low, close,
         brick_size, is_reversal, source_bucket_start, source_session_date, created_at
       )
       select $1, u.seq, u.direction, u.open, u.high, u.low, u.close,
              u.brick_size, u.is_reversal, u.source_bucket_start, u.source_session_date::date, now()
         from unnest(
           $2::bigint[],
           $3::text[],
           $4::numeric[],
           $5::numeric[],
           $6::numeric[],
           $7::numeric[],
           $8::numeric[],
           $9::boolean[],
           $10::timestamptz[],
           $11::text[]
         ) as u(seq, direction, open, high, low, close, brick_size, is_reversal, source_bucket_start, source_session_date)
       on conflict (brick_set_id, seq) do nothing`,
      [brickSetId, seqs, dirs, opens, highs, lows, closes, sizes, reversals, bucketStarts, sessionDates],
    );
  }
}
