import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isoDate, TIMEFRAMES, RENKO_BRICK_PERCENTAGES } from '@tradesoft/contracts';
import {
  getBreadthSeries,
  getLatestBreadth,
  getSectorPerformance,
  materialiseDynamicGroup,
  recordAudit,
} from '@tradesoft/db';
import { ApiError, withClient, type ApiDeps } from './platform.ts';
import { actor, inTx } from './routes-admin.ts';
import { filters } from './routes-reference.ts';

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const today = () => new Date().toISOString().slice(0, 10);
const GROUP_TYPES = ['SECTOR', 'INDEX', 'CUSTOM', 'BENCHMARK', 'COMPOSITE'] as const;

export async function registerBreadthRoutes(app: FastifyInstance, deps: ApiDeps) {
  const { pool } = deps;

  /**
   * GET /api/v1/breadth
   * Historical breadth series for a group (05 §12.5).
   */
  app.get('/api/v1/breadth', { config: { permission: 'breadth:read' } }, async (req) => {
    const q = filters(
      {
        groupId: z.string().min(1),
        timeframe: z.enum(TIMEFRAMES).default('1D'),
        brickPct: z.coerce.number().default(1),
        from: isoDate.optional(),
        to: isoDate.optional(),
        limit: z.coerce.number().int().min(1).max(1000).default(250),
      },
      req.query,
    );

    // Validate brick percentage against allowed sizes
    if (!RENKO_BRICK_PERCENTAGES.includes(q.brickPct as (typeof RENKO_BRICK_PERCENTAGES)[number])) {
      throw new ApiError(
        'VALIDATION_FAILED',
        `brickPct must be one of: ${RENKO_BRICK_PERCENTAGES.join(', ')}`,
      );
    }

    return withClient(pool, async (c) => {
      // Allow groupId as either UUID or group code
      let resolvedGroupId = q.groupId;
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q.groupId);
      if (!isUuid) {
        const { rows } = await c.query<{ id: string }>(
          'select id::text as id from ref.market_group where code = $1',
          [q.groupId],
        );
        if (rows.length === 0) {
          throw new ApiError('GROUP_NOT_FOUND', `Group code ${q.groupId} not found`);
        }
        resolvedGroupId = rows[0]!.id;
      }

      return getBreadthSeries(c, {
        groupId: resolvedGroupId,
        timeframe: q.timeframe,
        brickPct: q.brickPct,
        from: q.from,
        to: q.to,
        limit: q.limit,
      });
    });
  });

  /**
   * GET /api/v1/breadth/latest
   * Latest breadth snapshot across groups (05 §11.7).
   */
  app.get('/api/v1/breadth/latest', { config: { permission: 'breadth:read' } }, async (req) => {
    const q = filters(
      {
        timeframe: z.enum(TIMEFRAMES).default('1D'),
        brickPct: z.coerce.number().default(1),
        groupType: z.enum(GROUP_TYPES).optional(),
      },
      req.query,
    );

    if (!RENKO_BRICK_PERCENTAGES.includes(q.brickPct as (typeof RENKO_BRICK_PERCENTAGES)[number])) {
      throw new ApiError(
        'VALIDATION_FAILED',
        `brickPct must be one of: ${RENKO_BRICK_PERCENTAGES.join(', ')}`,
      );
    }

    return withClient(pool, (c) =>
      getLatestBreadth(c, {
        timeframe: q.timeframe,
        brickPct: q.brickPct,
        groupType: q.groupType,
      }),
    );
  });

  /**
   * GET /api/v1/sectors/performance
   * Aggregated sector performance metrics (08 Phase 10).
   */
  app.get('/api/v1/sectors/performance', { config: { permission: 'sector:read' } }, async (req) => {
    const q = filters({ asOf: isoDate.optional() }, req.query);
    return withClient(pool, (c) => getSectorPerformance(c, q.asOf));
  });

  /**
   * POST /api/v1/groups/:id/materialise
   * Materialises a dynamic group's membership as of a date (03 §5.3, E10.3).
   */
  app.post('/api/v1/groups/:id/materialise', { config: { permission: 'group:write' } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z
      .object({ asOf: isoDate.optional() })
      .strict()
      .parse(req.body ?? {});
    const asOf = body.asOf ?? today();

    return inTx(pool, async (c) => {
      const result = await materialiseDynamicGroup(c, id, asOf);
      await recordAudit(c, {
        ...actor(req),
        action: 'group.materialised',
        entityType: 'market_group',
        entityId: id,
        metadata: { asOf, ...result },
      });
      return { asOf, ...result };
    });
  });
}
