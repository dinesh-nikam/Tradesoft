#!/usr/bin/env node
import pg from 'pg';
import { MoneycontrolFeed } from './ingestion/moneycontrol-feed.ts';

function parseArgs(): {
  symbols: string[];
  intervalSec: number;
  timeframe: string;
  dbUrl: string;
} {
  const args = process.argv.slice(2);
  let symbolsStr = process.env.MC_SYMBOLS ?? '';
  let intervalSec = parseInt(process.env.MC_INTERVAL_SEC ?? '30', 10);
  let timeframe = process.env.TIMEFRAME ?? '15m';
  const dbUrl = process.env.DATABASE_URL ?? '';

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--symbols' && args[i + 1]) symbolsStr = args[++i]!;
    else if (arg === '--interval' && args[i + 1]) intervalSec = parseInt(args[++i]!, 10);
    else if (arg === '--timeframe' && args[i + 1]) timeframe = args[++i]!;
  }

  const symbols = symbolsStr
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  return { symbols, intervalSec, timeframe, dbUrl };
}

const params = parseArgs();
const pool = new pg.Pool({ connectionString: params.dbUrl });
const controller = new AbortController();

const feed = new MoneycontrolFeed({
  dbPool: pool,
  symbols: params.symbols.length > 0 ? params.symbols : undefined,
  pollIntervalMs: params.intervalSec * 1000,
  timeframe: params.timeframe,
  log: {
    info: (...args) => console.log('[MC FEED INFO]', ...args),
    warn: (...args) => console.warn('[MC FEED WARN]', ...args),
    error: (...args) => console.error('[MC FEED ERROR]', ...args),
    debug: (...args) => console.debug('[MC FEED DEBUG]', ...args),
  },
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    console.log(`\nReceived ${sig}, stopping Moneycontrol feed...`);
    controller.abort();
    feed.stop();
  });
}

try {
  await feed.start(controller.signal);
} catch (err) {
  console.error('Moneycontrol feed encountered an error:', err);
  process.exitCode = 1;
} finally {
  await pool.end();
  console.log('Database pool closed. Shutdown complete.');
}
