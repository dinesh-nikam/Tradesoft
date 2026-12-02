#!/usr/bin/env node
/**
 * TradeSoft — one-command PostgreSQL 16 integration test runner (K-1).
 *
 * Without Docker, this script assumes PostgreSQL 16 is already installed and
 * reachable via $TEST_DATABASE_URL. It:
 *   1. Validates TEST_DATABASE_URL is set
 *   2. Checks pg_isready connectivity
 *   3. Runs `packages/db` migrations via the migrator
 *   4. Executes the full serial Vitest integration suite
 *   5. Exits with the test runner's exit code
 *
 * Usage:
 *   TEST_DATABASE_URL=postgres://tradesoft_app:change-me@localhost:5433/tradesoft_test \
 *     pnpm test:integration:local
 */
import { spawn, execSync } from 'node:child_process';
import console from 'node:console';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.dirname(fileURLToPath(import.meta.url)) + '/..';

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

if (!TEST_DB_URL) {
  console.error('ERROR: TEST_DATABASE_URL is not set.');
  console.error('');
  console.error('Example:');
  console.error('  set TEST_DATABASE_URL=postgres://tradesoft_app:change-me@localhost:5433/tradesoft_test');
  console.error('  pnpm test:integration:local');
  process.exit(1);
}

function log(msg) {
  console.log(`[test-integration-local] ${msg}`);
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: 'inherit',
      cwd: ROOT,
      ...opts,
    });
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}`));
    });
    child.on('error', (err) => reject(err));
  });
}

async function main() {
  log('Step 1: checking TEST_DATABASE_URL connectivity via pg_isready...');

  // Parse host from TEST_DATABASE_URL for pg_isready
  const url = new URL(TEST_DB_URL);
  const host = url.hostname || 'localhost';
  const port = url.port || '5432';
  const user = url.username || 'tradesoft_app';
  const db = url.pathname.replace(/^\//, '') || 'tradesoft_test';

  try {
    // pg_isready may not be on PATH; if not, skip and let migrations tell us
    execSync(`pg_isready -U ${user} -d ${db} -h ${host} -p ${port}`, {
      stdio: 'pipe',
      timeout: 10_000,
    });
    log(`  PostgreSQL ready at ${host}:${port}/${db}`);
  } catch {
    log(`  pg_isready not available or connection failed; proceeding anyway (migrations will validate).`);
  }

  log('Step 2: running database migrations...');
  const { readFileSync } = await import('node:fs');
  const { migrate } = await import('../packages/db/src/migrate.ts');
  const { default: pg } = await import('../packages/db/node_modules/pg/esm/index.mjs');
  const { Pool } = pg;
  const rolesSql = readFileSync(path.join(ROOT, 'infra', 'postgres', 'roles.sql'), 'utf8');

  const pool = new Pool({ connectionString: TEST_DB_URL });
  try {
    const client = await pool.connect();
    try {
      await client.query(rolesSql);
      const applied = await migrate(client);
      log(`  migrations applied: ${applied.length} (${applied.join(', ') || 'none pending'})`);
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }

  log('Step 3: running serial integration suite...');
  try {
    await run(
      'pnpm',
      ['vitest', 'run', 'integration.test', '--no-file-parallelism', '--configLoader', 'native'],
      {
        shell: process.platform === 'win32',
      },
    );
  } catch (err) {
    log(`ERROR: integration suite failed: ${err.message}`);
    process.exit(1);
  }

  log('All integration tests passed.');
  process.exit(0);
}

main().catch((err) => {
  console.error(`FATAL: ${err.message}`);
  process.exit(1);
});
