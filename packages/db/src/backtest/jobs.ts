import { createHash } from 'node:crypto';
import { createBacktestRunSchema, type CreateBacktestRunInput } from '@tradesoft/contracts';
import { DomainError } from '@tradesoft/domain';
import { PermanentError, RetryableError, type JobDefinition } from '../jobs.ts';
import { executeBacktestRun, type ExecuteBacktestInput } from './index.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BacktestExecutePayload = CreateBacktestRunInput & {
  userId: string | null;
  idempotencyKey?: string;
};

export const backtestExecutePayloadSchema = {
  parse(input: unknown): BacktestExecutePayload {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new PermanentError('Invalid backtest execute payload');
    }
    const { userId, idempotencyKey, ...request } = input as Record<string, unknown>;
    if (userId !== null && (typeof userId !== 'string' || !UUID.test(userId))) {
      throw new PermanentError('payload.userId must be a UUID or null');
    }
    if (
      idempotencyKey !== undefined &&
      (typeof idempotencyKey !== 'string' || idempotencyKey.length < 1 || idempotencyKey.length > 200)
    ) {
      throw new PermanentError('payload.idempotencyKey must be a non-empty string of at most 200 characters');
    }

    const parsed = createBacktestRunSchema.safeParse(request);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'request'}: ${issue.message}`)
        .join('; ');
      throw new PermanentError(`Invalid backtest request: ${detail}`);
    }
    return {
      ...parsed.data,
      userId,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    };
  },
};

function requestFingerprint(payload: BacktestExecutePayload): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        strategyId: payload.strategyId ?? null,
        strategy: payload.strategy ?? null,
        instrumentId: payload.instrumentId,
        timeframe: payload.timeframe,
        from: payload.from,
        to: payload.to,
        initialCapital: payload.initialCapital,
        positionSizePct: payload.positionSizePct ?? null,
        costs: payload.costs ?? null,
        allowShort: payload.allowShort,
        executionDelayBars: payload.executionDelayBars,
        userId: payload.userId,
      }),
    )
    .digest('hex');
}

export function backtestExecuteIdempotencyKey(payload: BacktestExecutePayload): string {
  const requestKey = payload.idempotencyKey ?? requestFingerprint(payload);
  return `backtest:${payload.userId ?? 'anonymous'}:${requestKey}`;
}

function executionInput(payload: BacktestExecutePayload): ExecuteBacktestInput {
  const costs = payload.costs
    ? (Object.fromEntries(
        Object.entries(payload.costs).flatMap(([key, value]) =>
          value === undefined ? [] : [[key, value] as [string, string]],
        ),
      ) as Record<string, string>)
    : undefined;

  return {
    ...(payload.strategyId ? { strategyId: payload.strategyId } : {}),
    ...(payload.strategy
      ? { strategy: payload.strategy as unknown as NonNullable<ExecuteBacktestInput['strategy']> }
      : {}),
    instrumentId: payload.instrumentId,
    timeframe: payload.timeframe,
    from: payload.from,
    to: payload.to,
    initialCapital: payload.initialCapital,
    ...(payload.positionSizePct ? { positionSizePct: payload.positionSizePct } : {}),
    ...(costs ? { costs } : {}),
    allowShort: payload.allowShort,
    executionDelayBars: payload.executionDelayBars,
    idempotencyKey: backtestExecuteIdempotencyKey(payload),
  };
}

export function backtestExecuteJob(): JobDefinition<BacktestExecutePayload> {
  return {
    type: 'backtest.execute',
    payloadVersion: 1,
    payloadSchema: backtestExecutePayloadSchema,
    queue: 'analytics',
    executionMode: 'transactional',
    maxAttempts: 3,
    baseDelayMs: 30_000,
    maxDelayMs: 300_000,
    idempotencyKey: backtestExecuteIdempotencyKey,
    handle: async (payload, ctx) => {
      try {
        const result = await executeBacktestRun(ctx.client, executionInput(payload), payload.userId);
        ctx.log.info({ runId: result.runId, reused: result.reused }, 'backtest executed');
      } catch (error) {
        if (error instanceof PermanentError) throw error;
        if (error instanceof DomainError || error instanceof TypeError) {
          throw new PermanentError(error.message, { cause: error });
        }
        throw new RetryableError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
  };
}

export interface BacktestSweepPayload {
  sweepId: string;
  userId: string | null;
}

export const backtestSweepPayloadSchema = {
  parse(input: unknown): BacktestSweepPayload {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new PermanentError('Invalid backtest sweep payload');
    }
    const { sweepId, userId } = input as Record<string, unknown>;
    if (typeof sweepId !== 'string' || !UUID.test(sweepId)) {
      throw new PermanentError('payload.sweepId must be a UUID');
    }
    if (userId !== null && (typeof userId !== 'string' || !UUID.test(userId))) {
      throw new PermanentError('payload.userId must be a UUID or null');
    }
    return { sweepId, userId };
  },
};

export function backtestSweepJob(): JobDefinition<BacktestSweepPayload> {
  return {
    type: 'backtest.sweep',
    payloadVersion: 1,
    payloadSchema: backtestSweepPayloadSchema,
    queue: 'analytics',
    executionMode: 'transactional',
    maxAttempts: 3,
    baseDelayMs: 30_000,
    maxDelayMs: 300_000,
    idempotencyKey: (payload) => `backtest.sweep:${payload.userId ?? 'anonymous'}:${payload.sweepId}`,
    handle: async (payload, ctx) => {
      const { client, log } = ctx;
      const sweepRow = await client.query<{ id: string; status: string; total_runs: number }>(
        `select id::text as id, status, total_runs from bt.sweep where id = $1`,
        [payload.sweepId],
      );
      const sweep = sweepRow.rows[0];
      if (!sweep) return;
      if (sweep.status === 'CANCELLED') return;
      if (sweep.status === 'QUEUED') {
        await client.query(
          `update bt.sweep set status = 'RUNNING', started_at = now() where id = $1 and status = 'QUEUED'`,
          [payload.sweepId],
        );
      }
      await client.query(
        `update bt.sweep set status = 'COMPLETED', completed_at = now() where id = $1 and status = 'RUNNING'`,
        [payload.sweepId],
      );
      log.info({ sweepId: payload.sweepId, totalRuns: sweep.total_runs }, 'sweep job completed');
    },
  };
}
