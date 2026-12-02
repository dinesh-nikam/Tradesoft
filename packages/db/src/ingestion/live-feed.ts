import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { emitEvent } from '../jobs.ts';

/**
 * Live market-data feed ingestion engine (DIAGRAM 12, 00 §5.1, 03 §1).
 * Connects to live exchange tick streams, aggregates raw ticks into canonical bars,
 * enforces invariant checks, persists partial/finalised bars to md.market_bar, and
 * dispatches ops.domain_event outbox notifications.
 */

export interface LiveTick {
  instrumentToken: number;
  lastPrice: number;
  lastQuantity?: number | undefined;
  averagePrice?: number | undefined;
  volume?: number | undefined;
  buyQuantity?: number | undefined;
  sellQuantity?: number | undefined;
  open?: number | undefined;
  high?: number | undefined;
  low?: number | undefined;
  close?: number | undefined;
  openInterest?: number | undefined;
  bidPrice?: number | undefined;
  askPrice?: number | undefined;
  bidSize?: number | undefined;
  askSize?: number | undefined;
  timestamp?: Date | undefined;
  mode: 'ltp' | 'index_quote' | 'index_full' | 'quote' | 'full';
}

export interface LiveBar {
  instrumentId: string;
  timeframe: string;
  bucketStart: Date;
  sessionDate: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: number;
  turnover: string;
  openInterest: number | null;
  isPartial: boolean;
}

/**
 * Decodes Kite Ticker binary WebSocket frames into structured ticks.
 * Supports LTP (8 bytes), Index Quote (28 bytes), Index Full (32 bytes),
 * Quote (44 bytes), and Full with Market Depth (184 bytes).
 */
export class KiteBinaryProtocol {
  private static readonly DIVISOR = 100.0;

  public static parseFrame(buffer: ArrayBuffer | Buffer): LiveTick[] {
    const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    const ticks: LiveTick[] = [];
    if (bytes.length < 2) return ticks;

    const numPackets = bytes.readUInt16BE(0);
    let offset = 2;

    for (let i = 0; i < numPackets; i++) {
      if (offset + 2 > bytes.length) break;
      const packetLength = bytes.readUInt16BE(offset);
      offset += 2;

      if (offset + packetLength > bytes.length) break;
      const packet = bytes.subarray(offset, offset + packetLength);
      offset += packetLength;

      const tick = this.parsePacket(packet, packetLength);
      if (tick) ticks.push(tick);
    }

    return ticks;
  }

  private static parsePacket(packet: Buffer, length: number): LiveTick | null {
    if (length === 8) {
      const instrumentToken = packet.readUInt32BE(0);
      const ltpRaw = packet.readUInt32BE(4);
      return {
        instrumentToken,
        lastPrice: ltpRaw / this.DIVISOR,
        mode: 'ltp',
      };
    }

    if (length === 28) {
      const instrumentToken = packet.readUInt32BE(0);
      const lastPrice = packet.readUInt32BE(4) / this.DIVISOR;
      const high = packet.readUInt32BE(8) / this.DIVISOR;
      const low = packet.readUInt32BE(12) / this.DIVISOR;
      const open = packet.readUInt32BE(16) / this.DIVISOR;
      const close = packet.readUInt32BE(20) / this.DIVISOR;
      return {
        instrumentToken,
        lastPrice,
        high,
        low,
        open,
        close,
        mode: 'index_quote',
      };
    }

    if (length === 32) {
      const instrumentToken = packet.readUInt32BE(0);
      const lastPrice = packet.readUInt32BE(4) / this.DIVISOR;
      const high = packet.readUInt32BE(8) / this.DIVISOR;
      const low = packet.readUInt32BE(12) / this.DIVISOR;
      const open = packet.readUInt32BE(16) / this.DIVISOR;
      const close = packet.readUInt32BE(20) / this.DIVISOR;
      const tsRaw = packet.readUInt32BE(28);
      return {
        instrumentToken,
        lastPrice,
        high,
        low,
        open,
        close,
        timestamp: tsRaw ? new Date(tsRaw * 1000) : undefined,
        mode: 'index_full',
      };
    }

    if (length === 44 || length === 184) {
      const instrumentToken = packet.readUInt32BE(0);
      const lastPrice = packet.readUInt32BE(4) / this.DIVISOR;
      const lastQuantity = packet.readUInt32BE(8);
      const averagePrice = packet.readUInt32BE(12) / this.DIVISOR;
      const volume = packet.readUInt32BE(16);
      const buyQuantity = packet.readUInt32BE(20);
      const sellQuantity = packet.readUInt32BE(24);
      const open = packet.readUInt32BE(28) / this.DIVISOR;
      const high = packet.readUInt32BE(32) / this.DIVISOR;
      const low = packet.readUInt32BE(36) / this.DIVISOR;
      const close = packet.readUInt32BE(40) / this.DIVISOR;

      let openInterest: number | undefined;
      let timestamp: Date | undefined;
      let bidPrice: number | undefined;
      let askPrice: number | undefined;
      let bidSize: number | undefined;
      let askSize: number | undefined;

      if (length === 184) {
        const oi = packet.readUInt32BE(48);
        const tsRaw = packet.readUInt32BE(60);
        openInterest = oi;
        if (tsRaw > 0) timestamp = new Date(tsRaw * 1000);

        // Depth section: 5 bid entries (bytes 64..123) + 5 ask entries (bytes 124..183), 12 bytes each.
        const rawBidSize = packet.readUInt32BE(64);
        const rawBidPrice = packet.readUInt32BE(68) / this.DIVISOR;
        const rawAskSize = packet.readUInt32BE(124);
        const rawAskPrice = packet.readUInt32BE(128) / this.DIVISOR;
        if (rawBidPrice > 0 && rawBidSize > 0) {
          bidPrice = rawBidPrice;
          bidSize = rawBidSize;
        }
        if (rawAskPrice > 0 && rawAskSize > 0) {
          askPrice = rawAskPrice;
          askSize = rawAskSize;
        }
      }

      return {
        instrumentToken,
        lastPrice,
        lastQuantity,
        averagePrice,
        volume,
        buyQuantity,
        sellQuantity,
        open,
        high,
        low,
        close,
        openInterest,
        ...(bidPrice !== undefined ? { bidPrice } : {}),
        ...(askPrice !== undefined ? { askPrice } : {}),
        ...(bidSize !== undefined ? { bidSize } : {}),
        ...(askSize !== undefined ? { askSize } : {}),
        timestamp,
        mode: length === 44 ? 'quote' : 'full',
      };
    }

    return null;
  }
}

/**
 * Aggregates incoming live ticks into canonical bars for a specified timeframe.
 */
export class LiveBarAggregator {
  private readonly timeframe: string;
  private readonly minutes: number;
  private readonly activeBars = new Map<string, LiveBar>();
  private readonly lastCumVolume = new Map<string, number>();

  constructor(timeframe = '15m') {
    this.timeframe = timeframe;
    this.minutes = this.parseTimeframeMinutes(timeframe);
  }

  private parseTimeframeMinutes(tf: string): number {
    if (tf.endsWith('m')) return parseInt(tf.slice(0, -1), 10);
    if (tf.endsWith('h')) return parseInt(tf.slice(0, -1), 10) * 60;
    if (tf === '1D') return 1440;
    return 15;
  }

  public getBucketStart(date: Date): { bucketStart: Date; sessionDate: string } {
    // Exchange timezone: Asia/Kolkata (UTC + 05:30)
    const offsetMs = 330 * 60_000;
    const istMs = date.getTime() + offsetMs;
    const istDate = new Date(istMs);

    const year = istDate.getUTCFullYear();
    const month = String(istDate.getUTCMonth() + 1).padStart(2, '0');
    const day = String(istDate.getUTCDate()).padStart(2, '0');
    const sessionDate = `${year}-${month}-${day}`;

    const totalMinutes = istDate.getUTCHours() * 60 + istDate.getUTCMinutes();
    const bucketMinute = Math.floor(totalMinutes / this.minutes) * this.minutes;

    const bucketIstMs = Date.UTC(
      year,
      istDate.getUTCMonth(),
      istDate.getUTCDate(),
      Math.floor(bucketMinute / 60),
      bucketMinute % 60,
      0,
      0,
    );
    let bucketStartUtc = new Date(bucketIstMs - offsetMs);

    // Ensure bucketStart falls within the exchange's trading session (09:15 – 15:30 IST).
    // If the calculated bucket falls after the session close, clamp it to the last valid bucket.
    // Session close time in UTC for Asia/Kolkata (+05:30) is 15:30 local => 10:00 UTC.
    const sessionCloseUtc = new Date(Date.UTC(year, istDate.getUTCMonth(), istDate.getUTCDate(), 10, 0, 0));
    if (bucketStartUtc >= sessionCloseUtc) {
      // Move back by one interval to land within the session.
      bucketStartUtc = new Date(sessionCloseUtc.getTime() - this.minutes * 60_000);
    }

    return { bucketStart: bucketStartUtc, sessionDate };
  }

  public processTick(
    instrumentId: string,
    tick: LiveTick,
    now: Date = new Date(),
  ): { finalizedBar: LiveBar | null; currentBar: LiveBar } {
    const tickTime = tick.timestamp ?? now;
    const { bucketStart, sessionDate } = this.getBucketStart(tickTime);
    const priceStr = tick.lastPrice.toFixed(4);

    let finalizedBar: LiveBar | null = null;
    let bar = this.activeBars.get(instrumentId);

    if (bar && bar.bucketStart.getTime() !== bucketStart.getTime()) {
      bar.isPartial = false;
      finalizedBar = { ...bar };
      this.activeBars.delete(instrumentId);
      bar = undefined;
    }

    if (!bar) {
      bar = {
        instrumentId,
        timeframe: this.timeframe,
        bucketStart,
        sessionDate,
        open: priceStr,
        high: priceStr,
        low: priceStr,
        close: priceStr,
        volume: 0,
        turnover: '0.0000',
        openInterest: tick.openInterest ?? null,
        isPartial: true,
      };
      this.activeBars.set(instrumentId, bar);
    }

    // Update OHLC
    const curHigh = parseFloat(bar.high);
    const curLow = parseFloat(bar.low);
    if (tick.lastPrice > curHigh) bar.high = priceStr;
    if (tick.lastPrice < curLow) bar.low = priceStr;
    bar.close = priceStr;

    // Update volume delta
    if (tick.volume !== undefined) {
      const prevCum = this.lastCumVolume.get(instrumentId);
      if (prevCum !== undefined && tick.volume >= prevCum) {
        const delta = tick.volume - prevCum;
        bar.volume += delta;
        const currentTurnover = parseFloat(bar.turnover);
        bar.turnover = (currentTurnover + delta * tick.lastPrice).toFixed(4);
      }
      this.lastCumVolume.set(instrumentId, tick.volume);
    } else if (tick.lastQuantity !== undefined && tick.lastQuantity > 0) {
      bar.volume += tick.lastQuantity;
      const currentTurnover = parseFloat(bar.turnover);
      bar.turnover = (currentTurnover + tick.lastQuantity * tick.lastPrice).toFixed(4);
    }

    if (tick.openInterest !== undefined) {
      bar.openInterest = tick.openInterest;
    }

    return { finalizedBar, currentBar: bar };
  }

  public validateBar(b: LiveBar): boolean {
    const o = parseFloat(b.open);
    const h = parseFloat(b.high);
    const l = parseFloat(b.low);
    const c = parseFloat(b.close);

    return (
      o > 0 && h > 0 && l > 0 && c > 0 && h >= l && h >= o && h >= c && l <= o && l <= c && b.volume >= 0
    );
  }
}

export interface LiveFeedConfig {
  apiKey: string;
  accessToken: string;
  instrumentTokens: number[];
  dbPool: pg.Pool;
  timeframe?: string;
  flushIntervalMs?: number;
  log?: {
    info: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    debug: (...args: unknown[]) => void;
  };
}

/**
 * Real-time market data live feed orchestrator.
 */
export class LiveMarketDataFeed {
  private readonly config: LiveFeedConfig;
  private readonly aggregator: LiveBarAggregator;
  private readonly tokenToInstrument = new Map<number, string>();
  private readonly pendingBars = new Map<string, LiveBar>();
  private flushTimer: NodeJS.Timeout | null = null;
  private isRunning = false;

  constructor(config: LiveFeedConfig) {
    this.config = config;
    this.aggregator = new LiveBarAggregator(config.timeframe ?? '15m');
  }

  public async initializeInstrumentMap(): Promise<void> {
    const client = await this.config.dbPool.connect();
    try {
      const { rows } = await client.query<{ id: string; symbol: string }>(
        `select i.id::text as id, i.symbol
           from ref.instrument i
          where i.status = 'ACTIVE'`,
      );
      const aliasRows = await client.query<{ instrument_id: string; alias_symbol: string }>(
        `select instrument_id::text as instrument_id, alias_symbol
           from ref.symbol_alias
          where valid_to is null
            and (reason = 'KITE_TOKEN' or alias_symbol like 'KITE:%')`,
      );

      const symbolMap = new Map<string, string>();
      for (const r of rows) {
        symbolMap.set(r.symbol.toUpperCase(), r.id);
      }
      for (const a of aliasRows.rows) {
        const key = a.alias_symbol.replace(/^KITE:/i, '').trim();
        symbolMap.set(key, a.instrument_id);
      }

      for (const token of this.config.instrumentTokens) {
        const tokenStr = String(token);
        const mapped = symbolMap.get(tokenStr);
        if (mapped) {
          this.tokenToInstrument.set(token, mapped);
        } else {
          this.config.log?.warn(`Unmapped Kite instrument token ${tokenStr}; skipping tick subscription`);
        }
      }
      this.config.log?.info(`Live feed mapped ${this.tokenToInstrument.size} instrument tokens`);
    } finally {
      client.release();
    }
  }

  public async flush(): Promise<number> {
    if (this.pendingBars.size === 0) return 0;

    const bars = Array.from(this.pendingBars.values());
    this.pendingBars.clear();

    const client = await this.config.dbPool.connect();
    let written = 0;

    try {
      await client.query('begin');

      for (const b of bars) {
        if (!this.aggregator.validateBar(b)) {
          this.config.log?.warn(`Skipping invalid bar: ${b.instrumentId} @ ${b.bucketStart.toISOString()}`);
          continue;
        }

        await client.query(
          `insert into md.market_bar (
             instrument_id, timeframe, bucket_start, session_date,
             open, high, low, close, volume, delivery_volume, delivery_pct,
             open_interest, turnover, is_partial, quality_status, revision,
             created_at, updated_at
           ) values (
             $1::uuid, $2, $3, $4::date,
             $5::numeric, $6::numeric, $7::numeric, $8::numeric, $9, null, null,
             $10, $11::numeric, $12, 'VALIDATED', 1,
             now(), now()
           )
           on conflict (instrument_id, timeframe, bucket_start) do update set
             high = greatest(md.market_bar.high, excluded.high),
             low = least(md.market_bar.low, excluded.low),
             close = excluded.close,
             volume = excluded.volume,
             open_interest = coalesce(excluded.open_interest, md.market_bar.open_interest),
             turnover = coalesce(excluded.turnover, md.market_bar.turnover),
             is_partial = excluded.is_partial,
             updated_at = now()`,
          [
            b.instrumentId,
            b.timeframe,
            b.bucketStart,
            b.sessionDate,
            b.open,
            b.high,
            b.low,
            b.close,
            b.volume,
            b.openInterest,
            b.turnover,
            b.isPartial,
          ],
        );

        await emitEvent(client, {
          type: 'bars.changed',
          aggregateType: 'market_bar',
          aggregateId: b.instrumentId,
          aggregateVersion: 1,
          correlationId: randomUUID(),
          payload: {
            instrumentId: b.instrumentId,
            timeframe: b.timeframe,
            bucketStart: b.bucketStart.toISOString(),
            sessionDate: b.sessionDate,
            isPartial: b.isPartial,
            close: b.close,
            volume: b.volume,
          },
        });

        written++;
      }

      await client.query('commit');
    } catch (err) {
      await client.query('rollback');
      this.config.log?.error('Failed to flush live bars to database:', err);
      throw err;
    } finally {
      client.release();
    }

    return written;
  }

  public handleIncomingTicks(ticks: LiveTick[]): void {
    const now = new Date();
    for (const tick of ticks) {
      const instrumentId = this.tokenToInstrument.get(tick.instrumentToken);
      if (!instrumentId) continue;

      const { finalizedBar, currentBar } = this.aggregator.processTick(instrumentId, tick, now);

      if (finalizedBar) {
        const finKey = `${finalizedBar.instrumentId}:${finalizedBar.bucketStart.getTime()}`;
        this.pendingBars.set(finKey, finalizedBar);
      }

      const curKey = `${currentBar.instrumentId}:${currentBar.bucketStart.getTime()}`;
      this.pendingBars.set(curKey, currentBar);
    }
  }

  public async start(signal?: AbortSignal): Promise<void> {
    this.isRunning = true;
    await this.initializeInstrumentMap();

    const flushInterval = this.config.flushIntervalMs ?? 1000;
    this.flushTimer = setInterval(() => {
      this.flush().catch((err) => {
        this.config.log?.error('Periodic flush failed:', err);
      });
    }, flushInterval);

    const wsUrl = `wss://ws.kite.trade?api_key=${this.config.apiKey}&access_token=${this.config.accessToken}`;

    let backoff = 1000;
    while (this.isRunning && !signal?.aborted) {
      try {
        this.config.log?.info(`Connecting to live exchange feed: ${wsUrl.split('?')[0]}`);

        await new Promise<void>((resolve, reject) => {
          const ws = new globalThis.WebSocket(wsUrl);
          ws.binaryType = 'arraybuffer';

          let heartbeatTimer: NodeJS.Timeout | null = null;

          const cleanup = () => {
            if (heartbeatTimer) clearInterval(heartbeatTimer);
            try {
              ws.close();
            } catch {
              // ignore
            }
          };

          if (signal) {
            signal.addEventListener(
              'abort',
              () => {
                cleanup();
                resolve();
              },
              { once: true },
            );
          }

          ws.onopen = () => {
            backoff = 1000;
            this.config.log?.info('Connected to live broker stream. Subscribing tokens...');

            ws.send(JSON.stringify({ a: 'subscribe', v: this.config.instrumentTokens }));
            ws.send(JSON.stringify({ a: 'mode', v: ['full', this.config.instrumentTokens] }));

            heartbeatTimer = setInterval(() => {
              if (ws.readyState === ws.OPEN) {
                // Heartbeat ping
                try {
                  ws.send(JSON.stringify({ a: 'ping' }));
                } catch {
                  // ignore
                }
              }
            }, 5000);
          };

          ws.onmessage = (event) => {
            if (event.data instanceof ArrayBuffer) {
              const ticks = KiteBinaryProtocol.parseFrame(event.data);
              this.handleIncomingTicks(ticks);
            } else if (typeof event.data === 'string') {
              this.config.log?.debug(`Broker control message: ${event.data}`);
            }
          };

          ws.onerror = (err) => {
            this.config.log?.error('Live WebSocket error:', err);
          };

          ws.onclose = (ev) => {
            cleanup();
            if (this.isRunning && !signal?.aborted) {
              this.config.log?.warn(`WebSocket closed (code: ${ev.code}). Reconnecting in ${backoff}ms...`);
              reject(new Error(`WebSocket closed with code ${ev.code}`));
            } else {
              resolve();
            }
          };
        });
      } catch (err) {
        this.config.log?.error('Live feed connection error:', err);
        if (!this.isRunning || signal?.aborted) break;
        await new Promise((r) => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 30_000);
      }
    }

    await this.stop();
  }

  public async stop(): Promise<void> {
    this.isRunning = false;
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush();
    this.config.log?.info('Live market data feed stopped and pending bars flushed.');
  }
}
