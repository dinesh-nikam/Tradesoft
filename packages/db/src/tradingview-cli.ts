#!/usr/bin/env node
import pg from 'pg';
import { TradingViewFeed } from './ingestion/tradingview-feed.ts';

function parseArgs(): {
  symbols: string[];
  intervalSec: number;
  timeframe: string;
  batchSize: number;
  dbUrl: string;
} {
  const args = process.argv.slice(2);
  let symbolsStr = process.env.TV_SYMBOLS ?? '';
  let intervalSec = parseInt(process.env.TV_INTERVAL_SEC ?? '30', 10);
  let timeframe = process.env.TIMEFRAME ?? '15m';
  let batchSize = parseInt(process.env.TV_BATCH_SIZE ?? '100', 10);
  const dbUrl = process.env.DATABASE_URL ?? '';

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--symbols' && args[i + 1]) symbolsStr = args[++i]!;
    else if (arg === '--interval' && args[i + 1]) intervalSec = parseInt(args[++i]!, 10);
    else if (arg === '--timeframe' && args[i + 1]) timeframe = args[++i]!;
    else if (arg === '--batch-size' && args[i + 1]) batchSize = parseInt(args[++i]!, 10);
  }

  const symbols = symbolsStr
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  return { symbols, intervalSec, timeframe, batchSize, dbUrl };
}

const params = parseArgs();
const pool = new pg.Pool({ connectionString: params.dbUrl });
const controller = new AbortController();

const feed = new TradingViewFeed({
  dbPool: pool,
  symbols: params.symbols.length > 0 ? params.symbols : undefined,
  pollIntervalMs: params.intervalSec * 1000,
  timeframe: params.timeframe,
  batchSize: params.batchSize,
  log: {
    info: (...args) => console.log('[TV FEED INFO]', ...args),
    warn: (...args) => console.warn('[TV FEED WARN]', ...args),
    error: (...args) => console.error('[TV FEED ERROR]', ...args),
    debug: (...args) => console.debug('[TV FEED DEBUG]', ...args),
  },
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    console.log(`\nReceived ${sig}, stopping TradingView feed...`);
    controller.abort();
    feed.stop();
  });
}

try {
  await feed.start(controller.signal);
} catch (err) {
  console.error('TradingView feed encountered an error:', err);
  process.exitCode = 1;
} finally {
  await pool.end();
  console.log('Database pool closed. Shutdown complete.');
}
