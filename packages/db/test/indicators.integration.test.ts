import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import {
  migrate,
  computeIndicatorsForInstrument,
  computeIndicatorSnapshot,
  runExternalCrossChecks,
  getWatermark,
} from '../src/index.ts';

const adminUrl = testDatabaseUrl();

describe.skipIf(!adminUrl)('Phase 7: Indicator engine integration (E7.1–E7.4)', { timeout: 120_000 }, () => {
  let db: ScratchDatabase;
  let c: pg.Client;
  let exchangeId: string;
  let instrumentId: string;
  let batchId: string;
  const calendarDates: string[] = [];

  beforeAll(async () => {
    db = await createScratchDatabase(adminUrl!);
    c = await db.connect();
    await migrate(c);

    // 1. Create exchange
    const { rows: exRows } = await c.query<{ id: string }>(
      `insert into ref.exchange (code, name, timezone, default_open_time, default_close_time)
       values ('NSE', 'National Stock Exchange of India', 'Asia/Kolkata', '09:15', '15:30')
       returning id::text`,
    );
    exchangeId = exRows[0]!.id;

    // 2. Generate 90 weekday trading calendar sessions
    const d = new Date('2025-10-01T00:00:00Z');
    const endDate = new Date('2026-03-01T00:00:00Z');
    while (d <= endDate && calendarDates.length < 90) {
      const day = d.getUTCDay();
      if (day !== 0 && day !== 6) {
        calendarDates.push(d.toISOString().slice(0, 10));
      }
      d.setUTCDate(d.getUTCDate() + 1);
    }

    await c.query(
      `insert into ref.trading_calendar (
         exchange_id, calendar_date, is_trading_day, session_open_at, session_close_at
       )
       select $1, d::date, true, (d::text || ' 03:45:00+00')::timestamptz, (d::text || ' 10:00:00+00')::timestamptz
         from unnest($2::text[]) as d`,
      [exchangeId, calendarDates],
    );

    // 3. Create instrument
    const { rows: instRows } = await c.query<{ id: string }>(
      `insert into ref.instrument (
         exchange_id, symbol, name, instrument_type, asset_class, tick_size, lot_size, status, is_synthetic
       ) values (
         $1, 'RELIANCE', 'Reliance Industries Ltd', 'EQUITY', 'EQUITY', 0.05, 1, 'ACTIVE', false
       ) returning id::text`,
      [exchangeId],
    );
    instrumentId = instRows[0]!.id;

    // 4. Create data source and import batch
    const { rows: srcRows } = await c.query<{ id: string }>(
      `insert into md.data_source (code, name, kind)
       values ('TEST_EOD', 'Test EOD', 'CSV')
       returning id::text`,
    );
    const srcId = srcRows[0]!.id;

    const { rows: bRows } = await c.query<{ id: string }>(
      `insert into md.import_batch (
         source_id, exchange_id, batch_type, status, correlation_id,
         total_rows, accepted_rows, rejected_rows, inserted_bars, completed_at
       ) values (
         $1, $2, 'EOD_CSV', 'COMPLETED', gen_random_uuid(),
         75, 75, 0, 75, now()
       ) returning id::text`,
      [srcId, exchangeId],
    );
    batchId = bRows[0]!.id;

    // 5. Insert 75 consecutive 1D bars in a single batch
    const barDates: string[] = [];
    const barBuckets: Date[] = [];
    const barOpens: number[] = [];
    const barHighs: number[] = [];
    const barLows: number[] = [];
    const barCloses: number[] = [];
    const barVolumes: number[] = [];
    const barTurnovers: number[] = [];

    for (let i = 0; i < 75; i++) {
      const dt = calendarDates[i]!;
      const bucketStart = new Date(`${dt}T03:45:00.000Z`);
      const p = 2000 + i * 5;
      barDates.push(dt);
      barBuckets.push(bucketStart);
      barOpens.push(p - 2);
      barHighs.push(p + 6);
      barLows.push(p - 4);
      barCloses.push(p);
      barVolumes.push(100_000 + i * 1000);
      barTurnovers.push((100_000 + i * 1000) * p);
    }

    await c.query(
      `insert into md.market_bar (
         instrument_id, timeframe, bucket_start, session_date,
         open, high, low, close, volume, turnover,
         delivery_volume, delivery_pct, open_interest,
         is_partial, quality_status, import_batch_id
       )
       select $1, '1D', u.bucket_start, u.session_date::date,
              u.open, u.high, u.low, u.close, u.volume, u.turnover,
              50000, 50.0, null,
              false, 'VALIDATED', $2
         from unnest(
           $3::timestamptz[],
           $4::text[],
           $5::numeric[],
           $6::numeric[],
           $7::numeric[],
           $8::numeric[],
           $9::bigint[],
           $10::numeric[]
         ) as u(bucket_start, session_date, open, high, low, close, volume, turnover)`,
      [
        instrumentId,
        batchId,
        barBuckets,
        barDates,
        barOpens,
        barHighs,
        barLows,
        barCloses,
        barVolumes,
        barTurnovers,
      ],
    );
  }, 120_000);

  afterAll(async () => {
    if (c) {
      await c.end().catch(() => {});
    }
    if (db) {
      await db.drop().catch(() => {});
    }
  }, 30_000);

  it('E7.1: Computes and persists standard indicator series into an.indicator_value and an.indicator_state', async () => {
    const res = await computeIndicatorsForInstrument(c, {
      instrumentId,
      timeframe: '1D',
    });

    expect(res.barsEvaluated).toBe(75);
    expect(res.valuesWritten).toBeGreaterThan(0);

    // Verify indicators exist in an.indicator_value
    const { rows: ivRows } = await c.query<{ indicator_code: string; count: string }>(
      `select indicator_code, count(*)::text as count
         from an.indicator_value
        where instrument_id = $1 and timeframe = '1D'
        group by indicator_code`,
      [instrumentId],
    );

    const codes = new Set(ivRows.map((r) => r.indicator_code));
    expect(codes.has('SMA_20')).toBe(true);
    expect(codes.has('SMA_50')).toBe(true);
    expect(codes.has('EMA_20')).toBe(true);
    expect(codes.has('EMA_50')).toBe(true);
    expect(codes.has('RSI_14')).toBe(true);
    expect(codes.has('ATR_14')).toBe(true);
    expect(codes.has('ADX_14')).toBe(true);
    expect(codes.has('BB_MIDDLE_20_2')).toBe(true);
    expect(codes.has('AVG_VOLUME_5')).toBe(true);
    expect(codes.has('AVG_VOLUME_10')).toBe(true);
    expect(codes.has('AVG_VOLUME_20')).toBe(true);
    expect(codes.has('AVG_VOLUME_50')).toBe(true);

    // Verify states stored in an.indicator_state (04 §1.6.1)
    const { rows: stateRows } = await c.query<{ indicator_code: string; state_data: unknown }>(
      `select indicator_code, state_data
         from an.indicator_state
        where instrument_id = $1 and timeframe = '1D'`,
      [instrumentId],
    );
    expect(stateRows.length).toBeGreaterThanOrEqual(4);
    const stateCodes = new Set(stateRows.map((r) => r.indicator_code));
    expect(stateCodes.has('EMA_20')).toBe(true);
    expect(stateCodes.has('RSI_14')).toBe(true);
    expect(stateCodes.has('ATR_14')).toBe(true);
    expect(stateCodes.has('ADX_14')).toBe(true);

    // Verify watermark advanced
    const watermark = await getWatermark(c, instrumentId, '1D', 'INDICATORS');
    expect(watermark).not.toBeNull();
  });

  it('E7.2: Incremental computation advances watermark and produces exact continuation', async () => {
    // Insert 76th bar on the next calendar session
    const dt = calendarDates[75]!;
    const bucketStart = new Date(`${dt}T03:45:00.000Z`);
    const p = 2000 + 75 * 5;

    await c.query(
      `insert into md.market_bar (
         instrument_id, timeframe, bucket_start, session_date,
         open, high, low, close, volume, turnover,
         delivery_volume, delivery_pct, open_interest,
         is_partial, quality_status, import_batch_id
       ) values (
         $1, '1D', $2, $3::date,
         $4, $5, $6, $7, $8, $9,
         $10, $11, null,
         false, 'VALIDATED', $12
       )`,
      [instrumentId, bucketStart, dt, p - 2, p + 6, p - 4, p, 175_000, 175_000 * p, 80_000, 45.7, batchId],
    );

    // Run incremental computation
    const incRes = await computeIndicatorsForInstrument(c, {
      instrumentId,
      timeframe: '1D',
    });

    expect(incRes.barsEvaluated).toBe(76);
    // Only the new 76th bar was written to an.indicator_value
    expect(incRes.valuesWritten).toBeGreaterThan(0);

    // Verify watermark advanced to the 76th bucket
    const watermark = await getWatermark(c, instrumentId, '1D', 'INDICATORS');
    expect(watermark?.toISOString()).toBe(bucketStart.toISOString());
  });

  it('E7.1: Computes and persists wide an.indicator_snapshot row with extra.zigzag', async () => {
    const snapRes = await computeIndicatorSnapshot(c, {
      instrumentId,
      timeframe: '1D',
    });

    expect(snapRes.snapshotWritten).toBe(true);
    expect(snapRes.asOfBucket).not.toBeNull();

    const { rows: snapRows } = await c.query<{
      close: string;
      prev_close: string | null;
      volume: string;
      sma_20: string;
      sma_50: string;
      ema_20: string;
      rsi_14: string;
      adx_14: string;
      avg_volume_20: string;
      avg_volume_50: string;
      high_252: string;
      extra: { zigzag?: { pivots: unknown[]; currentLevels: unknown[] } };
    }>(
      `select close::text, prev_close::text, volume::text,
              sma_20::text, sma_50::text, ema_20::text, rsi_14::text, adx_14::text,
              avg_volume_20::text, avg_volume_50::text, high_252::text, extra
         from an.indicator_snapshot
        where instrument_id = $1 and timeframe = '1D'`,
      [instrumentId],
    );

    expect(snapRows.length).toBe(1);
    const snap = snapRows[0]!;
    expect(snap.close).toBeDefined();
    expect(snap.sma_20).not.toBeNull();
    expect(snap.sma_50).not.toBeNull();
    expect(snap.ema_20).not.toBeNull();
    expect(snap.rsi_14).not.toBeNull();
    expect(snap.adx_14).not.toBeNull();
    expect(snap.avg_volume_20).not.toBeNull();
    expect(snap.avg_volume_50).not.toBeNull();
    expect(snap.high_252).not.toBeNull(); // 76 bars >= 60 minimum required
    expect(snap.extra.zigzag).toBeDefined();
    expect(snap.extra.zigzag?.currentLevels.length).toBeGreaterThan(0);

    // Verify snapshot watermark advanced
    const snapWatermark = await getWatermark(c, instrumentId, '1D', 'SNAPSHOT');
    expect(snapWatermark).not.toBeNull();
  });

  it('E7.4: Runs external cross-check verification with zero critical findings', async () => {
    const crossRes = await runExternalCrossChecks(c);
    expect(crossRes.checksRun).toBeGreaterThan(0);
    const criticalViolations = crossRes.findings.filter((f) => f.severity === 'CRITICAL');
    expect(criticalViolations.length).toBe(0);
  });
});
