import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  agentExecutionDetailSchema,
  agentExecutionSchema,
  agentResearchReportSchema,
  agentSchema,
  agentSquadSchema,
  agentToolDefinitionSchema,
  aiModelConfigurationSchema,
  aiModelProviderSchema,
} from '@tradesoft/contracts';
import { AgentDetailsView } from '../src/features/agents/AgentDetails.tsx';
import { AgentDirectoryView } from '../src/features/agents/AgentDirectory.tsx';
import { AgentOverviewView } from '../src/features/agents/AgentOverview.tsx';
import {
  ExecutionHistoryView,
  EMPTY_EXECUTION_FILTERS,
  buildExecutionQuery,
  validateExecutionFilters,
} from '../src/features/agents/ExecutionHistory.tsx';
import { ProviderSettingsView } from '../src/features/agents/ProviderSettings.tsx';
import {
  ResearchReportsView,
  EMPTY_REPORT_FILTERS,
  buildReportQuery,
  validateReportFilters,
} from '../src/features/agents/ResearchReports.tsx';
import { SquadManagementView } from '../src/features/agents/SquadManagement.tsx';
import { ToolRegistryView, EMPTY_TOOL_FILTERS } from '../src/features/agents/ToolRegistry.tsx';
import {
  UsageMonitoringView,
  EMPTY_USAGE_FILTERS,
  loadUsageMonitoring,
} from '../src/features/agents/UsageMonitoring.tsx';
import type { Api } from '../src/lib/api.ts';

const NOW = Date.parse('2026-11-30T12:00:00.000Z');
const createdAt = '2026-11-30T11:00:00.000Z';
const agentId = '11111111-1111-4111-8111-111111111111';
const squadId = '22222222-2222-4222-8222-222222222222';
const providerId = '33333333-3333-4333-8333-333333333333';
const modelId = '44444444-4444-4444-8444-444444444444';
const versionId = '55555555-5555-4555-8555-555555555555';
const toolId = '66666666-6666-4666-8666-666666666666';
const workflowId = '77777777-7777-4777-8777-777777777777';
const executionId = '88888888-8888-4888-8888-888888888888';
const reportId = '99999999-9999-4999-8999-999999999999';

const provider = aiModelProviderSchema.parse({
  id: providerId,
  code: 'OPENAI',
  name: 'OpenAI',
  adapterKind: 'OPENAI_COMPATIBLE',
  healthState: 'HEALTHY',
  endpointHost: 'api.openai.example',
  capabilitySchemaVersion: 'provider-capabilities-v1',
  lastCheckedAt: createdAt,
  createdAt,
});

const model = aiModelConfigurationSchema.parse({
  id: modelId,
  providerId,
  providerCode: 'OPENAI',
  modelCode: 'gpt-structured',
  modelVersion: '2026-01',
  capabilities: ['STRUCTURED_OUTPUT', 'TOOL_USE'],
  contextWindow: 128000,
  maxOutputTokens: 16000,
  pricingVersion: 'pricing-v1',
  inputPricePerMillion: '1.250000',
  outputPricePerMillion: '5.000000',
  currency: 'USD',
  timeoutMs: 60000,
  maxRetries: 2,
  isEnabled: true,
  createdAt,
});

const squad = agentSquadSchema.parse({
  id: squadId,
  code: 'MARKET_INTELLIGENCE',
  name: 'Market Intelligence',
  description: 'Deterministic market research squad.',
  agentCount: 1,
  createdAt,
});

const agent = agentSchema.parse({
  id: agentId,
  squadId,
  code: 'MARKET_RESEARCH',
  name: 'Market Research',
  description: 'Produces provenance-backed market research.',
  status: 'ACTIVE',
  currentVersionId: versionId,
  currentVersion: {
    id: versionId,
    agentId,
    version: 1,
    definitionHash: 'a'.repeat(64),
    providerId,
    providerCode: 'OPENAI',
    modelConfigurationId: modelId,
    modelCode: model.modelCode,
    adapterKind: 'OPENAI_COMPATIBLE',
    capabilitySchemaVersion: 'agent-capabilities-v1',
    promptVersion: 'agent-prompt-v1',
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object' },
    limits: {
      timeoutMs: 60000,
      maxRetries: 2,
      maxConcurrency: 2,
      maxDepth: 3,
      maxTasks: 20,
      maxCost: '5.000000',
      currency: 'USD',
    },
    createdAt,
  },
  capabilities: [
    {
      code: 'MARKET_SUMMARY',
      description: 'Summarize stored market data.',
      parameters: { maxInstruments: 50 },
    },
  ],
  permissions: ['marketdata:read'],
  toolCodes: ['get_market_overview'],
  toolGrants: [
    {
      agentVersionId: versionId,
      toolDefinitionId: toolId,
      toolCode: 'get_market_overview',
      toolVersion: 1,
      description: 'Read the stored market overview.',
      parameterScope: {},
      requiredPermissions: ['dashboard:read'],
      timeoutMs: 10000,
      rateLimitPolicy: { limit: 120, windowSeconds: 60 },
      idempotencyPolicy: 'SAFE_RETRY',
      auditPolicy: 'ALL_INVOCATIONS',
      implementationKind: 'STORED_READ',
    },
  ],
  configuration: { universe: 'NIFTY500' },
  createdAt,
  updatedAt: createdAt,
});

const execution = agentExecutionSchema.parse({
  id: executionId,
  workflowId,
  workflowVersion: 1,
  parentExecutionId: null,
  initiatedBy: agentId,
  status: 'SUCCEEDED',
  deadline: '2026-11-30T11:15:00.000Z',
  budget: { maxDepth: 3, maxTasks: 20, maxDurationMs: 900000, maxCost: '5.000000', currency: 'USD' },
  idempotencyKey: 'workflow-request-1',
  fingerprint: 'b'.repeat(64),
  remoteOutcomeState: 'NOT_APPLICABLE',
  cancellationRequestedAt: null,
  createdAt,
  startedAt: createdAt,
  completedAt: '2026-11-30T11:01:00.000Z',
});

const executionDetail = agentExecutionDetailSchema.parse({
  execution,
  steps: [
    {
      executionId,
      stepKey: 'research',
      agentVersionId: versionId,
      status: 'SUCCEEDED',
      attemptCount: 1,
      input: { question: 'What changed?' },
      output: { answer: 'Breadth improved.' },
      error: null,
      startedAt: createdAt,
      endedAt: '2026-11-30T11:01:00.000Z',
    },
  ],
  events: [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      executionId,
      sequence: 1,
      type: 'STEP_SUCCEEDED',
      payload: { stepKey: 'research' },
      actorId: null,
      createdAt: '2026-11-30T11:01:00.000Z',
    },
  ],
  childExecutionIds: [],
  reportIds: [reportId],
});

const tool = agentToolDefinitionSchema.parse({
  id: toolId,
  code: 'get_market_overview',
  version: 1,
  description: 'Read the stored market dashboard overview.',
  inputSchema: { type: 'object' },
  outputSchema: { type: 'object' },
  requiredPermissions: ['dashboard:read'],
  timeoutMs: 10000,
  rateLimit: { scope: 'ACTOR', limit: 120, windowSeconds: 60 },
  idempotencyPolicy: 'SAFE_RETRY',
  auditPolicy: 'ALL_INVOCATIONS',
  errorContract: {
    code: 'DATA_UNAVAILABLE',
    message: 'Market data is unavailable.',
    retryable: true,
    details: {},
  },
  implementationKind: 'STORED_READ',
  isEnabled: true,
  createdAt,
});

const report = agentResearchReportSchema.parse({
  id: reportId,
  executionId,
  question: 'What changed in market breadth?',
  scope: {
    squadCodes: [squad.code],
    agentCodes: [agent.code],
    instrumentIds: [],
    timeframes: ['1D'],
    asOf: '2026-11-30',
  },
  dataProvenance: [
    {
      dataset: 'breadth_snapshot',
      source: 'canonical_market_data',
      asOf: createdAt,
      computedAt: createdAt,
      recordCount: 500,
    },
  ],
  methodology: {
    version: 'research-v1',
    description: 'Compare stored breadth facts without estimating missing values.',
    deterministicInputs: ['breadth_snapshot'],
    steps: ['Load the latest complete session.', 'Compare advances and declines.'],
  },
  indicators: [
    {
      code: 'advance_decline_ratio',
      value: '1.250000',
      timeframe: '1D',
      instrumentId: null,
      asOf: createdAt,
      source: 'canonical_market_data',
    },
  ],
  findings: [
    {
      position: 1,
      agentCode: agent.code,
      title: 'Breadth improved',
      summary: 'Advances exceeded declines in the stored session.',
      bullets: ['The advance-decline ratio was 1.25.'],
      metrics: { advance_decline_ratio: '1.250000' },
      confidence: 'HIGH',
      confidenceReasons: ['The source snapshot is complete.'],
    },
  ],
  evidence: [
    {
      id: 'abababab-abab-4bab-8bab-abababababab',
      findingPosition: 1,
      kind: 'SUPPORTING',
      dataset: 'breadth_snapshot',
      description: 'Stored advance and decline counts.',
      asOf: createdAt,
      executionId,
      researchRunId: null,
      backtestRunId: null,
    },
  ],
  conflicts: [],
  risks: ['Historical breadth does not guarantee future returns.'],
  confidence: {
    level: 'HIGH',
    methodology: 'categorical-v1',
    reasons: ['The source snapshot is complete.'],
  },
  limitations: ['The report covers one completed session.'],
  executionIds: [executionId],
  researchRunId: null,
  backtestRunId: null,
  markdown: '# Market breadth\n\nAdvances exceeded declines.',
  createdAt,
});

const page = { limit: 25, hasMore: false, nextCursor: null };
const usage = {
  recordCount: 3,
  inputTokens: 1200,
  outputTokens: 300,
  totalTokens: 1500,
  cost: '0.015000',
  currency: 'USD' as const,
  unknownCostRecords: 1,
};

describe('agent dashboard views', () => {
  it('renders the overview and directory from registry-shaped records', () => {
    const overview = renderToStaticMarkup(
      React.createElement(AgentOverviewView, {
        now: NOW,
        resources: {
          agents: [agent],
          squads: [squad],
          executions: [execution],
          providers: [provider],
          usage,
          agentsHasMore: false,
          executionsHasMore: false,
          usageRestricted: false,
          errors: {},
        },
      }),
    );
    const directory = renderToStaticMarkup(
      React.createElement(AgentDirectoryView, {
        data: { agents: [agent], squads: [squad], page, errors: {} },
        filters: { search: '', status: '', squadCode: '' },
      }),
    );

    expect(overview).toContain('Registered agents');
    expect(overview).toContain('1,500');
    expect(overview).toContain('Market Intelligence');
    expect(directory).toContain('Market Research');
    expect(directory).toContain('gpt-structured');
    expect(directory).toContain(`/agents/${agentId}`);
  });

  it('renders squad membership and pinned agent details', () => {
    const squads = renderToStaticMarkup(
      React.createElement(SquadManagementView, {
        data: { squads: [squad], agents: [agent], agentsHasMore: false, errors: {} },
      }),
    );
    const details = renderToStaticMarkup(
      React.createElement(AgentDetailsView, {
        data: { agent, squad, executions: [execution], executionsHasMore: false, errors: {} },
      }),
    );

    expect(squads).toContain('Market Intelligence');
    expect(squads).toContain('Market Research');
    expect(details).toContain('Pinned executable version');
    expect(details).toContain('agent-prompt-v1');
    expect(details).toContain('Tool grants');
    expect(details).toContain(`/agents/executions?executionId=${executionId}`);
  });

  it('renders execution filters, cursor controls, steps, and events', () => {
    const html = renderToStaticMarkup(
      React.createElement(ExecutionHistoryView, {
        data: { executions: [execution], page: { ...page, hasMore: true, nextCursor: 'next-page' } },
        filters: EMPTY_EXECUTION_FILTERS,
        loading: false,
        hasPrevious: true,
        hasNext: true,
        detail: executionDetail,
        detailLoading: false,
      }),
    );

    expect(html).toContain('Execution History');
    expect(html).toContain('Apply filters');
    expect(html).toContain('Previous');
    expect(html).toContain('Next');
    expect(html).toContain('STEP_SUCCEEDED');
    expect(html).toContain('research');
  });

  it('renders read-only provider settings and the approved tool registry', () => {
    const providers = renderToStaticMarkup(
      React.createElement(ProviderSettingsView, {
        data: { providers: [provider], models: [model], errors: {} },
        now: NOW,
        providerCode: '',
      }),
    );
    const tools = renderToStaticMarkup(
      React.createElement(ToolRegistryView, { tools: [tool], filters: EMPTY_TOOL_FILTERS }),
    );

    expect(providers).toContain('READ-ONLY');
    expect(providers).toContain('api.openai.example');
    expect(providers).toContain('gpt-structured');
    expect(providers).not.toContain('type="password"');
    expect(providers).not.toContain('apiKey');
    expect(tools).toContain('get_market_overview');
    expect(tools).toContain('Required permissions');
    expect(tools).toContain('Schemas and error contract');
  });

  it('opens full research report details with provenance and evidence', () => {
    const html = renderToStaticMarkup(
      React.createElement(ResearchReportsView, {
        data: { reports: [report], page },
        filters: EMPTY_REPORT_FILTERS,
        loading: false,
        hasPrevious: false,
        hasNext: false,
        detail: report,
        detailLoading: false,
      }),
    );

    expect(html).toContain('What changed in market breadth?');
    expect(html).toContain('Data provenance');
    expect(html).toContain('Breadth improved');
    expect(html).toContain('Historical breadth does not guarantee future returns.');
    expect(html).toContain('Markdown report');
  });

  it('renders real usage totals and explains the missing attempt endpoint', () => {
    const html = renderToStaticMarkup(
      React.createElement(UsageMonitoringView, {
        data: {
          usage,
          providers: [provider],
          models: [model],
          executions: [execution],
          providerUsage: [{ provider, totals: usage }],
          usageRestricted: false,
          errors: {},
        },
        filters: EMPTY_USAGE_FILTERS,
        now: NOW,
        loading: false,
      }),
    );

    expect(html).toContain('Usage records');
    expect(html).toContain('1,500');
    expect(html).toContain('USD 0.015000');
    expect(html).toContain('Unknown pricing is not zero');
    expect(html).toContain('Attempt details are not exposed by the current API');
  });

  it('builds filtered cursor queries for executions and research reports', () => {
    const executionQuery = new URLSearchParams(
      buildExecutionQuery({ status: 'RUNNING', agentId, workflowId }, 'opaque/cursor').slice(1),
    );
    expect(executionQuery.get('status')).toBe('RUNNING');
    expect(executionQuery.get('agentId')).toBe(agentId);
    expect(executionQuery.get('workflowId')).toBe(workflowId);
    expect(executionQuery.get('cursor')).toBe('opaque/cursor');
    expect(executionQuery.get('limit')).toBe('25');
    expect(validateExecutionFilters({ status: '', agentId: 'not-a-uuid', workflowId: '' })).toBe(
      'Agent ID must be a UUID.',
    );

    const reportQuery = new URLSearchParams(
      buildReportQuery(
        { executionId, agentCode: 'MARKET_RESEARCH', from: '2026-11-01', to: '2026-11-30' },
        'report-cursor',
      ).slice(1),
    );
    expect(reportQuery.get('executionId')).toBe(executionId);
    expect(reportQuery.get('agentCode')).toBe('MARKET_RESEARCH');
    expect(reportQuery.get('from')).toBe('2026-11-01');
    expect(reportQuery.get('to')).toBe('2026-11-30');
    expect(reportQuery.get('cursor')).toBe('report-cursor');
    expect(reportQuery.get('limit')).toBe('20');
    expect(
      validateReportFilters({ executionId: '', agentCode: '', from: '2026-12-01', to: '2026-11-30' }),
    ).toBe('From date must not be after To date.');
  });

  it('does not call the usage endpoint without ai:usage:read', async () => {
    const requests: string[] = [];
    const api: Api = {
      request: async <T>(_method: string, path: string) => {
        requests.push(path);
        return { data: [], page: { limit: 100, hasMore: false, nextCursor: null } } as T;
      },
      refresh: async () => false,
      setToken: () => {},
    };

    const data = await loadUsageMonitoring(api, false, EMPTY_USAGE_FILTERS);

    expect(requests.sort()).toEqual(['/agent-executions?limit=100', '/ai/models', '/ai/providers']);
    expect(data.usage).toBeNull();
    expect(data.providerUsage).toEqual([]);
    expect(data.usageRestricted).toBe(true);
  });

  it('does not request or invent usage values when permission is missing', () => {
    const html = renderToStaticMarkup(
      React.createElement(UsageMonitoringView, {
        data: {
          usage: null,
          providers: [provider],
          models: [model],
          executions: [execution],
          providerUsage: [],
          usageRestricted: true,
          errors: {},
        },
        filters: EMPTY_USAGE_FILTERS,
        now: NOW,
        loading: false,
      }),
    );

    expect(html).toContain('AI usage is hidden');
    expect(html).not.toContain('USD 0.015000');
    expect(html).not.toContain('Usage records');
  });
});
