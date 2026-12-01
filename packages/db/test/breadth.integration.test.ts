import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import {
  migrate,
  computeBreadthForGroup,
  getBreadthSeries,
  getLatestBreadth,
  getSectorPerformance,
  materialiseDynamicGroup,
  resolveDynamicGroup,
  resolveGroup,
} from '../src/index.ts';

const adminUrl = testDatabaseUrl();

describe.skipIf(!adminUrl)('Phase 10: Breadth and Dynamic Groups Integration', { timeout: 120_000 }, () => {
  let db: ScratchDatabase;
  let c: pg.Client;
  let exchangeId: string;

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

    // 2. Create sector
    await c.query(
      `insert into ref.sector (code, name, kind)
       values ('ENERGY', 'Energy', 'SECTOR')`,
    );

    // 3. Insert trading calendar day
    await c.query(
      `insert into ref.trading_calendar (
         exchange_id, calendar_date, is_trading_day, session_open_at, session_close_at
       ) values (
         $1, '2026-03-13', true,
         '2026-03-13T09:15:00+05:30'::timestamptz,
         '2026-03-13T15:30:00+05:30'::timestamptz
       )`,
      [exchangeId],
    );
  }, 180_000);

  afterAll(async () => {
    await c?.end().catch(() => undefined);
    await db?.drop().catch(() => undefined);
  }, 60_000);

  describe('E10.1: Worked example of 04 §6.7 in PostgreSQL', () => {
    it('accurately computes 500 members, 493 eligible, 331 UP, 154 DOWN, 8 unchanged, and SMA5', async () => {
      const sessionDate = '2026-03-13';

      // Create NIFTY500 group
      const { rows: gRows } = await c.query<{ id: string }>(
        `insert into ref.market_group (code, name, group_type, is_dynamic)
         values ('NIFTY500', 'Nifty 500', 'INDEX', false)
         returning id::text`,
      );
      const groupId = gRows[0]!.id;

      // Seed previous 4 breadth snapshots for SMA5:
      // In chronological order: 55.9007, 58.0213, 61.8844, 64.2011
      const prevSnapshots = [
        { date: '2026-03-09', pct: '55.9007' },
        { date: '2026-03-10', pct: '58.0213' },
        { date: '2026-03-11', pct: '61.8844' },
        { date: '2026-03-12', pct: '64.2011' },
      ];
      for (const p of prevSnapshots) {
        await c.query(
          `insert into an.breadth_snapshot
             (group_id, timeframe, brick_pct, session_date, total_members, eligible_members,
              positive_bricks, negative_bricks, unchanged_bricks, positive_pct, sma5_positive_pct)
           values
             ($1, '1D', 1, $2::date, 500, 490, 250, 240, 0, $3, null)`,
          [groupId, p.date, p.pct],
        );
      }

      // Generate 500 instruments
      const instrumentIds: string[] = [];
      for (let i = 0; i < 500; i++) {
        const { rows: iRows } = await c.query<{ id: string }>(
          `insert into ref.instrument (
             exchange_id, symbol, name, instrument_type, asset_class, status, tick_size, lot_size
           ) values (
             $1, $2, $3, 'EQUITY', 'EQUITY', 'ACTIVE', 0.05, 1
           ) returning id::text`,
          [exchangeId, `SYM_${i}`, `Symbol ${i}`],
        );
        const id = iRows[0]!.id;
        instrumentIds.push(id);

        // Add to market group
        await c.query(
          `insert into ref.market_group_member (group_id, instrument_id, added_on)
           values ($1, $2, '2026-01-01')`,
          [groupId, id],
        );
      }

      // Configure member properties according to worked example (04 §6.7):
      // 0..330 (331): UP brick today
      // 331..484 (154): DOWN brick today
      // 485..492 (8): Brick from earlier session (2026-03-10), traded today, valid
      // 493..496 (4): Halted / no 1D bar
      // 497 (1): Quarantined bar
      // 498..499 (2): No brick set yet (newly included, insufficient history)

      for (let i = 0; i < 500; i++) {
        const id = instrumentIds[i]!;

        // 1D market bar (traded today) for all except the 4 halted instruments (493..496)
        const isHalted = i >= 493 && i <= 496;
        const isQuarantined = i === 497;

        if (!isHalted) {
          await c.query(
            `insert into md.market_bar (
               instrument_id, timeframe, bucket_start, session_date,
               open, high, low, close, volume, quality_status, is_partial
             ) values (
               $1, '1D', '2026-03-13T09:15:00+05:30'::timestamptz, '2026-03-13',
               100, 110, 95, 105, 1000, $2, false
             )`,
            [id, isQuarantined ? 'QUARANTINED' : 'VALIDATED'],
          );
        }

        // Renko brick set for all except the 2 without brick set (498..499)
        const hasNoBrickSet = i >= 498;
        if (!hasNoBrickSet) {
          const { rows: setRows } = await c.query<{ id: string }>(
            `insert into an.renko_brick_set (
               instrument_id, source_timeframe, brick_pct, reversal_bricks, price_source, brick_size_abs, anchor_price, anchor_bucket
             ) values ($1, '1D', 1, 2, 'CLOSE', 1.0, 100.0, '2026-03-13T09:15:00+05:30'::timestamptz) returning id::text`,
            [id],
          );
          const setId = setRows[0]!.id;

          let brickDir: 'UP' | 'DOWN' = 'UP';
          let brickDate = sessionDate;

          if (i < 331) {
            brickDir = 'UP';
            brickDate = sessionDate;
          } else if (i < 485) {
            brickDir = 'DOWN';
            brickDate = sessionDate;
          } else if (i < 493) {
            // 8 unchanged: latest brick is from earlier session
            brickDir = i % 2 === 0 ? 'UP' : 'DOWN';
            brickDate = '2026-03-10';
          }

          await c.query(
            `insert into an.renko_brick (
               brick_set_id, seq, direction, open, high, low, close, brick_size,
               source_bucket_start, source_session_date
             ) values (
               $1, 1, $2, 100, 101, 100, 101, 1,
               '2026-03-13T09:15:00+05:30'::timestamptz, $3::date
             )`,
            [setId, brickDir, brickDate],
          );
        }
      }

      // Compute breadth in DB
      const result = await computeBreadthForGroup(c, {
        groupId,
        timeframe: '1D',
        brickPct: 1,
        sessionDate,
      });

      expect(result.totalMembers).toBe(500);
      expect(result.eligibleMembers).toBe(493);
      expect(result.positiveBricks).toBe(331);
      expect(result.negativeBricks).toBe(154);
      expect(result.unchangedBricks).toBe(8);
      expect(result.positivePct).toBe('67.1400');
      expect(result.sma5PositivePct).toBe('61.4295');

      // Verify row in an.breadth_snapshot
      const { rows: snapRows } = await c.query<{
        total_members: number;
        eligible_members: number;
        positive_bricks: number;
        negative_bricks: number;
        unchanged_bricks: number;
        positive_pct: string;
        sma5_positive_pct: string;
      }>(
        `select total_members, eligible_members, positive_bricks, negative_bricks,
                unchanged_bricks, positive_pct::text, sma5_positive_pct::text
           from an.breadth_snapshot
          where group_id = $1 and timeframe = '1D' and brick_pct = 1 and session_date = $2::date`,
        [groupId, sessionDate],
      );

      expect(snapRows).toHaveLength(1);
      const row = snapRows[0]!;
      expect(row.total_members).toBe(500);
      expect(row.eligible_members).toBe(493);
      expect(row.positive_bricks).toBe(331);
      expect(row.negative_bricks).toBe(154);
      expect(row.unchanged_bricks).toBe(8);
      expect(Number(row.positive_pct).toFixed(4)).toBe('67.1400');
      expect(Number(row.sma5_positive_pct).toFixed(4)).toBe('61.4295');
    });
  });

  describe('E10.2: Eligibility edge cases in PostgreSQL', () => {
    it('verifies each individual eligibility condition isolates non-compliant members', async () => {
      const sessionDate = '2026-03-13';

      // Create group
      const { rows: gRows } = await c.query<{ id: string }>(
        `insert into ref.market_group (code, name, group_type)
         values ('TEST_EDGE', 'Test Edge Cases', 'CUSTOM')
         returning id::text`,
      );
      const groupId = gRows[0]!.id;

      // Helper to add an instrument
      async function createTestInstrument(
        symbol: string,
        status = 'ACTIVE',
        delistingDate: string | null = null,
      ) {
        const { rows } = await c.query<{ id: string }>(
          `insert into ref.instrument (
             exchange_id, symbol, name, instrument_type, asset_class, status, tick_size, lot_size, delisting_date
           ) values (
             $1, $2, $2, 'EQUITY', 'EQUITY', $3, 0.05, 1, $4::date
           ) returning id::text`,
          [exchangeId, symbol, status, delistingDate],
        );
        return rows[0]!.id;
      }

      // Member 1: ACTIVE, traded, has UP brick (eligible)
      const id1 = await createTestInstrument('SYM_OK');
      await c.query(
        `insert into ref.market_group_member (group_id, instrument_id, added_on) values ($1, $2, '2026-01-01')`,
        [groupId, id1],
      );
      await c.query(
        `insert into md.market_bar (instrument_id, timeframe, bucket_start, session_date, open, high, low, close, volume, is_partial)
                     values ($1, '1D', '2026-03-13T09:15:00+05:30'::timestamptz, '2026-03-13', 100, 110, 95, 105, 1000, false)`,
        [id1],
      );
      const { rows: s1 } = await c.query<{ id: string }>(
        `insert into an.renko_brick_set (
           instrument_id, source_timeframe, brick_pct, reversal_bricks, price_source, brick_size_abs, anchor_price, anchor_bucket
         ) values ($1, '1D', 1, 2, 'CLOSE', 1.0, 100.0, '2026-03-13T09:15:00+05:30'::timestamptz) returning id::text`,
        [id1],
      );
      await c.query(
        `insert into an.renko_brick (brick_set_id, seq, direction, open, high, low, close, brick_size, source_bucket_start, source_session_date)
                     values ($1, 1, 'UP', 100, 101, 100, 101, 1, '2026-03-13T09:15:00+05:30'::timestamptz, '2026-03-13')`,
        [s1[0]!.id],
      );

      // Member 2: SUSPENDED (ineligible)
      const idSuspended = await createTestInstrument('SYM_SUSP', 'SUSPENDED');
      await c.query(
        `insert into ref.market_group_member (group_id, instrument_id, added_on) values ($1, $2, '2026-01-01')`,
        [groupId, idSuspended],
      );

      // Member 3: DELISTED (ineligible)
      const idDelisted = await createTestInstrument('SYM_DELIST', 'DELISTED', '2026-03-01');
      await c.query(
        `insert into ref.market_group_member (group_id, instrument_id, added_on) values ($1, $2, '2026-01-01')`,
        [groupId, idDelisted],
      );

      // Member 4: Member joining mid-window in future (added_on > sessionDate)
      const idFuture = await createTestInstrument('SYM_FUTURE');
      await c.query(
        `insert into ref.market_group_member (group_id, instrument_id, added_on) values ($1, $2, '2026-03-20')`,
        [groupId, idFuture],
      );

      // Member 5: Member removed before sessionDate (removed_on <= sessionDate)
      const idPast = await createTestInstrument('SYM_PAST');
      await c.query(
        `insert into ref.market_group_member (group_id, instrument_id, added_on, removed_on) values ($1, $2, '2026-01-01', '2026-03-10')`,
        [groupId, idPast],
      );

      // Member 6: Halted / no bar today
      const idHalted = await createTestInstrument('SYM_HALT');
      await c.query(
        `insert into ref.market_group_member (group_id, instrument_id, added_on) values ($1, $2, '2026-01-01')`,
        [groupId, idHalted],
      );
      const { rows: sHalt } = await c.query<{ id: string }>(
        `insert into an.renko_brick_set (
           instrument_id, source_timeframe, brick_pct, reversal_bricks, price_source, brick_size_abs, anchor_price, anchor_bucket
         ) values ($1, '1D', 1, 2, 'CLOSE', 1.0, 100.0, '2026-03-13T09:15:00+05:30'::timestamptz) returning id::text`,
        [idHalted],
      );
      await c.query(
        `insert into an.renko_brick (brick_set_id, seq, direction, open, high, low, close, brick_size, source_bucket_start, source_session_date)
                     values ($1, 1, 'UP', 100, 101, 100, 101, 1, '2026-03-13T09:15:00+05:30'::timestamptz, '2026-03-13')`,
        [sHalt[0]!.id],
      );

      // Member 7: Quarantined bar
      const idQuar = await createTestInstrument('SYM_QUAR');
      await c.query(
        `insert into ref.market_group_member (group_id, instrument_id, added_on) values ($1, $2, '2026-01-01')`,
        [groupId, idQuar],
      );
      await c.query(
        `insert into md.market_bar (instrument_id, timeframe, bucket_start, session_date, open, high, low, close, volume, quality_status, is_partial)
                     values ($1, '1D', '2026-03-13T09:15:00+05:30'::timestamptz, '2026-03-13', 100, 110, 95, 105, 1000, 'QUARANTINED', false)`,
        [idQuar],
      );

      // Compute breadth
      const point = await computeBreadthForGroup(c, {
        groupId,
        timeframe: '1D',
        brickPct: 1,
        sessionDate,
      });

      // Active members on session_date = SYM_OK, SYM_SUSP, SYM_DELIST, SYM_HALT, SYM_QUAR = 5
      // Eligible members passing all 5 checks = exactly SYM_OK = 1
      expect(point.totalMembers).toBe(5);
      expect(point.eligibleMembers).toBe(1);
      expect(point.positiveBricks).toBe(1);
      expect(point.negativeBricks).toBe(0);
      expect(point.unchangedBricks).toBe(0);
      expect(point.positivePct).toBe('100.0000');
    });
  });

  describe('E10.3: Dynamic group reproducibility and effective date visibility', () => {
    it('produces identical members when resolved/materialised twice on same date, and changes take effect strictly on asOfDate', async () => {
      // 1. Create a dynamic group with rule: EQUITY instruments on NSE
      const dynamicRule = {
        combinator: 'AND' as const,
        predicates: [
          { type: 'EXCHANGE' as const, exchange: 'NSE' },
          { type: 'INSTRUMENT_TYPE' as const, instrumentType: 'EQUITY' as const },
          { type: 'STATUS' as const, status: 'ACTIVE' as const },
        ],
      };

      const { rows: gRows } = await c.query<{ id: string }>(
        `insert into ref.market_group (code, name, group_type, is_dynamic, dynamic_rule)
         values ('DYN_NSE_EQ', 'Dynamic NSE Equity', 'CUSTOM', true, $1::jsonb)
         returning id::text`,
        [JSON.stringify(dynamicRule)],
      );
      const groupId = gRows[0]!.id;

      const date1 = '2026-03-10';
      const date2 = '2026-03-13';

      // 2. Resolve twice on date1
      const res1 = await resolveDynamicGroup(c, groupId, date1);
      const res2 = await resolveDynamicGroup(c, groupId, date1);

      expect(res1).toEqual(res2);
      expect(res1.length).toBeGreaterThan(0);

      // 3. Materialise on date1
      const mat1 = await materialiseDynamicGroup(c, groupId, date1);
      expect(mat1.total).toBe(res1.length);
      expect(mat1.added).toBe(res1.length);

      // Materialise AGAIN on date1 (idempotency check)
      const mat1Repeat = await materialiseDynamicGroup(c, groupId, date1);
      expect(mat1Repeat.total).toBe(res1.length);
      expect(mat1Repeat.added).toBe(0);
      expect(mat1Repeat.removed).toBe(0);

      // Check resolved members via resolveGroup
      const membersDate1 = await resolveGroup(c, groupId, date1);
      expect(membersDate1.sort()).toEqual(res1.sort());

      // 4. Now modify an instrument on date2: delist one of the members as of date2
      const targetDelistId = res1[0]!;
      await c.query(`update ref.instrument set status = 'SUSPENDED' where id = $1`, [targetDelistId]);

      // Add a new instrument on date2
      const { rows: newInstRows } = await c.query<{ id: string }>(
        `insert into ref.instrument (
           exchange_id, symbol, name, instrument_type, asset_class, status, tick_size, lot_size
         ) values (
           $1, 'NEW_ON_DATE2', 'New on Date 2', 'EQUITY', 'EQUITY', 'ACTIVE', 0.05, 1
         ) returning id::text`,
        [exchangeId],
      );
      const newInstId = newInstRows[0]!.id;

      // Materialise on date2
      const mat2 = await materialiseDynamicGroup(c, groupId, date2);
      expect(mat2.removed).toBe(1); // targetDelistId removed
      expect(mat2.added).toBe(1); // newInstId added

      // 5. CRITICAL: Query membership as of date1 — history is untouched!
      const membersAsOfDate1 = await resolveGroup(c, groupId, date1);
      expect(membersAsOfDate1).toContain(targetDelistId);
      expect(membersAsOfDate1).not.toContain(newInstId);
      expect(membersAsOfDate1.sort()).toEqual(res1.sort());

      // Query membership as of date2 — changes are visible from date2!
      const membersAsOfDate2 = await resolveGroup(c, groupId, date2);
      expect(membersAsOfDate2).not.toContain(targetDelistId);
      expect(membersAsOfDate2).toContain(newInstId);
      expect(membersAsOfDate2.length).toBe(res1.length); // 1 removed, 1 added
    });
  });

  describe('Query APIs & Sector Performance', () => {
    it('retrieves breadth series, latest breadth, and sector performance', async () => {
      const { rows: gRows } = await c.query<{ id: string }>(
        `select id::text as id from ref.market_group where code = 'NIFTY500'`,
      );
      const groupId = gRows[0]!.id;

      // Series
      const series = await getBreadthSeries(c, {
        groupId,
        timeframe: '1D',
        brickPct: 1,
      });

      expect(series.group.code).toBe('NIFTY500');
      expect(series.points.length).toBeGreaterThan(0);
      expect(series.meta.computedAt).toBeDefined();

      // Latest
      const latest = await getLatestBreadth(c, { timeframe: '1D', brickPct: 1 });
      expect(latest.items.length).toBeGreaterThan(0);
      const niftyItem = latest.items.find((i) => i.groupCode === 'NIFTY500');
      expect(niftyItem).toBeDefined();
      expect(niftyItem!.positivePct).toBe('67.1400');

      // Sector performance
      const sectorPerf = await getSectorPerformance(c, '2026-03-13');
      expect(sectorPerf.items).toBeDefined();
    });
  });
});
