import { PermanentError, type JobDefinition } from '../jobs.ts';
import { runDailyPostMarketAttribution } from '../strategy-lifecycle/index.ts';
import { upsertBrokerSession } from './index.ts';

export interface DailyAttributionPayload {
  sessionDate?: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function todayIst(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

export const dailyAttributionPayloadSchema = {
  parse(input: unknown): DailyAttributionPayload {
    if (input === undefined || input === null) return {};
    if (typeof input !== 'object' || Array.isArray(input)) {
      throw new PermanentError('Daily attribution payload must be an object');
    }
    const { sessionDate } = input as Record<string, unknown>;
    if (sessionDate !== undefined && (typeof sessionDate !== 'string' || !ISO_DATE.test(sessionDate))) {
      throw new PermanentError('sessionDate must be YYYY-MM-DD');
    }
    return sessionDate ? { sessionDate } : {};
  },
};

export function executionDailyAttributionJob(): JobDefinition<DailyAttributionPayload> {
  return {
    type: 'execution.daily_attribution',
    payloadVersion: 1,
    payloadSchema: dailyAttributionPayloadSchema,
    queue: 'analytics',
    executionMode: 'transactional',
    maxAttempts: 3,
    baseDelayMs: 30_000,
    maxDelayMs: 300_000,
    idempotencyKey: (payload) => `execution.daily_attribution:${payload.sessionDate ?? 'auto'}`,
    handle: async (payload, ctx) => {
      const sessionDate = payload.sessionDate ?? todayIst();
      const res = await runDailyPostMarketAttribution(ctx.client, sessionDate);
      ctx.log.info(
        { sessionDate, attributedCount: res.attributedCount },
        'daily post-market attribution complete',
      );
    },
  };
}

export interface PremarketReadinessPayload {
  sessionDate?: string;
  brokerAdapterId?: string;
  egressIp?: string;
}

export const premarketReadinessPayloadSchema = {
  parse(input: unknown): PremarketReadinessPayload {
    if (input === undefined || input === null) return {};
    if (typeof input !== 'object' || Array.isArray(input)) {
      throw new PermanentError('Premarket readiness payload must be an object');
    }
    const { sessionDate, brokerAdapterId, egressIp } = input as Record<string, unknown>;
    if (sessionDate !== undefined && (typeof sessionDate !== 'string' || !ISO_DATE.test(sessionDate))) {
      throw new PermanentError('sessionDate must be YYYY-MM-DD');
    }
    return {
      ...(sessionDate ? { sessionDate } : {}),
      ...(typeof brokerAdapterId === 'string' && brokerAdapterId.length > 0 ? { brokerAdapterId } : {}),
      ...(typeof egressIp === 'string' && egressIp.length > 0 ? { egressIp } : {}),
    };
  },
};

export function executionPremarketReadinessJob(): JobDefinition<PremarketReadinessPayload> {
  return {
    type: 'execution.premarket_readiness',
    payloadVersion: 1,
    payloadSchema: premarketReadinessPayloadSchema,
    queue: 'default',
    executionMode: 'transactional',
    maxAttempts: 3,
    baseDelayMs: 15_000,
    maxDelayMs: 60_000,
    idempotencyKey: (payload) => `execution.premarket_readiness:${payload.sessionDate ?? 'auto'}`,
    handle: async (payload, ctx) => {
      const sessionDate = payload.sessionDate ?? todayIst();
      const adapterId = payload.brokerAdapterId ?? 'shadow-order-book-v1';
      const approvedIp = process.env.APPROVED_STATIC_IP?.trim();
      const observedIp = payload.egressIp ?? approvedIp ?? 'UNCONFIGURED';
      const ready = !approvedIp || observedIp === approvedIp;

      await upsertBrokerSession(ctx.client, {
        brokerAdapterId: adapterId,
        sessionDate,
        egressIp: observedIp,
        status: ready ? 'READY' : 'FAILED',
        errorMessage: ready ? null : `Outbound IP ${observedIp} mismatches APPROVED_STATIC_IP ${approvedIp}`,
      });
      ctx.log.info({ sessionDate, adapterId, ready }, 'pre-market broker readiness checked');
    },
  };
}
