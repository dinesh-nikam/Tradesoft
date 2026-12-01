import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ClientBase } from 'pg';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import {
  AI_PROVIDER_CODES,
  agentToolOutputSchema,
  type AgentExecution,
  type AgentExecutionStep,
  type AgentToolOutput,
  type AgentWorkflowDefinition,
  type AgentWorkflowStep,
  type AiProviderCode,
  type ApprovedAgentToolCode,
} from '@tradesoft/contracts';
import {
  beginAgentExecution,
  beginProviderAttempt,
  claimAgentExecutionStep,
  finalizeAgentExecution,
  finishProviderAttemptInTransaction,
  getAgentConfiguration,
  getAgentExecution,
  getAgentExecutionSteps,
  getAgentVersion,
  getAgentWorkflow,
  getAiModelConfiguration,
  getExecutionUsageSummary,
  listProviderAttempts,
  prepareAgentExecutionSteps,
  promoteRetryWaits,
  recoverAgentExecutionSteps,
  transitionAgentExecutionStepInTransaction,
  type AgentVersionDto,
  type JobContext,
  type JobDefinition,
} from '@tradesoft/db';
import { ProviderError } from './providers/types.ts';
import { ProviderSelectionError, type ProviderRegistry } from './providers/registry.ts';

export interface AgentExecutePayload {
  executionId: string;
  workflowId: string;
  workflowVersion: number;
}

export const agentExecutePayloadSchema = z
  .object({
    executionId: z.uuid(),
    workflowId: z.uuid(),
    workflowVersion: z.number().int().min(1),
  })
  .strict();

export interface ApprovedToolExecutionInput {
  actorId: string;
  agentVersionId: string;
  executionId: string;
  stepKey: string;
  toolCode: ApprovedAgentToolCode;
  arguments: Record<string, unknown>;
  idempotencyKey: string;
  signal: AbortSignal;
}

export interface ApprovedToolExecutor {
  execute(input: ApprovedToolExecutionInput, db: ClientBase): Promise<{ output: unknown }>;
}

export interface DeterministicAgentHandlerInput {
  db: ClientBase;
  execution: AgentExecution;
  step: AgentExecutionStep;
  definition: AgentWorkflowStep & { kind: 'AGENT' };
  version: AgentVersionDto;
  priorOutputs: Record<string, Record<string, unknown>>;
  signal: AbortSignal;
}

export interface DeterministicAgentHandler {
  execute(input: DeterministicAgentHandlerInput): Promise<Record<string, unknown>>;
}

export interface AgentRuntimeOptions {
  providers: Pick<ProviderRegistry, 'resolve'>;
  tools: ApprovedToolExecutor;
  handlers?: ReadonlyMap<string, DeterministicAgentHandler>;
  now?: () => Date;
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  cancellationPollMs?: number;
}

export class AgentStepExecutionError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly outcome: 'FAILED' | 'UNKNOWN';
  readonly details: Record<string, unknown>;

  constructor(input: {
    code: string;
    message: string;
    retryable: boolean;
    outcome?: 'FAILED' | 'UNKNOWN';
    details?: Record<string, unknown>;
  }) {
    super(input.message);
    this.name = 'AgentStepExecutionError';
    this.code = input.code;
    this.retryable = input.retryable;
    this.outcome = input.outcome ?? 'FAILED';
    this.details = input.details ?? {};
  }
}

class AgentExecutionCancelled extends Error {
  constructor() {
    super('Agent execution cancellation was requested');
    this.name = 'AgentExecutionCancelled';
  }
}

const TERMINAL_STEP_STATUSES = new Set(['SUCCEEDED', 'FAILED', 'SKIPPED', 'CANCELLED']);
const TERMINAL_EXECUTION_STATUSES = new Set([
  'CANCELLED',
  'SUCCEEDED',
  'FAILED',
  'PARTIAL',
  'RECONCILIATION_REQUIRED',
]);

function canonicalize(value: unknown, seen: Set<object>): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Agent runtime values must be finite');
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== 'object') throw new TypeError('Agent runtime values must be JSON-serializable');
  if (seen.has(value)) throw new TypeError('Agent runtime values must be acyclic');
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((entry) => canonicalize(entry, seen));
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonicalize(record[key], seen)]),
    );
  } finally {
    seen.delete(value);
  }
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value, new Set()));
}

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

function isTerminalStep(step: AgentExecutionStep): boolean {
  return TERMINAL_STEP_STATUSES.has(step.status);
}

function isTerminalExecution(execution: AgentExecution): boolean {
  return TERMINAL_EXECUTION_STATUSES.has(execution.status);
}

function validateStructuredOutput(schema: Record<string, unknown>, output: unknown): Record<string, unknown> {
  let validator: z.ZodType;
  try {
    validator = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
  } catch {
    throw new AgentStepExecutionError({
      code: 'AGENT_OUTPUT_SCHEMA_INVALID',
      message: 'Agent output schema is not supported',
      retryable: false,
    });
  }
  const parsed = validator.safeParse(output);
  if (!parsed.success || !isDeepStrictEqual(parsed.data, output) || !isRecord(output)) {
    throw new AgentStepExecutionError({
      code: 'AGENT_OUTPUT_SCHEMA_VIOLATION',
      message: 'Agent output does not conform to its pinned schema',
      retryable: false,
    });
  }
  return output;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function abortableSleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    const onAbort = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function inTransaction<T>(db: ClientBase, operation: () => Promise<T>): Promise<T> {
  await db.query('begin');
  try {
    const result = await operation();
    await db.query('commit');
    return result;
  } catch (error) {
    await db.query('rollback').catch(() => undefined);
    throw error;
  }
}

function executionCancellationSignal(
  db: ClientBase,
  executionId: string,
  parent: AbortSignal,
  pollMs: number,
): { signal: AbortSignal; dispose(): void } {
  const controller = new AbortController();
  let disposed = false;
  let timer: NodeJS.Timeout | undefined;
  const abortFromParent = (): void => controller.abort(parent.reason);
  if (parent.aborted) abortFromParent();
  else parent.addEventListener('abort', abortFromParent, { once: true });

  const poll = async (): Promise<void> => {
    if (disposed || controller.signal.aborted) return;
    try {
      const execution = await getAgentExecution(db, executionId);
      if (execution.status === 'CANCELLING' || execution.status === 'CANCELLED') {
        controller.abort(new AgentExecutionCancelled());
        return;
      }
    } catch (error) {
      controller.abort(error);
      return;
    }
    if (!disposed && !controller.signal.aborted) timer = setTimeout(poll, pollMs);
  };

  timer = setTimeout(poll, pollMs);
  return {
    signal: AbortSignal.any([parent, controller.signal]),
    dispose: () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      parent.removeEventListener('abort', abortFromParent);
    },
  };
}

function priorOutputs(steps: readonly AgentExecutionStep[]): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    steps.flatMap((step) => (step.output ? [[step.stepKey, step.output] as const] : [])),
  );
}

function providerFailure(error: ProviderError): AgentStepExecutionError {
  const ambiguous = ['PROVIDER_ABORTED', 'PROVIDER_TIMEOUT', 'PROVIDER_NETWORK_ERROR'].includes(error.code);
  return new AgentStepExecutionError({
    code: error.code,
    message: error.message,
    retryable: !ambiguous && error.retryable,
    outcome: ambiguous ? 'UNKNOWN' : error.outcome === 'UNKNOWN' ? 'UNKNOWN' : 'FAILED',
    details: error.redactedDetails,
  });
}

function stepFailure(error: unknown): AgentStepExecutionError {
  if (error instanceof AgentStepExecutionError) return error;
  if (error instanceof ProviderError) return providerFailure(error);
  if (error instanceof ProviderSelectionError) {
    return new AgentStepExecutionError({
      code: error.code,
      message: error.message,
      retryable: false,
      details: error.details,
    });
  }
  return new AgentStepExecutionError({
    code: 'AGENT_STEP_FAILED',
    message: 'Agent step failed without a classified error',
    retryable: false,
    details: { errorType: error instanceof Error ? error.name : typeof error },
  });
}

function workflowStep(definition: AgentWorkflowDefinition, stepKey: string): AgentWorkflowStep {
  const step = definition.steps.find((candidate) => candidate.key === stepKey);
  if (!step) throw new Error(`Execution step ${stepKey} is missing from its workflow definition`);
  return step;
}

async function assertDepthBudget(db: ClientBase, execution: AgentExecution): Promise<void> {
  let depth = 1;
  let parentId = execution.parentExecutionId;
  while (parentId) {
    depth += 1;
    if (depth > execution.budget.maxDepth) {
      throw new AgentStepExecutionError({
        code: 'WORKFLOW_BUDGET_EXHAUSTED',
        message: 'Agent execution depth budget is exhausted',
        retryable: false,
        details: { reason: 'DEPTH_EXHAUSTED', depth, maxDepth: execution.budget.maxDepth },
      });
    }
    parentId = (await getAgentExecution(db, parentId)).parentExecutionId;
  }
}

async function assertDispatchBudget(
  db: ClientBase,
  execution: AgentExecution,
  steps: readonly AgentExecutionStep[],
): Promise<void> {
  if (new Date(execution.deadline).getTime() <= Date.now()) {
    throw new AgentStepExecutionError({
      code: 'WORKFLOW_BUDGET_EXHAUSTED',
      message: 'Agent execution deadline is exhausted',
      retryable: false,
      details: { reason: 'DEADLINE_EXHAUSTED' },
    });
  }
  const startedTasks = steps.filter((step) => step.attemptCount > 0 || isTerminalStep(step)).length;
  if (startedTasks >= execution.budget.maxTasks) {
    throw new AgentStepExecutionError({
      code: 'WORKFLOW_BUDGET_EXHAUSTED',
      message: 'Agent execution task budget is exhausted',
      retryable: false,
      details: { reason: 'TASKS_EXHAUSTED', startedTasks, maxTasks: execution.budget.maxTasks },
    });
  }
  await assertDepthBudget(db, execution);
}

async function assertProviderBudget(
  db: ClientBase,
  execution: AgentExecution,
  version: AgentVersionDto,
): Promise<void> {
  const model = await getAiModelConfiguration(db, version.modelConfigurationId);
  if (!model.isEnabled) {
    throw new AgentStepExecutionError({
      code: 'PROVIDER_MODEL_DISABLED',
      message: 'The pinned provider model is disabled',
      retryable: false,
    });
  }
  if (
    model.inputPricePerMillion === null ||
    model.outputPricePerMillion === null ||
    model.currency === null
  ) {
    throw new AgentStepExecutionError({
      code: 'WORKFLOW_COST_UNKNOWN',
      message: 'Provider pricing is unknown, so the cost budget cannot be evaluated',
      retryable: false,
      details: { reason: 'COST_UNKNOWN', modelConfigurationId: model.id },
    });
  }
  const usage = await getExecutionUsageSummary(db, execution.id);
  if (usage.unknownCostRecords > 0 || usage.cost === null || usage.currency !== execution.budget.currency) {
    throw new AgentStepExecutionError({
      code: 'WORKFLOW_COST_UNKNOWN',
      message: 'Existing provider cost is unknown, so further spend is blocked',
      retryable: false,
      details: { reason: 'COST_UNKNOWN', unknownCostRecords: usage.unknownCostRecords },
    });
  }
  if (new Decimal(usage.cost).gte(new Decimal(execution.budget.maxCost))) {
    throw new AgentStepExecutionError({
      code: 'WORKFLOW_BUDGET_EXHAUSTED',
      message: 'Agent execution cost budget is exhausted',
      retryable: false,
      details: { reason: 'COST_EXHAUSTED', cost: usage.cost, maxCost: execution.budget.maxCost },
    });
  }
}

function configuredPrompt(configuration: Record<string, unknown>, agentCode: string): string {
  const configured = configuration.systemPrompt;
  if (configured !== undefined && typeof configured !== 'string') {
    throw new AgentStepExecutionError({
      code: 'AGENT_PROMPT_INVALID',
      message: 'Agent systemPrompt configuration must be a string',
      retryable: false,
    });
  }
  return (
    configured ??
    `You are the ${agentCode} TradeSoft agent. Interpret only the supplied stored facts. ` +
      'Never invent market data, perform financial calculations, choose providers, execute trades, or request database access. ' +
      'Return only the pinned JSON object and document limitations.'
  );
}

async function executeProviderStep(input: {
  db: ClientBase;
  execution: AgentExecution;
  step: AgentExecutionStep;
  definition: AgentWorkflowStep & { kind: 'AGENT' };
  version: AgentVersionDto;
  signal: AbortSignal;
  options: AgentRuntimeOptions;
}): Promise<Record<string, unknown>> {
  const { db, execution, step, version, signal, options } = input;
  await assertProviderBudget(db, execution, version);
  if (!AI_PROVIDER_CODES.includes(version.providerCode as AiProviderCode)) {
    throw new AgentStepExecutionError({
      code: 'PROVIDER_SELECTION_INVALID',
      message: 'Pinned agent provider code is invalid',
      retryable: false,
    });
  }
  const model = await getAiModelConfiguration(db, version.modelConfigurationId);
  const configuration = await getAgentConfiguration(db, version.id);
  const provider = options.providers.resolve({
    providerCode: version.providerCode as AiProviderCode,
    modelCode: version.modelCode,
    modelVersion: model.modelVersion,
    requiredCapabilities: ['STRUCTURED_OUTPUT'],
  });
  const now = options.now ?? (() => new Date());
  const startedAt = now();
  const request = {
    executionId: execution.id,
    stepKey: step.stepKey,
    providerCode: version.providerCode as AiProviderCode,
    modelCode: version.modelCode,
    modelVersion: model.modelVersion,
    promptVersion: version.promptVersion,
    systemPrompt: configuredPrompt(configuration, input.definition.agentCode),
    prompt: JSON.stringify({
      agentCode: input.definition.agentCode,
      input: step.input,
      priorOutputs: priorOutputs(await getAgentExecutionSteps(db, execution.id)),
      deterministicFactsRequired: true,
    }),
    outputSchema: version.outputSchema,
    metadata: { agentVersionId: version.id },
    signal,
  };
  const attempt = await beginProviderAttempt(db, {
    executionId: execution.id,
    stepKey: step.stepKey,
    providerId: version.providerId,
    modelConfigurationId: version.modelConfigurationId,
    requestHash: digest(request),
    startedAt,
  });

  let output: Record<string, unknown> | null = null;
  let failure: AgentStepExecutionError | null = null;
  try {
    const generated = await provider.generate(request);
    output = validateStructuredOutput(version.outputSchema, generated.output);
  } catch (error) {
    failure = stepFailure(error);
  }
  const completedAt = now();
  const outcome = failure
    ? failure.outcome === 'UNKNOWN'
      ? 'UNKNOWN'
      : failure.retryable
        ? 'FAILED_RETRYABLE'
        : 'FAILED_PERMANENT'
    : 'SUCCEEDED';
  const transitionStatus = failure
    ? failure.outcome === 'UNKNOWN' || !failure.retryable
      ? 'FAILED'
      : 'RETRY_WAIT'
    : 'SUCCEEDED';
  await inTransaction(db, async () => {
    await finishProviderAttemptInTransaction(db, {
      providerAttemptId: attempt.id,
      outcome,
      inputTokens: 0,
      outputTokens: 0,
      latencyMs: Math.max(0, completedAt.getTime() - startedAt.getTime()),
      providerRequestId: null,
      redactedError: failure
        ? { code: failure.code, message: failure.message, details: failure.details }
        : null,
      completedAt,
    });
    const transitioned = await transitionAgentExecutionStepInTransaction(db, {
      executionId: execution.id,
      stepKey: step.stepKey,
      expectedStatus: 'RUNNING',
      status: transitionStatus,
      output: failure ? null : output,
      error: failure
        ? {
            code: failure.code,
            message: failure.message,
            retryable: failure.retryable,
            details: failure.details,
          }
        : null,
      actorId: execution.initiatedBy,
    });
    if (!transitioned) throw new Error('Provider attempt completed for a step that is no longer running');
  });
  if (failure) throw failure;
  if (!output) throw new Error('Provider step produced no validated output');
  return output;
}

async function executeToolStep(input: {
  db: ClientBase;
  execution: AgentExecution;
  step: AgentExecutionStep;
  definition: AgentWorkflowStep & { kind: 'TOOL' };
  signal: AbortSignal;
  tools: ApprovedToolExecutor;
}): Promise<Record<string, unknown>> {
  if (!input.step.agentVersionId) throw new Error('Tool execution step has no pinned agent version');
  const result = await input.tools.execute(
    {
      actorId: input.execution.initiatedBy,
      agentVersionId: input.step.agentVersionId,
      executionId: input.execution.id,
      stepKey: input.step.stepKey,
      toolCode: input.definition.toolCode,
      arguments: input.step.input,
      idempotencyKey: `agent-execution:${input.execution.id}:${input.step.stepKey}`,
      signal: input.signal,
    },
    input.db,
  );
  const parsed = agentToolOutputSchema.safeParse(result.output);
  if (!parsed.success) {
    throw new AgentStepExecutionError({
      code: 'TOOL_OUTPUT_INVALID',
      message: 'Tool output does not conform to the approved tool contract',
      retryable: false,
      details: { issues: parsed.error.issues },
    });
  }
  return parsed.data as AgentToolOutput;
}

async function executeDeterministicStep(input: {
  db: ClientBase;
  execution: AgentExecution;
  step: AgentExecutionStep;
  definition: AgentWorkflowStep & { kind: 'AGENT' };
  version: AgentVersionDto;
  signal: AbortSignal;
  handler: DeterministicAgentHandler;
}): Promise<Record<string, unknown>> {
  const output = await input.handler.execute({
    db: input.db,
    execution: input.execution,
    step: input.step,
    definition: input.definition,
    version: input.version,
    priorOutputs: priorOutputs(await getAgentExecutionSteps(input.db, input.execution.id)),
    signal: input.signal,
  });
  return validateStructuredOutput(input.version.outputSchema, output);
}

async function skipBlockedSteps(
  db: ClientBase,
  execution: AgentExecution,
  definition: AgentWorkflowDefinition,
): Promise<void> {
  for (;;) {
    const steps = await getAgentExecutionSteps(db, execution.id);
    const states = Object.fromEntries(steps.map((step) => [step.stepKey, step.status]));
    const blocked = steps.filter((step) => {
      if (step.status !== 'PENDING') return false;
      const definitionStep = workflowStep(definition, step.stepKey);
      return definitionStep.dependsOn.every((dependency) => {
        const status = states[dependency];
        return status !== undefined && TERMINAL_STEP_STATUSES.has(status);
      });
    });
    if (blocked.length === 0) return;
    for (const step of blocked) {
      await transitionAgentExecutionStepInTransaction(db, {
        executionId: execution.id,
        stepKey: step.stepKey,
        expectedStatus: 'PENDING',
        status: 'SKIPPED',
        actorId: execution.initiatedBy,
        metadata: { reason: 'DEPENDENCY_NOT_SATISFIED' },
      });
    }
  }
}

async function finalize(db: ClientBase, executionId: string): Promise<AgentExecution> {
  const execution = await getAgentExecution(db, executionId);
  if (isTerminalExecution(execution)) return execution;
  const workflow = await getAgentWorkflow(db, execution.workflowId, execution.workflowVersion);
  const definition = workflow.definition as AgentWorkflowDefinition;
  await skipBlockedSteps(db, execution, definition);
  const steps = await getAgentExecutionSteps(db, executionId);
  if (steps.some((step) => !isTerminalStep(step))) {
    throw new Error('Agent execution cannot finalize with unfinished steps');
  }
  if (execution.status === 'CANCELLING' || execution.cancellationRequestedAt !== null) {
    return finalizeAgentExecution(db, {
      executionId,
      status: 'CANCELLED',
      actorId: execution.initiatedBy,
      reason: { reason: 'CANCELLATION_REQUESTED' },
    });
  }
  if (steps.every((step) => step.status === 'SUCCEEDED' || step.status === 'SKIPPED')) {
    return finalizeAgentExecution(db, {
      executionId,
      status: 'SUCCEEDED',
      actorId: execution.initiatedBy,
    });
  }
  const hasSuccess = steps.some((step) => step.status === 'SUCCEEDED');
  return finalizeAgentExecution(db, {
    executionId,
    status: hasSuccess ? 'PARTIAL' : 'FAILED',
    actorId: execution.initiatedBy,
    reason: { reason: 'ONE_OR_MORE_STEPS_FAILED' },
  });
}

async function reconcileUnknownOutcomes(
  db: ClientBase,
  execution: AgentExecution,
  steps: AgentExecutionStep[],
): Promise<boolean> {
  const attempts = await listProviderAttempts(db, { executionId: execution.id, limit: 100 });
  for (const attempt of attempts) {
    if (attempt.outcome !== 'UNKNOWN') continue;
    const step = steps.find((candidate) => candidate.stepKey === attempt.stepKey);
    if (!step || isTerminalStep(step)) continue;
    await inTransaction(db, async () => {
      const transitioned = await transitionAgentExecutionStepInTransaction(db, {
        executionId: execution.id,
        stepKey: step.stepKey,
        expectedStatus: step.status,
        status: 'FAILED',
        actorId: execution.initiatedBy,
        error: {
          code: 'PROVIDER_OUTCOME_UNKNOWN',
          message: 'Provider outcome requires reconciliation before any retry',
          retryable: false,
          providerAttemptId: attempt.id,
        },
      });
      if (!transitioned) throw new Error('Unknown provider attempt step changed during reconciliation');
    });
    const workflow = await getAgentWorkflow(db, execution.workflowId, execution.workflowVersion);
    await skipBlockedSteps(db, execution, workflow.definition as AgentWorkflowDefinition);
    await finalizeAgentExecution(db, {
      executionId: execution.id,
      status: 'RECONCILIATION_REQUIRED',
      remoteOutcomeState: 'UNKNOWN',
      actorId: execution.initiatedBy,
      reason: { reason: 'PROVIDER_OUTCOME_UNKNOWN', providerAttemptId: attempt.id },
    });
    return true;
  }
  return false;
}

async function runStepAttempt(input: {
  db: ClientBase;
  execution: AgentExecution;
  step: AgentExecutionStep;
  definition: AgentWorkflowDefinition;
  signal: AbortSignal;
  options: AgentRuntimeOptions;
}): Promise<Record<string, unknown>> {
  const { db, execution, step, definition, signal, options } = input;
  const stepDefinition = workflowStep(definition, step.stepKey);
  if (stepDefinition.kind === 'CONDITION') return { evaluated: true, condition: stepDefinition.condition };
  if (!step.agentVersionId) throw new Error('Agent or tool step has no pinned version');
  const version = await getAgentVersion(db, step.agentVersionId);
  if (stepDefinition.kind === 'TOOL') {
    return executeToolStep({
      db,
      execution,
      step,
      definition: stepDefinition,
      signal,
      tools: options.tools,
    });
  }
  const handler = options.handlers?.get(stepDefinition.agentCode);
  if (handler) {
    return executeDeterministicStep({
      db,
      execution,
      step,
      definition: stepDefinition,
      version,
      signal,
      handler,
    });
  }
  return executeProviderStep({
    db,
    execution,
    step,
    definition: stepDefinition,
    version,
    signal,
    options,
  });
}

async function executeReadyStep(input: {
  db: ClientBase;
  execution: AgentExecution;
  ready: AgentExecutionStep;
  definition: AgentWorkflowDefinition;
  signal: AbortSignal;
  options: AgentRuntimeOptions;
}): Promise<'SUCCEEDED' | 'FAILED' | 'UNKNOWN'> {
  const { db, execution, ready, definition, signal, options } = input;
  const stepDefinition = workflowStep(definition, ready.stepKey);
  const version =
    stepDefinition.kind === 'CONDITION' || !ready.agentVersionId
      ? null
      : await getAgentVersion(db, ready.agentVersionId);
  const maxRetries = Math.min(stepDefinition.maxRetries, version?.limits.maxRetries ?? 0);
  const sleep = options.sleep ?? abortableSleep;

  for (;;) {
    if (signal.aborted) throw signal.reason;
    const executionNow = await getAgentExecution(db, execution.id);
    if (executionNow.status === 'CANCELLING' || executionNow.status === 'CANCELLED') {
      throw new AgentExecutionCancelled();
    }
    const stepsNow = await getAgentExecutionSteps(db, execution.id);
    await assertDispatchBudget(db, executionNow, stepsNow);
    const claimed = await claimAgentExecutionStep(db, execution.id, ready.stepKey, execution.initiatedBy);
    if (!claimed) throw new Error(`Ready step ${ready.stepKey} could not be claimed`);
    try {
      const output = await runStepAttempt({
        db,
        execution: executionNow,
        step: claimed,
        definition,
        signal,
        options,
      });
      const transitioned = await transitionAgentExecutionStepInTransaction(db, {
        executionId: execution.id,
        stepKey: claimed.stepKey,
        expectedStatus: 'RUNNING',
        status: 'SUCCEEDED',
        output,
        actorId: execution.initiatedBy,
      });
      if (!transitioned) throw new Error('Agent step changed before success was recorded');
      return 'SUCCEEDED';
    } catch (caught) {
      const failure = stepFailure(caught);
      if (caught instanceof AgentExecutionCancelled || signal.aborted) {
        const transitioned = await transitionAgentExecutionStepInTransaction(db, {
          executionId: execution.id,
          stepKey: claimed.stepKey,
          expectedStatus: 'RUNNING',
          status: 'FAILED',
          actorId: execution.initiatedBy,
          error: {
            code: failure.code,
            message: failure.message,
            retryable: false,
            details: failure.details,
          },
        });
        if (!transitioned) throw new Error('Cancelled agent step changed before failure was recorded');
        if (failure.outcome === 'UNKNOWN') return 'UNKNOWN';
        throw new AgentExecutionCancelled();
      }
      if (failure.outcome === 'UNKNOWN') {
        const executionNow = await getAgentExecution(db, execution.id);
        const stepsNow = await getAgentExecutionSteps(db, execution.id);
        if (!(await reconcileUnknownOutcomes(db, executionNow, stepsNow))) {
          const transitioned = await transitionAgentExecutionStepInTransaction(db, {
            executionId: execution.id,
            stepKey: claimed.stepKey,
            expectedStatus: 'RUNNING',
            status: 'FAILED',
            actorId: execution.initiatedBy,
            error: {
              code: failure.code,
              message: failure.message,
              retryable: false,
              details: failure.details,
            },
          });
          if (!transitioned) throw new Error('Unknown agent step changed before reconciliation');
          await finalizeAgentExecution(db, {
            executionId: execution.id,
            status: 'RECONCILIATION_REQUIRED',
            remoteOutcomeState: 'UNKNOWN',
            actorId: execution.initiatedBy,
            reason: { reason: failure.code },
          });
        }
        return 'UNKNOWN';
      }
      const canRetry = failure.retryable && claimed.attemptCount <= maxRetries;
      const transitioned = await transitionAgentExecutionStepInTransaction(db, {
        executionId: execution.id,
        stepKey: claimed.stepKey,
        expectedStatus: 'RUNNING',
        status: canRetry ? 'RETRY_WAIT' : 'FAILED',
        actorId: execution.initiatedBy,
        error: {
          code: failure.code,
          message: failure.message,
          retryable: failure.retryable,
          details: failure.details,
        },
      });
      if (!transitioned) throw new Error('Failed agent step changed before failure was recorded');
      if (!canRetry) return 'FAILED';
      await sleep(Math.min(10_000, 500 * 2 ** (claimed.attemptCount - 1)), signal);
      await promoteRetryWaits(db, execution.id, execution.initiatedBy);
    }
  }
}

export async function runAgentExecution(
  db: ClientBase,
  executionId: string,
  options: AgentRuntimeOptions,
  parentSignal: AbortSignal,
): Promise<AgentExecution> {
  let execution = await getAgentExecution(db, executionId);
  if (isTerminalExecution(execution)) return execution;
  if (execution.status === 'QUEUED') {
    const started = await beginAgentExecution(db, executionId);
    if (!started) {
      execution = await getAgentExecution(db, executionId);
      if (isTerminalExecution(execution)) return execution;
      throw new Error('Agent execution could not be started');
    }
    execution = started;
  }

  let steps = await getAgentExecutionSteps(db, executionId);
  if (await reconcileUnknownOutcomes(db, execution, steps)) return getAgentExecution(db, executionId);
  await recoverAgentExecutionSteps(db, executionId, execution.initiatedBy);
  const cancellation = executionCancellationSignal(
    db,
    executionId,
    parentSignal,
    options.cancellationPollMs ?? 250,
  );

  try {
    for (;;) {
      if (cancellation.signal.aborted) throw cancellation.signal.reason;
      execution = await getAgentExecution(db, executionId);
      if (isTerminalExecution(execution)) return execution;
      if (execution.status === 'CANCELLING' || execution.cancellationRequestedAt !== null) {
        return finalize(db, executionId);
      }
      const workflow = await getAgentWorkflow(db, execution.workflowId, execution.workflowVersion);
      const definition = workflow.definition as AgentWorkflowDefinition;
      await promoteRetryWaits(db, executionId, execution.initiatedBy);
      await prepareAgentExecutionSteps(db, execution, execution.initiatedBy);
      steps = await getAgentExecutionSteps(db, executionId);
      if (await reconcileUnknownOutcomes(db, execution, steps)) return getAgentExecution(db, executionId);
      const ready = steps.find((step) => step.status === 'READY');
      if (ready) {
        const result = await executeReadyStep({
          db,
          execution,
          ready,
          definition,
          signal: cancellation.signal,
          options,
        });
        if (result === 'UNKNOWN') return getAgentExecution(db, executionId);
        continue;
      }
      if (steps.every(isTerminalStep)) return finalize(db, executionId);
      if (steps.some((step) => step.status === 'PENDING')) {
        await skipBlockedSteps(db, execution, definition);
        steps = await getAgentExecutionSteps(db, executionId);
        if (steps.every(isTerminalStep)) return finalize(db, executionId);
      }
      throw new Error('Agent execution has no runnable or terminal steps');
    }
  } catch (error) {
    if (error instanceof AgentExecutionCancelled) return finalize(db, executionId);
    const current = await getAgentExecution(db, executionId);
    if (current.status === 'CANCELLING' || current.cancellationRequestedAt !== null) {
      return finalize(db, executionId);
    }
    throw error;
  } finally {
    cancellation.dispose();
  }
}

export function createAgentExecuteJob(options: AgentRuntimeOptions): JobDefinition<AgentExecutePayload> {
  return {
    type: 'agent.execute',
    payloadVersion: 1,
    payloadSchema: agentExecutePayloadSchema,
    queue: 'analytics',
    maxAttempts: 3,
    baseDelayMs: 1_000,
    maxDelayMs: 10_000,
    executionMode: 'nontransactional',
    idempotencyKey: (payload) => `agent-execution:${payload.executionId}`,
    lockScope: (payload) => `agent-execution:${payload.executionId}`,
    async handle(payload, ctx: JobContext) {
      const execution = await runAgentExecution(ctx.client, payload.executionId, options, ctx.signal);
      if (execution.status === 'RECONCILIATION_REQUIRED') {
        ctx.log.warn({ executionId: execution.id }, 'agent execution requires reconciliation');
      }
    },
  };
}
