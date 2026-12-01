import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { MoneycontrolFeed, type McEquityData } from '../src/ingestion/moneycontrol-feed.ts';
import { LiveBarAggregator } from '../src/ingestion/live-feed.ts';
import { MultiProviderFeed } from '../src/ingestion/multi-feed.ts';

describe('Moneycontrol & MultiProvider Feed (Zero Demat, Zero Cost)', () => {
  it('parses Moneycontrol raw quote data into a valid LiveTick', () => {
    const feed = new MoneycontrolFeed({
      dbPool: {} as unknown as pg.Pool,
    });

    const now = new Date('2026-11-13T10:00:00.000Z');
    const rawData: McEquityData = {
      symbol: 'TCS',
      company: 'Tata Consultancy Services',
      pricecurrent: '2,407.50',
      OPN: '2,438.60',
      HP: '2,450.30',
      LP: '2,400.20',
      P_C: '2,442.35',
      VOL: '3,344,738',
      '52H': '4,592.25',
      '52L': '2,350.00',
    };

    const tick = feed.parseDataToTick(rawData, now);
    expect(tick).not.toBeNull();
    expect(tick!.lastPrice).toBe(2407.5);
    expect(tick!.open).toBe(2438.6);
    expect(tick!.high).toBe(2450.3);
    expect(tick!.low).toBe(2400.2);
    expect(tick!.volume).toBe(3344738);
    expect(tick!.mode).toBe('quote');
  });

  it('aggregates Moneycontrol quote into a valid canonical bar', () => {
    const feed = new MoneycontrolFeed({
      dbPool: {} as unknown as pg.Pool,
      timeframe: '15m',
    });
    const aggregator = new LiveBarAggregator('15m');
    const now = new Date('2026-11-13T10:00:00.000Z');

    const rawData: McEquityData = {
      symbol: 'INFY',
      pricecurrent: 1850.5,
      OPN: 1840.0,
      HP: 1860.0,
      LP: 1835.0,
      P_C: 1845.0,
      VOL: 1200000,
    };

    const tick = feed.parseDataToTick(rawData, now)!;
    const instId = '00000000-0000-0000-0000-000000000006';
    const { currentBar } = aggregator.processTick(instId, tick, now);

    expect(currentBar.close).toBe('1850.5000');
    expect(currentBar.open).toBe('1850.5000');
    expect(aggregator.validateBar(currentBar)).toBe(true);
  });

  it('initializes MultiProviderFeed with fallback chain', () => {
    const multi = new MultiProviderFeed({
      dbPool: {} as unknown as pg.Pool,
      preferredSource: 'tradingview',
      timeframe: '15m',
    });

    expect(multi).toBeDefined();
  });
});
