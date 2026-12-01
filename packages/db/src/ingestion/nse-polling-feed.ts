import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { emitEvent } from '../jobs.ts';
import { LiveBarAggregator, type LiveBar, type LiveTick } from './live-feed.ts';

/**
 * NSE Official Website Session & API Polling Client (Zero Demat, Zero Cost).
 * Maintains a live browser-like session with nseindia.com, rotates cookies,
 * fetches real quotes / index constituents, aggregates them into canonical bars,
 * and persists to md.market_bar while dispatching ops.domain_event notifications.
 */

export interface NseQuotePriceInfo {
  lastPrice: number;
  open: number;
  close?: number | undefined;
  previousClose?: number | undefined;
  intraDayHighLow?:
    | {
        min: number;
        max: number;
        value: number;
      }
    | undefined;
  totalTradedVolume?: number | undefined;
  totalTradedValue?: number | undefined;
}

export interface NseQuoteResponse {
  info?:
    | {
        symbol: string;
        companyName: string;
        series: string;
      }
    | undefined;
  priceInfo?: NseQuotePriceInfo | undefined;
  securityWiseDP?:
    | {
        quantityTraded?: number | undefined;
        deliveryQuantity?: number | undefined;
        deliveryToTradedQuantity?: number | undefined;
      }
    | undefined;
}

export interface NseIndexConstituent {
  symbol: string;
  open: number;
  dayHigh: number;
  dayLow: number;
  lastPrice: number;
  previousClose: number;
  change: number;
  pChange: number;
  totalTradedVolume: number;
  totalTradedValue: number;
  lastUpdateTime?: string | undefined;
}

export interface NseIndexResponse {
  name: string;
  data: NseIndexConstituent[];
}

export class NseSessionManager {
  private cookies = new Map<string, string>();
  private lastInitTime = 0;
  private readonly sessionTtlMs = 8 * 60 * 1000; // 8 minutes

  private readonly headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    Accept:
      'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept-Encoding': 'gzip, deflate, br',
    Connection: 'keep-alive',
    'sec-ch-ua': '"Chromium";v="122", "Not(A:Brand";v="24", "Google Chrome";v="122"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    'Upgrade-Insecure-Requests': '1',
  };

  private getCookieHeader(): string {
    const pairs: string[] = [];
    for (const [k, v] of this.cookies.entries()) {
      pairs.push(`${k}=${v}`);
    }
    return pairs.join('; ');
  }

  private updateCookiesFromHeaders(setCookieHeaders: string[]): void {
    for (const cookieStr of setCookieHeaders) {
      const parts = cookieStr.split(';');
      const first = parts[0]?.trim();
      if (!first) continue;
      const eqIdx = first.indexOf('=');
      if (eqIdx > 0) {
        const key = first.slice(0, eqIdx).trim();
        const val = first.slice(eqIdx + 1).trim();
        this.cookies.set(key, val);
      }
    }
  }

  public async initSession(): Promise<void> {
    const now = Date.now();
    if (this.cookies.size > 0 && now - this.lastInitTime < this.sessionTtlMs) {
      return;
    }

    const res = await fetch('https://www.nseindia.com', {
      method: 'GET',
      headers: this.headers,
    });

    if (res.headers.getSetCookie) {
      this.updateCookiesFromHeaders(res.headers.getSetCookie());
    } else {
      const single = res.headers.get('set-cookie');
      if (single) this.updateCookiesFromHeaders([single]);
    }

    this.lastInitTime = Date.now();
  }

  public async fetchJson<T>(url: string): Promise<T> {
    await this.initSession();

    const apiHeaders: Record<string, string> = {
      ...this.headers,
      Accept: 'application/json, text/plain, */*',
      Referer: 'https://www.nseindia.com/',
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'same-origin',
      Cookie: this.getCookieHeader(),
    };

    let res = await fetch(url, { method: 'GET', headers: apiHeaders });

    // If session expired or blocked, refresh session once and retry
    if (res.status === 401 || res.status === 403) {
      this.cookies.clear();
      this.lastInitTime = 0;
      await this.initSession();
      apiHeaders['Cookie'] = this.getCookieHeader();
      res = await fetch(url, { method: 'GET', headers: apiHeaders });
    }

    if (!res.ok) {
      throw new Error(`NSE API request to ${url} failed with HTTP ${res.status} ${res.statusText}`);
    }

    return (await res.json()) as T;
  }
}

export interface NsePollingConfig {
  dbPool: pg.Pool;
  symbols?: string[] | undefined;
  indices?: string[] | undefined;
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

/**
 * Continuous polling worker streaming real prices from nseindia.com into md.market_bar.
 */
export class NsePollingFeed {
  private readonly config: NsePollingConfig;
  private readonly session = new NseSessionManager();
  private readonly aggregator: LiveBarAggregator;
  private readonly symbolToInstrumentId = new Map<string, string>();
  private readonly pendingBars = new Map<string, LiveBar>();
  private isRunning = false;

  constructor(config: NsePollingConfig) {
    this.config = config;
    this.aggregator = new LiveBarAggregator(config.timeframe ?? '15m');
  }

  public async initializeSymbols(): Promise<void> {
    const client = await this.config.dbPool.connect();
    try {
      const { rows } = await client.query<{ id: string; symbol: string }>(
        `select i.id, i.symbol
           from ref.instrument i
           join ref.exchange e on e.id = i.exchange_id
          where e.code = 'NSE' and i.status = 'ACTIVE'`,
      );

      for (const r of rows) {
        this.symbolToInstrumentId.set(r.symbol.toUpperCase(), r.id);
      }
      this.config.log?.info(
        `NSE Poller mapped ${this.symbolToInstrumentId.size} NSE instruments from database`,
      );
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
      this.config.log?.error('Failed to flush polled NSE bars to database:', err);
      throw err;
    } finally {
      client.release();
    }

    return written;
  }

  public async pollIndex(indexName: string): Promise<number> {
    const encoded = encodeURIComponent(indexName);
    const url = `https://www.nseindia.com/api/equity-stockIndices?index=${encoded}`;
    const res = await this.session.fetchJson<NseIndexResponse>(url);

    if (!res?.data || !Array.isArray(res.data)) return 0;

    let processed = 0;
    const now = new Date();

    for (const item of res.data) {
      const sym = item.symbol?.toUpperCase();
      if (!sym) continue;

      const instId = this.symbolToInstrumentId.get(sym);
      if (!instId) continue;

      const tick: LiveTick = {
        instrumentToken: 0,
        lastPrice: item.lastPrice,
        open: item.open,
        high: item.dayHigh,
        low: item.dayLow,
        close: item.previousClose,
        volume: item.totalTradedVolume,
        timestamp: now,
        mode: 'quote',
      };

      const { finalizedBar, currentBar } = this.aggregator.processTick(instId, tick, now);

      if (finalizedBar) {
        this.pendingBars.set(
          `${finalizedBar.instrumentId}:${finalizedBar.bucketStart.getTime()}`,
          finalizedBar,
        );
      }
      this.pendingBars.set(`${currentBar.instrumentId}:${currentBar.bucketStart.getTime()}`, currentBar);
      processed++;
    }

    return processed;
  }

  public async pollSymbol(symbol: string): Promise<boolean> {
    const symUpper = symbol.toUpperCase();
    const instId = this.symbolToInstrumentId.get(symUpper);
    if (!instId) return false;

    const url = `https://www.nseindia.com/api/quote-equity?symbol=${encodeURIComponent(symUpper)}`;
    const res = await this.session.fetchJson<NseQuoteResponse>(url);

    const priceInfo = res?.priceInfo;
    if (!priceInfo || !priceInfo.lastPrice) return false;

    const now = new Date();
    const tick: LiveTick = {
      instrumentToken: 0,
      lastPrice: priceInfo.lastPrice,
      open: priceInfo.open,
      high: priceInfo.intraDayHighLow?.max ?? priceInfo.lastPrice,
      low: priceInfo.intraDayHighLow?.min ?? priceInfo.lastPrice,
      close: priceInfo.previousClose,
      volume: priceInfo.totalTradedVolume ?? res.securityWiseDP?.quantityTraded ?? 0,
      timestamp: now,
      mode: 'quote',
    };

    const { finalizedBar, currentBar } = this.aggregator.processTick(instId, tick, now);

    if (finalizedBar) {
      this.pendingBars.set(
        `${finalizedBar.instrumentId}:${finalizedBar.bucketStart.getTime()}`,
        finalizedBar,
      );
    }
    this.pendingBars.set(`${currentBar.instrumentId}:${currentBar.bucketStart.getTime()}`, currentBar);

    return true;
  }

  public async pollCycle(): Promise<number> {
    let count = 0;
    const indices = this.config.indices ?? ['NIFTY 50'];
    for (const idx of indices) {
      try {
        const n = await this.pollIndex(idx);
        count += n;
      } catch (err) {
        this.config.log?.error(`Failed polling NSE index ${idx}:`, err);
      }
    }

    if (this.config.symbols) {
      for (const sym of this.config.symbols) {
        try {
          const ok = await this.pollSymbol(sym);
          if (ok) count++;
        } catch (err) {
          this.config.log?.error(`Failed polling NSE symbol ${sym}:`, err);
        }
      }
    }

    if (this.pendingBars.size > 0) {
      await this.flush();
    }

    return count;
  }

  public async start(signal?: AbortSignal): Promise<void> {
    this.isRunning = true;
    await this.initializeSymbols();

    const interval = this.config.pollIntervalMs ?? 60_000;
    this.config.log?.info(`Starting NSE live polling feed at ${interval / 1000}s cadence...`);

    while (this.isRunning && !signal?.aborted) {
      const startMs = Date.now();
      try {
        const updated = await this.pollCycle();
        this.config.log?.info(`Poll cycle completed: ${updated} instruments updated into md.market_bar`);
      } catch (err) {
        this.config.log?.error('Poll cycle error:', err);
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
    this.config.log?.info('NSE polling feed stopped cleanly.');
  }

  public stop(): void {
    this.isRunning = false;
  }
}
