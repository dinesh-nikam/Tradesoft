#!/usr/bin/env node
import pg from 'pg';
import { YahooFinanceFeed } from './ingestion/yahoo-feed.ts';

function parseArgs(): {
  symbols: string[];
  intervalSec: number;
  timeframe: string;
  range: string;
  once: boolean;
  dbUrl: string;
} {
  const args = process.argv.slice(2);
  let symbolsStr = process.env.YAHOO_SYMBOLS ?? '';
  let intervalSec = parseInt(process.env.YAHOO_INTERVAL_SEC ?? '60', 10);
  let timeframe = process.env.TIMEFRAME ?? '15m';
  let range = process.env.YAHOO_RANGE ?? '1d';
  let once = false;
  const dbUrl = process.env.DATABASE_URL ?? '';

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--symbols' && args[i + 1]) symbolsStr = args[++i]!;
    else if (arg === '--interval' && args[i + 1]) intervalSec = parseInt(args[++i]!, 10);
    else if (arg === '--timeframe' && args[i + 1]) timeframe = args[++i]!;
    else if (arg === '--range' && args[i + 1]) range = args[++i]!;
    else if (arg === '--once') once = true;
  }

  const symbols = symbolsStr
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  return { symbols, intervalSec, timeframe, range, once, dbUrl };
}

const params = parseArgs();
const pool = new pg.Pool({ connectionString: params.dbUrl });
const controller = new AbortController();

const feed = new YahooFinanceFeed({
  dbPool: pool,
  symbols: params.symbols.length > 0 ? params.symbols : undefined,
  timeframe: params.timeframe,
  range: params.range,
  pollIntervalMs: params.intervalSec * 1000,
  autoCreateInstruments: true,
  log: {
    info: (...args) => console.log('[YAHOO FEED INFO]', ...args),
    warn: (...args) => console.warn('[YAHOO FEED WARN]', ...args),
    error: (...args) => console.error('[YAHOO FEED ERROR]', ...args),
    debug: (...args) => console.debug('[YAHOO FEED DEBUG]', ...args),
  },
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    console.log(`\nReceived ${sig}, stopping Yahoo Finance feed...`);
    controller.abort();
    feed.stop();
  });
}

try {
  if (params.once) {
    const symbols = params.symbols.length > 0 ? params.symbols : await feed.initializeSymbols();
    console.log(
      `Running one-shot Yahoo Finance sync for ${symbols.length} symbol(s) (timeframe: ${params.timeframe}, range: ${params.range})...`,
    );
    const count = await feed.pollCycle(symbols, params.range);
    console.log(`Successfully imported ${count} canonical bars into md.market_bar.`);
  } else {
    await feed.start(controller.signal);
  }
} catch (err) {
  console.error('Yahoo Finance feed encountered an error:', err);
  process.exitCode = 1;
} finally {
  await pool.end();
  console.log('Database pool closed. Shutdown complete.');
}
