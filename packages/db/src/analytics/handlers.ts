import { PermanentError, RetryableError, specFor, type JobDefinition, type OutboxRoutes } from '../jobs.ts';
import { computeIndicatorsForInstrument } from './indicators.ts';
import { computeIndicatorSnapshot } from './snapshot.ts';
import { runExternalCrossChecks } from './cross-check.ts';
import { computeRenkoForInstrument } from './renko.ts';
import { computeBreadthForGroup } from './breadth.ts';
import { materialiseDynamicGroup } from './dynamic-groups.ts';
import { computeRSForGroup } from './rs.ts';
import { executeScannerRun } from './scanners.ts';
import type { RSPriceMode, RSWindow } from '@tradesoft/engines';

export interface ExecuteScannerPayload {
  runId: string;
}

export interface ComputeIndicatorsPayload {
  instrumentId: string;
  timeframe: string;
  fromBucket?: string | undefined;
  paramsHash?: string | undefined;
}

export interface ComputeSnapshotPayload {
  instrumentId: string;
  timeframe: string;
  paramsHash?: string | undefined;
}

export interface ComputeRenkoPayload {
  instrumentId: string;
  sourceTimeframe?: string | undefined;
  brickPct: number;
  reversalBricks?: number | undefined;
  priceSource?: 'CLOSE' | 'HIGH_LOW' | undefined;
  forceRebuild?: boolean | undefined;
}

export interface CrossCheckPayload {
  sessionDate?: string | undefined;
}

export interface ComputeBreadthPayload {
  groupId: string;
  timeframe?: string | undefined;
  brickPct?: number | undefined;
  sessionDate: string;
}

export interface MaterialiseDynamicGroupPayload {
  groupId: string;
  asOfDate: string;
}

export interface ComputeRSPayload {
  groupId: string;
  baseInstrumentId: string;
  asOfDate: string;
  windows?: RSWindow[] | undefined;
  priceMode?: RSPriceMode | undefined;
  includeAllTrends?: boolean | undefined;
}

const computeIndicatorsSchema = {
  parse(input: unknown): ComputeIndicatorsPayload {
    if (!input || typeof input !== 'object') throw new PermanentError('Invalid indicators payload');
    const obj = input as Record<string, unknown>;
    if (typeof obj.instrumentId !== 'string') throw new PermanentError('instrumentId required');
    if (typeof obj.timeframe !== 'string') throw new PermanentError('timeframe required');
    return {
      instrumentId: obj.instrumentId,
      timeframe: obj.timeframe,
      fromBucket: typeof obj.fromBucket === 'string' ? obj.fromBucket : undefined,
      paramsHash: typeof obj.paramsHash === 'string' ? obj.paramsHash : undefined,
    };
  },
};

const computeSnapshotSchema = {
  parse(input: unknown): ComputeSnapshotPayload {
    if (!input || typeof input !== 'object') throw new PermanentError('Invalid snapshot payload');
    const obj = input as Record<string, unknown>;
    if (typeof obj.instrumentId !== 'string') throw new PermanentError('instrumentId required');
    if (typeof obj.timeframe !== 'string') throw new PermanentError('timeframe required');
    return {
      instrumentId: obj.instrumentId,
      timeframe: obj.timeframe,
      paramsHash: typeof obj.paramsHash === 'string' ? obj.paramsHash : undefined,
    };
  },
};

const computeRenkoSchema = {
  parse(input: unknown): ComputeRenkoPayload {
    if (!input || typeof input !== 'object') throw new PermanentError('Invalid renko payload');
    const obj = input as Record<string, unknown>;
    if (typeof obj.instrumentId !== 'string') throw new PermanentError('instrumentId required');
    if (typeof obj.brickPct !== 'number' || !Number.isFinite(obj.brickPct) || obj.brickPct <= 0) {
      throw new PermanentError('brickPct required and must be positive');
    }
    const sourceTimeframe = typeof obj.sourceTimeframe === 'string' ? obj.sourceTimeframe : '1D';
    const reversalBricks = typeof obj.reversalBricks === 'number' ? obj.reversalBricks : 2;
    const priceSource = (obj.priceSource === 'HIGH_LOW' ? 'HIGH_LOW' : 'CLOSE') as 'CLOSE' | 'HIGH_LOW';
    const forceRebuild = obj.forceRebuild === true;
    return {
      instrumentId: obj.instrumentId,
      brickPct: obj.brickPct,
      sourceTimeframe,
      reversalBricks,
      priceSource,
      forceRebuild,
    };
  },
};

export const crossCheckSchema = {
  parse(input: unknown): CrossCheckPayload {
    if (!input || typeof input !== 'object') return {};
    const obj = input as Record<string, unknown>;
    // A weekly schedule injects `scheduledFor`; using its UTC date keeps the idempotency key unique per
    // window instead of pinning every run to `cross_check:latest`. The handler falls back to the last
    // completed session when that date has no bars, so a weekend schedule is safe.
    const scheduledFor = typeof obj.scheduledFor === 'string' ? obj.scheduledFor : undefined;
    const sessionDate =
      typeof obj.sessionDate === 'string'
        ? obj.sessionDate
        : scheduledFor !== undefined && !Number.isNaN(Date.parse(scheduledFor))
          ? scheduledFor.slice(0, 10)
          : undefined;
    return { sessionDate };
  },
};

const computeBreadthSchema = {
  parse(input: unknown): ComputeBreadthPayload {
    if (!input || typeof input !== 'object') throw new PermanentError('Invalid breadth payload');
    const obj = input as Record<string, unknown>;
    if (typeof obj.groupId !== 'string') throw new PermanentError('groupId required');
    if (typeof obj.sessionDate !== 'string') throw new PermanentError('sessionDate required');
    return {
      groupId: obj.groupId,
      sessionDate: obj.sessionDate,
      timeframe: typeof obj.timeframe === 'string' ? obj.timeframe : undefined,
      brickPct: typeof obj.brickPct === 'number' ? obj.brickPct : undefined,
    };
  },
};

const materialiseDynamicGroupSchema = {
  parse(input: unknown): MaterialiseDynamicGroupPayload {
    if (!input || typeof input !== 'object')
      throw new PermanentError('Invalid materialise dynamic group payload');
    const obj = input as Record<string, unknown>;
    if (typeof obj.groupId !== 'string') throw new PermanentError('groupId required');
    if (typeof obj.asOfDate !== 'string') throw new PermanentError('asOfDate required');
    return {
      groupId: obj.groupId,
      asOfDate: obj.asOfDate,
    };
  },
};

const computeRSSchema = {
  parse(input: unknown): ComputeRSPayload {
    if (!input || typeof input !== 'object') throw new PermanentError('Invalid RS payload');
    const obj = input as Record<string, unknown>;
    if (typeof obj.groupId !== 'string') throw new PermanentError('groupId required');
    if (typeof obj.baseInstrumentId !== 'string') throw new PermanentError('baseInstrumentId required');
    if (typeof obj.asOfDate !== 'string') throw new PermanentError('asOfDate required');
    return {
      groupId: obj.groupId,
      baseInstrumentId: obj.baseInstrumentId,
      asOfDate: obj.asOfDate,
      windows: Array.isArray(obj.windows) ? (obj.windows as RSWindow[]) : undefined,
      priceMode: obj.priceMode === 'RAW' ? 'RAW' : 'ADJUSTED',
      includeAllTrends: Boolean(obj.includeAllTrends),
    };
  },
};

const executeScannerSchema = {
  parse(input: unknown): ExecuteScannerPayload {
    if (!input || typeof input !== 'object') throw new PermanentError('Invalid scanner execute payload');
    const obj = input as Record<string, unknown>;
    if (typeof obj.runId !== 'string') throw new PermanentError('runId required');
    return { runId: obj.runId };
  },
};

export function analyticsJobs() {
  const computeIndicatorsJob: JobDefinition<ComputeIndicatorsPayload> = {
    type: 'analytics.compute_indicators',
    payloadVersion: 1,
    payloadSchema: computeIndicatorsSchema,
    queue: 'analytics',
    maxAttempts: 3,
    baseDelayMs: 60_000,
    maxDelayMs: 1_200_000,
    idempotencyKey: (p) =>
      `ind:${p.instrumentId}:${p.timeframe}:${p.paramsHash ?? 'default'}:${p.fromBucket ?? 'head'}`,
    handle: async (p, ctx) => {
      try {
        const res = await computeIndicatorsForInstrument(ctx.client, p);
        ctx.log.info({ res, payload: p }, 'indicators computed');
      } catch (error) {
        if (error instanceof PermanentError) throw error;
        throw new RetryableError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
  };

  const computeSnapshotJob: JobDefinition<ComputeSnapshotPayload> = {
    type: 'analytics.compute_indicator_snapshot',
    payloadVersion: 1,
    payloadSchema: computeSnapshotSchema,
    queue: 'analytics',
    maxAttempts: 3,
    baseDelayMs: 60_000,
    maxDelayMs: 1_200_000,
    idempotencyKey: (p) => `snap:${p.instrumentId}:${p.timeframe}:${p.paramsHash ?? 'default'}`,
    handle: async (p, ctx) => {
      try {
        const res = await computeIndicatorSnapshot(ctx.client, p);
        ctx.log.info({ res, payload: p }, 'indicator snapshot computed');
      } catch (error) {
        if (error instanceof PermanentError) throw error;
        throw new RetryableError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
  };

  const crossCheckJob: JobDefinition<CrossCheckPayload> = {
    type: 'analytics.cross_check_external',
    payloadVersion: 1,
    payloadSchema: crossCheckSchema,
    queue: 'maintenance',
    maxAttempts: 3,
    baseDelayMs: 60_000,
    maxDelayMs: 600_000,
    idempotencyKey: (p) => `cross_check:${p.sessionDate ?? 'latest'}`,
    handle: async (p, ctx) => {
      try {
        const res = await runExternalCrossChecks(ctx.client, p.sessionDate);
        ctx.log.info({ res }, 'external cross-check completed');
      } catch (error) {
        if (error instanceof PermanentError) throw error;
        throw new RetryableError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
  };

  const computeRenkoJob: JobDefinition<ComputeRenkoPayload> = {
    type: 'analytics.compute_renko',
    payloadVersion: 1,
    payloadSchema: computeRenkoSchema,
    queue: 'analytics',
    maxAttempts: 3,
    baseDelayMs: 60_000,
    maxDelayMs: 1_200_000,
    idempotencyKey: (p) =>
      `renko:${p.instrumentId}:${p.sourceTimeframe ?? '1D'}:${p.brickPct}:${p.reversalBricks ?? 2}:${p.priceSource ?? 'CLOSE'}${p.forceRebuild ? ':rebuild' : ''}`,
    handle: async (p, ctx) => {
      try {
        const res = await computeRenkoForInstrument(ctx.client, p);
        ctx.log.info({ res, payload: p }, 'renko computed');
      } catch (error) {
        if (error instanceof PermanentError) throw error;
        throw new RetryableError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
  };

  const computeBreadthJob: JobDefinition<ComputeBreadthPayload> = {
    type: 'analytics.compute_breadth',
    payloadVersion: 1,
    payloadSchema: computeBreadthSchema,
    queue: 'analytics',
    maxAttempts: 3,
    baseDelayMs: 60_000,
    maxDelayMs: 1_200_000,
    idempotencyKey: (p) => `breadth:${p.groupId}:${p.timeframe ?? '1D'}:${p.brickPct ?? 1}:${p.sessionDate}`,
    handle: async (p, ctx) => {
      try {
        const res = await computeBreadthForGroup(ctx.client, p);
        ctx.log.info({ res, payload: p }, 'breadth computed');
      } catch (error) {
        if (error instanceof PermanentError) throw error;
        throw new RetryableError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
  };

  const materialiseDynamicGroupJob: JobDefinition<MaterialiseDynamicGroupPayload> = {
    type: 'group.materialise_dynamic',
    payloadVersion: 1,
    payloadSchema: materialiseDynamicGroupSchema,
    queue: 'analytics',
    maxAttempts: 3,
    baseDelayMs: 60_000,
    maxDelayMs: 600_000,
    idempotencyKey: (p) => `dyn_group:${p.groupId}:${p.asOfDate}`,
    handle: async (p, ctx) => {
      try {
        const res = await materialiseDynamicGroup(ctx.client, p.groupId, p.asOfDate);
        ctx.log.info({ res, payload: p }, 'dynamic group materialised');
      } catch (error) {
        if (error instanceof PermanentError) throw error;
        throw new RetryableError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
  };

  const computeRSJob: JobDefinition<ComputeRSPayload> = {
    type: 'analytics.compute_rs',
    payloadVersion: 1,
    payloadSchema: computeRSSchema,
    queue: 'analytics',
    maxAttempts: 3,
    baseDelayMs: 60_000,
    maxDelayMs: 1_200_000,
    idempotencyKey: (p) => `rs:${p.groupId}:${p.baseInstrumentId}:${p.priceMode ?? 'ADJUSTED'}:${p.asOfDate}`,
    handle: async (p, ctx) => {
      try {
        const res = await computeRSForGroup(ctx.client, p.groupId, p.baseInstrumentId, {
          asOfDate: p.asOfDate,
          windows: p.windows,
          priceMode: p.priceMode,
        });
        ctx.log.info(
          {
            snapshotsCount: Object.keys(res.snapshotIds).length,
            findingsCount: res.findings.length,
            adjustedCount: res.adjustedInstruments,
            payload: p,
          },
          'relative strength matrix computed',
        );
      } catch (error) {
        if (error instanceof PermanentError) throw error;
        throw new RetryableError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
  };

  const executeScannerJob: JobDefinition<ExecuteScannerPayload> = {
    type: 'scanner.execute',
    payloadVersion: 1,
    payloadSchema: executeScannerSchema,
    queue: 'default',
    maxAttempts: 2,
    baseDelayMs: 15_000,
    maxDelayMs: 120_000,
    idempotencyKey: (p) => `scan:${p.runId}`,
    handle: async (p, ctx) => {
      try {
        await executeScannerRun(ctx.client, p.runId);
        ctx.log.info({ runId: p.runId }, 'scanner run executed');
      } catch (error) {
        if (error instanceof PermanentError) throw error;
        throw new RetryableError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
  };

  const routes: OutboxRoutes = {
    'bars.changed': (ev) => {
      const payload = ev.payload as { instrumentId?: string; timeframe?: string };
      if (!payload.instrumentId || !payload.timeframe) return [];
      const specs = [
        specFor(
          computeIndicatorsJob,
          {
            instrumentId: payload.instrumentId,
            timeframe: payload.timeframe,
          },
          ev.correlationId,
        ),
      ];
      if (payload.timeframe === '1D') {
        specs.push(
          specFor(
            computeRenkoJob,
            {
              instrumentId: payload.instrumentId,
              sourceTimeframe: '1D',
              brickPct: 1,
            },
            ev.correlationId,
          ),
        );
      }
      return specs;
    },
    'indicators.computed': (ev) => {
      const payload = ev.payload as { instrumentId?: string; timeframe?: string };
      if (!payload.instrumentId || !payload.timeframe) return [];
      return [
        specFor(
          computeSnapshotJob,
          {
            instrumentId: payload.instrumentId,
            timeframe: payload.timeframe,
          },
          ev.correlationId,
        ),
      ];
    },
    'corporate_action.applied': (ev) => {
      const payload = ev.payload as { instrumentId?: string };
      if (!payload.instrumentId) return [];
      return [
        specFor(
          computeRenkoJob,
          {
            instrumentId: payload.instrumentId,
            sourceTimeframe: '1D',
            brickPct: 1,
            forceRebuild: true,
          },
          ev.correlationId,
        ),
      ];
    },
  };

  return {
    jobs: [
      computeIndicatorsJob,
      computeSnapshotJob,
      crossCheckJob,
      computeRenkoJob,
      computeBreadthJob,
      materialiseDynamicGroupJob,
      computeRSJob,
      executeScannerJob,
    ],
    routes,
  };
}
