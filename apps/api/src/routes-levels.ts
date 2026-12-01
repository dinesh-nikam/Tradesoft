import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { TIMEFRAMES, levelsQuerySchema, toDecimalString, type LevelsPlanDto } from '@tradesoft/contracts';
import { LEVELS_MIN_BARS, buildLevelsPlan, type LevelsPlan } from '@tradesoft/engines';
import { loadBarsForLevels } from '@tradesoft/db';
import { ApiError, withClient, type ApiDeps } from './platform.ts';

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const paramsSchema = z.object({ instrumentId: z.string().min(1).max(64) });

const price = (value: LevelsPlan['close']) => toDecimalString(value, 4) as LevelsPlanDto['close'];
const ratio = (value: LevelsPlan['atrMultiple']) => toDecimalString(value, 8) as LevelsPlanDto['atrMultiple'];

function serialise(plan: LevelsPlan, instrumentId: string, symbol: string, timeframe: string): LevelsPlanDto {
  return {
    instrumentId,
    symbol,
    timeframe,
    sessionDate: plan.sessionDate,
    close: price(plan.close),
    atr: plan.atr === null ? null : price(plan.atr),
    atrMultiple: ratio(plan.atrMultiple),
    pivots: plan.pivots.map((set) => ({
      method: set.method,
      pivot: price(set.pivot),
      r1: price(set.r1),
      r2: price(set.r2),
      r3: price(set.r3),
      s1: price(set.s1),
      s2: price(set.s2),
      s3: price(set.s3),
    })),
    support: plan.support.map((zone) => ({
      kind: zone.kind,
      price: price(zone.price),
      low: price(zone.low),
      high: price(zone.high),
      touches: zone.touches,
      lastSessionDate: zone.lastSessionDate,
    })),
    resistance: plan.resistance.map((zone) => ({
      kind: zone.kind,
      price: price(zone.price),
      low: price(zone.low),
      high: price(zone.high),
      touches: zone.touches,
      lastSessionDate: zone.lastSessionDate,
    })),
    bias: plan.bias,
    sizePlan:
      plan.sizePlan === null
        ? null
        : {
            direction: plan.sizePlan.direction,
            units: plan.sizePlan.units,
            notional: price(plan.sizePlan.notional),
            riskAmount: price(plan.sizePlan.riskAmount),
            stopDistance: price(plan.sizePlan.stopDistance),
            targetDistance:
              plan.sizePlan.targetDistance === null ? null : price(plan.sizePlan.targetDistance),
            rewardRiskRatio:
              plan.sizePlan.rewardRiskRatio === null ? null : ratio(plan.sizePlan.rewardRiskRatio),
          },
    notes: plan.notes,
  };
}

/**
 * GET /api/v1/instruments/:instrumentId/levels — pivots, fractal support/resistance and a
 * risk-based position size, computed deterministically from stored bars (04 §11.4 support
 * tooling). Reads only; never writes a bar or a snapshot.
 */
export function registerLevelsRoutes(app: FastifyInstance, deps: ApiDeps): void {
  app.get(
    '/api/v1/instruments/:instrumentId/levels',
    { config: { permission: 'instrument:read' } },
    async (req) => {
      const { instrumentId: rawId } = paramsSchema.parse(req.params);
      const parsed = levelsQuerySchema.safeParse(req.query ?? {});
      if (!parsed.success) {
        throw new ApiError('VALIDATION_FAILED', parsed.error.issues[0]?.message ?? 'Invalid levels query');
      }
      const q = parsed.data;

      const timeframe = q.timeframe ?? '1D';
      if (!TIMEFRAMES.includes(timeframe as (typeof TIMEFRAMES)[number])) {
        throw new ApiError('VALIDATION_FAILED', `timeframe must be one of ${TIMEFRAMES.join(', ')}`);
      }

      return withClient(deps.pool, async (c) => {
        const isUuid = uuidRegex.test(rawId);
        const { rows } = await c.query<{ id: string; symbol: string }>(
          `select i.id, i.symbol
             from ref.instrument i
            where ${isUuid ? 'i.id = $1::uuid' : 'upper(i.symbol) = upper($1)'}`,
          [rawId],
        );
        const instrument = rows[0];
        if (!instrument) throw new ApiError('INSTRUMENT_NOT_FOUND', `Instrument not found: ${rawId}`);

        const bars = await loadBarsForLevels(c, instrument.id, timeframe, q.lookback);
        if (bars.length < LEVELS_MIN_BARS) {
          throw new ApiError(
            'VALIDATION_FAILED',
            `At least ${LEVELS_MIN_BARS} stored ${timeframe} bars are required for a levels plan; found ${bars.length}`,
          );
        }

        let plan: LevelsPlan;
        try {
          plan = buildLevelsPlan({
            bars,
            methods: q.methods,
            swingLookback: q.swingLookback,
            zoneTolerancePct: q.zoneTolerancePct,
            maxZones: q.maxZones,
            ...(q.capital === undefined ? {} : { capital: q.capital }),
            ...(q.riskPct === undefined ? {} : { riskPct: q.riskPct }),
            atrMultiple: q.atrMultiple,
            targetMultiple: q.targetMultiple,
            lotSize: q.lotSize,
          });
        } catch (error) {
          if (error instanceof RangeError) throw new ApiError('VALIDATION_FAILED', error.message);
          throw error;
        }

        return serialise(plan, instrument.id, instrument.symbol, timeframe);
      });
    },
  );
}
