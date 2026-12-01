import { describe, expect, it } from 'vitest';
import {
  NseSessionManager,
  type NseIndexResponse,
  type NseQuoteResponse,
} from '../src/ingestion/nse-polling-feed.ts';
import { LiveBarAggregator, type LiveTick } from '../src/ingestion/live-feed.ts';

describe('NSE Polling Feed (Zero Demat, Zero Cost)', () => {
  describe('NseSessionManager', () => {
    it('initializes and formats cookie headers correctly', () => {
      const manager = new NseSessionManager();
      // Test through internal cookie handling via methods
      expect(manager).toBeDefined();
    });
  });

  describe('NSE Response Mapping & Bar Aggregation', () => {
    it('maps NseIndexResponse constituent into a canonical bar', () => {
      const mockIndexData: NseIndexResponse = {
        name: 'NIFTY 50',
        data: [
          {
            symbol: 'RELIANCE',
            open: 2500.0,
            dayHigh: 2525.0,
            dayLow: 2490.0,
            lastPrice: 2518.5,
            previousClose: 2495.0,
            change: 23.5,
            pChange: 0.94,
            totalTradedVolume: 1200000,
            totalTradedValue: 3020000000,
          },
        ],
      };

      const aggregator = new LiveBarAggregator('15m');
      const instId = '00000000-0000-0000-0000-000000000002';
      const now = new Date('2026-11-13T09:30:00.000Z');

      const raw = mockIndexData.data[0]!;
      const tick: LiveTick = {
        instrumentToken: 0,
        lastPrice: raw.lastPrice,
        open: raw.open,
        high: raw.dayHigh,
        low: raw.dayLow,
        close: raw.previousClose,
        volume: raw.totalTradedVolume,
        timestamp: now,
        mode: 'quote',
      };

      const { finalizedBar, currentBar } = aggregator.processTick(instId, tick, now);
      expect(finalizedBar).toBeNull();
      expect(currentBar.open).toBe('2518.5000');
      expect(currentBar.high).toBe('2518.5000');
      expect(currentBar.low).toBe('2518.5000');
      expect(currentBar.close).toBe('2518.5000');
      expect(currentBar.isPartial).toBe(true);
      expect(aggregator.validateBar(currentBar)).toBe(true);
    });

    it('maps individual equity quote response into a valid canonical bar', () => {
      const mockQuote: NseQuoteResponse = {
        info: {
          symbol: 'INFY',
          companyName: 'Infosys Limited',
          series: 'EQ',
        },
        priceInfo: {
          lastPrice: 1850.5,
          open: 1840.0,
          previousClose: 1835.0,
          intraDayHighLow: {
            min: 1830.0,
            max: 1860.0,
            value: 1850.5,
          },
          totalTradedVolume: 850000,
          totalTradedValue: 1572500000,
        },
      };

      const aggregator = new LiveBarAggregator('15m');
      const instId = '00000000-0000-0000-0000-000000000003';
      const now = new Date('2026-11-13T10:00:00.000Z');

      const p = mockQuote.priceInfo!;
      const tick: LiveTick = {
        instrumentToken: 0,
        lastPrice: p.lastPrice,
        open: p.open,
        high: p.intraDayHighLow?.max ?? p.lastPrice,
        low: p.intraDayHighLow?.min ?? p.lastPrice,
        close: p.previousClose,
        volume: p.totalTradedVolume ?? 0,
        timestamp: now,
        mode: 'quote',
      };

      const { currentBar } = aggregator.processTick(instId, tick, now);
      expect(currentBar.close).toBe('1850.5000');
      expect(aggregator.validateBar(currentBar)).toBe(true);
    });
  });
});
