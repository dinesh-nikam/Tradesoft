import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import {
  migrate,
  computeRenkoForInstrument,
  computeRenkoParamsHash,
  getWatermark,
  verifyCanonicalInvariants,
} from '../src/index.ts';

const adminUrl = testDatabaseUrl();

describe.skipIf(!adminUrl)('Phase 8: Renko database integration (E8.4)', { timeout: 120_000 }, () => {
  let db: ScratchDatabase;
  let c: pg.Client;
  let exchangeId: string;
  let instrumentId: string;
  let groupId: string;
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

    // 2. Generate 40 weekday trading calendar sessions
    const d = new Date('2025-10-01T00:00:00Z');
    while (calendarDates.length < 40) {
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

    // 3. Create instrument
    const { rows: instRows } = await c.query<{ id: string }>(
      `insert into ref.instrument (
         exchange_id, symbol, name, instrument_type, asset_class, tick_size, lot_size, status, is_synthetic
       ) values (
         $1, 'INFY', 'Infosys Ltd', 'EQUITY', 'EQUITY', 0.05, 1, 'ACTIVE', false
       ) returning id::text`,
      [exchangeId],
    );
    instrumentId = instRows[0]!.id;

    // 4. Create market group and membership for downstream breadth invalidation testing
    const { rows: groupRows } = await c.query<{ id: string }>(
      `insert into ref.market_group (
         code, name, group_type
       ) values (
         'NIFTYIT', 'Nifty IT Index', 'CUSTOM'
       ) returning id::text`,
    );
    groupId = groupRows[0]!.id;

    await c.query(
      `insert into ref.market_group_member (group_id, instrument_id, added_on)
       values ($1, $2, '2025-01-01')`,
      [groupId, instrumentId],
    );

    // 5. Create data source and import batch
    const { rows: srcRows } = await c.query<{ id: string }>(
      `insert into md.data_source (code, name, kind)
       values ('TEST_EOD', 'Test EOD', 'CSV')
       returning id::text`,
    );
    const srcId = srcRows[0]!.id;

    const { rows: batchRows } = await c.query<{ id: string }>(
      `insert into md.import_batch (
         source_id, exchange_id, batch_type, status, correlation_id,
         total_rows, accepted_rows, rejected_rows, inserted_bars, completed_at
       ) values (
         $1, $2, 'EOD_CSV', 'COMPLETED', gen_random_uuid(),
         30, 30, 0, 30, now()
       ) returning id::text`,
      [srcId, exchangeId],
    );
    batchId = batchRows[0]!.id;

    // 6. Insert 30 initial 1D bars (a rising and then falling wave)
    const bStarts: string[] = [];
    const bDates: string[] = [];
    const opens: number[] = [];
    const highs: number[] = [];
    const lows: number[] = [];
    const closes: number[] = [];
    const vols: number[] = [];

    // Prices start at 1000 and move upward to ~1100 then down to ~1050
    let price = 1000;
    for (let i = 0; i < 30; i++) {
      const dt = calendarDates[i]!;
      bStarts.push(`${dt}T03:45:00.000Z`);
      bDates.push(dt);
      const delta = i < 18 ? 6 : -5;
      const open = price;
      const close = price + delta;
      const high = Math.max(open, close) + 2;
      const low = Math.min(open, close) - 2;
      price = close;

      opens.push(open);
      highs.push(high);
      lows.push(low);
      closes.push(close);
      vols.push(100_000 + i * 1_000);
    }

    await c.query(
      `insert into md.market_bar (
         instrument_id, timeframe, bucket_start, session_date,
         open, high, low, close, volume, is_partial, quality_status, import_batch_id
       )
       select $1, '1D', b_start::timestamptz, s_date::date,
              o, h, l, c, v, false, 'VALIDATED', $8
         from unnest(
           $2::text[], $3::text[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[], $9::bigint[]
         ) as t(b_start, s_date, o, h, l, c, v)`,
      [instrumentId, bStarts, bDates, opens, highs, lows, closes, batchId, vols],
    );
  });

  afterAll(async () => {
    if (c) await c.end();
    if (db) await db.drop();
  });

  it('computes initial Renko brick set and advances watermark', async () => {
    const res = await computeRenkoForInstrument(c, {
      instrumentId,
      sourceTimeframe: '1D',
      brickPct: 1,
      reversalBricks: 2,
      priceSource: 'CLOSE',
    });

    expect(res.rebuilt).toBe(true);
    expect(res.revision).toBe(1);
    expect(res.brickCount).toBeGreaterThan(0);
    expect(res.bricksEmitted).toBe(res.brickCount);

    // Verify header in an.renko_brick_set
    const { rows: headerRows } = await c.query<{
      brick_count: number;
      revision: number;
      brick_size_abs: string;
      anchor_price: string;
      last_brick_close: string;
    }>(
      `select brick_count, revision, brick_size_abs::text, anchor_price::text, last_brick_close::text
         from an.renko_brick_set
        where id = $1`,
      [res.brickSetId],
    );
    expect(headerRows).toHaveLength(1);
    expect(headerRows[0]!.brick_count).toBe(res.brickCount);
    expect(headerRows[0]!.revision).toBe(1);
    expect(Number(headerRows[0]!.anchor_price)).toBe(1006);
    expect(Number(headerRows[0]!.brick_size_abs)).toBe(10.05); // 1006 * 1% = 10.06 -> rounded to 0.05 tick is 10.05

    // Verify bricks in an.renko_brick
    const { rows: bricks } = await c.query<{
      seq: string | number;
      direction: string;
      open: string;
      high: string;
      low: string;
      close: string;
      is_reversal: boolean;
    }>(
      `select seq, direction, open::text, high::text, low::text, close::text, is_reversal
         from an.renko_brick
        where brick_set_id = $1
        order by seq asc`,
      [res.brickSetId],
    );

    expect(bricks.length).toBe(res.brickCount);
    // Sequence is 1..n contiguous
    bricks.forEach((b, idx) => {
      expect(Number(b.seq)).toBe(idx + 1);
      const o = Number(b.open);
      const h = Number(b.high);
      const l = Number(b.low);
      const cl = Number(b.close);
      expect(h).toBe(Math.max(o, cl));
      expect(l).toBe(Math.min(o, cl));
      expect(Math.abs(cl - o)).toBeCloseTo(10.05, 2);
    });

    // Check watermark
    const hash = computeRenkoParamsHash(1, 2, 'CLOSE');
    const wm = await getWatermark(c, instrumentId, '1D', 'RENKO', hash);
    expect(wm).not.toBeNull();
  });

  it('incrementally appends new bricks when a new session bar arrives', async () => {
    // Insert session 31 bar with a jump to trigger at least 1 up brick
    const dt = calendarDates[30]!;
    await c.query(
      `insert into md.market_bar (
         instrument_id, timeframe, bucket_start, session_date,
         open, high, low, close, volume, is_partial, quality_status, import_batch_id
       ) values (
         $1, '1D', ($2 || 'T03:45:00.000Z')::timestamptz, $2::date,
         1050, 1080, 1045, 1080, 150000, false, 'VALIDATED', $3
       )`,
      [instrumentId, dt, batchId],
    );

    const prevHeader = (
      await c.query<{ id: string; brick_count: number; revision: number }>(
        `select id, brick_count, revision from an.renko_brick_set where instrument_id = $1`,
        [instrumentId],
      )
    ).rows[0]!;

    const res = await computeRenkoForInstrument(c, {
      instrumentId,
      sourceTimeframe: '1D',
      brickPct: 1,
      reversalBricks: 2,
      priceSource: 'CLOSE',
    });

    expect(res.rebuilt).toBe(false);
    expect(res.revision).toBe(prevHeader.revision);
    expect(res.brickCount).toBeGreaterThanOrEqual(prevHeader.brick_count);

    // Verify sequential integrity
    const { rows: latestBricks } = await c.query<{ seq: string | number }>(
      `select seq from an.renko_brick where brick_set_id = $1 order by seq asc`,
      [prevHeader.id],
    );
    latestBricks.forEach((b, idx) => {
      expect(Number(b.seq)).toBe(idx + 1);
    });
  });

  it('E8.4: rebuilds series and invalidates downstream breadth when a historical bar is corrected', async () => {
    // 1. Plant a breadth snapshot row on session 5 for this market group
    const affectedDate = calendarDates[5]!;
    await c.query(
      `insert into an.breadth_snapshot (
         group_id, timeframe, brick_pct, session_date,
         total_members, eligible_members, positive_bricks, negative_bricks, unchanged_bricks,
         positive_pct
       ) values (
         $1, '1D', 1.0000, $2::date,
         1, 1, 1, 0, 0, 100.0000
       ) on conflict (group_id, timeframe, brick_pct, session_date) do nothing`,
      [groupId, affectedDate],
    );

    // Verify breadth snapshot exists
    const { rowCount: beforeCount } = await c.query(
      `select 1 from an.breadth_snapshot where group_id = $1 and session_date = $2::date`,
      [groupId, affectedDate],
    );
    expect(beforeCount).toBe(1);

    // 2. Mark bar on session 5 as CORRECTED with new close
    await c.query(
      `update md.market_bar
          set quality_status = 'CORRECTED',
              close = close + 25,
              high = high + 25,
              updated_at = now()
        where instrument_id = $1 and timeframe = '1D' and session_date = $2::date`,
      [instrumentId, affectedDate],
    );

    // 3. Run computeRenkoForInstrument
    const res = await computeRenkoForInstrument(c, {
      instrumentId,
      sourceTimeframe: '1D',
      brickPct: 1,
      reversalBricks: 2,
      priceSource: 'CLOSE',
    });

    expect(res.rebuilt).toBe(true);
    expect(res.revision).toBe(2);

    // 4. Invalidation check: downstream breadth snapshot for session_date >= affectedDate must be removed
    const { rowCount: afterCount } = await c.query(
      `select 1 from an.breadth_snapshot where group_id = $1 and session_date >= $2::date`,
      [groupId, affectedDate],
    );
    expect(afterCount).toBe(0);
  });

  it('forceRebuild=true forces complete rebuild and increments revision', async () => {
    const res = await computeRenkoForInstrument(c, {
      instrumentId,
      sourceTimeframe: '1D',
      brickPct: 1,
      reversalBricks: 2,
      priceSource: 'CLOSE',
      forceRebuild: true,
    });

    expect(res.rebuilt).toBe(true);
    expect(res.revision).toBe(3);
  });

  it('INV-D4: asserts brick_count matches row count and flags mismatch on defect', async () => {
    // 1. Invariants should be clean initially
    const check1 = await verifyCanonicalInvariants(c);
    expect(check1.violations.inv_d4).toBe(0);

    // 2. Inject an INV-D4 violation: tamper with brick_count
    await c.query(`update an.renko_brick_set set brick_count = brick_count + 1 where instrument_id = $1`, [
      instrumentId,
    ]);

    const check2 = await verifyCanonicalInvariants(c);
    expect(check2.clean).toBe(false);
    expect(check2.violations.inv_d4).toBe(1);

    // 3. Restore correct brick count
    await c.query(`update an.renko_brick_set set brick_count = brick_count - 1 where instrument_id = $1`, [
      instrumentId,
    ]);

    const check3 = await verifyCanonicalInvariants(c);
    expect(check3.violations.inv_d4).toBe(0);
  });
});
