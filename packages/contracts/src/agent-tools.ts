import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { createBacktestRunSchema } from './backtest.ts';
import { decimals, int64String } from './decimal.ts';
import { TIMEFRAMES } from './enums.ts';
import { instant, isoDate, uuid } from './scalars.ts';

export const APPROVED_AGENT_TOOL_CODES = [
  'get_market_overview',
  'get_instrument_data',
  'get_historical_candles',
  'calculate_indicators',
  'calculate_renko',
  'get_sector_breadth',
  'compare_relative_strength',
  'execute_scanner',
  'get_scanner_results',
  'run_backtest',
  'get_strategy_performance',
  'get_market_data_health',
] as const;
export type ApprovedAgentToolCode = (typeof APPROVED_AGENT_TOOL_CODES)[number];

export const AGENT_TOOL_IDEMPOTENCY_POLICIES = ['SAFE_RETRY', 'RESOURCE_BACKED'] as const;
export const AGENT_TOOL_IMPLEMENTATION_KINDS = [
  'STORED_READ',
  'DETERMINISTIC_ENGINE',
  'PERSISTED_RUN',
] as const;
export const AGENT_TOOL_INVOCATION_OUTCOMES = [
  'SUCCEEDED',
  'FAILED',
  'TIMED_OUT',
  'RATE_LIMITED',
  'REJECTED',
  'UNKNOWN',
] as const;

export const agentToolRateLimitSchema = z
  .object({
    scope: z.enum(['ACTOR', 'AGENT', 'WORKFLOW', 'TOOL', 'PROVIDER']),
    limit: z.number().int().min(1).max(1_000_000),
    windowSeconds: z.number().int().min(1).max(86_400),
  })
  .strict();
export type AgentToolRateLimit = z.infer<typeof agentToolRateLimitSchema>;

export const agentToolErrorSchema = z
  .object({
    code: z.string().min(1).max(64),
    message: z.string().min(1).max(2000),
    retryable: z.boolean(),
    details: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
export type AgentToolError = z.infer<typeof agentToolErrorSchema>;

export const agentToolDefinitionSchema = z
  .object({
    id: uuid,
    code: z.enum(APPROVED_AGENT_TOOL_CODES),
    version: z.number().int().min(1),
    description: z.string().min(1).max(2000),
    inputSchema: z.record(z.string(), z.unknown()),
    outputSchema: z.record(z.string(), z.unknown()),
    requiredPermissions: z.array(z.string().min(1).max(128)).min(1),
    timeoutMs: z.number().int().min(1000).max(900000),
    rateLimit: agentToolRateLimitSchema,
    idempotencyPolicy: z.enum(AGENT_TOOL_IDEMPOTENCY_POLICIES),
    auditPolicy: z.enum(['ALL_INVOCATIONS', 'MUTATIONS_AND_FAILURES']),
    errorContract: agentToolErrorSchema,
    implementationKind: z.enum(AGENT_TOOL_IMPLEMENTATION_KINDS),
    isEnabled: z.boolean(),
    createdAt: instant,
  })
  .strict();
export type AgentToolDefinition = z.infer<typeof agentToolDefinitionSchema>;

export const agentToolGrantSchema = z
  .object({
    agentVersionId: uuid,
    toolDefinitionId: uuid,
    parameterScope: z.record(z.string(), z.unknown()),
  })
  .strict();
export type AgentToolGrant = z.infer<typeof agentToolGrantSchema>;

export const toolInvocationSchema = z
  .object({
    id: uuid,
    executionId: uuid,
    stepKey: z.string().min(1).max(64),
    toolCode: z.enum(APPROVED_AGENT_TOOL_CODES),
    toolVersion: z.number().int().min(1),
    actorId: uuid,
    agentVersionId: uuid,
    authorizationDecision: z.enum(['ALLOWED', 'ACTOR_FORBIDDEN', 'AGENT_FORBIDDEN', 'SCOPE_FORBIDDEN']),
    argumentDigest: z.string().regex(/^[a-f0-9]{64}$/),
    resultDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    rateLimitBucket: z.string().min(1).max(256),
    idempotencyKey: z.string().min(1).max(128).nullable(),
    outcome: z.enum(AGENT_TOOL_INVOCATION_OUTCOMES),
    latencyMs: z.number().int().nonnegative().nullable(),
    auditEventId: int64String.nullable(),
    error: agentToolErrorSchema.nullable(),
    createdAt: instant,
  })
  .strict();
export type ToolInvocation = z.infer<typeof toolInvocationSchema>;

export const agentToolOutputSchema = z
  .object({
    data: z.record(z.string(), z.unknown()),
    provenance: z
      .array(
        z
          .object({
            dataset: z.string().min(1).max(256),
            source: z.string().min(1).max(256),
            asOf: instant.nullable(),
            computedAt: instant.nullable(),
          })
          .strict(),
      )
      .min(1),
    asOf: instant.nullable(),
  })
  .strict();
export type AgentToolOutput = z.infer<typeof agentToolOutputSchema>;

const instrumentSelector = z
  .object({
    instrumentId: uuid.optional(),
    symbol: z.string().trim().min(1).max(64).optional(),
    exchangeCode: z.string().trim().min(1).max(16).optional(),
  })
  .strict()
  .refine(
    (value) => Boolean(value.instrumentId) || Boolean(value.symbol),
    'instrumentId or symbol is required',
  )
  .refine((value) => !value.symbol || Boolean(value.exchangeCode), 'exchangeCode is required with symbol');

const renkoBrickPct = decimals.percent.refine((value) => {
  const allowed = new Set(['0.1', '0.15', '0.25', '0.5', '1', '2', '3', '5']);
  return allowed.has(new Decimal(value).toString());
}, 'Unsupported Renko brick percentage');

export const AGENT_TOOL_INPUT_SCHEMAS = {
  get_market_overview: z
    .object({ groupCode: z.string().min(1).max(64).optional(), asOf: isoDate.optional() })
    .strict(),
  get_instrument_data: instrumentSelector,
  get_historical_candles: z
    .object({
      instrumentId: uuid,
      timeframe: z.enum(TIMEFRAMES),
      from: isoDate,
      to: isoDate,
      limit: z.number().int().min(1).max(5000).default(500),
    })
    .strict()
    .refine((value) => value.from <= value.to, 'from must not be after to'),
  calculate_indicators: z
    .object({
      instrumentId: uuid,
      timeframe: z.enum(TIMEFRAMES),
      indicators: z.array(z.string().min(1).max(64)).min(1).max(32),
      from: isoDate.optional(),
      to: isoDate.optional(),
    })
    .strict(),
  calculate_renko: z
    .object({
      instrumentId: uuid,
      timeframe: z.enum(TIMEFRAMES),
      brickPct: renkoBrickPct,
      priceSource: z.enum(['CLOSE', 'HIGH_LOW']).default('CLOSE'),
    })
    .strict(),
  get_sector_breadth: z
    .object({ groupCode: z.string().min(1).max(64).optional(), asOf: isoDate.optional() })
    .strict(),
  compare_relative_strength: z
    .object({
      baseInstrumentId: uuid,
      comparisonInstrumentIds: z.array(uuid).min(1).max(100),
      timeframe: z.enum(TIMEFRAMES),
      asOf: isoDate.optional(),
    })
    .strict(),
  execute_scanner: z
    .object({
      scannerId: uuid,
      asOf: isoDate.optional(),
      parameters: z.record(z.string(), z.unknown()).default({}),
    })
    .strict(),
  get_scanner_results: z.object({ scannerRunId: uuid }).strict(),
  run_backtest: createBacktestRunSchema,
  get_strategy_performance: z.object({ runId: uuid }).strict(),
  get_market_data_health: z
    .object({ exchangeCode: z.string().min(1).max(16).optional(), asOf: isoDate.optional() })
    .strict(),
} satisfies Record<ApprovedAgentToolCode, z.ZodType>;

export const APPROVED_AGENT_TOOL_DEFINITIONS = [
  {
    code: 'get_market_overview',
    description: 'Read the stored market dashboard overview.',
    requiredPermissions: ['dashboard:read'],
    timeoutMs: 10_000,
    rateLimit: { scope: 'ACTOR', limit: 120, windowSeconds: 60 },
    idempotencyPolicy: 'SAFE_RETRY',
    auditPolicy: 'ALL_INVOCATIONS',
    implementationKind: 'STORED_READ',
  },
  {
    code: 'get_instrument_data',
    description: 'Read stored reference and market-data facts for an instrument.',
    requiredPermissions: ['marketdata:read'],
    timeoutMs: 10_000,
    rateLimit: { scope: 'ACTOR', limit: 120, windowSeconds: 60 },
    idempotencyPolicy: 'SAFE_RETRY',
    auditPolicy: 'ALL_INVOCATIONS',
    implementationKind: 'STORED_READ',
  },
  {
    code: 'get_historical_candles',
    description: 'Read stored canonical candles with timeframe and session provenance.',
    requiredPermissions: ['chart:read'],
    timeoutMs: 15_000,
    rateLimit: { scope: 'ACTOR', limit: 60, windowSeconds: 60 },
    idempotencyPolicy: 'SAFE_RETRY',
    auditPolicy: 'ALL_INVOCATIONS',
    implementationKind: 'STORED_READ',
  },
  {
    code: 'calculate_indicators',
    description: 'Read or deterministically calculate supported indicators using existing engines.',
    requiredPermissions: ['analytics:read'],
    timeoutMs: 30_000,
    rateLimit: { scope: 'AGENT', limit: 30, windowSeconds: 60 },
    idempotencyPolicy: 'SAFE_RETRY',
    auditPolicy: 'ALL_INVOCATIONS',
    implementationKind: 'DETERMINISTIC_ENGINE',
  },
  {
    code: 'calculate_renko',
    description: 'Read or deterministically calculate Renko bricks with supported sizes.',
    requiredPermissions: ['analytics:read'],
    timeoutMs: 30_000,
    rateLimit: { scope: 'AGENT', limit: 30, windowSeconds: 60 },
    idempotencyPolicy: 'SAFE_RETRY',
    auditPolicy: 'ALL_INVOCATIONS',
    implementationKind: 'DETERMINISTIC_ENGINE',
  },
  {
    code: 'get_sector_breadth',
    description: 'Read stored market and sector breadth snapshots.',
    requiredPermissions: ['breadth:read'],
    timeoutMs: 10_000,
    rateLimit: { scope: 'ACTOR', limit: 120, windowSeconds: 60 },
    idempotencyPolicy: 'SAFE_RETRY',
    auditPolicy: 'ALL_INVOCATIONS',
    implementationKind: 'STORED_READ',
  },
  {
    code: 'compare_relative_strength',
    description: 'Read or deterministically calculate the stored relative-strength matrix.',
    requiredPermissions: ['rs:read'],
    timeoutMs: 30_000,
    rateLimit: { scope: 'AGENT', limit: 30, windowSeconds: 60 },
    idempotencyPolicy: 'SAFE_RETRY',
    auditPolicy: 'ALL_INVOCATIONS',
    implementationKind: 'DETERMINISTIC_ENGINE',
  },
  {
    code: 'execute_scanner',
    description: 'Execute an approved stored scanner through the existing scanner path.',
    requiredPermissions: ['scanner:execute'],
    timeoutMs: 60_000,
    rateLimit: { scope: 'ACTOR', limit: 10, windowSeconds: 60 },
    idempotencyPolicy: 'RESOURCE_BACKED',
    auditPolicy: 'MUTATIONS_AND_FAILURES',
    implementationKind: 'PERSISTED_RUN',
  },
  {
    code: 'get_scanner_results',
    description: 'Read stored scanner run results.',
    requiredPermissions: ['scanner:read'],
    timeoutMs: 10_000,
    rateLimit: { scope: 'ACTOR', limit: 120, windowSeconds: 60 },
    idempotencyPolicy: 'SAFE_RETRY',
    auditPolicy: 'ALL_INVOCATIONS',
    implementationKind: 'STORED_READ',
  },
  {
    code: 'run_backtest',
    description: 'Delegate a backtest to the existing deterministic backtest execution path.',
    requiredPermissions: ['backtest:write', 'backtest:read'],
    timeoutMs: 300_000,
    rateLimit: { scope: 'ACTOR', limit: 5, windowSeconds: 60 },
    idempotencyPolicy: 'RESOURCE_BACKED',
    auditPolicy: 'MUTATIONS_AND_FAILURES',
    implementationKind: 'PERSISTED_RUN',
  },
  {
    code: 'get_strategy_performance',
    description: 'Read stored backtest performance, trades, and equity summaries.',
    requiredPermissions: ['backtest:read'],
    timeoutMs: 15_000,
    rateLimit: { scope: 'ACTOR', limit: 120, windowSeconds: 60 },
    idempotencyPolicy: 'SAFE_RETRY',
    auditPolicy: 'ALL_INVOCATIONS',
    implementationKind: 'STORED_READ',
  },
  {
    code: 'get_market_data_health',
    description: 'Read stored freshness, job, and quarantine facts without mutation.',
    requiredPermissions: ['dashboard:read'],
    timeoutMs: 10_000,
    rateLimit: { scope: 'ACTOR', limit: 120, windowSeconds: 60 },
    idempotencyPolicy: 'SAFE_RETRY',
    auditPolicy: 'ALL_INVOCATIONS',
    implementationKind: 'STORED_READ',
  },
] as const satisfies ReadonlyArray<{
  code: ApprovedAgentToolCode;
  description: string;
  requiredPermissions: readonly string[];
  timeoutMs: number;
  rateLimit: AgentToolRateLimit;
  idempotencyPolicy: (typeof AGENT_TOOL_IDEMPOTENCY_POLICIES)[number];
  auditPolicy: 'ALL_INVOCATIONS' | 'MUTATIONS_AND_FAILURES';
  implementationKind: (typeof AGENT_TOOL_IMPLEMENTATION_KINDS)[number];
}>;
