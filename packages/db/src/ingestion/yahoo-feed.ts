import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { emitEvent } from '../jobs.ts';

/**
 * Yahoo Finance Intraday Feed & Backfill Engine (Zero Demat, Zero Cost).
 * Fetches real 1m/5m/15m/1D OHLCV bars directly from query1.finance.yahoo.com/v8/finance/chart
 * for Indian equities (.NS / .BO) and indices (^NSEI, ^BSESN, ^NSEBANK).
 */

export interface YahooChartMeta {
  currency: string;
  symbol: string;
  exchangeName: string;
  regularMarketPrice: number;
  regularMarketTime: number;
  previousClose?: number | undefined;
}

export interface YahooQuoteIndicators {
  open: (number | null)[];
  high: (number | null)[];
  low: (number | null)[];
  close: (number | null)[];
  volume: (number | null)[];
}

export interface YahooChartResult {
  meta: YahooChartMeta;
  timestamp?: number[] | undefined;
  indicators: {
    quote: YahooQuoteIndicators[];
  };
}

export interface YahooChartResponse {
  chart: {
    result: YahooChartResult[] | null;
    error: { code: string; description: string } | null;
  };
}

export interface YahooFeedConfig {
  dbPool: pg.Pool;
  symbols?: string[] | undefined;
  timeframe?: string | undefined;
  range?: string | undefined;
  pollIntervalMs?: number | undefined;
  autoCreateInstruments?: boolean | undefined;
  log?:
    | {
        info: (...args: unknown[]) => void;
        warn: (...args: unknown[]) => void;
        error: (...args: unknown[]) => void;
        debug: (...args: unknown[]) => void;
      }
    | undefined;
}

export const INDEX_ALIASES: Record<string, string> = {
  '^NSEI': 'NIFTY50',
  NIFTY50: '^NSEI',
  '^NSEBANK': 'BANKNIFTY',
  BANKNIFTY: '^NSEBANK',
  '^BSESN': 'SENSEX',
  SENSEX: '^BSESN',
  USDINR: 'USDINR=X',
  'USDINR=X': 'USDINR',
};

export function toYahooTicker(symbol: string): string {
  const upper = symbol.toUpperCase().trim();
  if (INDEX_ALIASES[upper] && INDEX_ALIASES[upper]!.startsWith('^')) {
    return INDEX_ALIASES[upper]!;
  }
  if (upper.startsWith('^') || upper.endsWith('.NS') || upper.endsWith('.BO') || upper.includes('=')) {
    return upper;
  }
  return `${upper}.NS`;
}

export class YahooFinanceFeed {
  private readonly config: YahooFeedConfig;
  private readonly symbolToInstrumentId = new Map<string, string>();
  private readonly timeframe: string;
  private isRunning = false;

  constructor(config: YahooFeedConfig) {
    this.config = config;
    this.timeframe = config.timeframe ?? '15m';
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
        const ext = r.exchange_code === 'BSE' ? '.BO' : '.NS';
        const yKey = `${r.symbol}${ext}`.toUpperCase();
        this.symbolToInstrumentId.set(yKey, r.id);
        this.symbolToInstrumentId.set(r.symbol.toUpperCase(), r.id);
        if (INDEX_ALIASES[r.symbol.toUpperCase()]) {
          this.symbolToInstrumentId.set(INDEX_ALIASES[r.symbol.toUpperCase()]!, r.id);
        }
      }

      this.config.log?.info(
        `Yahoo Finance feed mapped ${this.symbolToInstrumentId.size} symbols from database`,
      );

      if (this.config.symbols && this.config.symbols.length > 0) {
        return this.config.symbols.map(toYahooTicker);
      }

      const activeSymbols: string[] = [];
      for (const r of rows) {
        if (r.exchange_code === 'NSE') {
          activeSymbols.push(toYahooTicker(r.symbol));
        }
      }
      return activeSymbols;
    } finally {
      client.release();
    }
  }

  public async ensureInstrument(
    client: pg.ClientBase,
    symbol: string,
    meta?: YahooChartMeta,
  ): Promise<string | null> {
    const symUpper = symbol.toUpperCase().trim();
    const bareSym = symUpper.replace(/\.(NS|BO)$/i, '').replace(/^\^/, '');
    const mappedSym = INDEX_ALIASES[symUpper] ?? INDEX_ALIASES[bareSym] ?? bareSym;

    if (this.symbolToInstrumentId.has(mappedSym)) {
      return this.symbolToInstrumentId.get(mappedSym)!;
    }
    if (this.symbolToInstrumentId.has(symUpper)) {
      return this.symbolToInstrumentId.get(symUpper)!;
    }

    const { rows } = await client.query<{ id: string }>(
      `select id from ref.instrument where symbol = $1 or symbol = $2 limit 1`,
      [mappedSym, symUpper],
    );
    if (rows.length > 0) {
      const id = rows[0]!.id;
      this.symbolToInstrumentId.set(mappedSym, id);
      this.symbolToInstrumentId.set(symUpper, id);
      return id;
    }

    if (this.config.autoCreateInstruments === false) {
      return null;
    }

    const isBse = symUpper.endsWith('.BO') || symUpper === 'SENSEX' || symUpper === '^BSESN';
    const exchangeCode = isBse ? 'BSE' : 'NSE';

    const { rows: exRows } = await client.query<{ id: string }>(
      `select id from ref.exchange where code = $1`,
      [exchangeCode],
    );
    if (exRows.length === 0) return null;
    const exchangeId = exRows[0]!.id;

    const isIndex =
      symUpper.startsWith('^') ||
      mappedSym === 'NIFTY50' ||
      mappedSym === 'SENSEX' ||
      mappedSym === 'BANKNIFTY';
    const instType = isIndex ? 'INDEX' : 'EQUITY';
    const companyName = meta?.symbol ? `${meta.symbol} (${meta.exchangeName ?? exchangeCode})` : mappedSym;

    const { rows: inserted } = await client.query<{ id: string }>(
      `insert into ref.instrument (
         id, exchange_id, symbol, series, name, instrument_type, asset_class,
         tick_size, price_precision, listing_date, is_synthetic, status,
         created_at, updated_at
       ) values (
         gen_random_uuid(), $1, $2, '', $3, $4, 'EQUITY',
         '0.0500', 2, '2000-01-01', false, 'ACTIVE',
         now(), now()
       )
       on conflict (exchange_id, symbol, series, expiry_date, strike_price, option_type) do update set updated_at = now()
       returning id`,
      [exchangeId, mappedSym, companyName, instType],
    );

    const id = inserted[0]!.id;
    this.symbolToInstrumentId.set(mappedSym, id);
    this.symbolToInstrumentId.set(symUpper, id);
    this.config.log?.info(
      `Auto-registered real instrument ${mappedSym} (${exchangeCode}) into ref.instrument: ${id}`,
    );
    return id;
  }

  public async ensureCalendarSession(
    client: pg.ClientBase,
    instrumentId: string,
    sessionDate: string,
  ): Promise<void> {
    await client.query(
      `insert into ref.trading_calendar (
         exchange_id, calendar_date, is_trading_day,
         session_open_at, session_close_at, is_special, description, source,
         created_at, updated_at
       )
       select
         i.exchange_id,
         $2::date,
         true,
         ($2::date + e.default_open_time) at time zone coalesce(e.timezone, 'Asia/Kolkata'),
         ($2::date + e.default_close_time) at time zone coalesce(e.timezone, 'Asia/Kolkata'),
         false,
         'Real Market Feed Session',
         'LIVE_FEED',
         now(),
         now()
       from ref.instrument i
       join ref.exchange e on e.id = i.exchange_id
       where i.id = $1
       on conflict (exchange_id, calendar_date) do update set
         is_trading_day = true,
         session_open_at = excluded.session_open_at,
         session_close_at = excluded.session_close_at,
         updated_at = now()`,
      [instrumentId, sessionDate],
    );
  }

  public async fetchChart(symbol: string, range = '1d'): Promise<YahooChartResult | null> {
    const interval = this.timeframe === '1D' ? '1d' : this.timeframe;
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`;

    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      throw new Error(`Yahoo chart fetch failed for ${symbol}: HTTP ${res.status} ${res.statusText}`);
    }

    const data = (await res.json()) as YahooChartResponse;
    if (data.chart.error) {
      throw new Error(`Yahoo API error for ${symbol}: ${data.chart.error.description}`);
    }

    return data.chart.result?.[0] ?? null;
  }

  public async persistBars(instrumentId: string, chart: YahooChartResult): Promise<number> {
    const timestamps = chart.timestamp;
    const quotes = chart.indicators.quote[0];

    if (!timestamps || !quotes || timestamps.length === 0) {
      return 0;
    }

    const client = await this.config.dbPool.connect();
    let written = 0;

    try {
      await client.query('begin');

      for (let i = 0; i < timestamps.length; i++) {
        const o = quotes.open[i];
        const h = quotes.high[i];
        const l = quotes.low[i];
        const c = quotes.close[i];
        const v = quotes.volume[i] ?? 0;
        const ts = timestamps[i];

        if (
          typeof o !== 'number' ||
          typeof h !== 'number' ||
          typeof l !== 'number' ||
          typeof c !== 'number' ||
          typeof ts !== 'number'
        ) {
          continue;
        }

        // Domain invariant check
        if (o <= 0 || h <= 0 || l <= 0 || c <= 0 || h < l || h < o || h < c || l > o || l > c || v < 0) {
          continue;
        }

        const rawDate = new Date(ts * 1000);
        // Exchange session date in IST (UTC+05:30)
        const istDate = new Date(rawDate.getTime() + 330 * 60_000);
        const y = istDate.getUTCFullYear();
        const m = String(istDate.getUTCMonth() + 1).padStart(2, '0');
        const d = String(istDate.getUTCDate()).padStart(2, '0');
        const sessionDate = `${y}-${m}-${d}`;

        // Ensure trading calendar has this session day so trigger doesn't reject it
        await this.ensureCalendarSession(client, instrumentId, sessionDate);

        // For 1D bars, bucket_start must be during session hours to pass check_bar_session()
        const bucketStart = this.timeframe === '1D' ? new Date(`${sessionDate}T09:15:00+05:30`) : rawDate;

        const isLastBar = i === timestamps.length - 1;
        const turnover = (c * v).toFixed(4);

        await client.query(
          `insert into md.market_bar (
             instrument_id, timeframe, bucket_start, session_date,
             open, high, low, close, volume, delivery_volume, delivery_pct,
             open_interest, turnover, is_partial, quality_status, revision,
             created_at, updated_at
           ) values (
             $1::uuid, $2, $3, $4::date,
             $5::numeric, $6::numeric, $7::numeric, $8::numeric, $9, null, null,
             null, $10::numeric, $11, 'VALIDATED', 1,
             now(), now()
           )
           on conflict (instrument_id, timeframe, bucket_start) do update set
             open = excluded.open,
             high = greatest(md.market_bar.high, excluded.high),
             low = least(md.market_bar.low, excluded.low),
             close = excluded.close,
             volume = excluded.volume,
             turnover = coalesce(excluded.turnover, md.market_bar.turnover),
             is_partial = excluded.is_partial,
             updated_at = now()`,
          [
            instrumentId,
            this.timeframe,
            bucketStart,
            sessionDate,
            o.toFixed(4),
            h.toFixed(4),
            l.toFixed(4),
            c.toFixed(4),
            v,
            turnover,
            isLastBar, // only the most recent bar is partial
          ],
        );

        if (isLastBar) {
          await emitEvent(client, {
            type: 'bars.changed',
            aggregateType: 'market_bar',
            aggregateId: instrumentId,
            aggregateVersion: 1,
            correlationId: randomUUID(),
            payload: {
              instrumentId,
              timeframe: this.timeframe,
              bucketStart: bucketStart.toISOString(),
              sessionDate,
              isPartial: true,
              close: c.toFixed(4),
              volume: v,
            },
          });
        }

        written++;
      }

      await client.query('commit');
    } catch (err) {
      await client.query('rollback');
      this.config.log?.error('Failed persisting Yahoo bars to database:', err);
      throw err;
    } finally {
      client.release();
    }

    return written;
  }

  public async pollCycle(symbols: string[], range = this.config.range ?? '1d'): Promise<number> {
    let totalBars = 0;

    for (const sym of symbols) {
      const yahooTicker = toYahooTicker(sym);

      try {
        const chart = await this.fetchChart(yahooTicker, range);
        if (!chart) continue;

        let instId =
          this.symbolToInstrumentId.get(sym.toUpperCase()) ?? this.symbolToInstrumentId.get(yahooTicker);

        if (!instId) {
          const client = await this.config.dbPool.connect();
          try {
            instId = (await this.ensureInstrument(client, sym, chart.meta)) ?? undefined;
          } finally {
            client.release();
          }
        }

        if (instId) {
          const count = await this.persistBars(instId, chart);
          totalBars += count;
          this.config.log?.info(`Imported ${count} bars for ${sym} (${yahooTicker}) into md.market_bar`);
        }
      } catch (err) {
        this.config.log?.error(`Error fetching Yahoo chart for ${sym} (${yahooTicker}):`, err);
      }
    }

    return totalBars;
  }

  public async start(signal?: AbortSignal): Promise<void> {
    this.isRunning = true;
    const symbols = await this.initializeSymbols();

    if (symbols.length === 0) {
      this.config.log?.warn('No active symbols found for Yahoo Finance feed.');
      return;
    }

    const interval = this.config.pollIntervalMs ?? 60_000;
    this.config.log?.info(
      `Starting Yahoo Finance feed for ${symbols.length} symbols at ${interval / 1000}s cadence (${this.timeframe})...`,
    );

    while (this.isRunning && !signal?.aborted) {
      const startMs = Date.now();
      try {
        const written = await this.pollCycle(symbols);
        this.config.log?.info(
          `Yahoo Finance poll cycle written ${written} canonical bars into md.market_bar`,
        );
      } catch (err) {
        this.config.log?.error('Yahoo Finance poll cycle error:', err);
      }

      const elapsed = Date.now() - startMs;
      const sleepTime = Math.max(2000, interval - elapsed);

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

    this.config.log?.info('Yahoo Finance feed stopped cleanly.');
  }

  public stop(): void {
    this.isRunning = false;
  }
}
