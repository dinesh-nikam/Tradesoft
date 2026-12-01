import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import { migrate, computeRSForGroup, getRSMatrix, resolveWindowAnchorDate } from '../src/index.ts';

const adminUrl = testDatabaseUrl();

describe.skipIf(!adminUrl)(
  'Phase 11: Relative Strength (RS) Matrix Integration (04 §7, 08 Phase 11)',
  { timeout: 120_000 },
  () => {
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
       values ('ENERGY', 'Energy', 'SECTOR'),
              ('FINANCE', 'Financial Services', 'SECTOR'),
              ('IT', 'Information Technology', 'SECTOR')`,
      );

      // 3. Insert trading calendar sessions using generate_series (instant batch)
      await c.query(
        `insert into ref.trading_calendar (exchange_id, calendar_date, is_trading_day, session_open_at, session_close_at)
       select $1, d::date,
              extract(isodow from d) < 6 as is_trading,
              case when extract(isodow from d) < 6 then (to_char(d, 'YYYY-MM-DD') || 'T09:15:00+05:30')::timestamptz else null end,
              case when extract(isodow from d) < 6 then (to_char(d, 'YYYY-MM-DD') || 'T15:30:00+05:30')::timestamptz else null end
       from generate_series('2025-08-01'::date, '2026-03-20'::date, '1 day'::interval) d
       on conflict (exchange_id, calendar_date) do nothing`,
        [exchangeId],
      );
    }, 180_000);

    afterAll(async () => {
      await c?.end().catch(() => undefined);
      await db?.drop().catch(() => undefined);
    }, 60_000);

    describe('E11.1: Worked example of 04 §7.7 in PostgreSQL', () => {
      it('computes exact ratio and score for RELIANCE vs NIFTY50 across W = 63', async () => {
        // 1. Create base instrument NIFTY50
        const { rows: baseRows } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('NIFTY50', 'Nifty 50 Index', 'INDEX', 'EQUITY', $1)
         returning id::text`,
          [exchangeId],
        );
        const baseId = baseRows[0]!.id;

        // 2. Create member RELIANCE
        const { rows: memRows } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('RELIANCE', 'Reliance Industries Ltd', 'EQUITY', 'EQUITY', $1)
         returning id::text`,
          [exchangeId],
        );
        const relianceId = memRows[0]!.id;

        // 3. Create group and add RELIANCE
        const { rows: grpRows } = await c.query<{ id: string }>(
          `insert into ref.market_group (code, name, group_type)
         values ('NIFTY500_SAMPLE', 'Nifty 500 Sample', 'INDEX')
         returning id::text`,
        );
        const groupId = grpRows[0]!.id;

        await c.query(
          `insert into ref.market_group_member (group_id, instrument_id, added_on)
         values ($1, $2, '2025-01-01')`,
          [groupId, relianceId],
        );

        // 4. Resolve anchor date 63 trading sessions before 2026-03-13
        const asOfDate = '2026-03-13';
        const anchorDate = await resolveWindowAnchorDate(c, exchangeId, baseId, asOfDate, 63);
        expect(anchorDate).not.toBeNull();

        // 5. Insert 1D bars for NIFTY50 and RELIANCE at anchorDate and asOfDate
        // P_RELIANCE(t) = 2987.40, P_RELIANCE(t-63) = 2741.10
        // P_NIFTY(t) = 24118.75, P_NIFTY(t-63) = 23402.30
        await c.query(
          `insert into md.market_bar (
           instrument_id, timeframe, bucket_start, session_date,
           open, high, low, close, volume, turnover, quality_status
         ) values
         ($1, '1D', ($3 || 'T09:15:00+05:30')::timestamptz, $3::date, 23400.0, 23450.0, 23380.0, 23402.30, 100000, 2340230000, 'VALIDATED'),
         ($1, '1D', ($4 || 'T09:15:00+05:30')::timestamptz, $4::date, 24100.0, 24150.0, 24080.0, 24118.75, 120000, 2894250000, 'VALIDATED'),
         ($2, '1D', ($3 || 'T09:15:00+05:30')::timestamptz, $3::date, 2740.0, 2750.0, 2735.0, 2741.10, 50000, 137055000, 'VALIDATED'),
         ($2, '1D', ($4 || 'T09:15:00+05:30')::timestamptz, $4::date, 2980.0, 2995.0, 2975.0, 2987.40, 60000, 179244000, 'VALIDATED')
         on conflict (instrument_id, timeframe, bucket_start) do update set close = excluded.close`,
          [baseId, relianceId, anchorDate, asOfDate],
        );

        // 6. Compute RS for the group against NIFTY50 for window 63
        const result = await computeRSForGroup(c, groupId, baseId, {
          asOfDate,
          windows: [63],
          priceMode: 'ADJUSTED',
        });

        expect(result.memberCount).toBe(1);
        expect(result.scoredCounts[63]).toBe(1);
        expect(result.snapshotIds[63]).toBeDefined();

        // 7. Verify an.rs_snapshot and an.rs_value rows
        const { rows: values } = await c.query<{
          ratio: string;
          score: string;
          rank: number;
          percentile: string;
          is_leader: boolean;
          is_laggard: boolean;
        }>(
          `select ratio::text, score::text, rank, percentile::text, is_leader, is_laggard
           from an.rs_value
          where snapshot_id = $1 and instrument_id = $2`,
          [result.snapshotIds[63], relianceId],
        );

        expect(values.length).toBe(1);
        const v = values[0]!;

        // From 04 §7.7:
        // Ra = 2987.40 / 2741.10 = 1.089818
        // Rb = 24118.75 / 23402.30 = 1.030615
        // ratio = Ra / Rb = 1.057443
        // score = (ratio - 1) * 100 = 5.7443...
        const ratioNum = parseFloat(v.ratio);
        const scoreNum = parseFloat(v.score);

        expect(ratioNum).toBeCloseTo(1.05744, 4);
        expect(scoreNum).toBeCloseTo(5.744, 2);
        expect(v.rank).toBe(1);
        expect(v.percentile).toBe('1.000000');
        // n = 1: both leader and laggard are false per ck_rs_value_exclusive and 04 §7.5
        expect(v.is_leader).toBe(false);
        expect(v.is_laggard).toBe(false);

        // 8. Test getRSMatrix contract
        const matrix = await getRSMatrix(c, {
          groupId,
          baseInstrumentId: baseId,
          windows: [63],
          asOf: asOfDate,
          priceMode: 'ADJUSTED',
        });

        expect(matrix.memberCount).toBe(1);
        expect(matrix.scoredCount).toBe(1);
        expect(matrix.rows.length).toBe(1);
        expect(matrix.rows[0]!.symbol).toBe('RELIANCE');
        expect(matrix.rows[0]!.ranks['63']).toBe(1);
        expect(matrix.rows[0]!.scores['63']).not.toBeNull();
      });
    });

    describe('E11.2: All 7 supported pairing types of 04 §7.4 with hand-computed expected scores', () => {
      it('verifies Index vs Index, Stock vs Index, Index vs Gold, Index vs GS Composite, Index vs USD-INR, Index vs Bonds, Intra-group', async () => {
        const asOfDate = '2026-03-13';
        const anchorDate = await resolveWindowAnchorDate(c, exchangeId, '', asOfDate, 21);
        expect(anchorDate).not.toBeNull();

        // Create instruments for all 7 pairing types
        // 1. NIFTY50 (Index)
        const { rows: n50 } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('NIFTY50_E11', 'Nifty 50', 'INDEX', 'EQUITY', $1) returning id::text`,
          [exchangeId],
        );
        const n50Id = n50[0]!.id;

        // 2. BANKNIFTY (Index)
        const { rows: bnf } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('BANKNIFTY_E11', 'Bank Nifty', 'INDEX', 'EQUITY', $1) returning id::text`,
          [exchangeId],
        );
        const bnfId = bnf[0]!.id;

        // 3. INFY (Stock)
        const { rows: infy } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('INFY_E11', 'Infosys Ltd', 'EQUITY', 'EQUITY', $1) returning id::text`,
          [exchangeId],
        );
        const infyId = infy[0]!.id;

        // 4. GOLDBEES (Gold ETF proxy)
        const { rows: gold } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('GOLDBEES_E11', 'Nippon India Gold ETF', 'ETF', 'COMMODITY', $1) returning id::text`,
          [exchangeId],
        );
        const goldId = gold[0]!.id;

        // 5. GS_COMPOSITE (Synthetic index, A11)
        const { rows: gs } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id, is_synthetic)
         values ('GS_COMPOSITE_E11', 'GS Composite Synthetic Index', 'INDEX', 'COMMODITY', $1, true) returning id::text`,
          [exchangeId],
        );
        const gsId = gs[0]!.id;

        // 6. USDINR (Currency)
        const { rows: fx } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('USDINR_E11', 'US Dollar / Indian Rupee', 'CURRENCY', 'FX', $1) returning id::text`,
          [exchangeId],
        );
        const fxId = fx[0]!.id;

        // 7. GSEC10Y (Bond ETF proxy)
        const { rows: bond } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('GSEC10Y_E11', '10-Year G-Sec ETF', 'ETF', 'FIXED_INCOME', $1) returning id::text`,
          [exchangeId],
        );
        const bondId = bond[0]!.id;

        // Intra-group stocks: HDFCBANK & ICICIBANK
        const { rows: hdfc } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('HDFCBANK_E11', 'HDFC Bank Ltd', 'EQUITY', 'EQUITY', $1) returning id::text`,
          [exchangeId],
        );
        const hdfcId = hdfc[0]!.id;

        const { rows: icici } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('ICICIBANK_E11', 'ICICI Bank Ltd', 'EQUITY', 'EQUITY', $1) returning id::text`,
          [exchangeId],
        );
        const iciciId = icici[0]!.id;

        // Insert bars with exact known returns:
        // Base NIFTY: anchor = 20000, current = 22000 => Rb = 22000/20000 = 1.10 (+10%)
        // 1. BANKNIFTY: anchor = 40000, current = 48000 => Ra = 1.20 (+20%) => ratio = 1.20 / 1.10 = 1.090909 => score = +9.090909
        // 2. INFY: anchor = 1500, current = 1800 => Ra = 1.20 (+20%) => ratio = 1.20 / 1.10 = 1.090909 => score = +9.090909
        // 3. GOLDBEES: anchor = 50, current = 55 => Ra = 1.10 (+10%)
        //    Index NIFTY vs Gold: Base = GOLDBEES (Rb = 1.10), Member = NIFTY (Ra = 1.10) => ratio = 1.0 => score = 0.000000
        // 4. GS_COMPOSITE: anchor = 1000, current = 1050 => Rb = 1.05 (+5%)
        //    Index NIFTY vs GS Composite: Base = GS (Rb = 1.05), Member = NIFTY (Ra = 1.10) => ratio = 1.10 / 1.05 = 1.047619 => score = +4.761905
        // 5. USDINR: anchor = 80, current = 84 => Rb = 1.05 (+5%)
        //    Index NIFTY vs USD-INR: Base = USDINR (Rb = 1.05), Member = NIFTY (Ra = 1.10) => ratio = 1.047619 => score = +4.761905
        // 6. GSEC10Y: anchor = 100, current = 102 => Rb = 1.02 (+2%)
        //    Index NIFTY vs Bonds: Base = GSEC10Y (Rb = 1.02), Member = NIFTY (Ra = 1.10) => ratio = 1.10 / 1.02 = 1.078431 => score = +7.843137
        // 7. Intra-group stocks: Base = ICICIBANK (anchor = 1000, current = 1200 => Rb = 1.20)
        //    Member = HDFCBANK (anchor = 1500, current = 1650 => Ra = 1.10) => ratio = 1.10 / 1.20 = 0.916667 => score = -8.333333

        const barData = [
          { id: n50Id, anc: 20000, cur: 22000 },
          { id: bnfId, anc: 40000, cur: 48000 },
          { id: infyId, anc: 1500, cur: 1800 },
          { id: goldId, anc: 50, cur: 55 },
          { id: gsId, anc: 1000, cur: 1050 },
          { id: fxId, anc: 80, cur: 84 },
          { id: bondId, anc: 100, cur: 102 },
          { id: hdfcId, anc: 1500, cur: 1650 },
          { id: iciciId, anc: 1000, cur: 1200 },
        ];

        for (const b of barData) {
          await c.query(
            `insert into md.market_bar (
             instrument_id, timeframe, bucket_start, session_date,
             open, high, low, close, volume, turnover, quality_status
           ) values
           ($1, '1D', ($2 || 'T09:15:00+05:30')::timestamptz, $2::date, $3::text::numeric, $3::text::numeric, $3::text::numeric, $3::text::numeric, 1000, ($3::text::numeric * 1000), 'VALIDATED'),
           ($1, '1D', ($4 || 'T09:15:00+05:30')::timestamptz, $4::date, $5::text::numeric, $5::text::numeric, $5::text::numeric, $5::text::numeric, 1000, ($5::text::numeric * 1000), 'VALIDATED')
           on conflict (instrument_id, timeframe, bucket_start) do update set close = excluded.close`,
            [b.id, anchorDate, b.anc, asOfDate, b.cur],
          );
        }

        // Helper to test a pairing: create group, compute, verify score
        async function testPairing(
          code: string,
          memberId: string,
          baseIdToUse: string,
          expectedScore: number,
        ) {
          const { rows: grp } = await c.query<{ id: string }>(
            `insert into ref.market_group (code, name, group_type)
           values ($1, $1, 'CUSTOM') returning id::text`,
            [code],
          );
          const gId = grp[0]!.id;

          await c.query(
            `insert into ref.market_group_member (group_id, instrument_id, added_on)
           values ($1, $2, '2025-01-01')`,
            [gId, memberId],
          );

          const res = await computeRSForGroup(c, gId, baseIdToUse, {
            asOfDate,
            windows: [21],
            priceMode: 'ADJUSTED',
          });

          const snapId = res.snapshotIds[21]!;
          const { rows: vals } = await c.query<{ score: string }>(
            `select score::text from an.rs_value where snapshot_id = $1 and instrument_id = $2`,
            [snapId, memberId],
          );

          expect(vals.length).toBe(1);
          const actualScore = parseFloat(vals[0]!.score);
          expect(actualScore).toBeCloseTo(expectedScore, 4);
        }

        // 1. Index vs Index: BANKNIFTY vs NIFTY50 (+9.090909)
        await testPairing('PAIR_IDX_IDX', bnfId, n50Id, 9.090909);

        // 2. Stock vs Index: INFY vs NIFTY50 (+9.090909)
        await testPairing('PAIR_STK_IDX', infyId, n50Id, 9.090909);

        // 3. Index vs Gold: NIFTY50 vs GOLDBEES (0.000000)
        await testPairing('PAIR_IDX_GOLD', n50Id, goldId, 0.0);

        // 4. Index vs GS Composite: NIFTY50 vs GS_COMPOSITE (+4.761905)
        await testPairing('PAIR_IDX_GS', n50Id, gsId, 4.761905);

        // 5. Index vs USD-INR: NIFTY50 vs USDINR (+4.761905)
        await testPairing('PAIR_IDX_FX', n50Id, fxId, 4.761905);

        // 6. Index vs Bonds: NIFTY50 vs GSEC10Y (+7.843137)
        await testPairing('PAIR_IDX_BOND', n50Id, bondId, 7.843137);

        // 7. Intra-group stocks: HDFCBANK vs ICICIBANK (-8.333333)
        await testPairing('PAIR_INTRA_STOCK', hdfcId, iciciId, -8.333333);
      });
    });

    describe('E11.3: Corporate-action gate of 04 §7.2 enforced', () => {
      it('detects unexplained price discontinuity, emits data-quality finding, and marks insufficient_history rather than laggard', async () => {
        const asOfDate = '2026-03-13';
        const anchorDate = await resolveWindowAnchorDate(c, exchangeId, '', asOfDate, 21);
        expect(anchorDate).not.toBeNull();

        // Base instrument
        const { rows: bRows } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('BASE_E11_3', 'Base E11.3', 'INDEX', 'EQUITY', $1) returning id::text`,
          [exchangeId],
        );
        const baseId = bRows[0]!.id;

        // Legitimate split stock (1:2 split, factor = 0.5)
        const { rows: splitRows } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('SPLIT_STOCK', 'Legitimate Split Stock', 'EQUITY', 'EQUITY', $1) returning id::text`,
          [exchangeId],
        );
        const splitStockId = splitRows[0]!.id;

        // Unexplained drop stock (50% drop, 0 corporate actions recorded)
        const { rows: dropRows } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('UNEXPLAINED_DROP', 'Unexplained Drop Stock', 'EQUITY', 'EQUITY', $1) returning id::text`,
          [exchangeId],
        );
        const dropStockId = dropRows[0]!.id;

        // Normal performing stock
        const { rows: normRows } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('NORMAL_STOCK', 'Normal Stock', 'EQUITY', 'EQUITY', $1) returning id::text`,
          [exchangeId],
        );
        const normalStockId = normRows[0]!.id;

        // Record legitimate 1:2 split for SPLIT_STOCK in ref.corporate_action
        await c.query(
          `insert into ref.corporate_action (
           instrument_id, action_type, ex_date, ratio_from, ratio_to
         ) values ($1, 'SPLIT', '2026-02-15', 1, 2)`,
          [splitStockId],
        );

        // Insert bars:
        // Base: anchor = 100, current = 100 (0% return)
        // Normal: anchor = 100, current = 110 (+10% return)
        // Legitimate split: anchor = 200, current = 105 (+5% return after 1:2 split factor 0.5: 200 * 0.5 = 100 -> 105)
        // Unexplained drop: anchor = 200, current = 100 (dropped 50% without corporate action)
        const bars = [
          { id: baseId, anc: 100, cur: 100 },
          { id: normalStockId, anc: 100, cur: 110 },
          { id: splitStockId, anc: 200, cur: 105 },
          { id: dropStockId, anc: 200, cur: 100 },
        ];

        for (const b of bars) {
          await c.query(
            `insert into md.market_bar (
             instrument_id, timeframe, bucket_start, session_date,
             open, high, low, close, volume, turnover, quality_status
           ) values
           ($1, '1D', ($2 || 'T09:15:00+05:30')::timestamptz, $2::date, $3::text::numeric, $3::text::numeric, $3::text::numeric, $3::text::numeric, 1000, ($3::text::numeric * 1000), 'VALIDATED'),
           ($1, '1D', ($4 || 'T09:15:00+05:30')::timestamptz, $4::date, $5::text::numeric, $5::text::numeric, $5::text::numeric, $5::text::numeric, 1000, ($5::text::numeric * 1000), 'VALIDATED')
           on conflict (instrument_id, timeframe, bucket_start) do update set close = excluded.close`,
            [b.id, anchorDate, b.anc, asOfDate, b.cur],
          );
        }

        // Create group
        const { rows: grp } = await c.query<{ id: string }>(
          `insert into ref.market_group (code, name, group_type)
         values ('GATE_TEST_GROUP', 'Corporate Action Gate Group', 'CUSTOM') returning id::text`,
        );
        const groupId = grp[0]!.id;

        await c.query(
          `insert into ref.market_group_member (group_id, instrument_id, added_on)
         values ($1, $2, '2025-01-01'), ($1, $3, '2025-01-01'), ($1, $4, '2025-01-01')`,
          [groupId, normalStockId, splitStockId, dropStockId],
        );

        // Compute RS for group
        const result = await computeRSForGroup(c, groupId, baseId, {
          asOfDate,
          windows: [21],
          priceMode: 'ADJUSTED',
        });

        // E11.3 Assertions:
        // 1. Unexplained price discontinuity is reported through finding
        expect(result.findings.length).toBe(1);
        expect(result.findings[0]!.symbol).toBe('UNEXPLAINED_DROP');
        expect(result.findings[0]!.code).toBe('UNEXPLAINED_PRICE_DISCONTINUITY');

        // 2. Adjusted instruments count tracks legitimate corporate actions
        expect(result.adjustedInstruments).toBeGreaterThanOrEqual(1);

        // 3. Inspect values in an.rs_value
        const snapId = result.snapshotIds[21]!;
        const { rows: values } = await c.query<{
          instrument_id: string;
          score: string | null;
          rank: number | null;
          is_leader: boolean;
          is_laggard: boolean;
          insufficient_history: boolean;
        }>(
          `select instrument_id, score::text, rank, is_leader, is_laggard, insufficient_history
           from an.rs_value where snapshot_id = $1`,
          [snapId],
        );

        const dropVal = values.find((v) => v.instrument_id === dropStockId)!;
        const splitVal = values.find((v) => v.instrument_id === splitStockId)!;
        const normalVal = values.find((v) => v.instrument_id === normalStockId)!;

        // UNEXPLAINED_DROP is marked insufficient_history = true, rank = null, score = null, is_laggard = false
        expect(dropVal.insufficient_history).toBe(true);
        expect(dropVal.score).toBeNull();
        expect(dropVal.rank).toBeNull();
        expect(dropVal.is_laggard).toBe(false);

        // SPLIT_STOCK is correctly adjusted (+5% vs base 0% = +5 score, rank 2)
        expect(splitVal.insufficient_history).toBe(false);
        expect(splitVal.rank).toBe(2);
        expect(parseFloat(splitVal.score!)).toBeCloseTo(5.0, 2);

        // NORMAL_STOCK (+10% vs base 0% = +10 score, rank 1)
        expect(normalVal.insufficient_history).toBe(false);
        expect(normalVal.rank).toBe(1);
        expect(parseFloat(normalVal.score!)).toBeCloseTo(10.0, 2);
      });
    });

    describe('Validation & Invariant Enforcement', () => {
      it('throws RS_BASE_INVALID when base instrument is a member of the group', async () => {
        const { rows: grp } = await c.query<{ id: string }>(
          `insert into ref.market_group (code, name, group_type)
         values ('INVALID_BASE_GRP', 'Invalid Base Group', 'CUSTOM') returning id::text`,
        );
        const gId = grp[0]!.id;

        const { rows: inst } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('BASE_MEM', 'Base Member', 'EQUITY', 'EQUITY', $1) returning id::text`,
          [exchangeId],
        );
        const instId = inst[0]!.id;

        await c.query(
          `insert into ref.market_group_member (group_id, instrument_id, added_on)
         values ($1, $2, '2025-01-01')`,
          [gId, instId],
        );

        await expect(
          computeRSForGroup(c, gId, instId, { asOfDate: '2026-03-13', windows: [21] }),
        ).rejects.toThrow('Base instrument is a member of the group');
      });

      it('throws RS_NOT_COMPUTED when getRSMatrix is queried without snapshot', async () => {
        const { rows: grp } = await c.query<{ id: string }>(
          `insert into ref.market_group (code, name, group_type)
         values ('EMPTY_GRP', 'Empty Group', 'CUSTOM') returning id::text`,
        );
        const gId = grp[0]!.id;

        const { rows: inst } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id)
         values ('EXT_INST', 'External Inst', 'EQUITY', 'EQUITY', $1) returning id::text`,
          [exchangeId],
        );
        const instId = inst[0]!.id;

        await expect(
          getRSMatrix(c, {
            groupId: gId,
            baseInstrumentId: instId,
            windows: [21],
            asOf: '2026-03-13',
            priceMode: 'ADJUSTED',
          }),
        ).rejects.toThrow('No snapshot for that (group, base, window, asOf)');
      });
    });
  },
);
