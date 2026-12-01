import { describe, expect, it } from 'vitest';
import type { AgentWorkflowDefinition } from '@tradesoft/contracts';
import {
  AGENT_PLATFORM_LIMITS,
  agentExecutionEligibility,
  calculateWorkflowDepth,
  canExecuteAgent,
  capConfidence,
  CATEGORICAL_CONFIDENCE_METHODOLOGY,
  checkWorkflowBudget,
  deriveConfidence,
  readyWorkflowSteps,
  transitionAgentLifecycle,
  validateAgentMessage,
  validateWorkflowBudget,
  validateWorkflowDefinition,
} from '../src/index.ts';

const workflow: AgentWorkflowDefinition = {
  code: 'TEST_WORKFLOW',
  name: 'Test Workflow',
  description: 'Tests deterministic workflow policy.',
  steps: [
    {
      key: 'facts',
      kind: 'AGENT',
      agentCode: 'DATA_QUALITY',
      input: {},
      dependsOn: [],
      timeoutMs: 10_000,
      maxRetries: 0,
    },
    {
      key: 'market',
      kind: 'AGENT',
      agentCode: 'MARKET_RESEARCH',
      input: {},
      dependsOn: ['facts'],
      timeoutMs: 10_000,
      maxRetries: 0,
    },
    {
      key: 'backtest',
      kind: 'AGENT',
      agentCode: 'BACKTESTING_VALIDATION',
      input: {},
      dependsOn: ['facts'],
      timeoutMs: 10_000,
      maxRetries: 0,
    },
  ],
  budget: {
    maxDepth: 3,
    maxTasks: 20,
    maxDurationMs: 900_000,
    maxCost: '5.000000' as AgentWorkflowDefinition['budget']['maxCost'],
    currency: 'USD',
  },
};

const baseMessage = {
  id: '11111111-1111-4111-8111-111111111111',
  schemaVersion: 1,
  workflowId: '22222222-2222-4222-8222-222222222222',
  executionId: null,
  sourceAgentVersionId: '33333333-3333-4333-8333-333333333333',
  destinationAgentVersionId: null,
  correlationId: '44444444-4444-4444-8444-444444444444',
  causationId: null,
  timestamp: '2026-11-29T12:00:00.000Z',
};

describe('agent lifecycle policy', () => {
  it('allows only the documented lifecycle chain', () => {
    expect(transitionAgentLifecycle('DRAFT', 'REGISTER')).toEqual({ ok: true, status: 'REGISTERED' });
    expect(transitionAgentLifecycle('REGISTERED', 'ACTIVATE')).toEqual({ ok: true, status: 'ACTIVE' });
    expect(transitionAgentLifecycle('ACTIVE', 'DISABLE')).toEqual({ ok: true, status: 'DISABLED' });
    expect(transitionAgentLifecycle('DISABLED', 'ARCHIVE')).toEqual({ ok: true, status: 'ARCHIVED' });
  });

  it('rejects skipped, reverse, and archived transitions with stable reasons', () => {
    expect(transitionAgentLifecycle('DRAFT', 'ACTIVATE')).toMatchObject({
      ok: false,
      reason: 'AGENT_STATE_INVALID',
    });
    expect(transitionAgentLifecycle('ACTIVE', 'ARCHIVE')).toMatchObject({
      ok: false,
      reason: 'AGENT_STATE_INVALID',
    });
    expect(transitionAgentLifecycle('DISABLED', 'ACTIVATE')).toMatchObject({
      ok: false,
      reason: 'AGENT_STATE_INVALID',
    });
    expect(transitionAgentLifecycle('ARCHIVED', 'REGISTER')).toMatchObject({
      ok: false,
      reason: 'AGENT_ARCHIVED',
    });
  });

  it('permits execution only while active', () => {
    expect(canExecuteAgent('ACTIVE')).toBe(true);
    for (const status of ['DRAFT', 'REGISTERED', 'DISABLED', 'ARCHIVED'] as const) {
      expect(canExecuteAgent(status)).toBe(false);
      expect(agentExecutionEligibility(status).eligible).toBe(false);
    }
  });
});

describe('agent workflow policy', () => {
  it('validates sequential and parallel DAGs and computes deterministic depth', () => {
    expect(validateWorkflowDefinition(workflow)).toEqual([]);
    expect(calculateWorkflowDepth(workflow)).toBe(2);
    expect(readyWorkflowSteps(workflow, {}).map((step) => step.key)).toEqual(['facts']);
    expect(readyWorkflowSteps(workflow, { facts: 'SUCCEEDED' }).map((step) => step.key)).toEqual([
      'market',
      'backtest',
    ]);
  });

  it('rejects cycles, self-edges, unknown dependencies, and duplicate keys', () => {
    const cycle: AgentWorkflowDefinition = {
      ...workflow,
      steps: [
        { ...workflow.steps[0]!, dependsOn: ['second'] },
        { ...workflow.steps[1]!, key: 'second', dependsOn: ['facts'] },
      ],
    };
    expect(validateWorkflowDefinition(cycle).map((issue) => issue.code)).toContain('DEPENDENCY_CYCLE');
    expect(
      validateWorkflowDefinition({
        ...workflow,
        steps: [{ ...workflow.steps[0]!, dependsOn: ['facts'] }],
      }).map((issue) => issue.code),
    ).toContain('SELF_DEPENDENCY');
    expect(
      validateWorkflowDefinition({
        ...workflow,
        steps: [{ ...workflow.steps[0]!, dependsOn: ['missing'] }],
      }).map((issue) => issue.code),
    ).toContain('UNKNOWN_DEPENDENCY');
    expect(
      validateWorkflowDefinition({
        ...workflow,
        steps: [workflow.steps[0]!, workflow.steps[0]!],
      }).map((issue) => issue.code),
    ).toContain('DUPLICATE_STEP_KEY');
  });

  it('requires budgets and enforces platform maxima', () => {
    expect(validateWorkflowBudget(undefined).map((issue) => issue.code)).toEqual(['BUDGET_REQUIRED']);
    expect(
      validateWorkflowBudget({
        ...workflow.budget,
        maxDepth: AGENT_PLATFORM_LIMITS.maxDepth + 1,
      }).map((issue) => issue.code),
    ).toContain('BUDGET_EXCEEDED');
    expect(
      validateWorkflowBudget({
        ...workflow.budget,
        maxCost: '0.000000' as AgentWorkflowDefinition['budget']['maxCost'],
      }).map((issue) => issue.code),
    ).toContain('BUDGET_INVALID');
  });

  it('stops dispatch when depth, task, time, cost, or currency budgets are exhausted', () => {
    const input = {
      budget: workflow.budget,
      depth: 1,
      taskCount: 1,
      elapsedMs: 1,
      costSpent: '1.000000',
      currency: 'USD',
    };
    expect(checkWorkflowBudget(input).allowed).toBe(true);
    expect(checkWorkflowBudget({ ...input, depth: 3 }).reasons).toContain('DEPTH_EXHAUSTED');
    expect(checkWorkflowBudget({ ...input, taskCount: 20 }).reasons).toContain('TASKS_EXHAUSTED');
    expect(checkWorkflowBudget({ ...input, elapsedMs: 900_000 }).reasons).toContain('DEADLINE_EXHAUSTED');
    expect(checkWorkflowBudget({ ...input, costSpent: '5.000000' }).reasons).toContain('COST_EXHAUSTED');
    expect(checkWorkflowBudget({ ...input, currency: 'INR' }).reasons).toContain('CURRENCY_MISMATCH');
  });
});

describe('categorical-v1 confidence policy', () => {
  it('assigns HIGH only to complete, fresh, consistent deterministic evidence', () => {
    expect(
      deriveConfidence({
        coverage: 'COMPLETE',
        freshness: 'FRESH',
        consistency: 'CONSISTENT',
        deterministic: true,
      }),
    ).toEqual({
      level: 'HIGH',
      methodology: CATEGORICAL_CONFIDENCE_METHODOLOGY,
      reasons: expect.any(Array),
    });
  });

  it('downgrades partial, stale, conflicted, unknown, and interpretive evidence', () => {
    const base = {
      coverage: 'COMPLETE' as const,
      freshness: 'FRESH' as const,
      consistency: 'CONSISTENT' as const,
      deterministic: true,
    };
    expect(deriveConfidence({ ...base, coverage: 'PARTIAL' }).level).toBe('MEDIUM');
    expect(deriveConfidence({ ...base, freshness: 'STALE' }).level).toBe('LOW');
    expect(deriveConfidence({ ...base, consistency: 'CONFLICTED' }).level).toBe('LOW');
    expect(deriveConfidence({ ...base, freshness: 'UNKNOWN' }).level).toBe('MEDIUM');
    expect(deriveConfidence({ ...base, deterministic: false }).level).toBe('MEDIUM');
    expect(capConfidence('MEDIUM', 'HIGH')).toBe('MEDIUM');
    expect(capConfidence('HIGH', 'LOW')).toBe('LOW');
  });
});

describe('agent message policy', () => {
  it('accepts structured task requests and rejects free-form execution fields', () => {
    const message = {
      ...baseMessage,
      type: 'TASK_REQUEST',
      payload: {
        taskCode: 'READ_FACTS',
        input: { instrumentId: '55555555-5555-4555-8555-555555555555' },
        deadline: '2026-11-29T12:01:00.000Z',
        budget: {
          maxDepth: 3,
          maxTasks: 20,
          maxDurationMs: 60_000,
          maxCost: '5.000000',
          currency: 'USD',
        },
      },
    };
    expect(validateAgentMessage(message).ok).toBe(true);
    const rejected = validateAgentMessage({
      ...message,
      payload: { ...message.payload, input: { sql: 'select * from market_bar' } },
    });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.issues[0]?.code).toBe('FREE_FORM_EXECUTION_PAYLOAD');
  });
});
