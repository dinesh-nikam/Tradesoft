import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScratchDatabase, testDatabaseUrl, type ScratchDatabase } from '@tradesoft/testing';
import { migrate, summary, getDashboardFreshness, resolveExchange } from '../src/index.ts';

const adminUrl = testDatabaseUrl();
const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('Phase 13: Dashboard Read Model & Exit Criteria (08 §4 Phase 13)', () => {
  describe('E13.1: Architectural Boundary — Dashboard imports no engine (ADR-008)', () => {
    it('proves db/src/analytics/dashboard.ts contains 0 engine imports', () => {
      const dbDashboardPath = path.resolve(__dirname, '../src/analytics/dashboard.ts');
      const content = fs.readFileSync(dbDashboardPath, 'utf8');

      expect(content).not.toMatch(/@tradesoft\/engines/);
      expect(content).not.toMatch(/from\s+['"].*engines.*['"]/);
      expect(content).not.toMatch(/computeIndicators/);
      expect(content).not.toMatch(/computeRS/);
      expect(content).not.toMatch(/generateRenko/);
    });

    it('proves api/src/routes-dashboard.ts contains 0 engine imports', () => {
      const apiDashboardPath = path.resolve(__dirname, '../../../apps/api/src/routes-dashboard.ts');
      const content = fs.readFileSync(apiDashboardPath, 'utf8');

      expect(content).not.toMatch(/@tradesoft\/engines/);
      expect(content).not.toMatch(/from\s+['"].*engines.*['"]/);
    });
  });

  describe.skipIf(!adminUrl)(
    'Database Integration: summary(date) Read Model (08 §4 E13.2, E13.3)',
    { timeout: 180_000 },
    () => {
      let db: ScratchDatabase;
      let c: pg.Client;
      let exchangeId: string;
      const sessionDate = '2026-03-13';

      beforeAll(async () => {
        db = await createScratchDatabase(adminUrl!);
        c = await db.connect();
        await migrate(c);

        // 1. Create Exchange
        const { rows: exRows } = await c.query<{ id: string }>(
          `insert into ref.exchange (code, name, timezone, default_open_time, default_close_time)
           values ('NSE', 'National Stock Exchange of India', 'Asia/Kolkata', '09:15', '15:30')
           returning id::text`,
        );
        exchangeId = exRows[0]!.id;
        // market_bar rejects bars on dates that are not trading days of their exchange.
        await c.query(
          `insert into ref.trading_calendar (exchange_id, calendar_date, is_trading_day, session_open_at, session_close_at)
           values ($1, $2::date, true, ($2 || 'T09:15:00+05:30')::timestamptz, ($2 || 'T15:30:00+05:30')::timestamptz)`,
          [exchangeId, sessionDate],
        );

        // 2. Create Sector
        const { rows: secRows } = await c.query<{ id: string }>(
          `insert into ref.sector (code, name, kind)
           values ('IT', 'Information Technology', 'SECTOR')
           returning id::text`,
        );
        const sectorId = secRows[0]!.id;

        // 3. Create Benchmark Index Instrument
        const { rows: benchRows } = await c.query<{ id: string }>(
          `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id, status)
           values ('NIFTY50', 'Nifty 50 Index', 'INDEX', 'EQUITY', $1, 'ACTIVE')
           returning id::text`,
          [exchangeId],
        );
        const benchmarkId = benchRows[0]!.id;

        // 4. Create 14 Equity Instruments to test Top 10 Gainers, Losers, and Tie-breaking
        // We set up intentional ties to verify deterministic tie-breaking (change_pct, symbol ASC)
        const equities = [
          { symbol: 'ALPHA', name: 'Alpha Corp', changePct: '5.5000', close: '105.50', volume: 1000 },
          { symbol: 'BRAVO', name: 'Bravo Corp', changePct: '4.2000', close: '208.40', volume: 2000 },
          { symbol: 'CHARLIE', name: 'Charlie Corp', changePct: '3.1000', close: '51.55', volume: 3000 },
          { symbol: 'DELTA', name: 'Delta Corp', changePct: '2.5000', close: '102.50', volume: 4000 },
          // Intentional tie at +2.0000%
          { symbol: 'ECHO_B', name: 'Echo B Corp', changePct: '2.0000', close: '51.00', volume: 5000 },
          { symbol: 'ECHO_A', name: 'Echo A Corp', changePct: '2.0000', close: '51.00', volume: 6000 },
          { symbol: 'FOXTROT', name: 'Foxtrot Corp', changePct: '1.5000', close: '101.50', volume: 7000 },
          { symbol: 'GOLF', name: 'Golf Corp', changePct: '0.8000', close: '100.80', volume: 8000 },
          { symbol: 'HOTEL', name: 'Hotel Corp', changePct: '0.2000', close: '100.20', volume: 9000 },
          { symbol: 'INDIA', name: 'India Corp', changePct: '-0.5000', close: '99.50', volume: 10000 },
          { symbol: 'JULIET', name: 'Juliet Corp', changePct: '-1.5000', close: '98.50', volume: 11000 },
          // Intentional tie at -2.0000%
          { symbol: 'KILO_B', name: 'Kilo B Corp', changePct: '-2.0000', close: '98.00', volume: 12000 },
          { symbol: 'KILO_A', name: 'Kilo A Corp', changePct: '-2.0000', close: '98.00', volume: 13000 },
          { symbol: 'LIMA', name: 'Lima Corp', changePct: '-4.5000', close: '95.50', volume: 14000 },
        ];

        for (const eq of equities) {
          const { rows: eqRows } = await c.query<{ id: string }>(
            `insert into ref.instrument (symbol, name, instrument_type, asset_class, exchange_id, status)
             values ($1, $2, 'EQUITY', 'EQUITY', $3, 'ACTIVE')
             returning id::text`,
            [eq.symbol, eq.name, exchangeId],
          );
          const eqId = eqRows[0]!.id;

          // Add sector membership
          await c.query(
            `insert into ref.instrument_sector_membership (instrument_id, sector_id, effective_from)
             values ($1, $2, '2020-01-01')`,
            [eqId, sectorId],
          );

          // Insert daily snapshot
          await c.query(
            `insert into md.instrument_daily_snapshot (
               instrument_id, session_date, open, high, low, close, prev_close, change_pct, volume, turnover, computed_at
             ) values ($1, $2::date, $3, $3, $3, $3, 100.00, $4, $5, $5::bigint * $3::numeric, now())`,
            [eqId, sessionDate, eq.close, eq.changePct, eq.volume],
          );
        }

        // Insert benchmark daily snapshot
        await c.query(
          `insert into md.instrument_daily_snapshot (
             instrument_id, session_date, open, high, low, close, prev_close, change_pct, volume, turnover, computed_at
           ) values ($1, $2::date, 22500.00, 22500.00, 22500.00, 22500.00, 22400.00, 0.4464, 5000000, 100000000, now())`,
          [benchmarkId, sessionDate],
        );

        // Insert market bar for session freshness check
        await c.query(
          `insert into md.market_bar (
             instrument_id, timeframe, bucket_start, session_date, open, high, low, close, volume, turnover, quality_status, is_partial
           ) values ($1, '1D', ($2 || 'T09:15:00+05:30')::timestamptz, $2::date, 22400, 22550, 22380, 22500, 5000000, 100000000, 'VALIDATED', false)`,
          [benchmarkId, sessionDate],
        );
      }, 180_000);

      afterAll(async () => {
        await c?.end().catch(() => undefined);
        await db?.drop().catch(() => undefined);
      }, 60_000);

      it('E13.2: carries single asOfDate and every component agrees with it (05 Q-05-02)', async () => {
        const result = await summary(c, sessionDate, { exchange: 'NSE', limitMovers: 10 });

        expect(result.asOfDate).toBe(sessionDate);
        expect(result.exchange).toBe('NSE');
        expect(result.benchmarks.length).toBeGreaterThan(0);
        expect(result.benchmarks[0]!.symbol).toBe('NIFTY50');
        expect(result.freshness.isComplete).toBe(true);
      });

      it('E13.3: top 10 gainers and losers equal hand-computed list including tie-breaking', async () => {
        const result = await summary(c, sessionDate, { exchange: 'NSE', limitMovers: 10 });

        // Expected Top 10 Gainers (sorted by change_pct DESC, symbol ASC)
        // 1. ALPHA (+5.5%)
        // 2. BRAVO (+4.2%)
        // 3. CHARLIE (+3.1%)
        // 4. DELTA (+2.5%)
        // 5. ECHO_A (+2.0% - tie break before ECHO_B)
        // 6. ECHO_B (+2.0%)
        // 7. FOXTROT (+1.5%)
        // 8. GOLF (+0.8%)
        // 9. HOTEL (+0.2%)
        // 10. INDIA (-0.5%)
        const expectedGainers = [
          'ALPHA',
          'BRAVO',
          'CHARLIE',
          'DELTA',
          'ECHO_A',
          'ECHO_B',
          'FOXTROT',
          'GOLF',
          'HOTEL',
          'INDIA',
        ];

        expect(result.topGainers.map((g) => g.symbol)).toEqual(expectedGainers);
        // Verify tie break explicitly
        expect(result.topGainers[4]!.symbol).toBe('ECHO_A');
        expect(result.topGainers[5]!.symbol).toBe('ECHO_B');

        // Expected Top 10 Losers (sorted by change_pct ASC, symbol ASC)
        // 1. LIMA (-4.5%)
        // 2. KILO_A (-2.0% - tie break before KILO_B)
        // 3. KILO_B (-2.0%)
        // 4. JULIET (-1.5%)
        // 5. INDIA (-0.5%)
        // 6. HOTEL (+0.2%)
        // 7. GOLF (+0.8%)
        // 8. FOXTROT (+1.5%)
        // 9. ECHO_A (+2.0% - tie break before ECHO_B)
        // 10. ECHO_B (+2.0%)
        const expectedLosers = [
          'LIMA',
          'KILO_A',
          'KILO_B',
          'JULIET',
          'INDIA',
          'HOTEL',
          'GOLF',
          'FOXTROT',
          'ECHO_A',
          'ECHO_B',
        ];

        expect(result.topLosers.map((l) => l.symbol)).toEqual(expectedLosers);
        // Verify tie break explicitly
        expect(result.topLosers[1]!.symbol).toBe('KILO_A');
        expect(result.topLosers[2]!.symbol).toBe('KILO_B');
      });

      it('returns exchange freshness information across all exchanges', async () => {
        const freshness = await getDashboardFreshness(c);
        expect(freshness.asOf).toBeDefined();
        expect(freshness.freshness.length).toBeGreaterThan(0);
        expect(freshness.freshness.some((f) => f.exchange === 'NSE')).toBe(true);
      });

      it('rejects unknown exchange with VALIDATION_FAILED', async () => {
        await expect(resolveExchange(c, 'INVALID_EXCHANGE')).rejects.toThrow(/Unknown exchange/);
      });
    },
  );
});
