import { PermanentError, RetryableError, specFor, type JobDefinition, type OutboxRoutes } from '../jobs.ts';
import { deriveIntradayTimeframes, deriveHigherTimeframes } from './derive.ts';
import { rebuildAdjustments } from './adjustments.ts';
import { refreshDailySnapshot } from './snapshots.ts';
import { compute52wStats } from './stats.ts';

export interface DerivePayload {
  batchId?: string | undefined;
  instrumentIds?: string[] | undefined;
  sessionDates?: string[] | undefined;
  timeframes?: string[] | undefined;
}

export interface AdjustPayload {
  instrumentId?: string | undefined;
  fromDate?: string | undefined;
}

export interface SessionDatePayload {
  sessionDate: string;
}

const derivePayloadSchema = {
  parse(input: unknown): DerivePayload {
    if (!input || typeof input !== 'object') throw new PermanentError('Invalid derive payload');
    const obj = input as Record<string, unknown>;
    return {
      batchId: typeof obj.batchId === 'string' ? obj.batchId : undefined,
      instrumentIds: Array.isArray(obj.instrumentIds) ? (obj.instrumentIds as string[]) : undefined,
      sessionDates: Array.isArray(obj.sessionDates) ? (obj.sessionDates as string[]) : undefined,
      timeframes: Array.isArray(obj.timeframes) ? (obj.timeframes as string[]) : undefined,
    };
  },
};

const adjustPayloadSchema = {
  parse(input: unknown): AdjustPayload {
    if (!input || typeof input !== 'object') throw new PermanentError('Invalid adjust payload');
    const obj = input as Record<string, unknown>;
    return {
      instrumentId: typeof obj.instrumentId === 'string' ? obj.instrumentId : undefined,
      fromDate: typeof obj.fromDate === 'string' ? obj.fromDate : undefined,
    };
  },
};

const sessionDatePayloadSchema = {
  parse(input: unknown): SessionDatePayload {
    if (!input || typeof input !== 'object') throw new PermanentError('Invalid session date payload');
    const obj = input as Record<string, unknown>;
    if (typeof obj.sessionDate !== 'string') throw new PermanentError('payload.sessionDate must be a string');
    return { sessionDate: obj.sessionDate };
  },
};

export function canonicalJobs() {
  const deriveTimeframes: JobDefinition<DerivePayload> = {
    type: 'marketdata.derive_timeframes',
    payloadVersion: 1,
    payloadSchema: derivePayloadSchema,
    queue: 'ingestion',
    maxAttempts: 5,
    baseDelayMs: 30_000,
    maxDelayMs: 900_000,
    idempotencyKey: (p) =>
      `derive:${p.batchId ?? 'manual'}:${(p.timeframes ?? []).sort().join(',') || 'all'}:${(p.sessionDates ?? []).sort().join(',')}`,
    handle: async (p, ctx) => {
      try {
        const intraday = await deriveIntradayTimeframes(ctx.client, p);
        const higher = await deriveHigherTimeframes(ctx.client, p);
        ctx.log.info({ intraday, higher }, 'timeframes derived');
      } catch (error) {
        if (error instanceof PermanentError) throw error;
        throw new RetryableError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
  };

  const rebuildAdjustmentsJob: JobDefinition<AdjustPayload> = {
    type: 'marketdata.rebuild_adjustments',
    payloadVersion: 1,
    payloadSchema: adjustPayloadSchema,
    queue: 'analytics',
    maxAttempts: 5,
    baseDelayMs: 30_000,
    maxDelayMs: 900_000,
    idempotencyKey: (p) => `adjust:${p.instrumentId ?? 'all'}:${p.fromDate ?? 'all'}`,
    handle: async (p, ctx) => {
      try {
        const result = await rebuildAdjustments(ctx.client, p);
        ctx.log.info(result, 'adjustments rebuilt');
      } catch (error) {
        if (error instanceof PermanentError) throw error;
        throw new RetryableError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
  };

  const refreshSnapshotJob: JobDefinition<SessionDatePayload> = {
    type: 'marketdata.refresh_daily_snapshot',
    payloadVersion: 1,
    payloadSchema: sessionDatePayloadSchema,
    queue: 'analytics',
    maxAttempts: 5,
    baseDelayMs: 30_000,
    maxDelayMs: 600_000,
    idempotencyKey: (p) => `snapshot:${p.sessionDate}`,
    handle: async (p, ctx) => {
      try {
        const result = await refreshDailySnapshot(ctx.client, p.sessionDate);
        ctx.log.info(result, 'daily snapshot refreshed');
      } catch (error) {
        if (error instanceof PermanentError) throw error;
        throw new RetryableError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
  };

  const compute52wStatsJob: JobDefinition<SessionDatePayload> = {
    type: 'marketdata.compute_52w_stats',
    payloadVersion: 1,
    payloadSchema: sessionDatePayloadSchema,
    queue: 'analytics',
    maxAttempts: 5,
    baseDelayMs: 30_000,
    maxDelayMs: 600_000,
    idempotencyKey: (p) => `stats52w:${p.sessionDate}`,
    handle: async (p, ctx) => {
      try {
        const result = await compute52wStats(ctx.client, p.sessionDate);
        ctx.log.info(result, '52-week stats computed');
      } catch (error) {
        if (error instanceof PermanentError) throw error;
        throw new RetryableError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
  };

  const routes: OutboxRoutes = {
    'corporate_action.applied': (e) => [
      specFor(
        rebuildAdjustmentsJob,
        {
          instrumentId: (e.payload as { instrumentId?: string })?.instrumentId,
          fromDate: (e.payload as { exDate?: string })?.exDate,
        },
        e.correlationId,
      ),
    ],
  };

  return {
    jobs: [deriveTimeframes, rebuildAdjustmentsJob, refreshSnapshotJob, compute52wStatsJob],
    routes,
    deriveTimeframes,
    rebuildAdjustmentsJob,
    refreshSnapshotJob,
    compute52wStatsJob,
  };
}
