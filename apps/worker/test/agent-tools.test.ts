import type { ClientBase } from 'pg';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  loadContext: vi.fn(),
  start: vi.fn(),
  complete: vi.fn(),
  reject: vi.fn(),
  marketOverview: vi.fn(),
}));

vi.mock('@tradesoft/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tradesoft/db')>();
  return {
    ...actual,
    loadApprovedToolInvocationContext: mocks.loadContext,
    startApprovedToolInvocation: mocks.start,
    completeApprovedToolInvocation: mocks.complete,
    recordRejectedToolInvocation: mocks.reject,
    getAgentMarketOverview: mocks.marketOverview,
  };
});

import { createAgentToolExecutor } from '../src/agents/tools.ts';
import { agentToolDigest } from '@tradesoft/db';

const ACTOR_ID = '11111111-1111-4111-8111-111111111111';
const AGENT_VERSION_ID = '22222222-2222-4222-8222-222222222222';
const EXECUTION_ID = '33333333-3333-4333-8333-333333333333';
const TOOL_ID = '44444444-4444-4444-8444-444444444444';

const output = {
  data: { indices: [] },
  provenance: [
    {
      dataset: 'md.instrument_daily_snapshot',
      source: 'tradesoft.market_data',
      asOf: null,
      computedAt: null,
    },
  ],
  asOf: null,
};

function context(overrides: Record<string, unknown> = {}) {
  return {
    executionId: EXECUTION_ID,
    workflowId: '55555555-5555-4555-8555-555555555555',
    stepKey: 'market_overview',
    actorId: ACTOR_ID,
    agentVersionId: AGENT_VERSION_ID,
    requestedAgentVersionId: AGENT_VERSION_ID,
    agentId: '66666666-6666-4666-8666-666666666666',
    providerId: '77777777-7777-4777-8777-777777777777',
    actorPermissions: ['dashboard:read'],
    agentPermissions: ['dashboard:read'],
    tool: {
      id: TOOL_ID,
      code: 'get_market_overview',
      version: 1,
      description: 'Market overview',
      inputSchema: {},
      outputSchema: {},
      requiredPermissions: ['dashboard:read'],
      timeoutMs: 10_000,
      rateLimit: { scope: 'ACTOR', limit: 120, windowSeconds: 60 },
      idempotencyPolicy: 'SAFE_RETRY',
      auditPolicy: 'ALL_INVOCATIONS',
      errorContract: { code: 'TOOL_EXECUTION_FAILED', message: 'failed', retryable: true, details: {} },
      implementationKind: 'STORED_READ',
      isEnabled: true,
      createdAt: new Date().toISOString(),
    },
    parameterScope: {},
    authorizationDecision: 'ALLOWED',
    ...overrides,
  };
}

function input() {
  return {
    actorId: ACTOR_ID,
    agentVersionId: AGENT_VERSION_ID,
    executionId: EXECUTION_ID,
    stepKey: 'market_overview',
    toolCode: 'get_market_overview' as const,
    arguments: {},
    idempotencyKey: `agent-execution:${EXECUTION_ID}:market_overview`,
    signal: new AbortController().signal,
  };
}

const db = {} as ClientBase;

describe('approved tool executor', () => {
  it('rejects invalid arguments before touching the database', async () => {
    const executor = createAgentToolExecutor();
    await expect(executor.execute({ ...input(), arguments: { unexpected: true } }, db)).rejects.toMatchObject(
      { code: 'TOOL_ARGUMENTS_INVALID' },
    );
    expect(mocks.loadContext).not.toHaveBeenCalled();
  });

  it('records and rejects an unauthorized invocation', async () => {
    mocks.loadContext.mockResolvedValue(context({ authorizationDecision: 'ACTOR_FORBIDDEN' }));
    mocks.reject.mockResolvedValue({ invocationId: 'invocation', replay: null });
    const executor = createAgentToolExecutor();
    await expect(executor.execute(input(), db)).rejects.toMatchObject({ code: 'TOOL_NOT_AUTHORIZED' });
    expect(mocks.reject).toHaveBeenCalledOnce();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('returns a replayed output without invoking the tool again', async () => {
    mocks.loadContext.mockResolvedValue(context());
    mocks.start.mockResolvedValue({
      kind: 'REPLAY',
      replay: {
        id: 'invocation',
        actorId: ACTOR_ID,
        agentVersionId: AGENT_VERSION_ID,
        stepKey: 'market_overview',
        argumentDigest: agentToolDigest({}),
        resultDigest: 'b'.repeat(64),
        outcome: 'SUCCEEDED',
        error: null,
        output,
      },
    });
    const executor = createAgentToolExecutor();
    const result = await executor.execute(input(), db);
    expect(result.output).toEqual(output);
    expect(mocks.marketOverview).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it('surfaces a rate limit as a retryable step failure', async () => {
    mocks.loadContext.mockResolvedValue(context());
    mocks.start.mockResolvedValue({
      kind: 'RATE_LIMITED',
      invocationId: 'invocation',
      retryAfterSeconds: 30,
    });
    const executor = createAgentToolExecutor();
    await expect(executor.execute(input(), db)).rejects.toMatchObject({
      code: 'TOOL_RATE_LIMITED',
      retryable: true,
    });
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it('dispatches an approved tool and completes the invocation', async () => {
    mocks.loadContext.mockResolvedValue(context());
    mocks.start.mockResolvedValue({ kind: 'STARTED', invocationId: 'invocation' });
    mocks.marketOverview.mockResolvedValue(output);
    mocks.complete.mockResolvedValue(undefined);
    const executor = createAgentToolExecutor();
    const result = await executor.execute(input(), db);
    expect(result.output).toEqual(output);
    expect(mocks.marketOverview).toHaveBeenCalledWith(db, {});
    expect(mocks.complete).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ outcome: 'SUCCEEDED', invocationId: 'invocation' }),
    );
  });
});
