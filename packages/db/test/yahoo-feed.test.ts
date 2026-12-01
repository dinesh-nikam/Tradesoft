import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { YahooFinanceFeed, type YahooChartResult } from '../src/ingestion/yahoo-feed.ts';

describe('Yahoo Finance Feed (Zero Demat, Zero Cost)', () => {
  it('instantiates feed with default configuration', () => {
    const feed = new YahooFinanceFeed({
      dbPool: {} as unknown as pg.Pool,
      timeframe: '15m',
    });
    expect(feed).toBeDefined();
  });

  it('validates and maps chart timestamps into canonical intraday bars', async () => {
    let queryExecuted = false;
    const fakeClient = {
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes('insert into md.market_bar')) {
          queryExecuted = true;
          expect(params).toBeDefined();
          expect(params![4]).toBe('1336.6000'); // open
          expect(params![5]).toBe('1350.7000'); // high
          expect(params![6]).toBe('1324.0000'); // low
          expect(params![7]).toBe('1339.7000'); // close
          expect(params![8]).toBe(50000); // volume
        }
        return { rows: [] };
      },
      release: () => {},
    };

    const fakePool = {
      connect: async () => fakeClient,
    };

    const feed = new YahooFinanceFeed({
      dbPool: fakePool as unknown as pg.Pool,
      timeframe: '15m',
    });

    const mockResult: YahooChartResult = {
      meta: {
        currency: 'INR',
        symbol: 'RELIANCE.NS',
        exchangeName: 'NSI',
        regularMarketPrice: 1339.7,
        regularMarketTime: 1731491100,
      },
      timestamp: [1731491100],
      indicators: {
        quote: [
          {
            open: [1336.6],
            high: [1350.7],
            low: [1324.0],
            close: [1339.7],
            volume: [50000],
          },
        ],
      },
    };

    const instId = '00000000-0000-0000-0000-000000000005';
    const written = await feed.persistBars(instId, mockResult);
    expect(written).toBe(1);
    expect(queryExecuted).toBe(true);
  });
});
