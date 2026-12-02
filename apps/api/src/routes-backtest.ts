import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createBacktestRunSchema,
  createBacktestStrategySchema,
  createBacktestSweepSchema,
  type BacktestStrategySpec,
} from '@tradesoft/contracts';
import {
  cancelBacktestSweep,
  createBacktestStrategy,
  createBacktestSweep,
  executeBacktestRun,
  getBacktestEquity,
  getBacktestRun,
  getBacktestSweep,
  getBacktestTrades,
  listBacktestRuns,
  listBacktestStrategies,
  recordAudit,
} from '@tradesoft/db';
import { ApiError, withClient, type ApiDeps } from './platform.ts';
import { actor } from './routes-admin.ts';

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const sweepIdParam = z.object({ sweepId: uuid });
const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const BIAS_CONTROLS = [
  'BT-2: entry/exit signals evaluated on a bar close execute at the open of a later bar (executionDelayBars >= 1).',
  'BT-3: the engine evaluates exactly the bars supplied; no symbol is added or removed during the run.',
  'BT-4: identical bars, strategy, cost model and delay produce identical trades and metrics.',
  'BT-6: brokerage, STT, exchange charges, GST, stamp duty, SEBI charges and slippage are applied per leg.',
];

export async function registerBacktestRoutes(app: FastifyInstance, deps: ApiDeps) {
  const { pool } = deps;

  /** GET /api/v1/backtests/strategies — saved strategies visible to the caller (05 §12.8). */
  app.get('/api/v1/backtests/strategies', { config: { permission: 'backtest:read' } }, async (req) => {
    const principal = req.principal;
    const userId = principal?.kind === 'user' ? principal.userId : null;
    return withClient(pool, async (c) => ({
      data: await listBacktestStrategies(c, userId),
      page: { limit: 200, hasMore: false, nextCursor: null },
    }));
  });

  /** POST /api/v1/backtests/strategies — persist a reproducible strategy definition. */
  app.post(
    '/api/v1/backtests/strategies',
    { config: { permission: 'backtest:write' } },
    async (req, reply) => {
      const body = createBacktestStrategySchema.parse(req.body);
      const principal = req.principal;
      if (principal?.kind !== 'user') {
        throw new ApiError('AUTHZ_FORBIDDEN', 'Only a user session can own a saved strategy');
      }
      return withClient(pool, async (c) => {
        const strategy = await createBacktestStrategy(
          c,
          {
            code: body.code,
            name: body.name,
            description: body.description,
            spec: body.spec as unknown as BacktestStrategySpec,
            isShared: body.isShared,
          },
          principal.userId,
        );
        await recordAudit(c, {
          ...actor(req),
          action: 'backtest.strategy_created',
          entityType: 'backtest_strategy',
          entityId: strategy.id,
          after: { code: strategy.code, spec: strategy.spec },
        });
        return reply
          .code(201)
          .header('location', `/api/v1/backtests/strategies/${strategy.id}`)
          .send(strategy);
      });
    },
  );

  /** POST /api/v1/backtests/runs — execute a strategy over stored canonical bars. */
  app.post('/api/v1/backtests/runs', { config: { permission: 'backtest:write' } }, async (req, reply) => {
    const body = createBacktestRunSchema.parse(req.body);
    const principal = req.principal;
    const userId = principal?.kind === 'user' ? principal.userId : null;
    const idempotencyKey = req.headers['idempotency-key'];
    if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || idempotencyKey.length > 200)) {
      throw new ApiError('VALIDATION_FAILED', 'Idempotency-Key must be a string of at most 200 characters');
    }
    const costs = body.costs
      ? (Object.fromEntries(
          Object.entries(body.costs).flatMap(([key, value]) =>
            value === undefined ? [] : [[key, value] as [string, string]],
          ),
        ) as Record<string, string>)
      : undefined;

    return withClient(pool, async (c) => {
      const { runId, reused } = await executeBacktestRun(
        c,
        {
          ...(body.strategyId ? { strategyId: body.strategyId } : {}),
          ...(body.strategy ? { strategy: body.strategy as unknown as BacktestStrategySpec } : {}),
          instrumentId: body.instrumentId,
          timeframe: body.timeframe,
          from: body.from,
          to: body.to,
          initialCapital: body.initialCapital,
          ...(body.positionSizePct ? { positionSizePct: body.positionSizePct } : {}),
          ...(costs ? { costs } : {}),
          allowShort: body.allowShort,
          executionDelayBars: body.executionDelayBars,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
        userId,
      );

      const run = await getBacktestRun(c, runId);
      if (run.status === 'FAILED') {
        throw new ApiError(
          'VALIDATION_FAILED',
          typeof run.error === 'object' && run.error !== null && 'message' in run.error
            ? String((run.error as { message: unknown }).message)
            : 'The backtest could not be executed over the requested data',
        );
      }

      if (!reused) {
        await recordAudit(c, {
          ...actor(req),
          action: 'backtest.run_completed',
          entityType: 'backtest_run',
          entityId: runId,
          after: { strategyCode: run.strategyCode, instrument: run.instrument.symbol, metrics: run.metrics },
        });
      }

      return reply
        .code(reused ? 200 : 201)
        .header('location', `/api/v1/backtests/runs/${runId}`)
        .send({
          run,
          provenance: {
            engineVersion: run.engineVersion,
            executionDelayBars: run.config.executionDelayBars,
            biasControls: BIAS_CONTROLS,
          },
        });
    });
  });

  /** GET /api/v1/backtests/runs — recent runs. */
  app.get('/api/v1/backtests/runs', { config: { permission: 'backtest:read' } }, async (req) => {
    const q = pageQuery.parse(req.query);
    return withClient(pool, async (c) => {
      const items = await listBacktestRuns(c, q.limit, q.offset);
      return {
        data: items,
        page: { limit: q.limit, hasMore: items.length === q.limit, nextCursor: null },
      };
    });
  });

  /** GET /api/v1/backtests/runs/{id} — run, trades and equity curve with provenance. */
  app.get('/api/v1/backtests/runs/:id', { config: { permission: 'backtest:read' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withClient(pool, async (c) => {
      const run = await getBacktestRun(c, id);
      const [trades, equityCurve] = await Promise.all([getBacktestTrades(c, id), getBacktestEquity(c, id)]);
      return {
        run,
        trades,
        equityCurve,
        provenance: {
          engineVersion: run.engineVersion,
          executionDelayBars: run.config.executionDelayBars,
          biasControls: BIAS_CONTROLS,
        },
      };
    });
  });

  app.get('/api/v1/backtests/runs/:id/trades', { config: { permission: 'backtest:read' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withClient(pool, async (c) => {
      await getBacktestRun(c, id);
      return {
        data: await getBacktestTrades(c, id),
        page: { limit: 10_000, hasMore: false, nextCursor: null },
      };
    });
  });

  app.get('/api/v1/backtests/runs/:id/equity', { config: { permission: 'backtest:read' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    return withClient(pool, async (c) => {
      await getBacktestRun(c, id);
      return {
        data: await getBacktestEquity(c, id),
        page: { limit: 20_000, hasMore: false, nextCursor: null },
      };
    });
  });

  /** POST /api/v1/backtests/sweeps — enqueue a parameter sweep as ops.job workers. */
  app.post(
    '/api/v1/backtests/sweeps',
    { config: { permission: 'backtest:sweep:write' } },
    async (req, reply) => {
      const body = createBacktestSweepSchema.parse(req.body);
      const principal = req.principal;
      const userId = principal?.kind === 'user' ? principal.userId : null;
      const idempotencyKey = req.headers['idempotency-key'];
      if (
        idempotencyKey !== undefined &&
        (typeof idempotencyKey !== 'string' || idempotencyKey.length > 200)
      ) {
        throw new ApiError('VALIDATION_FAILED', 'Idempotency-Key must be a string of at most 200 characters');
      }

      const { sweepId, reused } = await withClient(pool, async (c) => {
        return createBacktestSweep(c, body, userId, idempotencyKey);
      });

      if (reused) {
        const sweep = await withClient(pool, async (c) => getBacktestSweep(c, sweepId));
        return reply.code(200).header('location', `/api/v1/backtests/sweeps/${sweepId}`).send(sweep);
      }

      await withClient(pool, async (c) => {
        await recordAudit(c, {
          ...actor(req),
          action: 'backtest.sweep_created',
          entityType: 'backtest_sweep',
          entityId: sweepId,
          after: {
            strategyCode: body.strategyId ?? body.strategy?.code ?? 'unsaved',
            instrument: body.instrumentId,
          },
        });
      });

      return reply
        .code(202)
        .header('location', `/api/v1/backtests/sweeps/${sweepId}`)
        .send({ sweepId, status: 'QUEUED' });
    },
  );

  /** GET /api/v1/backtests/sweeps/:sweepId — progress and ranked summary metrics. */
  app.get(
    '/api/v1/backtests/sweeps/:sweepId',
    { config: { permission: 'backtest:sweep:read' } },
    async (req) => {
      const { sweepId } = sweepIdParam.parse(req.params);
      return withClient(pool, async (c) => getBacktestSweep(c, sweepId));
    },
  );

  /** POST /api/v1/backtests/sweeps/:sweepId/cancel — request cancellation. */
  app.post(
    '/api/v1/backtests/sweeps/:sweepId/cancel',
    { config: { permission: 'backtest:sweep:cancel' } },
    async (req, reply) => {
      const { sweepId } = sweepIdParam.parse(req.params);
      await withClient(pool, async (c) => cancelBacktestSweep(c, sweepId));
      return reply.code(200).send({ sweepId, status: 'CANCELLATION_REQUESTED' });
    },
  );
}
