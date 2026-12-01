import { Decimal } from 'decimal.js';
import { z } from 'zod';
import {
  AGENT_TOOL_IDEMPOTENCY_POLICIES,
  AGENT_TOOL_IMPLEMENTATION_KINDS,
  APPROVED_AGENT_TOOL_CODES,
} from './agent-tools.ts';
import { AI_ADAPTER_KINDS, AI_PROVIDER_CODES } from './ai-providers.ts';
import { decimalString } from './decimal.ts';
import { instant, isoDate, uuid } from './scalars.ts';

export const AGENT_LIFECYCLE_STATUSES = ['DRAFT', 'REGISTERED', 'ACTIVE', 'DISABLED', 'ARCHIVED'] as const;
export type AgentLifecycleStatus = (typeof AGENT_LIFECYCLE_STATUSES)[number];

export const AGENT_WORKFLOW_STATUSES = ['DRAFT', 'PUBLISHED', 'ARCHIVED'] as const;
export type AgentWorkflowStatus = (typeof AGENT_WORKFLOW_STATUSES)[number];

export const AGENT_EXECUTION_STATUSES = [
  'QUEUED',
  'RUNNING',
  'CANCELLING',
  'CANCELLED',
  'SUCCEEDED',
  'FAILED',
  'PARTIAL',
  'RECONCILIATION_REQUIRED',
] as const;
export type AgentExecutionStatus = (typeof AGENT_EXECUTION_STATUSES)[number];

export const AGENT_EXECUTION_STEP_STATUSES = [
  'PENDING',
  'READY',
  'RUNNING',
  'RETRY_WAIT',
  'SUCCEEDED',
  'FAILED',
  'SKIPPED',
  'CANCELLED',
] as const;
export type AgentExecutionStepStatus = (typeof AGENT_EXECUTION_STEP_STATUSES)[number];

export const AGENT_STEP_KINDS = ['AGENT', 'TOOL', 'CONDITION'] as const;
export type AgentStepKind = (typeof AGENT_STEP_KINDS)[number];

export const AGENT_REMOTE_OUTCOME_STATES = ['NOT_APPLICABLE', 'PENDING', 'SETTLED', 'UNKNOWN'] as const;
export type AgentRemoteOutcomeState = (typeof AGENT_REMOTE_OUTCOME_STATES)[number];

export const agentCode = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Z][A-Z0-9_]*$/, 'Expected an uppercase agent code');
export const agentStepKey = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_.-]*$/, 'Invalid step key');
export const positiveVersion = z.number().int().min(1);
export const structuredObject = z.record(z.string(), z.unknown());
export const nonNegativeCost = decimalString(12, 6).refine(
  (value) => new Decimal(value).gte(0),
  'Cost must be nonnegative',
);

export const agentSquadSchema = z
  .object({
    id: uuid,
    code: agentCode,
    name: z.string().min(1).max(128),
    description: z.string().min(1).max(2000),
    agentCount: z.number().int().nonnegative(),
    createdAt: instant,
  })
  .strict();
export type AgentSquad = z.infer<typeof agentSquadSchema>;

export const agentCapabilitySchema = z
  .object({
    code: agentCode,
    description: z.string().min(1).max(1000),
    parameters: structuredObject,
  })
  .strict();
export type AgentCapability = z.infer<typeof agentCapabilitySchema>;

export const agentLimitsSchema = z
  .object({
    timeoutMs: z.number().int().min(1000).max(900000),
    maxRetries: z.number().int().min(0).max(5),
    maxConcurrency: z.number().int().min(1).max(20),
    maxDepth: z.number().int().min(1).max(3),
    maxTasks: z.number().int().min(1).max(20),
    maxCost: nonNegativeCost,
    currency: z.literal('USD'),
  })
  .strict();
export type AgentLimits = z.infer<typeof agentLimitsSchema>;

export const agentVersionSchema = z
  .object({
    id: uuid,
    agentId: uuid,
    version: positiveVersion,
    definitionHash: z.string().regex(/^[a-f0-9]{64}$/),
    providerId: uuid,
    providerCode: z.enum(AI_PROVIDER_CODES),
    modelConfigurationId: uuid,
    modelCode: z.string().min(1).max(128),
    adapterKind: z.enum(AI_ADAPTER_KINDS),
    capabilitySchemaVersion: z.string().min(1).max(32),
    promptVersion: z.string().min(1).max(32),
    inputSchema: structuredObject,
    outputSchema: structuredObject,
    limits: agentLimitsSchema,
    createdAt: instant,
  })
  .strict();
export type AgentVersion = z.infer<typeof agentVersionSchema>;

export const agentToolGrantDetailSchema = z
  .object({
    agentVersionId: uuid,
    toolDefinitionId: uuid,
    toolCode: z.enum(APPROVED_AGENT_TOOL_CODES),
    toolVersion: positiveVersion,
    description: z.string().min(1).max(2000),
    parameterScope: structuredObject,
    requiredPermissions: z.array(z.string().min(1).max(128)).min(1),
    timeoutMs: z.number().int().min(1000).max(900000),
    rateLimitPolicy: structuredObject,
    idempotencyPolicy: z.enum(AGENT_TOOL_IDEMPOTENCY_POLICIES),
    auditPolicy: z.enum(['ALL_INVOCATIONS', 'MUTATIONS_AND_FAILURES']),
    implementationKind: z.enum(AGENT_TOOL_IMPLEMENTATION_KINDS),
  })
  .strict();
export type AgentToolGrantDetail = z.infer<typeof agentToolGrantDetailSchema>;

export const agentSchema = z
  .object({
    id: uuid,
    squadId: uuid,
    code: agentCode,
    name: z.string().min(1).max(128),
    description: z.string().min(1).max(4000),
    status: z.enum(AGENT_LIFECYCLE_STATUSES),
    currentVersionId: uuid.nullable(),
    currentVersion: agentVersionSchema.nullable(),
    capabilities: z.array(agentCapabilitySchema),
    permissions: z.array(z.string().min(1).max(128)),
    toolCodes: z.array(z.enum(APPROVED_AGENT_TOOL_CODES)),
    toolGrants: z.array(agentToolGrantDetailSchema),
    configuration: z.record(z.string(), z.unknown()),
    createdAt: instant,
    updatedAt: instant,
  })
  .strict();
export type Agent = z.infer<typeof agentSchema>;

export const createAgentSchema = z
  .object({
    squadId: uuid,
    code: agentCode,
    name: z.string().min(1).max(128),
    description: z.string().min(1).max(4000),
    providerCode: z.enum(AI_PROVIDER_CODES),
    modelCode: z.string().min(1).max(128),
    adapterKind: z.enum(AI_ADAPTER_KINDS),
    capabilitySchemaVersion: z.string().min(1).max(32).default('agent-capabilities-v1'),
    promptVersion: z.string().min(1).max(32).default('agent-prompt-v1'),
    inputSchema: structuredObject,
    outputSchema: structuredObject,
    capabilities: z.array(agentCapabilitySchema).min(1).max(32),
    permissions: z.array(z.string().min(1).max(128)).min(1).max(64),
    toolCodes: z.array(z.enum(APPROVED_AGENT_TOOL_CODES)).max(APPROVED_AGENT_TOOL_CODES.length),
    configuration: z.record(z.string(), z.unknown()).default({}),
    limits: agentLimitsSchema,
  })
  .strict();
export type CreateAgentInput = z.infer<typeof createAgentSchema>;

export const updateAgentSchema = z
  .object({
    name: z.string().min(1).max(128).optional(),
    description: z.string().min(1).max(4000).optional(),
    configuration: z.record(z.string(), z.unknown()).optional(),
    limits: agentLimitsSchema.partial().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required');
export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;

export const agentLifecycleCommandSchema = z
  .object({
    action: z.enum(['ACTIVATE', 'DISABLE', 'ARCHIVE']),
    reason: z.string().min(1).max(1000),
  })
  .strict();
export type AgentLifecycleCommand = z.infer<typeof agentLifecycleCommandSchema>;

export type AgentWorkflowCondition =
  | { type: 'ALWAYS' }
  | { type: 'STEP_STATUS'; stepKey: string; status: AgentExecutionStepStatus }
  | { type: 'ALL_OF'; conditions: AgentWorkflowCondition[] }
  | { type: 'ANY_OF'; conditions: AgentWorkflowCondition[] };

export const agentWorkflowConditionSchema: z.ZodType<AgentWorkflowCondition> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('ALWAYS') }).strict(),
    z
      .object({
        type: z.literal('STEP_STATUS'),
        stepKey: agentStepKey,
        status: z.enum(AGENT_EXECUTION_STEP_STATUSES),
      })
      .strict(),
    z
      .object({
        type: z.literal('ALL_OF'),
        conditions: z.array(agentWorkflowConditionSchema).min(1).max(20),
      })
      .strict(),
    z
      .object({
        type: z.literal('ANY_OF'),
        conditions: z.array(agentWorkflowConditionSchema).min(1).max(20),
      })
      .strict(),
  ]),
);

const workflowStepBase = {
  key: agentStepKey,
  dependsOn: z.array(agentStepKey).max(19).default([]),
  timeoutMs: z.number().int().min(1000).max(900000),
  maxRetries: z.number().int().min(0).max(5),
};

export const agentWorkflowStepSchema = z.discriminatedUnion('kind', [
  z
    .object({
      ...workflowStepBase,
      kind: z.literal('AGENT'),
      agentCode,
      input: structuredObject,
    })
    .strict(),
  z
    .object({
      ...workflowStepBase,
      kind: z.literal('TOOL'),
      agentCode,
      toolCode: z.enum(APPROVED_AGENT_TOOL_CODES),
      arguments: structuredObject,
    })
    .strict(),
  z
    .object({
      ...workflowStepBase,
      kind: z.literal('CONDITION'),
      condition: agentWorkflowConditionSchema,
    })
    .strict(),
]);
export type AgentWorkflowStep = z.infer<typeof agentWorkflowStepSchema>;

export const agentWorkflowBudgetSchema = z
  .object({
    maxDepth: z.number().int().min(1).max(3),
    maxTasks: z.number().int().min(1).max(20),
    maxDurationMs: z.number().int().min(1000).max(900000),
    maxCost: nonNegativeCost.refine((value) => new Decimal(value).gt(0), 'Cost budget must be positive'),
    currency: z.literal('USD'),
  })
  .strict();
export type AgentWorkflowBudget = z.infer<typeof agentWorkflowBudgetSchema>;

export const agentWorkflowDefinitionSchema = z
  .object({
    code: agentCode,
    name: z.string().min(1).max(128),
    description: z.string().min(1).max(4000),
    steps: z.array(agentWorkflowStepSchema).min(1).max(20),
    budget: agentWorkflowBudgetSchema,
  })
  .strict()
  .superRefine((workflow, context) => {
    const keys = workflow.steps.map((step) => step.key);
    if (new Set(keys).size !== keys.length) {
      context.addIssue({ code: 'custom', path: ['steps'], message: 'Step keys must be unique' });
    }
    for (const [index, step] of workflow.steps.entries()) {
      if (step.dependsOn.includes(step.key)) {
        context.addIssue({
          code: 'custom',
          path: ['steps', index, 'dependsOn'],
          message: 'A step cannot depend on itself',
        });
      }
      for (const dependency of step.dependsOn) {
        if (!keys.includes(dependency)) {
          context.addIssue({
            code: 'custom',
            path: ['steps', index, 'dependsOn'],
            message: `Unknown dependency: ${dependency}`,
          });
        }
      }
    }
  });
export type AgentWorkflowDefinition = z.infer<typeof agentWorkflowDefinitionSchema>;

export const createAgentWorkflowSchema = z
  .object({
    workflow: agentWorkflowDefinitionSchema,
    input: structuredObject.default({}),
  })
  .strict();
export type CreateAgentWorkflowInput = z.infer<typeof createAgentWorkflowSchema>;

export const agentWorkflowSchema = z
  .object({
    id: uuid,
    code: agentCode,
    version: positiveVersion,
    name: z.string(),
    description: z.string(),
    status: z.enum(AGENT_WORKFLOW_STATUSES),
    definition: agentWorkflowDefinitionSchema,
    budget: agentWorkflowBudgetSchema,
    definitionHash: z.string().regex(/^[a-f0-9]{64}$/),
    createdBy: uuid,
    createdAt: instant,
    publishedAt: instant.nullable(),
  })
  .strict();
export type AgentWorkflow = z.infer<typeof agentWorkflowSchema>;

export const agentExecutionSchema = z
  .object({
    id: uuid,
    workflowId: uuid,
    workflowVersion: positiveVersion,
    parentExecutionId: uuid.nullable(),
    initiatedBy: uuid,
    status: z.enum(AGENT_EXECUTION_STATUSES),
    deadline: instant,
    budget: agentWorkflowBudgetSchema,
    idempotencyKey: z.string().min(1).max(128).nullable(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    remoteOutcomeState: z.enum(AGENT_REMOTE_OUTCOME_STATES),
    cancellationRequestedAt: instant.nullable(),
    createdAt: instant,
    startedAt: instant.nullable(),
    completedAt: instant.nullable(),
  })
  .strict();
export type AgentExecution = z.infer<typeof agentExecutionSchema>;

export const agentExecutionStepSchema = z
  .object({
    executionId: uuid,
    stepKey: agentStepKey,
    agentVersionId: uuid.nullable(),
    status: z.enum(AGENT_EXECUTION_STEP_STATUSES),
    attemptCount: z.number().int().nonnegative(),
    input: structuredObject,
    output: structuredObject.nullable(),
    error: structuredObject.nullable(),
    startedAt: instant.nullable(),
    endedAt: instant.nullable(),
  })
  .strict();
export type AgentExecutionStep = z.infer<typeof agentExecutionStepSchema>;

export const agentExecutionEventSchema = z
  .object({
    id: uuid,
    executionId: uuid,
    sequence: z.number().int().min(1),
    type: z.string().min(1).max(64),
    payload: structuredObject,
    actorId: uuid.nullable(),
    createdAt: instant,
  })
  .strict();
export type AgentExecutionEvent = z.infer<typeof agentExecutionEventSchema>;

export const agentExecutionDetailSchema = z
  .object({
    execution: agentExecutionSchema,
    steps: z.array(agentExecutionStepSchema),
    events: z.array(agentExecutionEventSchema),
    childExecutionIds: z.array(uuid),
    reportIds: z.array(uuid),
  })
  .strict();
export type AgentExecutionDetail = z.infer<typeof agentExecutionDetailSchema>;

export const agentListQuerySchema = z
  .object({
    squadCode: agentCode.optional(),
    status: z.enum(AGENT_LIFECYCLE_STATUSES).optional(),
    search: z.string().trim().min(1).max(128).optional(),
    cursor: z.string().optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export type AgentListQuery = z.infer<typeof agentListQuerySchema>;

export const agentExecutionListQuerySchema = z
  .object({
    workflowId: uuid.optional(),
    agentId: uuid.optional(),
    status: z.enum(AGENT_EXECUTION_STATUSES).optional(),
    cursor: z.string().optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export type AgentExecutionListQuery = z.infer<typeof agentExecutionListQuerySchema>;

export const agentReportScopeSchema = z
  .object({
    squadCodes: z.array(agentCode).max(5),
    agentCodes: z.array(agentCode).max(27),
    instrumentIds: z.array(uuid).max(100),
    timeframes: z.array(z.string()).max(10),
    asOf: isoDate.nullable(),
  })
  .strict();
export type AgentReportScope = z.infer<typeof agentReportScopeSchema>;
