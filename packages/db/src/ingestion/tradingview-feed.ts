import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { emitEvent } from '../jobs.ts';
import { LiveBarAggregator, type LiveBar, type LiveTick } from './live-feed.ts';

/**
 * TradingView India Real-Time Scanner Feed (Zero Demat, Zero Cost, High Throughput).
 * Queries scanner.tradingview.com/india/scan for live prices and day metrics in bulk batches.
 * Aggregates into canonical bars and persists to md.market_bar with outbox domain events.
 */

export interface TvScanRow {
  s: string; // e.g. "NSE:RELIANCE"
  d: (string | number | null)[];
}

export interface TvScanResponse {
  totalCount: number;
  data: TvScanRow[];
}

export interface TradingViewFeedConfig {
  dbPool: pg.Pool;
  symbols?: string[] | undefined;
  pollIntervalMs?: number | undefined;
  timeframe?: string | undefined;
  batchSize?: number | undefined;
  log?:
    | {
        info: (...args: unknown[]) => void;
        warn: (...args: unknown[]) => void;
        error: (...args: unknown[]) => void;
        debug: (...args: unknown[]) => void;
      }
    | undefined;
}

export class TradingViewFeed {
  private readonly config: TradingViewFeedConfig;
  private readonly aggregator: LiveBarAggregator;
  private readonly symbolToInstrumentId = new Map<string, string>();
  private readonly pendingBars = new Map<string, LiveBar>();
  private isRunning = false;

  constructor(config: TradingViewFeedConfig) {
    this.config = config;
    this.aggregator = new LiveBarAggregator(config.timeframe ?? '15m');
  }

  public async initializeSymbols(): Promise<string[]> {
    const client = await this.config.dbPool.connect();
    try {
      const { rows } = await client.query<{ id: string; symbol: string; exchange_code: string }>(
        `select i.id, i.symbol, e.code as exchange_code
           from ref.instrument i
           join ref.exchange e on e.id = i.exchange_id
          where i.status = 'ACTIVE' and e.code in ('NSE', 'BSE')`,
      );

      for (const r of rows) {
        const key = `${r.exchange_code}:${r.symbol}`.toUpperCase();
        this.symbolToInstrumentId.set(key, r.id);
        // Fallback for bare symbol
        if (!this.symbolToInstrumentId.has(r.symbol.toUpperCase())) {
          this.symbolToInstrumentId.set(r.symbol.toUpperCase(), r.id);
        }
      }

      this.config.log?.info(
        `TradingView feed mapped ${this.symbolToInstrumentId.size} instruments from database`,
      );

      if (this.config.symbols && this.config.symbols.length > 0) {
        return this.config.symbols.map((s) => (s.includes(':') ? s : `NSE:${s}`));
      }

      // Default to active NSE instruments
      const nseTickers: string[] = [];
      for (const r of rows) {
        if (r.exchange_code === 'NSE') {
          nseTickers.push(`NSE:${r.symbol}`);
        }
      }
      return nseTickers;
    } finally {
      client.release();
    }
  }

  public async fetchTickers(tickers: string[]): Promise<TvScanRow[]> {
    const url = 'https://scanner.tradingview.com/india/scan';
    const payload = {
      symbols: { tickers },
      columns: ['name', 'close', 'open', 'high', 'low', 'volume', 'change'],
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      throw new Error(`TradingView scan failed with HTTP ${res.status} ${res.statusText}`);
    }

    const data = (await res.json()) as TvScanResponse;
    return data.data ?? [];
  }

  public parseRow(row: TvScanRow, now: Date = new Date()): LiveTick | null {
    // Columns: ['name', 'close', 'open', 'high', 'low', 'volume', 'change']
    const d = row.d;
    if (!d || d.length < 6) return null;

    const closePrice = typeof d[1] === 'number' ? d[1] : parseFloat(String(d[1] ?? '0'));
    const openPrice = typeof d[2] === 'number' ? d[2] : parseFloat(String(d[2] ?? '0'));
    const highPrice = typeof d[3] === 'number' ? d[3] : parseFloat(String(d[3] ?? '0'));
    const lowPrice = typeof d[4] === 'number' ? d[4] : parseFloat(String(d[4] ?? '0'));
    const volume = typeof d[5] === 'number' ? d[5] : parseInt(String(d[5] ?? '0'), 10);

    if (isNaN(closePrice) || closePrice <= 0) return null;

    return {
      instrumentToken: 0,
      lastPrice: closePrice,
      open: !isNaN(openPrice) && openPrice > 0 ? openPrice : closePrice,
      high: !isNaN(highPrice) && highPrice > 0 ? highPrice : closePrice,
      low: !isNaN(lowPrice) && lowPrice > 0 ? lowPrice : closePrice,
      close: closePrice,
      volume: !isNaN(volume) && volume >= 0 ? volume : 0,
      timestamp: now,
      mode: 'quote',
    };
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
      this.config.log?.error('Failed to flush TradingView bars to database:', err);
      throw err;
    } finally {
      client.release();
    }

    return written;
  }

  public async pollCycle(tickers: string[]): Promise<number> {
    const batchSize = this.config.batchSize ?? 100;
    let count = 0;
    const now = new Date();

    for (let i = 0; i < tickers.length; i += batchSize) {
      const batch = tickers.slice(i, i + batchSize);
      try {
        const rows = await this.fetchTickers(batch);
        for (const row of rows) {
          const symKey = row.s.toUpperCase();
          const bareSym = symKey.includes(':') ? symKey.split(':')[1]! : symKey;
          const instId = this.symbolToInstrumentId.get(symKey) ?? this.symbolToInstrumentId.get(bareSym);

          if (!instId) continue;

          const tick = this.parseRow(row, now);
          if (!tick) continue;

          const { finalizedBar, currentBar } = this.aggregator.processTick(instId, tick, now);

          if (finalizedBar) {
            this.pendingBars.set(
              `${finalizedBar.instrumentId}:${finalizedBar.bucketStart.getTime()}`,
              finalizedBar,
            );
          }
          this.pendingBars.set(`${currentBar.instrumentId}:${currentBar.bucketStart.getTime()}`, currentBar);
          count++;
        }
      } catch (err) {
        this.config.log?.error(`Error fetching TradingView batch starting at index ${i}:`, err);
      }
    }

    if (this.pendingBars.size > 0) {
      await this.flush();
    }

    return count;
  }

  public async start(signal?: AbortSignal): Promise<void> {
    this.isRunning = true;
    const tickers = await this.initializeSymbols();

    if (tickers.length === 0) {
      this.config.log?.warn('No active tickers found for TradingView polling.');
      return;
    }

    const interval = this.config.pollIntervalMs ?? 30_000;
    this.config.log?.info(
      `Starting TradingView scanner feed for ${tickers.length} tickers at ${interval / 1000}s cadence...`,
    );

    while (this.isRunning && !signal?.aborted) {
      const startMs = Date.now();
      try {
        const updated = await this.pollCycle(tickers);
        this.config.log?.info(`TradingView poll cycle updated ${updated} instruments into md.market_bar`);
      } catch (err) {
        this.config.log?.error('TradingView poll cycle error:', err);
      }

      const elapsed = Date.now() - startMs;
      const sleepTime = Math.max(1000, interval - elapsed);

      try {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, sleepTime);
          if (signal) {
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(t);
                resolve();
              },
              { once: true },
            );
          }
        });
      } catch {
        break;
      }
    }

    await this.flush();
    this.config.log?.info('TradingView feed stopped cleanly.');
  }

  public stop(): void {
    this.isRunning = false;
  }
}
