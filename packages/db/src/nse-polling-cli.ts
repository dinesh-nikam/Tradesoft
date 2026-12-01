#!/usr/bin/env node
import pg from 'pg';
import { NsePollingFeed } from './ingestion/nse-polling-feed.ts';

function parseArgs(): {
  indices: string[];
  symbols: string[];
  intervalSec: number;
  timeframe: string;
  dbUrl: string;
} {
  const args = process.argv.slice(2);
  let indicesStr = process.env.NSE_INDICES ?? 'NIFTY 50';
  let symbolsStr = process.env.NSE_SYMBOLS ?? '';
  let intervalSec = parseInt(process.env.NSE_INTERVAL_SEC ?? '60', 10);
  let timeframe = process.env.TIMEFRAME ?? '15m';
  const dbUrl = process.env.DATABASE_URL ?? '';

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--indices' && args[i + 1]) indicesStr = args[++i]!;
    else if (arg === '--symbols' && args[i + 1]) symbolsStr = args[++i]!;
    else if (arg === '--interval' && args[i + 1]) intervalSec = parseInt(args[++i]!, 10);
    else if (arg === '--timeframe' && args[i + 1]) timeframe = args[++i]!;
  }

  const indices = indicesStr
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const symbols = symbolsStr
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  return { indices, symbols, intervalSec, timeframe, dbUrl };
}

const params = parseArgs();
const pool = new pg.Pool({ connectionString: params.dbUrl });
const controller = new AbortController();

const feed = new NsePollingFeed({
  dbPool: pool,
  indices: params.indices,
  symbols: params.symbols.length > 0 ? params.symbols : undefined,
  pollIntervalMs: params.intervalSec * 1000,
  timeframe: params.timeframe,
  log: {
    info: (...args) => console.log('[NSE FEED INFO]', ...args),
    warn: (...args) => console.warn('[NSE FEED WARN]', ...args),
    error: (...args) => console.error('[NSE FEED ERROR]', ...args),
    debug: (...args) => console.debug('[NSE FEED DEBUG]', ...args),
  },
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    console.log(`\nReceived ${sig}, stopping NSE polling feed...`);
    controller.abort();
    feed.stop();
  });
}

try {
  await feed.start(controller.signal);
} catch (err) {
  console.error('NSE polling feed encountered an error:', err);
  process.exitCode = 1;
} finally {
  await pool.end();
  console.log('Database pool closed. Shutdown complete.');
}
