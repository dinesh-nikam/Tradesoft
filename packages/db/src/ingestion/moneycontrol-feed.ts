import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { emitEvent } from '../jobs.ts';
import { LiveBarAggregator, type LiveBar, type LiveTick } from './live-feed.ts';

/**
 * Moneycontrol Real-Time Market Data Feed (Zero Demat, Zero Cost).
 * Queries priceapi.moneycontrol.com/pricefeed for real-time NSE/BSE equities and indices.
 * Provides live OHLCV ticks, aggregates into canonical timeframe bars, and persists to md.market_bar.
 */

export interface McEquityData {
  pricecurrent: string | number;
  OPN: string | number;
  HP: string | number;
  LP: string | number;
  P_C: string | number;
  VOL: string | number;
  symbol: string;
  NSEID?: string | undefined;
  company?: string | undefined;
  lastupd?: string | undefined;
  '52H'?: string | number | undefined;
  '52L'?: string | number | undefined;
}

export interface McEquityResponse {
  code: string;
  message: string;
  data?: McEquityData | undefined;
}

export interface McFeedConfig {
  dbPool: pg.Pool;
  symbols?: string[] | undefined;
  pollIntervalMs?: number | undefined;
  timeframe?: string | undefined;
  log?:
    | {
        info: (...args: unknown[]) => void;
        warn: (...args: unknown[]) => void;
        error: (...args: unknown[]) => void;
        debug: (...args: unknown[]) => void;
      }
    | undefined;
}

export class MoneycontrolFeed {
  private readonly config: McFeedConfig;
  private readonly aggregator: LiveBarAggregator;
  private readonly symbolToInstrumentId = new Map<string, string>();
  private readonly pendingBars = new Map<string, LiveBar>();
  private isRunning = false;

  private static readonly INDEX_MAP: Record<string, string> = {
    'NIFTY 50': 'in%3BNSX',
    NIFTY: 'in%3BNSX',
    SENSEX: 'in%3BSEN',
    'BSE SENSEX': 'in%3BSEN',
    'NIFTY BANK': 'in%3Bnbx',
    BANKNIFTY: 'in%3Bnbx',
    'NIFTY IT': 'in%3BCCN',
  };

  constructor(config: McFeedConfig) {
    this.config = config;
    this.aggregator = new LiveBarAggregator(config.timeframe ?? '15m');
  }

  public async initializeSymbols(): Promise<string[]> {
    const client = await this.config.dbPool.connect();
    try {
      const { rows } = await client.query<{ id: string; symbol: string }>(
        `select i.id, i.symbol
           from ref.instrument i
           join ref.exchange e on e.id = i.exchange_id
          where i.status = 'ACTIVE' and e.code = 'NSE'`,
      );

      for (const r of rows) {
        this.symbolToInstrumentId.set(r.symbol.toUpperCase(), r.id);
      }

      this.config.log?.info(
        `Moneycontrol feed mapped ${this.symbolToInstrumentId.size} NSE instruments from database`,
      );

      if (this.config.symbols && this.config.symbols.length > 0) {
        return this.config.symbols.map((s) => s.toUpperCase());
      }

      return rows.map((r) => r.symbol.toUpperCase());
    } finally {
      client.release();
    }
  }

  public async fetchEquityQuote(symbol: string): Promise<McEquityData | null> {
    const url = `https://priceapi.moneycontrol.com/pricefeed/nse/equitycash/${encodeURIComponent(symbol)}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      throw new Error(`Moneycontrol fetch failed for ${symbol}: HTTP ${res.status}`);
    }

    const json = (await res.json()) as McEquityResponse;
    return json.data ?? null;
  }

  public async fetchIndexQuote(indexKey: string): Promise<McEquityData | null> {
    const code = MoneycontrolFeed.INDEX_MAP[indexKey.toUpperCase()] ?? indexKey;
    const url = `https://priceapi.moneycontrol.com/pricefeed/notapplicable/inidicesindia/${code}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      throw new Error(`Moneycontrol index fetch failed for ${indexKey}: HTTP ${res.status}`);
    }

    const json = (await res.json()) as McEquityResponse;
    return json.data ?? null;
  }

  public parseDataToTick(data: McEquityData, now: Date = new Date()): LiveTick | null {
    const ltp =
      typeof data.pricecurrent === 'number'
        ? data.pricecurrent
        : parseFloat(String(data.pricecurrent).replace(/,/g, ''));
    const open =
      typeof data.OPN === 'number' ? data.OPN : parseFloat(String(data.OPN ?? ltp).replace(/,/g, ''));
    const high = typeof data.HP === 'number' ? data.HP : parseFloat(String(data.HP ?? ltp).replace(/,/g, ''));
    const low = typeof data.LP === 'number' ? data.LP : parseFloat(String(data.LP ?? ltp).replace(/,/g, ''));
    const prevClose =
      typeof data.P_C === 'number' ? data.P_C : parseFloat(String(data.P_C ?? ltp).replace(/,/g, ''));
    const vol =
      typeof data.VOL === 'number' ? data.VOL : parseInt(String(data.VOL ?? '0').replace(/,/g, ''), 10);

    if (isNaN(ltp) || ltp <= 0) return null;

    return {
      instrumentToken: 0,
      lastPrice: ltp,
      open: !isNaN(open) && open > 0 ? open : ltp,
      high: !isNaN(high) && high > 0 ? high : ltp,
      low: !isNaN(low) && low > 0 ? low : ltp,
      close: !isNaN(prevClose) && prevClose > 0 ? prevClose : ltp,
      volume: !isNaN(vol) && vol >= 0 ? vol : 0,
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
      this.config.log?.error('Failed to flush Moneycontrol bars to database:', err);
      throw err;
    } finally {
      client.release();
    }

    return written;
  }

  public async pollCycle(symbols: string[]): Promise<number> {
    let count = 0;
    const now = new Date();

    for (const sym of symbols) {
      const instId = this.symbolToInstrumentId.get(sym);
      if (!instId) continue;

      try {
        const data = await this.fetchEquityQuote(sym);
        if (!data) continue;

        const tick = this.parseDataToTick(data, now);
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
      } catch (err) {
        this.config.log?.error(`Error fetching Moneycontrol quote for ${sym}:`, err);
      }
    }

    if (this.pendingBars.size > 0) {
      await this.flush();
    }

    return count;
  }

  public async start(signal?: AbortSignal): Promise<void> {
    this.isRunning = true;
    const symbols = await this.initializeSymbols();

    if (symbols.length === 0) {
      this.config.log?.warn('No active symbols found for Moneycontrol feed.');
      return;
    }

    const interval = this.config.pollIntervalMs ?? 30_000;
    this.config.log?.info(
      `Starting Moneycontrol feed for ${symbols.length} symbols at ${interval / 1000}s cadence...`,
    );

    while (this.isRunning && !signal?.aborted) {
      const startMs = Date.now();
      try {
        const updated = await this.pollCycle(symbols);
        this.config.log?.info(`Moneycontrol poll cycle updated ${updated} instruments into md.market_bar`);
      } catch (err) {
        this.config.log?.error('Moneycontrol poll cycle error:', err);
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
    this.config.log?.info('Moneycontrol feed stopped cleanly.');
  }

  public stop(): void {
    this.isRunning = false;
  }
}
