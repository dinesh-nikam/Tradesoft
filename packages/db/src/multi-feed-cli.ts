#!/usr/bin/env node
import pg from 'pg';
import { MultiProviderFeed } from './ingestion/multi-feed.ts';

type FeedSource = 'tradingview' | 'moneycontrol' | 'nse' | 'yahoo';

function parseArgs(): {
  symbols: string[];
  preferredSource: FeedSource;
  intervalSec: number;
  timeframe: string;
  dbUrl: string;
} {
  const args = process.argv.slice(2);
  let symbolsStr = process.env.FEED_SYMBOLS ?? '';
  let preferredSource: FeedSource = 'tradingview';
  let intervalSec = parseInt(process.env.FEED_INTERVAL_SEC ?? '30', 10);
  let timeframe = process.env.TIMEFRAME ?? '15m';
  const dbUrl = process.env.DATABASE_URL ?? '';

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--symbols' && args[i + 1]) symbolsStr = args[++i]!;
    else if (arg === '--source' && args[i + 1]) {
      const src = args[++i]!.toLowerCase();
      if (['tradingview', 'moneycontrol', 'nse', 'yahoo'].includes(src)) {
        preferredSource = src as FeedSource;
      }
    } else if (arg === '--interval' && args[i + 1]) intervalSec = parseInt(args[++i]!, 10);
    else if (arg === '--timeframe' && args[i + 1]) timeframe = args[++i]!;
  }

  const symbols = symbolsStr
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  return { symbols, preferredSource, intervalSec, timeframe, dbUrl };
}

const params = parseArgs();
const pool = new pg.Pool({ connectionString: params.dbUrl });
const controller = new AbortController();

const feed = new MultiProviderFeed({
  dbPool: pool,
  symbols: params.symbols.length > 0 ? params.symbols : undefined,
  preferredSource: params.preferredSource,
  pollIntervalMs: params.intervalSec * 1000,
  timeframe: params.timeframe,
  log: {
    info: (...args) => console.log('[MULTI FEED INFO]', ...args),
    warn: (...args) => console.warn('[MULTI FEED WARN]', ...args),
    error: (...args) => console.error('[MULTI FEED ERROR]', ...args),
    debug: (...args) => console.debug('[MULTI FEED DEBUG]', ...args),
  },
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    console.log(`\nReceived ${sig}, stopping Multi-Provider feed...`);
    controller.abort();
    feed.stop();
  });
}

try {
  await feed.start(controller.signal);
} catch (err) {
  console.error('Multi-Provider feed encountered an error:', err);
  process.exitCode = 1;
} finally {
  await pool.end();
  console.log('Database pool closed. Shutdown complete.');
}
