// Phase 0.1 of the audit: the admin/account router is registered, so the boot-time access-declaration
// guard of 06 §7.2 covers the whole HTTP surface, including the 21 routes that were previously
// declared but never served. The served table is compared with the sum of the router modules rather
// than a hand-counted total, so adding a route to an existing module never edits this file.
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import type pg from 'pg';
import { HEAD_MIGRATION_VERSION, RevocationSet } from '@tradesoft/db';
import { registerPlatform, type ApiDeps } from '../src/platform.ts';
import { buildApp } from '../src/app.ts';
import { registerRoutes } from '../src/routes.ts';
import { registerAdminRoutes } from '../src/routes-admin.ts';
import { registerReferenceRoutes } from '../src/routes-reference.ts';
import { registerIngestionRoutes } from '../src/routes-ingestion.ts';
import { registerMarketDataRoutes } from '../src/routes-market-data.ts';
import { registerAnalyticsRoutes } from '../src/routes-analytics.ts';
import { registerChartRoutes } from '../src/routes-charts.ts';
import { registerSavedViewRoutes } from '../src/routes-saved-views.ts';
import { registerBreadthRoutes } from '../src/routes-breadth.ts';
import { registerRSRoutes } from '../src/routes-rs.ts';
import { registerDashboardRoutes } from '../src/routes-dashboard.ts';
import { registerScannerRoutes } from '../src/routes-scanners.ts';
import { registerTradeRoutes } from '../src/routes-trades.ts';
import { registerBacktestRoutes } from '../src/routes-backtest.ts';
import { registerResearchRoutes } from '../src/routes-research.ts';
import { registerAgentRoutes } from '../src/routes-agents.ts';
import { registerToolsRoutes } from '../src/routes-tools.ts';
import { registerLevelsRoutes } from '../src/routes-levels.ts';
import { registerExecutionRoutes } from '../src/routes-execution.ts';

interface RouteModule {
  file: string;
  register: (app: FastifyInstance, deps: ApiDeps) => void | Promise<void>;
}

/**
 * Every router module, paired with the registration `buildApp` calls for it. A new module fails the
 * file-set assertion until it is listed here and wired into `buildApp`; a new route inside an
 * existing module needs no change.
 */
const ROUTE_MODULES: RouteModule[] = [
  { file: 'routes.ts', register: registerRoutes },
  { file: 'routes-admin.ts', register: registerAdminRoutes },
  { file: 'routes-reference.ts', register: registerReferenceRoutes },
  { file: 'routes-ingestion.ts', register: registerIngestionRoutes },
  { file: 'routes-market-data.ts', register: registerMarketDataRoutes },
  { file: 'routes-analytics.ts', register: registerAnalyticsRoutes },
  { file: 'routes-charts.ts', register: registerChartRoutes },
  { file: 'routes-saved-views.ts', register: registerSavedViewRoutes },
  { file: 'routes-breadth.ts', register: registerBreadthRoutes },
  { file: 'routes-rs.ts', register: registerRSRoutes },
  { file: 'routes-dashboard.ts', register: registerDashboardRoutes },
  { file: 'routes-scanners.ts', register: registerScannerRoutes },
  { file: 'routes-trades.ts', register: registerTradeRoutes },
  { file: 'routes-backtest.ts', register: registerBacktestRoutes },
  { file: 'routes-research.ts', register: registerResearchRoutes },
  { file: 'routes-agents.ts', register: registerAgentRoutes },
  { file: 'routes-tools.ts', register: registerToolsRoutes },
  { file: 'routes-levels.ts', register: registerLevelsRoutes },
  { file: 'routes-execution.ts', register: registerExecutionRoutes },
];

/** The endpoints that were unreachable while `registerAdminRoutes` was commented out. */
const ADMIN_ACCOUNT_ROUTES = [
  'GET /api/v1/meta',
  'POST /api/v1/auth/password/change',
  'DELETE /api/v1/auth/mfa',
  'GET /api/v1/auth/sessions',
  'DELETE /api/v1/auth/sessions',
  'DELETE /api/v1/auth/sessions/:sessionId',
  'GET /api/v1/users/:id',
  'PATCH /api/v1/users/:id',
  'POST /api/v1/users/:id/deactivate',
  'PUT /api/v1/users/:id/roles',
  'POST /api/v1/users/:id/password-reset',
  'GET /api/v1/roles/:id',
  'PUT /api/v1/roles/:id/permissions',
  'GET /api/v1/admin/jobs/:id',
  'GET /api/v1/admin/jobs/:id/attempts',
  'GET /api/v1/admin/job-schedules',
  'POST /api/v1/admin/job-schedules',
  'PATCH /api/v1/admin/job-schedules/:id',
  'GET /api/v1/admin/settings',
  'PUT /api/v1/admin/settings/:key',
  'GET /api/v1/admin/audit-events',
  'GET /api/v1/admin/security-events',
] as const;

/** Declared under the `${auth}` template prefix in routes.ts, so no static path scan saw them. */
const AUTH_ROUTES = [
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/signup',
  'POST /api/v1/auth/refresh',
  'POST /api/v1/auth/logout',
  'GET /api/v1/auth/me',
  'POST /api/v1/auth/password/forgot',
  'POST /api/v1/auth/password/reset',
  'POST /api/v1/auth/mfa/enroll',
  'POST /api/v1/auth/mfa/confirm',
  'POST /api/v1/auth/mfa/verify',
] as const;

const AGENT_ROUTES = [
  'GET /api/v1/agents',
  'GET /api/v1/agents/:id',
  'POST /api/v1/agents',
  'PUT /api/v1/agents/:id',
  'POST /api/v1/agents/:id/activate',
  'POST /api/v1/agents/:id/disable',
  'GET /api/v1/agents/:id/executions',
  'GET /api/v1/agent-squads',
  'GET /api/v1/agent-tools',
  'POST /api/v1/agent-workflows',
  'GET /api/v1/agent-workflows/:id',
  'POST /api/v1/agent-executions/:id/cancel',
  'GET /api/v1/agent-executions',
  'GET /api/v1/agent-executions/:id',
  'GET /api/v1/ai/providers',
  'GET /api/v1/ai/models',
  'GET /api/v1/ai/usage',
  'GET /api/v1/agent-reports',
  'GET /api/v1/agent-reports/:id',
] as const;

function mockDeps(): ApiDeps {
  const revocations = new RevocationSet();
  revocations.lastPollAt = new Date();
  const query = async () => ({ rows: [], rowCount: 0 });
  const pool = {
    query,
    connect: async () => ({ query, release: () => {} }),
  } as unknown as pg.Pool;
  return {
    pool,
    identity: {
      keyring: { currentKeyId: 1, verify: () => ({ sub: 'test', sid: 'test', perms: new Set<string>() }) },
      issuer: 'http://localhost:3000',
      audience: 'tradesoft-api',
      mfaKey: Buffer.alloc(32, 7),
      mfaKeyId: 1,
      blocklist: new Set<string>(),
      revocations,
    } as unknown as ApiDeps['identity'],
    importRoot: 'data',
    opsMetricsToken: 'test-ops-token-0123456789',
    buildSha: 'test-build',
    schemaHeadVersion: HEAD_MIGRATION_VERSION,
  };
}

const key = (route: { method: string; url: string }) => `${route.method} ${route.url}`;

/** Routes one module adds on its own, so the served total can be derived instead of hardcoded. */
async function routesFrom(module: RouteModule): Promise<number> {
  const app = Fastify({ logger: false }) as unknown as FastifyInstance;
  registerPlatform(app, mockDeps());
  await module.register(app, mockDeps());
  return app.routeTable.length;
}

async function totalRoutesFromModules(): Promise<number> {
  let total = 0;
  for (const module of ROUTE_MODULES) {
    const count = await routesFrom(module);
    expect(count, `${module.file} registers no routes`).toBeGreaterThan(0);
    total += count;
  }
  return total;
}

describe('Phase 0.1: route registration', () => {
  it('serves the full declared surface, once each, with an access declaration on every route', async () => {
    const app = buildApp(mockDeps());
    await app.ready();
    try {
      const routerFiles = readdirSync(fileURLToPath(new URL('../src/', import.meta.url)))
        .filter((name) => /^routes(-[a-z-]+)?\.ts$/.test(name))
        .sort();
      expect(ROUTE_MODULES.map((module) => module.file).sort()).toEqual(routerFiles);
      expect(app.routeTable).toHaveLength(await totalRoutesFromModules());

      const keys = app.routeTable.map(key);
      expect(new Set(keys).size).toBe(keys.length);

      const undeclared = app.routeTable.filter(
        (r) =>
          !r.public && !r.authenticated && (typeof r.permission !== 'string' || r.permission.length === 0),
      );
      expect(undeclared).toEqual([]);

      for (const expected of [...ADMIN_ACCOUNT_ROUTES, ...AUTH_ROUTES, ...AGENT_ROUTES])
        expect(keys).toContain(expected);
    } finally {
      await app.close();
    }
  });

  it('answers the previously dead admin/account endpoints instead of 404', async () => {
    const app = buildApp(mockDeps());
    await app.ready();
    try {
      const probes: [string, string][] = [
        ['GET', '/api/v1/meta'],
        ['GET', '/api/v1/admin/settings'],
        ['GET', '/api/v1/admin/audit-events'],
        ['GET', '/api/v1/admin/security-events'],
        ['GET', '/api/v1/admin/job-schedules'],
        ['POST', '/api/v1/admin/job-schedules'],
        ['GET', '/api/v1/admin/jobs/0190f0d0-0000-7000-8000-000000000000'],
        ['GET', '/api/v1/users/0190f0d0-0000-7000-8000-000000000000'],
        ['GET', '/api/v1/auth/sessions'],
        ['POST', '/api/v1/auth/password/change'],
        ['DELETE', '/api/v1/auth/mfa'],
        ['GET', '/api/v1/agents'],
        ['GET', '/api/v1/agent-executions'],
        ['POST', '/api/v1/agents'],
        ['POST', '/api/v1/agent-workflows'],
      ];
      for (const [method, url] of probes) {
        const res = await app.inject({ method: method as 'GET', url });
        // Unauthenticated, so 401 (or 403 if a permission check runs first) — never the 404 of a
        // route that was never registered.
        expect(res.statusCode, `${method} ${url}`).not.toBe(404);
        expect([401, 403], `${method} ${url} -> ${res.statusCode}`).toContain(res.statusCode);
      }
    } finally {
      await app.close();
    }
  });

  it('keeps the boot-time guard: a route without an access declaration still refuses to boot', async () => {
    const bad = buildApp(mockDeps(), {
      configure: (a) => void a.get('/api/v1/undeclared', async () => ({ ok: true })),
    });
    await expect(bad.ready()).rejects.toThrow(/unprotected.*GET \/api\/v1\/undeclared/);
    await bad.close().catch(() => {});
  });
});
