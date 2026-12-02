#!/usr/bin/env node
/**
 * Single-command production bootstrapper for container and PaaS deployments (e.g. Prisma Build, Docker).
 * 1. Runs pending database migrations idempotently unless AUTO_MIGRATE_ON_START=false.
 * 2. Optionally starts co-located worker + scheduler processes when START_COMBINED_PROCESSES=true.
 * 3. Launches apps/api/src/main.ts and forwards SIGTERM/SIGINT cleanly.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import console from 'node:console';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url)) + '/..';

async function runAutoMigrations() {
  if (process.env.AUTO_MIGRATE_ON_START === 'false') {
    console.log('[start-production] AUTO_MIGRATE_ON_START=false; skipping automatic migration');
    return;
  }

  const dbUrl = process.env.MIGRATOR_DATABASE_URL || process.env.DATABASE_URL;
  if (!dbUrl) {
    console.log(
      '[start-production] No DATABASE_URL/MIGRATOR_DATABASE_URL set; skipping pre-flight migrations',
    );
    return;
  }

  const { default: pg } = await import('../packages/db/node_modules/pg/esm/index.mjs');
  const { migrate } = await import('../packages/db/src/migrate.ts');
  const rolesSql = readFileSync(path.join(ROOT, 'infra', 'postgres', 'roles.sql'), 'utf8');

  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  try {
    try {
      await client.query(rolesSql);
    } catch (err) {
      const code = typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : '';
      // Managed Postgres services (e.g. Prisma Postgres / RDS) may restrict CREATEROLE (42501);
      // proceed to schema migrations under the provisioned role if roles cannot be created here.
      if (code === '42501') {
        console.warn(
          '[start-production] Skipping cluster role creation (managed DB privileges); running migrations...',
        );
      } else {
        throw err;
      }
    }

    const applied = await migrate(client);
    console.log(
      applied.length > 0
        ? `[start-production] Applied migrations: ${applied.join(', ')}`
        : '[start-production] Database schema already up to date',
    );

    const operatorEmail = process.env.OPERATOR_EMAIL?.trim().toLowerCase();
    const operatorPassword = process.env.OPERATOR_PASSWORD;
    const operatorName = process.env.OPERATOR_DISPLAY_NAME?.trim() || 'Operator';
    if (operatorEmail && operatorPassword) {
      const existingAdmins = await client.query(
        `select 1
           from iam.user_role ur
           join iam.role r on r.id = ur.role_id
           join iam.app_user u on u.id = ur.user_id
          where r.code = 'ADMIN' and u.status = 'ACTIVE'
          limit 1`,
      );
      if (existingAdmins.rowCount === 0) {
        const { hashPassword } = await import('../packages/db/src/index.ts');
        const pwHash = await hashPassword(operatorPassword);
        await client.query('begin');
        try {
          const userRes = await client.query(
            `insert into iam.app_user (email, password_hash, display_name, status)
             values ($1, $2, $3, 'ACTIVE')
             on conflict (email) do update set status = 'ACTIVE'
             returning id::text`,
            [operatorEmail, pwHash, operatorName],
          );
          const userId = userRes.rows[0].id;
          const roleRes = await client.query("select id from iam.role where code = 'ADMIN'");
          if (roleRes.rows[0]) {
            await client.query(
              'insert into iam.user_role (user_id, role_id) values ($1, $2) on conflict do nothing',
              [userId, roleRes.rows[0].id],
            );
          }
          await client.query('commit');
          console.log(`[start-production] Provisioned single-operator ADMIN account: ${operatorEmail}`);
        } catch (err) {
          await client.query('rollback');
          throw err;
        }
      }
    }
  } finally {
    await client.end();
  }
}

function spawnService(scriptRelPath) {
  return spawn(process.execPath, [path.join(ROOT, scriptRelPath)], {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
  });
}

async function main() {
  await runAutoMigrations();

  const children = [];
  if (process.env.START_COMBINED_PROCESSES === 'true') {
    console.log('[start-production] Starting co-located worker and scheduler processes...');
    children.push(spawnService('apps/worker/src/main.ts'));
    children.push(spawnService('apps/scheduler/src/main.ts'));
  }

  const api = spawnService('apps/api/src/main.ts');
  children.push(api);

  const shutdown = (signal) => {
    for (const child of children) {
      if (!child.killed) child.kill(signal);
    }
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  api.on('exit', (code, signal) => {
    shutdown('SIGTERM');
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error('[start-production] Fatal startup error:', err);
  process.exit(1);
});
