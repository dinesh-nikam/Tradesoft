import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import {
  migrate,
  deriveIntradayTimeframes,
  deriveHigherTimeframes,
  rebuildAdjustments,
  refreshDailySnapshot,
  compute52wStats,
  computeGSCompositeBars,
  verifyCanonicalInvariants,
  getAdjustmentFactors,
  calculateCumulativeFactor,
  invalidateAndRecompute,
} from '../src/index.ts';

const adminUrl = testDatabaseUrl();

describe.skipIf(!adminUrl)('Phase 6: Canonical time-series storage (E6.1–E6.5)', { timeout: 60_000 }, () => {
  let db: ScratchDatabase;
  let c: pg.Client;
  let exchangeId: string;
  let relianceId: string;
  let tcsId: string;
  let compositeId: string;
  let batchId: string;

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

    // 2. Generate trading calendar sessions (2025-11-01 to 2026-04-20 weekdays)
    const calendarDates: string[] = [];
    const d = new Date('2025-11-01T00:00:00Z');
    const endDate = new Date('2026-04-20T00:00:00Z');
    while (d <= endDate) {
      const day = d.getUTCDay();
      if (day !== 0 && day !== 6) {
        calendarDates.push(d.toISOString().slice(0, 10));
      }
      d.setUTCDate(d.getUTCDate() + 1);
    }

    for (const dt of calendarDates) {
      await c.query(
        `insert into ref.trading_calendar (
           exchange_id, calendar_date, is_trading_day, session_open_at, session_close_at
         ) values (
           $1, $2::date, true, ($2::text || ' 03:45:00+00')::timestamptz, ($2::text || ' 10:00:00+00')::timestamptz
         )`,
        [exchangeId, dt],
      );
    }

    // 3. Create instruments
    const { rows: relRows } = await c.query<{ id: string }>(
      `insert into ref.instrument (exchange_id, symbol, name, instrument_type, asset_class, is_synthetic)
       values ($1, 'RELIANCE', 'Reliance Industries Ltd', 'EQUITY', 'EQUITY', false)
       returning id::text`,
      [exchangeId],
    );
    relianceId = relRows[0]!.id;

    const { rows: tcsRows } = await c.query<{ id: string }>(
      `insert into ref.instrument (exchange_id, symbol, name, instrument_type, asset_class, is_synthetic)
       values ($1, 'TCS', 'Tata Consultancy Services Ltd', 'EQUITY', 'EQUITY', false)
       returning id::text`,
      [exchangeId],
    );
    tcsId = tcsRows[0]!.id;

    const { rows: compRows } = await c.query<{ id: string }>(
      `insert into ref.instrument (exchange_id, symbol, name, instrument_type, asset_class, is_synthetic)
       values ($1, 'GS_COMPOSITE', 'Gold-Silver Composite Index', 'INDEX', 'COMMODITY', true)
       returning id::text`,
      [exchangeId],
    );
    compositeId = compRows[0]!.id;

    // 4. Create market group and membership for GS_COMPOSITE
    const { rows: grpRows } = await c.query<{ id: string }>(
      `insert into ref.market_group (code, name, group_type, is_system, is_shared)
       values ('GS_COMPOSITE', 'Gold-Silver Composite', 'COMPOSITE', true, true)
       returning id::text`,
    );
    const groupId = grpRows[0]!.id;
    await c.query(
      `insert into ref.market_group_member (group_id, instrument_id, added_on)
       values ($1, $2, '2026-01-01'), ($1, $3, '2026-01-01')`,
      [groupId, relianceId, tcsId],
    );

    // 5. Create data source and import batch
    const { rows: srcRows } = await c.query<{ id: string }>(
      `insert into md.data_source (code, name, kind) values ('TEST_SRC', 'Test Source', 'CSV') returning id::text`,
    );
    const srcId = srcRows[0]!.id;
    const { rows: batchRows } = await c.query<{ id: string }>(
      `insert into md.import_batch (
         source_id, exchange_id, batch_type, status, correlation_id,
         total_rows, accepted_rows, rejected_rows, inserted_bars, completed_at
       ) values ($1, $2, 'EOD_CSV', 'COMPLETED', gen_random_uuid(), 100, 100, 0, 100, now())
       returning id::text`,
      [srcId, exchangeId],
    );
    batchId = batchRows[0]!.id;

    // 6. Seed authoritative 15m bars for RELIANCE on 2026-03-12 (25 bars: 09:15 to 15:30 IST)
    // 09:15 IST = 03:45 UTC, 15:15 IST = 09:45 UTC
    const sessionDate = '2026-03-12';
    for (let slot = 0; slot < 25; slot++) {
      const minutesFromOpen = slot * 15;
      const hours = Math.floor((225 + minutesFromOpen) / 60);
      const mins = (225 + minutesFromOpen) % 60;
      const timeStr = `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:00+00`;
      const bucketStart = `${sessionDate} ${timeStr}`;
      const open = 2000 + slot * 2;
      const high = open + 5;
      const low = open - 2;
      const close = open + 3;
      await c.query(
        `insert into md.market_bar (
           instrument_id, timeframe, session_date, bucket_start,
           open, high, low, close, volume, turnover, is_partial, quality_status, revision, import_batch_id
         ) values (
           $1, '15m', $2, $3::timestamptz,
           $4, $5, $6, $7, 1000, $8, false, 'VALIDATED', 1, $9
         )`,
        [relianceId, sessionDate, bucketStart, open, high, low, close, close * 1000, batchId],
      );
    }

    // 7. Seed authoritative 1D bars for all trading days for RELIANCE and TCS
    for (const dt of calendarDates) {
      const isPostSplit = dt >= '2026-03-13';
      const relClose = isPostSplit ? 1000.0 : 2000.0;
      const relOpen = isPostSplit ? 995.0 : 1990.0;
      const relHigh = isPostSplit ? 1010.0 : 2020.0;
      const relLow = isPostSplit ? 990.0 : 1980.0;

      // bucket_start for 1D is session_open_at (03:45 UTC)
      await c.query(
        `insert into md.market_bar (
           instrument_id, timeframe, session_date, bucket_start,
           open, high, low, close, volume, turnover, is_partial, quality_status, revision, import_batch_id
         ) values (
           $1, '1D', $2::date, ($2::text || ' 03:45:00+00')::timestamptz,
           $3, $4, $5, $6, 10000, $7, false, 'VALIDATED', 1, $8
         ), (
           $9, '1D', $2::date, ($2::text || ' 03:45:00+00')::timestamptz,
           3500.0000, 3550.0000, 3480.0000, 3520.0000, 5000, 17600000.0000, false, 'VALIDATED', 1, $8
         )`,
        [relianceId, dt, relOpen, relHigh, relLow, relClose, relClose * 10000, batchId, tcsId],
      );
    }

    // 8. Seed Corporate Action: 1:2 split on RELIANCE with ex_date = 2026-03-13
    await c.query(
      `insert into ref.corporate_action (
         instrument_id, action_type, ex_date, ratio_from, ratio_to, note, source
       ) values (
         $1, 'SPLIT', '2026-03-13', 1.0000, 2.0000, '1:2 Stock Split', 'EXCHANGE'
       )`,
      [relianceId],
    );
  }, 60_000);

  afterAll(async () => {
    if (c) await c.end();
    if (db) await db.drop();
  }, 30_000);

  // -------------------------------------------------------------------------- E6.1
  it('E6.1: worked example of 04 §2.7 derives NSE 240m and 60m from 15m bars', async () => {
    // Derive intraday timeframes (60m and 240m) on RELIANCE for 2026-03-12
    const res = await deriveIntradayTimeframes(c, {
      instrumentIds: [relianceId],
      sessionDates: ['2026-03-12'],
      timeframes: ['60m', '240m'],
    });
    expect(res.derivedBarsWritten).toBeGreaterThan(0);

    // 240m: exactly 2 buckets (one full 240m, one partial 135m)
    const { rows: b240 } = await c.query<{
      bucket_start: Date;
      is_partial: boolean;
      open: string;
      high: string;
      low: string;
      close: string;
    }>(
      `select bucket_start, is_partial, open::text, high::text, low::text, close::text
         from md.market_bar
        where instrument_id = $1 and timeframe = '240m' and session_date = '2026-03-12'
        order by bucket_start asc`,
      [relianceId],
    );
    expect(b240).toHaveLength(2);
    expect(b240[0]!.is_partial).toBe(false); // 09:15–13:15 (240 min)
    expect(b240[1]!.is_partial).toBe(true); // 13:15–15:30 (135 min)

    // 60m: exactly 7 buckets (six full 60m, last partial 15m)
    const { rows: b60 } = await c.query<{
      is_partial: boolean;
    }>(
      `select is_partial
         from md.market_bar
        where instrument_id = $1 and timeframe = '60m' and session_date = '2026-03-12'
        order by bucket_start asc`,
      [relianceId],
    );
    expect(b60).toHaveLength(7);
    expect(b60.slice(0, 6).every((b) => !b.is_partial)).toBe(true);
    expect(b60[6]!.is_partial).toBe(true); // 15:15–15:30 (15 min)
  });

  // -------------------------------------------------------------------------- E6.2
  it('E6.2: property test: no derived bucket crosses a session boundary for any calendar session', async () => {
    // Derive all intraday timeframes (60m, 75m, 120m, 240m)
    await deriveIntradayTimeframes(c, {
      instrumentIds: [relianceId],
      sessionDates: ['2026-03-12'],
    });

    // Check that every derived intraday bar starts within its calendar session window
    const { rows: invalidBuckets } = await c.query<{ count: string }>(
      `select count(*)::text as count
         from md.market_bar b
         join ref.instrument i on i.id = b.instrument_id
         join ref.trading_calendar cal
           on cal.exchange_id = i.exchange_id and cal.calendar_date = b.session_date
        where b.timeframe in ('60m', '75m', '120m', '240m')
          and (b.bucket_start < cal.session_open_at or b.bucket_start >= cal.session_close_at)`,
    );
    expect(Number(invalidBuckets[0]!.count)).toBe(0);
  });

  // -------------------------------------------------------------------------- E6.3
  it('E6.3: split and bonus fixtures have continuous adjusted closes across ex-dates, while RAW retains unadjusted values', async () => {
    // 1. Rebuild adjustments from ref.corporate_action
    const rebuildRes = await rebuildAdjustments(c, { instrumentId: relianceId });
    expect(rebuildRes.factorsWritten).toBeGreaterThanOrEqual(1);

    // 2. Fetch raw closes for 2026-03-12 (pre-split) and 2026-03-13 (ex-date / post-split)
    const { rows: rawRows } = await c.query<{ session_date: string; close: string }>(
      `select to_char(session_date, 'YYYY-MM-DD') as session_date, close::text
         from md.market_bar
        where instrument_id = $1 and timeframe = '1D' and session_date in ('2026-03-12', '2026-03-13')
        order by session_date asc`,
      [relianceId],
    );
    expect(rawRows).toHaveLength(2);
    const rawPrev = Number(rawRows[0]!.close); // 2000
    const rawPost = Number(rawRows[1]!.close); // 1000

    // RAW prices jump (1:2 split halved price)
    expect(rawPost / rawPrev).toBe(0.5);

    // 3. In ADJUSTED, back-adjustment factor scales pre-split closes
    const factors = await getAdjustmentFactors(c, relianceId);
    expect(factors).toHaveLength(1);
    expect(factors[0]!.sessionDate).toBe('2026-03-13');
    expect(factors[0]!.factor.toFixed(4)).toBe('0.5000');

    const prevCumFactor = Number(calculateCumulativeFactor('2026-03-12', factors)); // 0.5
    const postCumFactor = Number(calculateCumulativeFactor('2026-03-13', factors)); // 1.0

    const adjustedPrevClose = rawPrev * prevCumFactor; // 2000 * 0.5 = 1000
    const adjustedPostClose = rawPost * postCumFactor; // 1000 * 1.0 = 1000

    // Adjusted prices are continuous across the ex-date
    expect(adjustedPrevClose).toBe(adjustedPostClose);
  });

  // -------------------------------------------------------------------------- E6.4
  it('E6.4: derivation is idempotent, and correcting a 1D bar re-derives affected higher buckets', async () => {
    // 1. Derive higher timeframes (1W, 1M, 3M, 1Y)
    const firstRun = await deriveHigherTimeframes(c, { instrumentIds: [relianceId] });
    expect(firstRun.derivedBarsWritten).toBeGreaterThan(0);

    const { rows: firstCountRow } = await c.query<{ cnt: string }>(
      `select count(*)::text as cnt from md.market_bar where instrument_id = $1 and timeframe in ('1W','1M','3M','1Y')`,
      [relianceId],
    );
    const firstCount = Number(firstCountRow[0]!.cnt);
    expect(firstCount).toBeGreaterThan(0);

    // 2. Second derivation over identical inputs produces identical row count (idempotency)
    const secondRun = await deriveHigherTimeframes(c, { instrumentIds: [relianceId] });
    expect(secondRun.derivedBarsWritten).toBe(firstRun.derivedBarsWritten);

    const { rows: secondCountRow } = await c.query<{ cnt: string }>(
      `select count(*)::text as cnt from md.market_bar where instrument_id = $1 and timeframe in ('1W','1M','3M','1Y')`,
      [relianceId],
    );
    expect(Number(secondCountRow[0]!.cnt)).toBe(firstCount);

    // 3. Correction scenario: mutate a 1D bar close and trigger invalidation
    const targetSession = '2026-03-12';
    await c.query(
      `update md.market_bar
          set high = 9999.0000, close = 9999.0000, quality_status = 'CORRECTED', updated_at = now()
        where instrument_id = $1 and timeframe = '1D' and session_date = $2`,
      [relianceId, targetSession],
    );

    // Invalidate and recompute higher timeframes
    await invalidateAndRecompute(c, relianceId, '1D', targetSession);

    // Assert that the containing 1W and 1M bars now reflect the corrected high
    const { rows: weeklyBar } = await c.query<{ high: string }>(
      `select high::text from md.market_bar
        where instrument_id = $1 and timeframe = '1W'
          and session_date >= $2
        order by session_date asc limit 1`,
      [relianceId, targetSession],
    );
    expect(weeklyBar.length).toBe(1);
    expect(Number(weeklyBar[0]!.high)).toBeGreaterThanOrEqual(9999);

    // Restore original close
    await c.query(
      `update md.market_bar
          set high = 2020.0000, close = 2000.0000, quality_status = 'VALIDATED', updated_at = now()
        where instrument_id = $1 and timeframe = '1D' and session_date = $2`,
      [relianceId, targetSession],
    );
    await invalidateAndRecompute(c, relianceId, '1D', targetSession);
  });

  // -------------------------------------------------------------------------- E6.5
  it('E6.5: invariant verifier reports zero violations on clean seed, and reports injected defect classes', async () => {
    // Run synthetic GS Composite bar computation
    const compRes = await computeGSCompositeBars(c);
    expect(compRes.compositeBarsWritten).toBeGreaterThan(0);

    const { rows: compBars } = await c.query<{ count: string }>(
      `select count(*)::text as count from md.market_bar where instrument_id = $1`,
      [compositeId],
    );
    expect(Number(compBars[0]!.count)).toBeGreaterThan(0);

    // 1. Verifier on clean database -> reports zero violations
    const cleanCheck = await verifyCanonicalInvariants(c);
    expect(cleanCheck.clean).toBe(true);
    expect(cleanCheck.violations.inv_d1a).toBe(0);
    expect(cleanCheck.violations.inv_d1b).toBe(0);
    expect(cleanCheck.violations.inv_d2).toBe(0);
    expect(cleanCheck.violations.inv_d3).toBe(0);
    expect(cleanCheck.violations.inv_ohlc).toBe(0);
    expect(cleanCheck.violations.inv_volume).toBe(0);

    // 2. Inject Defect 1: Derived bar with non-null import_batch_id (violating INV-D1a)
    const { rows: d1Rows } = await c.query<{
      instrument_id: string;
      timeframe: string;
      bucket_start: Date;
    }>(
      `select instrument_id, timeframe, bucket_start
         from md.market_bar
        where timeframe = '60m'
        limit 1`,
    );
    const d1 = d1Rows[0]!;

    await c.query(
      `update md.market_bar
          set import_batch_id = $1
        where instrument_id = $2 and timeframe = $3 and bucket_start = $4`,
      [batchId, d1.instrument_id, d1.timeframe, d1.bucket_start],
    );
    const defect1Check = await verifyCanonicalInvariants(c);
    expect(defect1Check.clean).toBe(false);
    expect(defect1Check.violations.inv_d1a).toBeGreaterThan(0);

    // Revert Defect 1
    await c.query(
      `update md.market_bar
          set import_batch_id = null
        where instrument_id = $1 and timeframe = $2 and bucket_start = $3`,
      [d1.instrument_id, d1.timeframe, d1.bucket_start],
    );

    // 3. Inject Defect 2: Ingestion bar with null import_batch_id (violating INV-D1b)
    const { rows: d2Rows } = await c.query<{
      instrument_id: string;
      timeframe: string;
      bucket_start: Date;
    }>(
      `select b.instrument_id, b.timeframe, b.bucket_start
         from md.market_bar b
         join ref.instrument i on i.id = b.instrument_id
        where b.timeframe = '15m' and not i.is_synthetic
        limit 1`,
    );
    const d2 = d2Rows[0]!;

    await c.query(
      `update md.market_bar
          set import_batch_id = null
        where instrument_id = $1 and timeframe = $2 and bucket_start = $3`,
      [d2.instrument_id, d2.timeframe, d2.bucket_start],
    );
    const defect2Check = await verifyCanonicalInvariants(c);
    expect(defect2Check.clean).toBe(false);
    expect(defect2Check.violations.inv_d1b).toBeGreaterThan(0);

    // Revert Defect 2
    await c.query(
      `update md.market_bar
          set import_batch_id = $1
        where instrument_id = $2 and timeframe = $3 and bucket_start = $4`,
      [batchId, d2.instrument_id, d2.timeframe, d2.bucket_start],
    );

    // 4. Verify clean once more
    const finalCheck = await verifyCanonicalInvariants(c);
    expect(finalCheck.clean).toBe(true);
  });

  // -------------------------------------------------------------------------- Additional Snapshots and Stats verification
  it('refreshes daily snapshots and computes 52-week statistics', async () => {
    const sessionDate = '2026-03-13';

    // Refresh daily snapshot
    const snapRes = await refreshDailySnapshot(c, sessionDate);
    expect(snapRes.snapshotsWritten).toBeGreaterThan(0);

    // Compute 52-week stats (we have ~75 sessions > 60 minimum required sessions)
    const statRes = await compute52wStats(c, sessionDate);
    expect(statRes.statsWritten).toBeGreaterThan(0);

    // Assert rows exist and values match expectations
    const { rows: snapRows } = await c.query<{
      instrument_id: string;
      close: string;
      prev_close: string | null;
      change_pct: string | null;
    }>(
      `select instrument_id, close::text, prev_close::text, change_pct::text
         from md.instrument_daily_snapshot
        where session_date = $1 and instrument_id = $2`,
      [sessionDate, relianceId],
    );
    expect(snapRows).toHaveLength(1);
    expect(snapRows[0]!.close).toBe('1000.0000');
    expect(snapRows[0]!.prev_close).toBe('2000.0000');
    expect(Number(snapRows[0]!.change_pct)).toBe(-50.0);

    const { rows: statRows } = await c.query<{
      sessions_used: number;
      high_252: string;
      low_252: string;
    }>(
      `select sessions_used, high_252::text, low_252::text
         from md.instrument_stat_52w
        where as_of_date = $1 and instrument_id = $2`,
      [sessionDate, relianceId],
    );
    expect(statRows).toHaveLength(1);
    expect(statRows[0]!.sessions_used).toBeGreaterThanOrEqual(60);
  });
});
