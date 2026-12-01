import { describe, expect, it } from 'vitest';
import {
  AGENT_TOOL_INPUT_SCHEMAS,
  APPROVED_AGENT_TOOL_CODES,
  agentMessageSchema,
  agentResearchReportSchema,
  agentSchema,
  agentVersionSchema,
  agentWorkflowDefinitionSchema,
  aiModelConfigurationSchema,
  createAgentSchema,
  toolInvocationSchema,
} from '../src/index.ts';

const agentId = '11111111-1111-4111-8111-111111111111';
const squadId = '22222222-2222-4222-8222-222222222222';
const executionId = '33333333-3333-4333-8333-333333333333';
const versionId = '44444444-4444-4444-8444-444444444444';
const providerId = '55555555-5555-4555-8555-555555555555';
const modelConfigurationId = '66666666-6666-4666-8666-666666666666';
const toolDefinitionId = '77777777-7777-4777-8777-777777777777';
const now = '2026-11-29T12:00:00.000Z';

const validAgent = {
  squadId,
  code: 'MARKET_RESEARCH',
  name: 'Market Research',
  description: 'Produces deterministic market research from stored facts.',
  providerCode: 'OPENAI',
  modelCode: 'gpt-test',
  adapterKind: 'OPENAI_COMPATIBLE',
  inputSchema: { type: 'object' },
  outputSchema: { type: 'object' },
  capabilities: [{ code: 'MARKET_OVERVIEW', description: 'Read stored market breadth.', parameters: {} }],
  permissions: ['dashboard:read'],
  toolCodes: ['get_market_overview'],
  limits: {
    timeoutMs: 60_000,
    maxRetries: 1,
    maxConcurrency: 2,
    maxDepth: 3,
    maxTasks: 20,
    maxCost: '5.000000',
    currency: 'USD',
  },
};

const validVersion = {
  id: versionId,
  agentId,
  version: 1,
  definitionHash: 'a'.repeat(64),
  providerId,
  providerCode: 'OPENAI',
  modelConfigurationId,
  modelCode: 'gpt-test',
  adapterKind: 'OPENAI_COMPATIBLE',
  capabilitySchemaVersion: 'agent-capabilities-v1',
  promptVersion: 'agent-prompt-v1',
  inputSchema: { type: 'object' },
  outputSchema: { type: 'object' },
  limits: validAgent.limits,
  createdAt: now,
};

const validToolGrant = {
  agentVersionId: versionId,
  toolDefinitionId,
  toolCode: 'get_market_overview',
  toolVersion: 1,
  description: 'Read the stored market dashboard overview.',
  parameterScope: {},
  requiredPermissions: ['dashboard:read'],
  timeoutMs: 10_000,
  rateLimitPolicy: { scope: 'ACTOR', limit: 120, windowSeconds: 60 },
  idempotencyPolicy: 'SAFE_RETRY',
  auditPolicy: 'ALL_INVOCATIONS',
  implementationKind: 'STORED_READ',
};

const validHydratedAgent = {
  id: agentId,
  squadId,
  code: validAgent.code,
  name: validAgent.name,
  description: validAgent.description,
  status: 'ACTIVE',
  currentVersionId: versionId,
  currentVersion: validVersion,
  capabilities: validAgent.capabilities,
  permissions: validAgent.permissions,
  toolCodes: validAgent.toolCodes,
  toolGrants: [validToolGrant],
  configuration: {},
  createdAt: now,
  updatedAt: now,
};

const validToolInvocation = {
  id: agentId,
  executionId,
  stepKey: 'overview',
  toolCode: 'get_market_overview',
  toolVersion: 1,
  actorId: providerId,
  agentVersionId: versionId,
  authorizationDecision: 'ALLOWED',
  argumentDigest: 'a'.repeat(64),
  resultDigest: 'b'.repeat(64),
  rateLimitBucket: 'actor:55555555-5555-4555-8555-555555555555',
  idempotencyKey: null,
  outcome: 'SUCCEEDED',
  latencyMs: 1,
  auditEventId: '9223372036854775807',
  error: null,
  createdAt: now,
};

const validToolStep = {
  key: 'overview',
  kind: 'TOOL',
  agentCode: 'MARKET_RESEARCH',
  toolCode: 'get_market_overview',
  arguments: {},
  dependsOn: ['market'],
  timeoutMs: 10_000,
  maxRetries: 0,
};

const validWorkflow = {
  code: 'MARKET_RESEARCH_DAILY',
  name: 'Market Research Daily',
  description: 'Runs market research and stores a structured report.',
  steps: [
    {
      key: 'market',
      kind: 'AGENT',
      agentCode: 'MARKET_RESEARCH',
      input: { question: 'How broad is market participation?' },
      timeoutMs: 60_000,
      maxRetries: 1,
    },
    validToolStep,
    {
      key: 'report',
      kind: 'CONDITION',
      condition: { type: 'STEP_STATUS', stepKey: 'market', status: 'SUCCEEDED' },
      dependsOn: ['market'],
      timeoutMs: 10_000,
      maxRetries: 0,
    },
  ],
  budget: {
    maxDepth: 3,
    maxTasks: 20,
    maxDurationMs: 900_000,
    maxCost: '5.000000',
    currency: 'USD',
  },
};

const validMessage = {
  id: '55555555-5555-4555-8555-555555555555',
  schemaVersion: 1,
  workflowId: '66666666-6666-4666-8666-666666666666',
  executionId,
  sourceAgentVersionId: versionId,
  destinationAgentVersionId: null,
  correlationId: '77777777-7777-4777-8777-777777777777',
  causationId: null,
  timestamp: now,
  type: 'FACT_BUNDLE',
  payload: {
    methodologyVersion: 'deterministic-v1',
    facts: [
      {
        id: '88888888-8888-4888-8888-888888888888',
        code: 'ADVANCING_INDICES',
        value: { kind: 'INTEGER', value: 2 },
        dataset: 'an.breadth_snapshot',
        source: 'market-agent',
        asOf: now,
        computedAt: now,
      },
    ],
  },
};

const validReport = {
  executionId,
  question: 'How broad is market participation?',
  scope: {
    squadCodes: ['MARKET_RESEARCH'],
    agentCodes: ['MARKET_RESEARCH'],
    instrumentIds: [],
    timeframes: ['1D'],
    asOf: '2026-11-29',
  },
  dataProvenance: [
    {
      dataset: 'an.breadth_snapshot',
      source: 'market-agent',
      asOf: now,
      computedAt: now,
      recordCount: 1,
    },
  ],
  methodology: {
    version: 'categorical-v1',
    description: 'Classifies stored deterministic evidence.',
    deterministicInputs: ['an.breadth_snapshot'],
    steps: ['Read stored facts', 'Classify breadth'],
  },
  indicators: [],
  findings: [
    {
      position: 1,
      agentCode: 'MARKET_RESEARCH',
      title: 'Broad participation',
      summary: 'Most tracked indices advanced.',
      bullets: ['Two of three indices advanced.'],
      metrics: { advancing: '2' },
      confidence: 'HIGH',
      confidenceReasons: ['Complete stored index coverage.'],
    },
  ],
  evidence: [
    {
      id: '99999999-9999-4999-8999-999999999999',
      findingPosition: 1,
      kind: 'SUPPORTING',
      dataset: 'an.breadth_snapshot',
      description: 'Stored breadth snapshot.',
      asOf: now,
      executionId,
      researchRunId: null,
      backtestRunId: null,
    },
  ],
  conflicts: [],
  risks: ['Stored data may be stale.'],
  confidence: {
    level: 'HIGH',
    methodology: 'categorical-v1',
    reasons: ['Complete stored index coverage.'],
  },
  limitations: ['No forecast is produced.'],
  executionIds: [executionId],
  researchRunId: null,
  backtestRunId: null,
  markdown: '# Market Research\n\nNot investment advice.',
};

describe('agent platform contracts', () => {
  it('exports exactly the twelve requirement-approved tools', () => {
    expect(APPROVED_AGENT_TOOL_CODES).toHaveLength(12);
    expect(new Set(APPROVED_AGENT_TOOL_CODES).size).toBe(12);
    expect(APPROVED_AGENT_TOOL_CODES).not.toContain('run_sql');
    expect(APPROVED_AGENT_TOOL_CODES).not.toContain('place_order');
    expect(APPROVED_AGENT_TOOL_CODES).not.toContain('ingest_market_data');
    expect(Object.keys(AGENT_TOOL_INPUT_SCHEMAS)).toEqual(APPROVED_AGENT_TOOL_CODES);
  });

  it('accepts a valid agent definition and rejects numeric cost or unknown tools', () => {
    expect(createAgentSchema.safeParse(validAgent).success).toBe(true);
    expect(
      createAgentSchema.safeParse({
        ...validAgent,
        limits: { ...validAgent.limits, maxCost: 5 },
      }).success,
    ).toBe(false);
    expect(createAgentSchema.safeParse({ ...validAgent, toolCodes: ['run_sql'] }).success).toBe(false);
    expect(createAgentSchema.safeParse({ ...validAgent, adapterKind: 'OPENAI' }).success).toBe(false);
    expect(createAgentSchema.safeParse({ ...validAgent, providerCode: 'OPENAI_COMPATIBLE' }).success).toBe(
      false,
    );
  });

  it('accepts hydrated agent versions and strict tool-grant details', () => {
    expect(agentVersionSchema.safeParse(validVersion).success).toBe(true);
    expect(agentSchema.safeParse(validHydratedAgent).success).toBe(true);
    expect(
      agentSchema.safeParse({
        ...validHydratedAgent,
        toolGrants: [{ ...validToolGrant, unexpected: 'not-in-the-dto' }],
      }).success,
    ).toBe(false);
  });

  it('preserves bigint audit event identifiers as decimal strings', () => {
    expect(toolInvocationSchema.parse(validToolInvocation).auditEventId).toBe('9223372036854775807');
    expect(toolInvocationSchema.safeParse({ ...validToolInvocation, auditEventId: null }).success).toBe(true);
    expect(toolInvocationSchema.safeParse({ ...validToolInvocation, auditEventId: agentId }).success).toBe(
      false,
    );
    expect(toolInvocationSchema.safeParse({ ...validToolInvocation, auditEventId: 1 }).success).toBe(false);
  });

  it('requires budgets and rejects duplicate, self, and unknown workflow dependencies', () => {
    expect(agentWorkflowDefinitionSchema.safeParse(validWorkflow).success).toBe(true);
    const withoutBudget = Object.fromEntries(
      Object.entries(validWorkflow).filter(([key]) => key !== 'budget'),
    );
    expect(agentWorkflowDefinitionSchema.safeParse(withoutBudget).success).toBe(false);
    expect(
      agentWorkflowDefinitionSchema.safeParse({
        ...validWorkflow,
        steps: [validWorkflow.steps[0], validWorkflow.steps[0]],
      }).success,
    ).toBe(false);
    expect(
      agentWorkflowDefinitionSchema.safeParse({
        ...validWorkflow,
        steps: [{ ...validWorkflow.steps[0], dependsOn: ['market'] }],
      }).success,
    ).toBe(false);
    expect(
      agentWorkflowDefinitionSchema.safeParse({
        ...validWorkflow,
        steps: [{ ...validWorkflow.steps[0], dependsOn: ['missing'] }],
      }).success,
    ).toBe(false);
    const toolStepWithoutAgent = Object.fromEntries(
      Object.entries(validToolStep).filter(([key]) => key !== 'agentCode'),
    );
    expect(
      agentWorkflowDefinitionSchema.safeParse({
        ...validWorkflow,
        steps: [...validWorkflow.steps.filter((step) => step.kind !== 'TOOL'), toolStepWithoutAgent],
      }).success,
    ).toBe(false);
  });

  it('accepts structured messages and rejects free-form fact values', () => {
    expect(agentMessageSchema.safeParse(validMessage).success).toBe(true);
    expect(
      agentMessageSchema.safeParse({
        ...validMessage,
        payload: {
          ...validMessage.payload,
          facts: [{ ...validMessage.payload.facts[0], value: { kind: 'INTEGER', value: '2' } }],
        },
      }).success,
    ).toBe(false);
    expect(
      agentMessageSchema.safeParse({
        ...validMessage,
        payload: {
          ...validMessage.payload,
          facts: [
            {
              ...validMessage.payload.facts[0],
              value: { kind: 'CATEGORY', value: 'price is probably high' },
            },
          ],
        },
      }).success,
    ).toBe(false);
  });

  it('requires report provenance, evidence, limitations, and categorical confidence', () => {
    expect(agentResearchReportSchema.safeParse({ id: agentId, createdAt: now, ...validReport }).success).toBe(
      true,
    );
    expect(
      agentResearchReportSchema.safeParse({
        id: agentId,
        createdAt: now,
        ...validReport,
        dataProvenance: [],
      }).success,
    ).toBe(false);
    expect(
      agentResearchReportSchema.safeParse({
        id: agentId,
        createdAt: now,
        ...validReport,
        confidence: { level: 0.82, methodology: 'categorical-v1', reasons: ['Invented'] },
      }).success,
    ).toBe(false);
  });

  it('keeps provider configuration secret-free and costs decimal-string encoded', () => {
    const provider = {
      id: agentId,
      providerId: versionId,
      providerCode: 'OPENAI',
      modelCode: 'model-v1',
      modelVersion: '1',
      capabilities: ['STRUCTURED_OUTPUT'],
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
      pricingVersion: '2026-11-29',
      inputPricePerMillion: '1.000000',
      outputPricePerMillion: '2.000000',
      currency: 'USD',
      timeoutMs: 60_000,
      maxRetries: 1,
      isEnabled: true,
      createdAt: now,
    };
    expect(aiModelConfigurationSchema.safeParse(provider).success).toBe(true);
    expect(
      aiModelConfigurationSchema.safeParse({
        ...provider,
        inputPricePerMillion: null,
        outputPricePerMillion: null,
        currency: null,
      }).success,
    ).toBe(true);
    expect(aiModelConfigurationSchema.safeParse({ ...provider, apiKey: 'secret' }).success).toBe(false);
    expect(aiModelConfigurationSchema.safeParse({ ...provider, inputPricePerMillion: 1 }).success).toBe(
      false,
    );
    expect(aiModelConfigurationSchema.safeParse({ ...provider, outputPricePerMillion: 2 }).success).toBe(
      false,
    );
    expect(
      aiModelConfigurationSchema.safeParse({ ...provider, providerCode: 'OPENAI_COMPATIBLE' }).success,
    ).toBe(false);
  });
});
