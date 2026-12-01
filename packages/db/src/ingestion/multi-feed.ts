import type pg from 'pg';
import { TradingViewFeed } from './tradingview-feed.ts';
import { MoneycontrolFeed } from './moneycontrol-feed.ts';
import { NsePollingFeed } from './nse-polling-feed.ts';
import { YahooFinanceFeed } from './yahoo-feed.ts';

/**
 * Multi-Provider Resilient Feed Engine (Zero Demat, Zero Cost, 100% Free).
 * Aggregates across multiple free endpoints (TradingView, Moneycontrol, NSE Official, Yahoo Finance)
 * with automatic fallback logic to prevent downtime or rate limits.
 */

export interface MultiFeedConfig {
  dbPool: pg.Pool;
  symbols?: string[] | undefined;
  indices?: string[] | undefined;
  timeframe?: string | undefined;
  pollIntervalMs?: number | undefined;
  preferredSource?: 'tradingview' | 'moneycontrol' | 'nse' | 'yahoo' | undefined;
  log?:
    | {
        info: (...args: unknown[]) => void;
        warn: (...args: unknown[]) => void;
        error: (...args: unknown[]) => void;
        debug: (...args: unknown[]) => void;
      }
    | undefined;
}

export class MultiProviderFeed {
  private readonly config: MultiFeedConfig;
  private readonly tvFeed: TradingViewFeed;
  private readonly mcFeed: MoneycontrolFeed;
  private readonly nseFeed: NsePollingFeed;
  private readonly yahooFeed: YahooFinanceFeed;
  private isRunning = false;

  constructor(config: MultiFeedConfig) {
    this.config = config;
    const subConfig = {
      dbPool: config.dbPool,
      symbols: config.symbols,
      timeframe: config.timeframe ?? '15m',
      log: config.log,
    };

    this.tvFeed = new TradingViewFeed({ ...subConfig, batchSize: 100 });
    this.mcFeed = new MoneycontrolFeed(subConfig);
    this.nseFeed = new NsePollingFeed({ ...subConfig, indices: config.indices });
    this.yahooFeed = new YahooFinanceFeed(subConfig);
  }

  public async pollCycle(): Promise<{ source: string; updated: number }> {
    const preferred = this.config.preferredSource ?? 'tradingview';
    const order = [
      preferred,
      ...['tradingview', 'moneycontrol', 'nse', 'yahoo'].filter((s) => s !== preferred),
    ];

    for (const source of order) {
      try {
        let count = 0;
        if (source === 'tradingview') {
          const tickers = await this.tvFeed.initializeSymbols();
          count = await this.tvFeed.pollCycle(tickers);
        } else if (source === 'moneycontrol') {
          const symbols = await this.mcFeed.initializeSymbols();
          count = await this.mcFeed.pollCycle(symbols);
        } else if (source === 'nse') {
          await this.nseFeed.initializeSymbols();
          count = await this.nseFeed.pollCycle();
        } else if (source === 'yahoo') {
          const symbols = await this.yahooFeed.initializeSymbols();
          count = await this.yahooFeed.pollCycle(symbols);
        }

        if (count > 0) {
          return { source, updated: count };
        }
      } catch (err) {
        this.config.log?.warn(`Provider ${source} encountered an issue, falling back to next...`, err);
      }
    }

    return { source: 'none', updated: 0 };
  }

  public async start(signal?: AbortSignal): Promise<void> {
    this.isRunning = true;
    const interval = this.config.pollIntervalMs ?? 30_000;
    this.config.log?.info(
      `Multi-Provider live feed started (cadence: ${interval / 1000}s, timeframe: ${this.config.timeframe ?? '15m'})...`,
    );

    while (this.isRunning && !signal?.aborted) {
      const startMs = Date.now();
      try {
        const { source, updated } = await this.pollCycle();
        this.config.log?.info(
          `Multi-provider cycle complete: [Source: ${source.toUpperCase()}] updated ${updated} instruments`,
        );
      } catch (err) {
        this.config.log?.error('Multi-provider poll error:', err);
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

    this.config.log?.info('Multi-Provider feed stopped.');
  }

  public stop(): void {
    this.isRunning = false;
    this.tvFeed.stop();
    this.mcFeed.stop();
    this.nseFeed.stop();
    this.yahooFeed.stop();
  }
}
