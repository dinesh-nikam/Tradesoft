import { z } from 'zod';
import { decimalString } from './decimal.ts';
import { instant, uuid } from './scalars.ts';

export const AI_PROVIDER_CODES = ['OPENAI', 'ANTHROPIC', 'GEMINI', 'LOCAL'] as const;
export type AiProviderCode = (typeof AI_PROVIDER_CODES)[number];

export const AI_ADAPTER_KINDS = ['OPENAI_COMPATIBLE', 'ANTHROPIC_MESSAGES', 'GEMINI_GENERATE'] as const;
export type AiAdapterKind = (typeof AI_ADAPTER_KINDS)[number];

export const AI_PROVIDER_HEALTH_STATES = ['UNKNOWN', 'HEALTHY', 'DEGRADED', 'UNAVAILABLE'] as const;
export type AiProviderHealthState = (typeof AI_PROVIDER_HEALTH_STATES)[number];

export const AI_MODEL_CAPABILITIES = ['STRUCTURED_OUTPUT', 'TOOL_USE', 'VISION', 'LONG_CONTEXT'] as const;
export type AiModelCapability = (typeof AI_MODEL_CAPABILITIES)[number];

export const AI_PROVIDER_ATTEMPT_OUTCOMES = [
  'SUCCEEDED',
  'FAILED_RETRYABLE',
  'FAILED_PERMANENT',
  'UNKNOWN',
] as const;
export type AiProviderAttemptOutcome = (typeof AI_PROVIDER_ATTEMPT_OUTCOMES)[number];

export const nonNegativeProviderCost = decimalString(12, 6).refine(
  (value) => !value.startsWith('-') || /^-0(?:\.0+)?$/.test(value),
  'Provider cost must be nonnegative',
);

export const aiModelProviderSchema = z
  .object({
    id: uuid,
    code: z.enum(AI_PROVIDER_CODES),
    name: z.string().min(1).max(128),
    adapterKind: z.enum(AI_ADAPTER_KINDS),
    healthState: z.enum(AI_PROVIDER_HEALTH_STATES),
    endpointHost: z.string().min(1).max(255).nullable(),
    capabilitySchemaVersion: z.string().min(1).max(32),
    lastCheckedAt: instant.nullable(),
    createdAt: instant,
  })
  .strict();
export type AiModelProvider = z.infer<typeof aiModelProviderSchema>;

export const aiModelConfigurationSchema = z
  .object({
    id: uuid,
    providerId: uuid,
    providerCode: z.enum(AI_PROVIDER_CODES),
    modelCode: z.string().min(1).max(128),
    modelVersion: z.string().min(1).max(64),
    capabilities: z.array(z.enum(AI_MODEL_CAPABILITIES)).min(1).max(16),
    contextWindow: z.number().int().min(1).max(10_000_000),
    maxOutputTokens: z.number().int().min(1).max(1_000_000),
    pricingVersion: z.string().min(1).max(32),
    inputPricePerMillion: nonNegativeProviderCost.nullable(),
    outputPricePerMillion: nonNegativeProviderCost.nullable(),
    currency: z.literal('USD').nullable(),
    timeoutMs: z.number().int().min(1000).max(900000),
    maxRetries: z.number().int().min(0).max(5),
    isEnabled: z.boolean(),
    createdAt: instant,
  })
  .strict();
export type AiModelConfiguration = z.infer<typeof aiModelConfigurationSchema>;

export const aiUsageRecordSchema = z
  .object({
    id: uuid,
    providerId: uuid,
    modelConfigurationId: uuid,
    executionId: uuid,
    providerAttemptId: uuid,
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative(),
    cost: nonNegativeProviderCost.nullable(),
    currency: z.literal('USD').nullable(),
    recordedAt: instant,
  })
  .strict()
  .refine((value) => value.totalTokens === value.inputTokens + value.outputTokens, {
    message: 'totalTokens must equal inputTokens plus outputTokens',
    path: ['totalTokens'],
  });
export type AiUsageRecord = z.infer<typeof aiUsageRecordSchema>;

export const aiUsageSummarySchema = z
  .object({
    providerCode: z.enum(AI_PROVIDER_CODES),
    modelCode: z.string(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative(),
    cost: nonNegativeProviderCost.nullable(),
    currency: z.literal('USD').nullable(),
    unknownCostRecords: z.number().int().nonnegative(),
  })
  .strict();
export type AiUsageSummary = z.infer<typeof aiUsageSummarySchema>;

export interface ProviderGenerateInput {
  executionId: string;
  stepKey: string;
  providerCode: AiProviderCode;
  modelCode: string;
  modelVersion: string;
  promptVersion: string;
  systemPrompt: string;
  prompt: string;
  outputSchema: Record<string, unknown>;
  metadata?: Record<string, string>;
  signal?: AbortSignal;
}

export interface ProviderGenerateResult {
  output: Record<string, unknown>;
  inputTokens: number;
  outputTokens: number;
  cost: string | null;
  currency: 'USD' | null;
  latencyMs: number;
  providerRequestId: string | null;
}

export interface ProviderGenerateFailure {
  code: string;
  message: string;
  retryable: boolean;
  outcome: 'FAILED_RETRYABLE' | 'FAILED_PERMANENT' | 'UNKNOWN';
  redactedDetails: Record<string, unknown>;
}

export interface AiProviderPort {
  readonly providerCode: AiProviderCode;
  readonly adapterKind: AiAdapterKind;
  health(): Promise<AiProviderHealthState>;
  generate(input: ProviderGenerateInput): Promise<ProviderGenerateResult>;
}
