import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import {
  migrate,
  seedSystemScanners,
  createScanner,
  updateScanner,
  createScannerRun,
  executeScannerRun,
  getScannerRunResults,
  getScannerById,
  validateScannerDraft,
  cancelScannerRun,
} from '../src/index.ts';

const adminUrl = testDatabaseUrl();

describe.skipIf(!adminUrl)(
  'Phase 12: Scanner Engine Integration Tests (04 §8, 08 Phase 12)',
  { timeout: 120_000 },
  () => {
    let db: ScratchDatabase;
    let c: pg.Client;
    let exchangeId: string;
    let groupId: string;
    let instA: string; // Stock A: Matches 52W High Breakout, Golden Cross, MTF
    let instB: string; // Stock B: Matches 52W Low Breakdown, Death Cross
    let instC: string; // Stock C: Matches Open = Low, Volume Spike
    let instD: string; // Stock D: Lacks history (all nulls) to test null exclusion
    let testUser: string;

    const sessionDate = '2026-03-13';
    const asOfTimestamp = `${sessionDate}T15:30:00.000Z`;
    const paramsHash = '0123456789abcdef';

    beforeAll(async () => {
      db = await createScratchDatabase(adminUrl!);
      c = await db.connect();
      await migrate(c);

      // 1. Exchange
      const { rows: exRows } = await c.query<{ id: string }>(
        `insert into ref.exchange (code, name, timezone, default_open_time, default_close_time)
         values ('NSE', 'National Stock Exchange of India', 'Asia/Kolkata', '09:15', '15:30')
         returning id::text`,
      );
      exchangeId = exRows[0]!.id;

      // 2. Sector & Market Group
      await c.query<{ id: string }>(
        `insert into ref.sector (code, name) values ('TECH', 'Technology') returning id::text`,
      );

      const { rows: grpRows } = await c.query<{ id: string }>(
        `insert into ref.market_group (code, name, group_type, description)
         values ('NIFTY500', 'Nifty 500 Test Universe', 'INDEX', 'Test Universe')
         returning id::text`,
      );
      groupId = grpRows[0]!.id;

      // 3. App User
      const { rows: uRows } = await c.query<{ id: string }>(
        `insert into iam.app_user (email, display_name, password_hash, status)
         values ('analyst@tradesoft.local', 'Test Analyst', 'dummy_hash', 'ACTIVE')
         returning id::text`,
      );
      testUser = uRows[0]!.id;
      await c.query(
        `insert into iam.user_role (user_id, role_id)
         select $1::uuid, id from iam.role where code = 'ANALYST'`,
        [testUser],
      );

      // 4. Instruments
      const createInst = async (sym: string, tick: number = 0.05): Promise<string> => {
        const { rows } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, exchange_id, instrument_type, asset_class, tick_size, lot_size, status)
           values ($1, $2, $3, 'EQUITY', 'EQUITY', $4, 1, 'ACTIVE')
           returning id::text`,
          [sym, `${sym} Ltd`, exchangeId, tick],
        );
        const id = rows[0]!.id;
        await c.query(
          `insert into ref.market_group_member (group_id, instrument_id, added_on)
           values ($1, $2, '2020-01-01')`,
          [groupId, id],
        );
        return id;
      };

      instA = await createInst('INFY');
      instB = await createInst('TCS');
      instC = await createInst('WIPRO');
      instD = await createInst('NEWCO');

      // 5. Indicator Snapshots for 1D
      // instA: High breakout (close=1500, high_252=1450, vol=3M, avg_vol_20=1M), Golden Cross (prev 50/200: 1300/1320, curr: 1350/1330, adx=25)
      await c.query(
        `insert into an.indicator_snapshot (
           instrument_id, timeframe, as_of_bucket, session_date, params_hash,
           close, prev_close, open, high, low, volume, prev_volume,
           sma_20, sma_50, sma_200, prev_sma_50, prev_sma_200,
           ema_20, ema_50, prev_ema_20, rsi_14, adx_14, di_plus_14, di_minus_14, atr_14,
           avg_volume_5, avg_volume_10, avg_volume_20, avg_volume_50,
           high_252, low_252, pct_from_high_252, pct_from_low_252
         ) values (
           $1, '1D', $2, $3, $4,
           1500.00, 1480.00, 1485.00, 1505.00, 1482.00, 3000000, 1200000,
           1450.00, 1350.00, 1330.00, 1300.00, 1320.00,
           1460.00, 1360.00, 1440.00, 65.50, 25.00, 28.00, 15.00, 22.50,
           2000000.00, 1500000.00, 1000000.00, 950000.00,
           1450.00, 1000.00, 3.4483, 50.0000
         )`,
        [instA, asOfTimestamp, sessionDate, paramsHash],
      );

      // instA 1W Snapshot (for MTF confirmation UP_TREND: close=1500, sma_50=1300, sma_200=1100)
      await c.query(
        `insert into an.indicator_snapshot (
           instrument_id, timeframe, as_of_bucket, session_date, params_hash,
           close, prev_close, open, high, low, volume,
           sma_50, sma_200, rsi_14
         ) values (
           $1, '1W', $2, $3, $4,
           1500.00, 1450.00, 1460.00, 1510.00, 1450.00, 10000000,
           1300.00, 1100.00, 68.00
         )`,
        [instA, asOfTimestamp, sessionDate, paramsHash],
      );

      // instA 60m Snapshot (for MTF volume spike: volume=800K >= 2.0 * avg_volume_20=300K)
      await c.query(
        `insert into an.indicator_snapshot (
           instrument_id, timeframe, as_of_bucket, session_date, params_hash,
           close, prev_close, open, high, low, volume, avg_volume_20
         ) values (
           $1, '60m', $2, $3, $4,
           1500.00, 1495.00, 1496.00, 1502.00, 1494.00, 800000, 300000.00
         )`,
        [instA, asOfTimestamp, sessionDate, paramsHash],
      );

      // instB: Low breakdown (close=3000, low_252=3050, vol=4M, avg_vol_20=2M), Death Cross (prev 50/200: 3400/3380, curr: 3350/3370, adx=22)
      await c.query(
        `insert into an.indicator_snapshot (
           instrument_id, timeframe, as_of_bucket, session_date, params_hash,
           close, prev_close, open, high, low, volume, prev_volume,
           sma_20, sma_50, sma_200, prev_sma_50, prev_sma_200,
           ema_20, ema_50, prev_ema_20, rsi_14, adx_14, di_plus_14, di_minus_14, atr_14,
           avg_volume_5, avg_volume_10, avg_volume_20, avg_volume_50,
           high_252, low_252, pct_from_high_252, pct_from_low_252
         ) values (
           $1, '1D', $2, $3, $4,
           3000.00, 3100.00, 3080.00, 3110.00, 2990.00, 4000000, 1800000,
           3200.00, 3350.00, 3370.00, 3400.00, 3380.00,
           3150.00, 3300.00, 3220.00, 28.00, 22.00, 12.00, 32.00, 45.00,
           2500000.00, 2200000.00, 2000000.00, 1900000.00,
           4000.00, 3050.00, -25.0000, -1.6393
         )`,
        [instB, asOfTimestamp, sessionDate, paramsHash],
      );

      // instC: Open = Low (open=450.00, low=450.00), Volume Spike (vol=5M >= 1.2 * avg_volume_20=3M)
      await c.query(
        `insert into an.indicator_snapshot (
           instrument_id, timeframe, as_of_bucket, session_date, params_hash,
           close, prev_close, open, high, low, volume, prev_volume,
           sma_20, sma_50, sma_200, prev_sma_50, prev_sma_200,
           avg_volume_20
         ) values (
           $1, '1D', $2, $3, $4,
           465.00, 448.00, 450.00, 468.00, 450.00, 5000000, 2800000,
           440.00, 430.00, 410.00, 425.00, 408.00,
           3000000.00
         )`,
        [instC, asOfTimestamp, sessionDate, paramsHash],
      );

      // instD: All null indicators (insufficient history)
      await c.query(
        `insert into an.indicator_snapshot (
           instrument_id, timeframe, as_of_bucket, session_date, params_hash,
           close, volume
         ) values (
           $1, '1D', $2, $3, $4,
           100.00, 1000
         )`,
        [instD, asOfTimestamp, sessionDate, paramsHash],
      );

      // Seed system scanners
      await seedSystemScanners(c);
    }, 180_000);

    afterAll(async () => {
      await c?.end();
      await db?.drop();
    }, 60_000);

    it('seeds all 18 system scanners into scan.scanner_definition (04 §8.7)', async () => {
      const { rows } = await c.query<{ count: string }>(
        `select count(*)::text as count from scan.scanner_definition where is_system = true`,
      );
      expect(parseInt(rows[0]!.count, 10)).toBe(18);
    });

    it('E12.1: System scanners execute deterministically and return known match sets', async () => {
      // 1. Run SYS_52W_HIGH_BREAKOUT -> Only instA matches
      const { rows: sysHigh } = await c.query<{ id: string }>(
        `select id from scan.scanner_definition where code = 'SYS_52W_HIGH_BREAKOUT'`,
      );
      const highScannerId = sysHigh[0]!.id;

      const runHigh = await createScannerRun(
        c,
        highScannerId,
        { asOf: sessionDate },
        testUser,
        '00000000-0000-0000-0000-000000000001',
      );
      expect(runHigh.status).toBe('QUEUED');

      await executeScannerRun(c, runHigh.id);

      const highResults = await getScannerRunResults(c, runHigh.id);
      expect(highResults.run.status).toBe('COMPLETED');
      expect(highResults.run.matchedCount).toBe(1);
      expect(highResults.results[0]!.instrument.symbol).toBe('INFY');

      // 2. Run SYS_52W_LOW_BREAKDOWN -> Only instB matches
      const { rows: sysLow } = await c.query<{ id: string }>(
        `select id from scan.scanner_definition where code = 'SYS_52W_LOW_BREAKDOWN'`,
      );
      const lowScannerId = sysLow[0]!.id;

      const runLow = await createScannerRun(
        c,
        lowScannerId,
        { asOf: sessionDate },
        testUser,
        '00000000-0000-0000-0000-000000000002',
      );
      await executeScannerRun(c, runLow.id);

      const lowResults = await getScannerRunResults(c, runLow.id);
      expect(lowResults.run.status).toBe('COMPLETED');
      expect(lowResults.run.matchedCount).toBe(1);
      expect(lowResults.results[0]!.instrument.symbol).toBe('TCS');

      // 3. Run SYS_GOLDEN_CROSS -> Only instA matches
      const { rows: sysGc } = await c.query<{ id: string }>(
        `select id from scan.scanner_definition where code = 'SYS_GOLDEN_CROSS'`,
      );
      const gcScannerId = sysGc[0]!.id;

      const runGc = await createScannerRun(
        c,
        gcScannerId,
        { asOf: sessionDate },
        testUser,
        '00000000-0000-0000-0000-000000000003',
      );
      await executeScannerRun(c, runGc.id);

      const gcResults = await getScannerRunResults(c, runGc.id);
      expect(gcResults.run.status).toBe('COMPLETED');
      expect(gcResults.run.matchedCount).toBe(1);
      expect(gcResults.results[0]!.instrument.symbol).toBe('INFY');

      // 4. Run SYS_OPEN_EQ_LOW -> Only instC matches
      const { rows: sysOel } = await c.query<{ id: string }>(
        `select id from scan.scanner_definition where code = 'SYS_OPEN_EQ_LOW'`,
      );
      const oelScannerId = sysOel[0]!.id;

      const runOel = await createScannerRun(
        c,
        oelScannerId,
        { asOf: sessionDate },
        testUser,
        '00000000-0000-0000-0000-000000000004',
      );
      await executeScannerRun(c, runOel.id);

      const oelResults = await getScannerRunResults(c, runOel.id);
      expect(oelResults.run.status).toBe('COMPLETED');
      expect(oelResults.run.matchedCount).toBe(1);
      expect(oelResults.results[0]!.instrument.symbol).toBe('WIPRO');

      // instD with nulls is excluded across all runs (04 §8.6)
      const allMatchedSymbols = [
        ...highResults.results,
        ...lowResults.results,
        ...gcResults.results,
        ...oelResults.results,
      ].map((r) => r.instrument.symbol);
      expect(allMatchedSymbols).not.toContain('NEWCO');
    });

    it('E12.3: Multi-timeframe definition (1D Golden Cross and 60m volume spike) returns expected combined match', async () => {
      // 08 §4 E12.3: A multi-timeframe definition (1D Golden Cross and 60m volume spike) returns the result that 04 §8.5–§8.6 specify
      const mtfScanner = await createScanner(
        c,
        {
          code: 'TEST_MTF_GC_VOL',
          name: '1D Golden Cross + 60m Volume Spike',
          timeframe: '1D',
          universe: { type: 'GROUP', code: 'NIFTY500' },
          logic: 'AND',
          conditions: {
            schema: 'scanner-conditions/v1',
            root: {
              op: 'AND',
              children: [
                { type: 'SMA_CROSS_ABOVE', fast: 50, slow: 200 },
                { type: 'VOLUME_SPIKE', multiple: '2.0', reference: 'AVG_20', timeframe: '60m' },
              ],
            },
          },
        },
        testUser,
      );

      const run = await createScannerRun(
        c,
        mtfScanner.id,
        { asOf: sessionDate },
        testUser,
        '00000000-0000-0000-0000-000000000005',
      );
      await executeScannerRun(c, run.id);

      const results = await getScannerRunResults(c, run.id);
      expect(results.run.status).toBe('COMPLETED');
      expect(results.run.matchedCount).toBe(1);
      expect(results.results[0]!.instrument.symbol).toBe('INFY');
    });

    it('E12.4: Run that exceeds statement timeout ends FAILED with SCANNER_TIMEOUT and 0 partial results', async () => {
      // 08 §4 E12.4: A run that exceeds the statement timeout ends FAILED with the catalogued code and no partial result set.
      const slowScanner = await createScanner(
        c,
        {
          code: 'TEST_SLOW_SCANNER',
          name: 'Slow Scanner For Timeout',
          timeframe: '1D',
          universe: { type: 'GROUP', code: 'NIFTY500' },
          logic: 'AND',
          conditions: {
            schema: 'scanner-conditions/v1',
            root: {
              op: 'AND',
              children: [{ type: 'NEW_52W_HIGH' }],
            },
          },
        },
        testUser,
      );

      const run = await createScannerRun(
        c,
        slowScanner.id,
        { asOf: sessionDate },
        testUser,
        '00000000-0000-0000-0000-000000000006',
      );

      // Force statement timeout with 1 ms limit
      await executeScannerRun(c, run.id, { statementTimeoutMs: 1 });

      // Run status should be FAILED with code SCANNER_TIMEOUT
      const { rows } = await c.query<{ status: string; error: { code?: string } | null }>(
        `select status, error from scan.scanner_run where id = $1`,
        [run.id],
      );
      expect(rows[0]!.status).toBe('FAILED');
      expect(rows[0]!.error?.code).toBe('SCANNER_TIMEOUT');

      // No partial result set persisted in scan.scanner_run_result
      const { rows: resultRows } = await c.query<{ count: string }>(
        `select count(*)::text as count from scan.scanner_run_result where run_id = $1`,
        [run.id],
      );
      expect(parseInt(resultRows[0]!.count, 10)).toBe(0);
    });

    it('E12.5: Concurrent edits without current If-Match receives 412 (05 D-05-13)', async () => {
      // 08 §4 E12.5: Two concurrent edits to one definition: the second, without a current If-Match, receives 412
      const scanner = await createScanner(
        c,
        {
          code: 'TEST_CONCURRENT_EDIT',
          name: 'Original Name',
          timeframe: '1D',
          universe: { type: 'GROUP', code: 'NIFTY500' },
          conditions: {
            schema: 'scanner-conditions/v1',
            root: { op: 'AND', children: [{ type: 'NEW_52W_HIGH' }] },
          },
        },
        testUser,
      );
      expect(scanner.version).toBe(1);

      // First client updates with If-Match v1 -> succeeds and increments to v2
      const updatedFirst = await updateScanner(
        c,
        scanner.id,
        { name: 'First Client Edit' },
        1, // expected version
        testUser,
      );
      expect(updatedFirst.version).toBe(2);
      expect(updatedFirst.name).toBe('First Client Edit');

      // Second client attempts to update with stale If-Match v1 -> rejected with 412 PRECONDITION_FAILED
      await expect(
        updateScanner(
          c,
          scanner.id,
          { name: 'Second Client Stale Edit' },
          1, // stale expected version
          testUser,
        ),
      ).rejects.toThrowError(/Version mismatch|PRECONDITION_FAILED/);

      // Definition remains at version 2 with first client's content
      const current = await getScannerById(c, scanner.id);
      expect(current?.version).toBe(2);
      expect(current?.name).toBe('First Client Edit');
    });

    it('Validates draft universe and condition tree (POST /scanners/validate)', async () => {
      const validDraft = await validateScannerDraft(c, {
        universe: { type: 'GROUP', code: 'NIFTY500' },
        timeframe: '1D',
        root: {
          op: 'AND',
          children: [
            { type: 'CLOSE_ABOVE_SMA', period: 200 },
            { type: 'RSI_BELOW', value: '40' },
          ],
        },
      });
      expect(validDraft.valid).toBe(true);
      expect(validDraft.normalized?.universe.resolvedCount).toBe(4);

      // Non-existent group throws SCANNER_CONDITION_INVALID
      await expect(
        validateScannerDraft(c, {
          universe: { type: 'GROUP', code: 'NONEXISTENT_GROUP' },
          timeframe: '1D',
          root: { op: 'AND', children: [{ type: 'NEW_52W_HIGH' }] },
        }),
      ).rejects.toThrowError(/Universe group 'NONEXISTENT_GROUP' not found/);
    });

    it('Cancels a queued scanner run cleanly (POST /scanner-runs/:id/cancel)', async () => {
      const { rows: sysHigh } = await c.query<{ id: string }>(
        `select id from scan.scanner_definition where code = 'SYS_52W_HIGH_BREAKOUT'`,
      );
      const run = await createScannerRun(
        c,
        sysHigh[0]!.id,
        { asOf: sessionDate },
        testUser,
        '00000000-0000-0000-0000-000000000007',
      );

      const cancelled = await cancelScannerRun(c, run.id, testUser);
      expect(cancelled.status).toBe('CANCELLED');

      // Trying to cancel again throws 409 SCANNER_RUN_NOT_TERMINAL
      await expect(cancelScannerRun(c, run.id, testUser)).rejects.toThrowError(
        /Cannot cancel a terminal run/,
      );
    });
  },
);
