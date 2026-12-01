import { z } from 'zod';
import { decimals } from './decimal.ts';
import { instant, uuid } from './scalars.ts';

export const AGENT_MESSAGE_TYPES = [
  'TASK_REQUEST',
  'FACT_BUNDLE',
  'INTERPRETATION',
  'TASK_RESULT',
  'ERROR',
] as const;
export type AgentMessageType = (typeof AGENT_MESSAGE_TYPES)[number];

export const AGENT_MESSAGE_SCHEMA_VERSION = 1 as const;

// INTEGER facts are counts and ranks, not decimals or bigints: they stay JSON numbers on the wire (05 §4.1).
const integerFactValue = z.number().int();

export const agentFactValueSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('DECIMAL'), value: decimals.indicator }).strict(),
  z.object({ kind: z.literal('INTEGER'), value: integerFactValue }).strict(),
  z.object({ kind: z.literal('BOOLEAN'), value: z.boolean() }).strict(),
  z
    .object({
      kind: z.literal('CATEGORY'),
      value: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[A-Z][A-Z0-9_/-]*$/),
    })
    .strict(),
  z.object({ kind: z.literal('OBJECT'), value: z.record(z.string(), z.unknown()) }).strict(),
]);
export type AgentFactValue = z.infer<typeof agentFactValueSchema>;

export const agentFactSchema = z
  .object({
    id: uuid,
    code: z.string().min(1).max(128),
    value: agentFactValueSchema,
    dataset: z.string().min(1).max(256),
    source: z.string().min(1).max(256),
    asOf: instant.nullable(),
    computedAt: instant.nullable(),
  })
  .strict();
export type AgentFact = z.infer<typeof agentFactSchema>;

const messageBase = {
  id: uuid,
  schemaVersion: z.literal(AGENT_MESSAGE_SCHEMA_VERSION),
  workflowId: uuid,
  executionId: uuid.nullable(),
  sourceAgentVersionId: uuid,
  destinationAgentVersionId: uuid.nullable(),
  correlationId: uuid,
  causationId: uuid.nullable(),
  timestamp: instant,
};

export const taskRequestPayloadSchema = z
  .object({
    taskCode: z.string().min(1).max(128),
    input: z.record(z.string(), z.unknown()),
    deadline: instant,
    budget: z
      .object({
        maxDepth: z.number().int().min(1).max(3),
        maxTasks: z.number().int().min(1).max(20),
        maxDurationMs: z.number().int().min(1).max(900000),
        maxCost: decimals.indicator,
        currency: z.literal('USD'),
      })
      .strict(),
  })
  .strict();
export type TaskRequestPayload = z.infer<typeof taskRequestPayloadSchema>;

export const factBundlePayloadSchema = z
  .object({
    facts: z.array(agentFactSchema).min(1).max(1000),
    methodologyVersion: z.string().min(1).max(32),
  })
  .strict();
export type FactBundlePayload = z.infer<typeof factBundlePayloadSchema>;

export const interpretationPayloadSchema = z
  .object({
    basedOnFactIds: z.array(uuid).min(1).max(1000),
    summary: z.string().min(1).max(4000),
    findings: z
      .array(
        z
          .object({
            code: z.string().min(1).max(128),
            title: z.string().min(1).max(256),
            summary: z.string().min(1).max(4000),
            metrics: z.record(z.string(), decimals.indicator),
            confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
          })
          .strict(),
      )
      .max(100),
    limitations: z.array(z.string().min(1).max(1000)).max(100),
  })
  .strict();
export type InterpretationPayload = z.infer<typeof interpretationPayloadSchema>;

export const taskResultPayloadSchema = z
  .object({
    status: z.enum(['SUCCEEDED', 'FAILED', 'PARTIAL']),
    output: z.record(z.string(), z.unknown()),
    factIds: z.array(uuid).max(1000),
    reportId: uuid.nullable(),
  })
  .strict();
export type TaskResultPayload = z.infer<typeof taskResultPayloadSchema>;

export const errorPayloadSchema = z
  .object({
    code: z.string().min(1).max(64),
    message: z.string().min(1).max(2000),
    retryable: z.boolean(),
    details: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
export type ErrorPayload = z.infer<typeof errorPayloadSchema>;

export const agentMessageSchema = z.discriminatedUnion('type', [
  z
    .object({
      ...messageBase,
      type: z.literal('TASK_REQUEST'),
      payload: taskRequestPayloadSchema,
    })
    .strict(),
  z
    .object({
      ...messageBase,
      type: z.literal('FACT_BUNDLE'),
      payload: factBundlePayloadSchema,
    })
    .strict(),
  z
    .object({
      ...messageBase,
      type: z.literal('INTERPRETATION'),
      payload: interpretationPayloadSchema,
    })
    .strict(),
  z
    .object({
      ...messageBase,
      type: z.literal('TASK_RESULT'),
      payload: taskResultPayloadSchema,
    })
    .strict(),
  z
    .object({
      ...messageBase,
      type: z.literal('ERROR'),
      payload: errorPayloadSchema,
    })
    .strict(),
]);
export type AgentMessage = z.infer<typeof agentMessageSchema>;
