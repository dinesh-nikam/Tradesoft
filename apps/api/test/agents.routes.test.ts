import { describe, expect, it } from 'vitest';
import type pg from 'pg';
import { HEAD_MIGRATION_VERSION, RevocationSet } from '@tradesoft/db';
import { buildApp } from '../src/app.ts';
import type { ApiDeps } from '../src/platform.ts';

const AGENT_ROUTES = [
  ['GET /api/v1/agents', 'agent:read'],
  ['GET /api/v1/agents/:id', 'agent:read'],
  ['POST /api/v1/agents', 'agent:write'],
  ['PUT /api/v1/agents/:id', 'agent:write'],
  ['POST /api/v1/agents/:id/activate', 'agent:write'],
  ['POST /api/v1/agents/:id/disable', 'agent:write'],
  ['GET /api/v1/agents/:id/executions', 'agent:read'],
  ['GET /api/v1/agent-squads', 'agent:read'],
  ['GET /api/v1/agent-tools', 'agent:read'],
  ['POST /api/v1/agent-workflows', 'agent:execute'],
  ['GET /api/v1/agent-workflows/:id', 'agent:read'],
  ['POST /api/v1/agent-executions/:id/cancel', 'agent:cancel'],
  ['GET /api/v1/agent-executions', 'agent:read'],
  ['GET /api/v1/agent-executions/:id', 'agent:read'],
  ['GET /api/v1/ai/providers', 'agent:read'],
  ['GET /api/v1/ai/models', 'agent:read'],
  ['GET /api/v1/ai/usage', 'ai:usage:read'],
  ['GET /api/v1/agent-reports', 'agent:read'],
  ['GET /api/v1/agent-reports/:id', 'agent:read'],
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

describe('agent API surface', () => {
  it('registers every agent route once with its required permission', async () => {
    const app = buildApp(mockDeps());
    await app.ready();
    try {
      expect(app.routeTable.length).toBeGreaterThanOrEqual(197);
      const paths = new Set(AGENT_ROUTES.map(([route]) => route.slice(route.indexOf(' ') + 1)));
      const routes = app.routeTable.filter((route) => paths.has(route.url));
      const keys = routes.map(key);

      expect(routes).toHaveLength(AGENT_ROUTES.length);
      expect(new Set(keys).size).toBe(keys.length);
      for (const [route, permission] of AGENT_ROUTES) {
        expect(keys).toContain(route);
        expect(routes.find((candidate) => key(candidate) === route)?.permission).toBe(permission);
      }
      expect(
        routes.every((route) => typeof route.permission === 'string' && route.permission.length > 0),
      ).toBe(true);
    } finally {
      await app.close();
    }
  });
});
