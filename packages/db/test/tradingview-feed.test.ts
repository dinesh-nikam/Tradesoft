import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { TradingViewFeed, type TvScanRow } from '../src/ingestion/tradingview-feed.ts';
import { LiveBarAggregator } from '../src/ingestion/live-feed.ts';

describe('TradingView India Scanner Feed (Zero Demat, Zero Cost)', () => {
  it('parses TradingView row into a valid LiveTick', () => {
    const feed = new TradingViewFeed({
      dbPool: {} as unknown as pg.Pool,
    });

    const now = new Date('2026-11-13T10:00:00.000Z');
    const row: TvScanRow = {
      s: 'NSE:RELIANCE',
      d: ['RELIANCE', 1339.7, 1336.6, 1350.7, 1324.0, 13756247, 0.23],
    };

    const tick = feed.parseRow(row, now);
    expect(tick).not.toBeNull();
    expect(tick!.lastPrice).toBe(1339.7);
    expect(tick!.open).toBe(1336.6);
    expect(tick!.high).toBe(1350.7);
    expect(tick!.low).toBe(1324.0);
    expect(tick!.volume).toBe(13756247);
    expect(tick!.mode).toBe('quote');
  });

  it('aggregates TradingView tick into a canonical bar satisfying domain invariants', () => {
    const feed = new TradingViewFeed({
      dbPool: {} as unknown as pg.Pool,
      timeframe: '15m',
    });
    const aggregator = new LiveBarAggregator('15m');

    const now = new Date('2026-11-13T10:00:00.000Z');
    const row: TvScanRow = {
      s: 'NSE:TCS',
      d: ['TCS', 2407.5, 2438.6, 2450.3, 2400.2, 3344738, -1.42],
    };

    const tick = feed.parseRow(row, now)!;
    const instId = '00000000-0000-0000-0000-000000000004';
    const { currentBar } = aggregator.processTick(instId, tick, now);

    expect(currentBar.close).toBe('2407.5000');
    expect(aggregator.validateBar(currentBar)).toBe(true);
  });
});
