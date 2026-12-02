import { describe, expect, it } from 'vitest';
import type pg from 'pg';
import type { BarStreamEvent } from '@tradesoft/domain';
import {
  KiteMarketDataAdapter,
  parseKiteTokenMap,
  type KiteTickQuote,
  type KiteWebSocketLike,
} from '../src/ingestion/kite-stream.ts';

function buildFullFrame(opts: {
  token: number;
  ltp: number;
  volume: number;
  bidPrice: number;
  bidSize: number;
  askPrice: number;
  askSize: number;
  timestampSec: number;
}): Buffer {
  const buf = Buffer.alloc(188);
  buf.writeUInt16BE(1, 0);
  buf.writeUInt16BE(184, 2);
  buf.writeUInt32BE(opts.token, 4);
  buf.writeUInt32BE(Math.round(opts.ltp * 100), 8);
  buf.writeUInt32BE(10, 12);
  buf.writeUInt32BE(Math.round(opts.ltp * 100), 16);
  buf.writeUInt32BE(opts.volume, 20);
  buf.writeUInt32BE(500, 24);
  buf.writeUInt32BE(400, 28);
  buf.writeUInt32BE(Math.round(opts.ltp * 100), 32);
  buf.writeUInt32BE(Math.round((opts.ltp + 5) * 100), 36);
  buf.writeUInt32BE(Math.round((opts.ltp - 5) * 100), 40);
  buf.writeUInt32BE(Math.round(opts.ltp * 100), 44);
  buf.writeUInt32BE(10000, 52);
  buf.writeUInt32BE(opts.timestampSec, 64);
  buf.writeUInt32BE(opts.bidSize, 68);
  buf.writeUInt32BE(Math.round(opts.bidPrice * 100), 72);
  buf.writeUInt32BE(opts.askSize, 128);
  buf.writeUInt32BE(Math.round(opts.askPrice * 100), 132);
  return buf;
}

class MockSocket implements KiteWebSocketLike {
  binaryType = 'arraybuffer';
  readyState = 1;
  sent: string[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

describe('KiteMarketDataAdapter (MarketDataPort)', () => {
  it('parses KITE_TOKEN_MAP entries', () => {
    const parsed = parseKiteTokenMap(
      '256265:NSE:NIFTY 50, 408065:00000000-0000-0000-0000-000000000002, bad-entry',
    );
    expect(parsed).toEqual({
      256265: 'NSE:NIFTY 50',
      408065: '00000000-0000-0000-0000-000000000002',
    });
  });

  it('resolves NSE/NFO tokens without modulo fallback, streams bars, detects gaps, and reconnects', async () => {
    const instId = '00000000-0000-0000-0000-000000000010';
    const otherId = '00000000-0000-0000-0000-000000000020';

    const mockPool = {
      connect: async () => ({
        query: async (sql: string) => {
          if (sql.includes('from ref.instrument')) {
            return {
              rows: [
                { id: instId, symbol: 'NIFTY26DECFUT', exchange_code: 'NFO' },
                { id: otherId, symbol: 'INFY', exchange_code: 'NSE' },
              ],
              rowCount: 2,
            };
          }
          if (sql.includes('from ref.symbol_alias')) {
            return {
              rows: [{ instrument_id: otherId, alias_symbol: 'KITE:408065' }],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 0 };
        },
        release: () => {},
      }),
    } as unknown as pg.Pool;

    const sockets: MockSocket[] = [];
    const quotes: KiteTickQuote[] = [];
    const events: BarStreamEvent[] = [];

    const adapter = new KiteMarketDataAdapter({
      apiKey: 'kite-key',
      accessToken: 'kite-token',
      dbPool: mockPool,
      tokenMap: { 999001: 'NFO:NIFTY26DECFUT' },
      defaultTokens: [123456], // Unmapped token must NOT be modulo-mapped
      initialBackoffMs: 10,
      maxBackoffMs: 20,
      heartbeatIntervalMs: 60_000,
      wsFactory: () => {
        const s = new MockSocket();
        sockets.push(s);
        return s;
      },
      onTickQuote: (q) => quotes.push(q),
    });

    const tokenMap = await adapter.resolveTokenMap([]);
    expect(tokenMap.get(999001)).toBe(instId);
    expect(tokenMap.get(408065)).toBe(otherId);
    expect(tokenMap.has(123456)).toBe(false);

    const handle = await adapter.subscribeBars(
      { instrumentIds: [instId], timeframes: ['15m'], mode: 'realtime' },
      (ev) => {
        events.push(ev);
      },
    );

    await new Promise((r) => setTimeout(r, 15));
    expect(sockets).toHaveLength(1);
    const ws1 = sockets[0]!;
    ws1.onopen?.({});
    expect(ws1.sent).toContain(JSON.stringify({ a: 'subscribe', v: [999001] }));
    expect(ws1.sent).toContain(JSON.stringify({ a: 'mode', v: ['full', [999001]] }));
    expect(handle.health().connected).toBe(true);

    // Tick 1 in 09:15 IST (03:45 UTC)
    const t1 = Math.floor(Date.parse('2026-12-01T03:46:00.000Z') / 1000);
    ws1.onmessage?.({
      data: buildFullFrame({
        token: 999001,
        ltp: 24500.25,
        volume: 1000,
        bidPrice: 24500.0,
        bidSize: 75,
        askPrice: 24500.5,
        askSize: 150,
        timestampSec: t1,
      }),
    });

    // Tick 2 in 09:30 IST (04:00 UTC) -> finalizes 09:15 bar
    const t2 = Math.floor(Date.parse('2026-12-01T04:01:00.000Z') / 1000);
    ws1.onmessage?.({
      data: buildFullFrame({
        token: 999001,
        ltp: 24520.0,
        volume: 1500,
        bidPrice: 24519.5,
        bidSize: 75,
        askPrice: 24520.5,
        askSize: 75,
        timestampSec: t2,
      }),
    });

    // Tick 3 skips 09:45 IST and jumps to 10:00 IST -> finalizes 09:30 bar, then tick 4 triggers gap_detected
    const t3 = Math.floor(Date.parse('2026-12-01T04:31:00.000Z') / 1000);
    ws1.onmessage?.({
      data: buildFullFrame({
        token: 999001,
        ltp: 24540.0,
        volume: 2000,
        bidPrice: 24539.5,
        bidSize: 75,
        askPrice: 24540.5,
        askSize: 75,
        timestampSec: t3,
      }),
    });
    const t4 = Math.floor(Date.parse('2026-12-01T04:46:00.000Z') / 1000);
    ws1.onmessage?.({
      data: buildFullFrame({
        token: 999001,
        ltp: 24550.0,
        volume: 2200,
        bidPrice: 24549.5,
        bidSize: 75,
        askPrice: 24550.5,
        askSize: 75,
        timestampSec: t4,
      }),
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(quotes.length).toBe(4);
    expect(quotes[0]!.bidPrice).toBe('24500.0000');
    expect(quotes[0]!.askPrice).toBe('24500.5000');
    expect(events.some((e) => e.kind === 'bar' && e.bar.isPartial === false)).toBe(true);
    expect(events.some((e) => e.kind === 'gap_detected')).toBe(true);

    // Unexpected close triggers reconnect with backoff
    ws1.onclose?.({ code: 1006 });
    await new Promise((r) => setTimeout(r, 40));
    expect(events.some((e) => e.kind === 'reconnecting' && e.attempt === 1)).toBe(true);
    expect(sockets.length).toBeGreaterThanOrEqual(2);

    handle.unsubscribe();
    expect(handle.health().connected).toBe(false);
  });

  it('emits NO_TOKENS_MAPPED error event when no instruments resolve', async () => {
    const adapter = new KiteMarketDataAdapter({
      apiKey: 'kite-key',
      accessToken: 'kite-token',
    });
    const events: BarStreamEvent[] = [];
    const handle = await adapter.subscribeBars(
      { instrumentIds: ['00000000-0000-0000-0000-000000000099'], timeframes: ['15m'], mode: 'realtime' },
      (ev) => {
        events.push(ev);
      },
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'error', code: 'NO_TOKENS_MAPPED', fatal: false });
    expect(handle.health().connected).toBe(false);
    handle.unsubscribe();
  });

  it('dispatches Kite WebSocket JSON order-update postback frames to onOrderUpdate', async () => {
    const instId = '00000000-0000-0000-0000-000000000010';
    const sockets: MockSocket[] = [];
    const orderUpdates: unknown[] = [];

    const adapter = new KiteMarketDataAdapter({
      apiKey: 'kite-key',
      accessToken: 'kite-token',
      tokenMap: { 999001: instId },
      heartbeatIntervalMs: 60_000,
      wsFactory: () => {
        const s = new MockSocket();
        sockets.push(s);
        return s;
      },
      onOrderUpdate: (upd) => {
        orderUpdates.push(upd);
      },
    });

    const handle = await adapter.subscribeBars(
      { instrumentIds: [instId], timeframes: ['15m'], mode: 'realtime' },
      () => {},
    );

    await new Promise((r) => setTimeout(r, 15));
    const ws = sockets[0]!;
    ws.onopen?.({});
    ws.onmessage?.({
      data: JSON.stringify({
        type: 'order',
        data: {
          order_id: '261202000999',
          status: 'COMPLETE',
          filled_quantity: 50,
          average_price: 2450.5,
        },
      }),
    });

    await new Promise((r) => setTimeout(r, 15));
    expect(orderUpdates).toHaveLength(1);
    expect(orderUpdates[0]).toMatchObject({ order_id: '261202000999', status: 'COMPLETE' });
    handle.unsubscribe();
  });
});
