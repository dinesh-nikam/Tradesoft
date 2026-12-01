import type { ClientBase } from 'pg';
import {
  AGENT_TOOL_INPUT_SCHEMAS,
  agentToolOutputSchema,
  type AgentToolError,
  type AgentToolOutput,
  type CreateBacktestRunInput,
} from '@tradesoft/contracts';
import {
  agentToolDigest,
  assertToolInvocationReplayMatches,
  completeApprovedToolInvocation,
  executeAgentScanner,
  executeBacktestRun,
  getAgentHistoricalCandles,
  getAgentInstrumentData,
  getAgentMarketDataHealth,
  getAgentMarketOverview,
  getAgentScannerResults,
  getAgentSectorBreadth,
  getAgentStoredIndicators,
  getAgentStoredRenko,
  getAgentStrategyPerformance,
  getRSMatrix,
  loadApprovedToolInvocationContext,
  recordRejectedToolInvocation,
  startApprovedToolInvocation,
  type ApprovedToolInvocationContext,
  type ExecuteBacktestInput,
} from '@tradesoft/db';
import {
  AgentStepExecutionError,
  type ApprovedToolExecutionInput,
  type ApprovedToolExecutor,
} from './runtime.ts';

class ToolTimeoutError extends Error {
  constructor() {
    super('Approved tool timed out');
    this.name = 'ToolTimeoutError';
  }
}

class ToolCancelledError extends Error {
  constructor() {
    super('Approved tool was cancelled');
    this.name = 'ToolCancelledError';
  }
}

function rateLimitBucket(context: ApprovedToolInvocationContext): string {
  const policy = context.tool.rateLimit;
  const identity =
    policy.scope === 'ACTOR'
      ? context.actorId
      : policy.scope === 'AGENT'
        ? context.agentVersionId
        : policy.scope === 'WORKFLOW'
          ? context.workflowId
          : policy.scope === 'PROVIDER'
            ? context.providerId
            : context.tool.id;
  return `${policy.scope.toLowerCase()}:${identity}:${context.tool.code}`.slice(0, 256);
}

function toolError(error: AgentStepExecutionError): AgentToolError {
  return {
    code: error.code.slice(0, 64),
    message: error.message.slice(0, 2000),
    retryable: error.retryable,
    details: error.details,
  };
}

function classifyToolError(
  error: unknown,
  context: ApprovedToolInvocationContext,
  signal: AbortSignal,
): AgentStepExecutionError {
  if (error instanceof AgentStepExecutionError) return error;
  if (error instanceof ToolCancelledError || signal.aborted) {
    return new AgentStepExecutionError({
      code: 'TOOL_CANCELLED',
      message: 'Approved tool execution was cancelled',
      retryable: false,
      details: { toolCode: context.tool.code },
    });
  }
  if (error instanceof ToolTimeoutError) {
    return new AgentStepExecutionError({
      code: 'TOOL_TIMED_OUT',
      message: `Approved tool ${context.tool.code} exceeded its ${context.tool.timeoutMs}ms timeout`,
      retryable: context.tool.idempotencyPolicy === 'SAFE_RETRY',
      outcome: context.tool.idempotencyPolicy === 'SAFE_RETRY' ? 'FAILED' : 'UNKNOWN',
      details: { toolCode: context.tool.code, timeoutMs: context.tool.timeoutMs },
    });
  }
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) {
      return new AgentStepExecutionError({
        code,
        message: error.message,
        retryable: false,
        details: { toolCode: context.tool.code },
      });
    }
  }
  return new AgentStepExecutionError({
    code: 'TOOL_EXECUTION_FAILED',
    message: 'The approved tool could not complete',
    retryable: context.tool.idempotencyPolicy === 'SAFE_RETRY',
    details: {
      toolCode: context.tool.code,
      errorType: error instanceof Error ? error.name : typeof error,
    },
  });
}

async function withToolDeadline<T>(
  operation: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) throw new ToolCancelledError();
  let timer: NodeJS.Timeout | undefined;
  let abortHandler: (() => void) | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ToolTimeoutError()), timeoutMs);
      }),
      new Promise<never>((_, reject) => {
        abortHandler = () => reject(new ToolCancelledError());
        signal.addEventListener('abort', abortHandler, { once: true });
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (abortHandler) signal.removeEventListener('abort', abortHandler);
  }
}

async function compareRelativeStrength(
  db: ClientBase,
  input: { baseInstrumentId: string; comparisonInstrumentIds: string[]; timeframe: string; asOf?: string },
): Promise<AgentToolOutput> {
  const { rows } = await db.query<{ id: string }>(
    `select g.id::text as id
       from ref.market_group g
      where exists (
        select 1
          from ref.market_group_member m
         where m.group_id = g.id
           and m.instrument_id = $1::uuid
           and m.added_on <= coalesce($3::date, current_date)
           and (m.removed_on is null or m.removed_on > coalesce($3::date, current_date))
      )
        and not exists (
          select 1
            from unnest($2::uuid[]) as requested(id)
           where not exists (
             select 1
               from ref.market_group_member m2
              where m2.group_id = g.id
                and m2.instrument_id = requested.id
                and m2.added_on <= coalesce($3::date, current_date)
                and (m2.removed_on is null or m2.removed_on > coalesce($3::date, current_date))
           )
        )
      order by g.is_system desc,
               case g.group_type
                 when 'INDEX' then 0
                 when 'SECTOR' then 1
                 when 'BENCHMARK' then 2
                 when 'COMPOSITE' then 3
                 else 4
               end,
               g.code
      limit 1`,
    [input.baseInstrumentId, input.comparisonInstrumentIds, input.asOf ?? null],
  );
  const groupId = rows[0]?.id;
  if (!groupId) {
    throw new AgentStepExecutionError({
      code: 'RS_GROUP_NOT_FOUND',
      message: 'No stored market group contains the base and every comparison instrument',
      retryable: false,
    });
  }
  const matrix = await getRSMatrix(
    db,
    {
      groupId,
      baseInstrumentId: input.baseInstrumentId,
      windows: [21, 63, 126, 252],
      ...(input.asOf ? { asOf: input.asOf } : {}),
    },
    { allowCompute: false },
  );
  const requested = new Set(input.comparisonInstrumentIds);
  return {
    data: {
      timeframe: input.timeframe,
      groupCode: matrix.group.code,
      comparisonInstrumentIds: input.comparisonInstrumentIds,
      rows: matrix.rows.filter(
        (row) => row.instrumentId === input.baseInstrumentId || requested.has(row.instrumentId),
      ),
      matrix,
    },
    provenance: [
      {
        dataset: 'an.rs_snapshot',
        source: 'tradesoft.analytics',
        asOf: new Date(`${matrix.asOfDate}T00:00:00.000Z`).toISOString(),
        computedAt: matrix.meta.computedAt,
      },
    ],
    asOf: matrix.meta.computedAt,
  };
}

async function runBacktest(
  db: ClientBase,
  input: CreateBacktestRunInput,
  context: ApprovedToolInvocationContext,
  idempotencyKey: string,
): Promise<AgentToolOutput> {
  const costs = input.costs
    ? (Object.fromEntries(
        Object.entries(input.costs).flatMap(([key, value]) =>
          value === undefined ? [] : [[key, value] as [string, string]],
        ),
      ) as Record<string, string>)
    : undefined;
  const executeInput: ExecuteBacktestInput = {
    ...(input.strategyId ? { strategyId: input.strategyId } : {}),
    ...(input.strategy ? { strategy: input.strategy as unknown as ExecuteBacktestInput['strategy'] } : {}),
    instrumentId: input.instrumentId,
    timeframe: input.timeframe,
    from: input.from,
    to: input.to,
    initialCapital: input.initialCapital,
    ...(input.positionSizePct ? { positionSizePct: input.positionSizePct } : {}),
    ...(costs ? { costs } : {}),
    allowShort: input.allowShort,
    executionDelayBars: input.executionDelayBars,
    idempotencyKey,
  };
  const result = await executeBacktestRun(db, executeInput, context.actorId);
  const performance = await getAgentStrategyPerformance(db, { runId: result.runId });
  return {
    ...performance,
    data: { ...performance.data, reused: result.reused },
  };
}

async function dispatchApprovedTool(
  db: ClientBase,
  input: ApprovedToolExecutionInput,
  context: ApprovedToolInvocationContext,
): Promise<AgentToolOutput> {
  const args = input.arguments;
  switch (input.toolCode) {
    case 'get_market_overview':
      return getAgentMarketOverview(db, args as unknown as Parameters<typeof getAgentMarketOverview>[1]);
    case 'get_instrument_data':
      return getAgentInstrumentData(db, args as unknown as Parameters<typeof getAgentInstrumentData>[1]);
    case 'get_historical_candles':
      return getAgentHistoricalCandles(
        db,
        args as unknown as Parameters<typeof getAgentHistoricalCandles>[1],
      );
    case 'calculate_indicators':
      return getAgentStoredIndicators(db, args as unknown as Parameters<typeof getAgentStoredIndicators>[1]);
    case 'calculate_renko':
      return getAgentStoredRenko(db, args as unknown as Parameters<typeof getAgentStoredRenko>[1]);
    case 'get_sector_breadth':
      return getAgentSectorBreadth(db, args as unknown as Parameters<typeof getAgentSectorBreadth>[1]);
    case 'compare_relative_strength':
      return compareRelativeStrength(db, args as unknown as Parameters<typeof compareRelativeStrength>[1]);
    case 'execute_scanner':
      return executeAgentScanner(
        db,
        args as unknown as Parameters<typeof executeAgentScanner>[1],
        {
          actorId: context.actorId,
          executionId: context.executionId,
          stepKey: context.stepKey,
          toolCode: input.toolCode,
        },
        input.idempotencyKey,
      );
    case 'get_scanner_results':
      return getAgentScannerResults(db, args as unknown as Parameters<typeof getAgentScannerResults>[1]);
    case 'run_backtest':
      return runBacktest(db, args as CreateBacktestRunInput, context, input.idempotencyKey);
    case 'get_strategy_performance':
      return getAgentStrategyPerformance(
        db,
        args as unknown as Parameters<typeof getAgentStrategyPerformance>[1],
      );
    case 'get_market_data_health':
      return getAgentMarketDataHealth(db, args as unknown as Parameters<typeof getAgentMarketDataHealth>[1]);
  }
}

export function createAgentToolExecutor(): ApprovedToolExecutor {
  return {
    async execute(input: ApprovedToolExecutionInput, db: ClientBase): Promise<{ output: unknown }> {
      const schema = AGENT_TOOL_INPUT_SCHEMAS[input.toolCode];
      const parsed = schema.safeParse(input.arguments);
      if (!parsed.success) {
        throw new AgentStepExecutionError({
          code: 'TOOL_ARGUMENTS_INVALID',
          message: `Arguments for ${input.toolCode} are invalid`,
          retryable: false,
          details: { issues: parsed.error.issues.map((issue) => issue.path.join('.')) },
        });
      }
      const args = parsed.data as Record<string, unknown>;
      const context = await loadApprovedToolInvocationContext(db, {
        actorId: input.actorId,
        agentVersionId: input.agentVersionId,
        executionId: input.executionId,
        stepKey: input.stepKey,
        toolCode: input.toolCode,
      });
      const argumentDigest = agentToolDigest(args);
      const bucket = rateLimitBucket(context);

      if (context.authorizationDecision !== 'ALLOWED') {
        const error: AgentToolError = {
          code: 'TOOL_NOT_AUTHORIZED',
          message: 'The actor or agent is not authorized to invoke this approved tool',
          retryable: false,
          details: {
            toolCode: input.toolCode,
            authorizationDecision: context.authorizationDecision,
          },
        };
        await recordRejectedToolInvocation(db, {
          context,
          authorizationDecision: context.authorizationDecision,
          argumentDigest,
          rateLimitBucket: bucket,
          idempotencyKey: input.idempotencyKey,
          error,
        });
        throw new AgentStepExecutionError({
          code: error.code,
          message: error.message,
          retryable: false,
          details: error.details,
        });
      }

      const started = await startApprovedToolInvocation(db, {
        context,
        argumentDigest,
        rateLimitBucket: bucket,
        idempotencyKey: input.idempotencyKey,
      });
      if (started.kind === 'REPLAY') {
        assertToolInvocationReplayMatches(started.replay, {
          actorId: input.actorId,
          agentVersionId: input.agentVersionId,
          stepKey: input.stepKey,
          argumentDigest,
        });
        if (started.replay.output) return { output: started.replay.output };
        throw new AgentStepExecutionError({
          code: started.replay.error?.code ?? 'TOOL_REPLAY_UNAVAILABLE',
          message: started.replay.error?.message ?? 'Replayed tool invocation has no stored output',
          retryable: started.replay.error?.retryable ?? false,
          details: started.replay.error?.details ?? { toolCode: input.toolCode },
        });
      }
      if (started.kind === 'RATE_LIMITED') {
        throw new AgentStepExecutionError({
          code: 'TOOL_RATE_LIMITED',
          message: `Approved tool ${input.toolCode} is rate limited`,
          retryable: true,
          details: {
            toolCode: input.toolCode,
            retryAfterSeconds: started.retryAfterSeconds,
          },
        });
      }

      const startedAt = Date.now();
      try {
        const output = await withToolDeadline(
          dispatchApprovedTool(db, input, context),
          context.tool.timeoutMs,
          input.signal,
        );
        const validated = agentToolOutputSchema.safeParse(output);
        if (!validated.success) {
          throw new AgentStepExecutionError({
            code: 'TOOL_OUTPUT_INVALID',
            message: `Approved tool ${input.toolCode} returned an invalid output`,
            retryable: false,
            details: { toolCode: input.toolCode },
          });
        }
        await completeApprovedToolInvocation(db, {
          invocationId: started.invocationId,
          executionId: context.executionId,
          agentId: context.agentId,
          agentVersionId: context.agentVersionId,
          actorId: context.actorId,
          toolCode: context.tool.code,
          toolVersion: context.tool.version,
          argumentDigest,
          latencyMs: Math.max(0, Date.now() - startedAt),
          outcome: 'SUCCEEDED',
          output: validated.data,
          resultDigest: agentToolDigest(validated.data),
        });
        return { output: validated.data };
      } catch (error) {
        const failure = classifyToolError(error, context, input.signal);
        await completeApprovedToolInvocation(db, {
          invocationId: started.invocationId,
          executionId: context.executionId,
          agentId: context.agentId,
          agentVersionId: context.agentVersionId,
          actorId: context.actorId,
          toolCode: context.tool.code,
          toolVersion: context.tool.version,
          argumentDigest,
          latencyMs: Math.max(0, Date.now() - startedAt),
          outcome: failure.code === 'TOOL_TIMED_OUT' ? 'TIMED_OUT' : 'FAILED',
          error: toolError(failure),
        });
        throw failure;
      }
    },
  };
}
