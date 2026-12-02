import { describe, expect, it } from 'vitest';
import { KiteBinaryProtocol, LiveBarAggregator } from '../src/ingestion/live-feed.ts';

describe('Live Market Data Feed Engine', () => {
  describe('KiteBinaryProtocol', () => {
    it('decodes LTP 8-byte packet correctly', () => {
      // 2 bytes packet count (1) + 2 bytes length (8) + 4 bytes token (256265) + 4 bytes ltp (245050 -> 2450.50)
      const buf = Buffer.alloc(12);
      buf.writeUInt16BE(1, 0); // 1 packet
      buf.writeUInt16BE(8, 2); // length 8
      buf.writeUInt32BE(256265, 4); // token
      buf.writeUInt32BE(245050, 8); // ltp raw

      const ticks = KiteBinaryProtocol.parseFrame(buf);
      expect(ticks).toHaveLength(1);
      expect(ticks[0]).toEqual({
        instrumentToken: 256265,
        lastPrice: 2450.5,
        mode: 'ltp',
      });
    });

    it('decodes Quote 44-byte packet correctly', () => {
      const buf = Buffer.alloc(48);
      buf.writeUInt16BE(1, 0); // 1 packet
      buf.writeUInt16BE(44, 2); // length 44
      buf.writeUInt32BE(408065, 4); // token
      buf.writeUInt32BE(150000, 8); // ltp: 1500.00
      buf.writeUInt32BE(25, 12); // last_qty: 25
      buf.writeUInt32BE(149500, 16); // avg_price: 1495.00
      buf.writeUInt32BE(100000, 20); // volume: 100000
      buf.writeUInt32BE(5000, 24); // buy_qty: 5000
      buf.writeUInt32BE(4000, 28); // sell_qty: 4000
      buf.writeUInt32BE(148000, 32); // open: 1480.00
      buf.writeUInt32BE(151000, 36); // high: 1510.00
      buf.writeUInt32BE(147500, 40); // low: 1475.00
      buf.writeUInt32BE(148500, 44); // close: 1485.00

      const ticks = KiteBinaryProtocol.parseFrame(buf);
      expect(ticks).toHaveLength(1);
      const t = ticks[0]!;
      expect(t.instrumentToken).toBe(408065);
      expect(t.lastPrice).toBe(1500.0);
      expect(t.lastQuantity).toBe(25);
      expect(t.volume).toBe(100000);
      expect(t.open).toBe(1480.0);
      expect(t.high).toBe(1510.0);
      expect(t.low).toBe(1475.0);
      expect(t.close).toBe(1485.0);
      expect(t.mode).toBe('quote');
    });

    it('decodes Full 184-byte packet with L1 bid/ask market depth and open interest', () => {
      const buf = Buffer.alloc(188);
      buf.writeUInt16BE(1, 0); // 1 packet
      buf.writeUInt16BE(184, 2); // length 184
      buf.writeUInt32BE(256265, 4); // token
      buf.writeUInt32BE(245025, 8); // ltp: 2450.25
      buf.writeUInt32BE(10, 12); // last_qty
      buf.writeUInt32BE(244900, 16); // avg_price
      buf.writeUInt32BE(500000, 20); // volume
      buf.writeUInt32BE(12000, 24); // buy_qty
      buf.writeUInt32BE(11000, 28); // sell_qty
      buf.writeUInt32BE(244000, 32); // open
      buf.writeUInt32BE(246000, 36); // high
      buf.writeUInt32BE(243500, 40); // low
      buf.writeUInt32BE(243800, 44); // close
      buf.writeUInt32BE(150000, 52); // oi at offset 48 of packet (4 + 48)
      buf.writeUInt32BE(1796100000, 64); // exchange timestamp at offset 60 (4 + 60)
      // Best Bid at packet offset 64 (4 + 64 = 68): qty 250, price 2450.00
      buf.writeUInt32BE(250, 68);
      buf.writeUInt32BE(245000, 72);
      // Best Ask at packet offset 124 (4 + 124 = 128): qty 300, price 2450.50
      buf.writeUInt32BE(300, 128);
      buf.writeUInt32BE(245050, 132);

      const ticks = KiteBinaryProtocol.parseFrame(buf);
      expect(ticks).toHaveLength(1);
      const t = ticks[0]!;
      expect(t.mode).toBe('full');
      expect(t.openInterest).toBe(150000);
      expect(t.bidSize).toBe(250);
      expect(t.bidPrice).toBe(2450.0);
      expect(t.askSize).toBe(300);
      expect(t.askPrice).toBe(2450.5);
    });
  });

  describe('LiveBarAggregator', () => {
    it('aggregates ticks into a partial bar and updates OHLC and volume', () => {
      const aggregator = new LiveBarAggregator('15m');
      const instId = '00000000-0000-0000-0000-000000000001';
      const t0 = new Date('2026-11-13T09:15:00.000Z');

      const tick1 = {
        instrumentToken: 1234,
        lastPrice: 100.0,
        volume: 50,
        mode: 'quote' as const,
        timestamp: t0,
      };

      const { finalizedBar: f1, currentBar: c1 } = aggregator.processTick(instId, tick1, t0);
      expect(f1).toBeNull();
      expect(c1.open).toBe('100.0000');
      expect(c1.high).toBe('100.0000');
      expect(c1.low).toBe('100.0000');
      expect(c1.close).toBe('100.0000');
      expect(c1.isPartial).toBe(true);

      // Higher tick
      const t1 = new Date('2026-11-13T09:20:00.000Z');
      const tick2 = {
        instrumentToken: 1234,
        lastPrice: 105.5,
        volume: 75,
        mode: 'quote' as const,
        timestamp: t1,
      };

      const { finalizedBar: f2, currentBar: c2 } = aggregator.processTick(instId, tick2, t1);
      expect(f2).toBeNull();
      expect(c2.open).toBe('100.0000');
      expect(c2.high).toBe('105.5000');
      expect(c2.low).toBe('100.0000');
      expect(c2.close).toBe('105.5000');
      expect(c2.volume).toBe(25); // 75 - 50 = 25 delta
    });

    it('finalizes previous bar when a tick crosses the bucket boundary', () => {
      const aggregator = new LiveBarAggregator('15m');
      const instId = '00000000-0000-0000-0000-000000000001';

      // 03:45 UTC is 09:15 IST
      const t1 = new Date('2026-11-13T03:45:00.000Z');
      aggregator.processTick(
        instId,
        { instrumentToken: 100, lastPrice: 50.0, mode: 'ltp', timestamp: t1 },
        t1,
      );

      // Next bucket: 04:00 UTC is 09:30 IST (+15 min)
      const t2 = new Date('2026-11-13T04:00:00.000Z');
      const { finalizedBar, currentBar } = aggregator.processTick(
        instId,
        { instrumentToken: 100, lastPrice: 52.0, mode: 'ltp', timestamp: t2 },
        t2,
      );

      expect(finalizedBar).not.toBeNull();
      expect(finalizedBar!.isPartial).toBe(false);
      expect(finalizedBar!.close).toBe('50.0000');
      expect(currentBar.isPartial).toBe(true);
      expect(currentBar.open).toBe('52.0000');
    });

    it('validates bar OHLC domain invariants', () => {
      const aggregator = new LiveBarAggregator('15m');
      const validBar = {
        instrumentId: '00000000-0000-0000-0000-000000000001',
        timeframe: '15m',
        bucketStart: new Date(),
        sessionDate: '2026-11-13',
        open: '100.0000',
        high: '105.0000',
        low: '95.0000',
        close: '102.0000',
        volume: 100,
        turnover: '10200.0000',
        openInterest: null,
        isPartial: true,
      };
      expect(aggregator.validateBar(validBar)).toBe(true);

      const invalidBar = {
        ...validBar,
        low: '110.0000', // low > high
      };
      expect(aggregator.validateBar(invalidBar)).toBe(false);
    });
  });
});
