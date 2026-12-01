#!/usr/bin/env node
import pg from 'pg';
import { LiveMarketDataFeed } from './ingestion/live-feed.ts';

function parseArgs(): {
  apiKey: string;
  accessToken: string;
  tokens: number[];
  timeframe: string;
  flushIntervalMs: number;
  dbUrl: string;
} {
  const args = process.argv.slice(2);
  let apiKey = process.env.KITE_API_KEY ?? '';
  let accessToken = process.env.KITE_ACCESS_TOKEN ?? '';
  let tokensStr = process.env.KITE_TOKENS ?? '';
  let timeframe = process.env.TIMEFRAME ?? '15m';
  let flushIntervalMs = 1000;
  const dbUrl = process.env.DATABASE_URL ?? '';

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--api-key' && args[i + 1]) apiKey = args[++i]!;
    else if (arg === '--access-token' && args[i + 1]) accessToken = args[++i]!;
    else if (arg === '--tokens' && args[i + 1]) tokensStr = args[++i]!;
    else if (arg === '--timeframe' && args[i + 1]) timeframe = args[++i]!;
    else if (arg === '--flush-interval' && args[i + 1]) flushIntervalMs = parseInt(args[++i]!, 10);
  }

  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL environment variable is required');
    process.exit(64);
  }
  if (!apiKey || !accessToken || !tokensStr) {
    console.error(
      'Usage: node live-feed-cli.ts --api-key <KEY> --access-token <TOKEN> --tokens <256265,408065> [--timeframe 15m]',
    );
    console.error('Or set environment variables: KITE_API_KEY, KITE_ACCESS_TOKEN, KITE_TOKENS, DATABASE_URL');
    process.exit(64);
  }

  const tokens = tokensStr
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => !isNaN(n));

  return { apiKey, accessToken, tokens, timeframe, flushIntervalMs, dbUrl };
}

const params = parseArgs();
const pool = new pg.Pool({ connectionString: params.dbUrl });
const controller = new AbortController();

const feed = new LiveMarketDataFeed({
  apiKey: params.apiKey,
  accessToken: params.accessToken,
  instrumentTokens: params.tokens,
  dbPool: pool,
  timeframe: params.timeframe,
  flushIntervalMs: params.flushIntervalMs,
  log: {
    info: (...args) => console.log('[LIVE FEED INFO]', ...args),
    warn: (...args) => console.warn('[LIVE FEED WARN]', ...args),
    error: (...args) => console.error('[LIVE FEED ERROR]', ...args),
    debug: (...args) => console.debug('[LIVE FEED DEBUG]', ...args),
  },
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    console.log(`\nReceived ${sig}, stopping live feed...`);
    controller.abort();
  });
}

try {
  await feed.start(controller.signal);
} catch (err) {
  console.error('Live feed failed:', err);
  process.exitCode = 1;
} finally {
  await pool.end();
  console.log('Database pool closed. Shutdown complete.');
}
