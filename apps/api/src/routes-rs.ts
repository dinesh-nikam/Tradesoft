import type { FastifyInstance } from 'fastify';
import { isoDate, type RSPriceMode, type RSWindow } from '@tradesoft/contracts';
import { computeRSForGroup, getRSMatrix } from '@tradesoft/db';
import { ApiError, withClient, type ApiDeps } from './platform.ts';

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUPPORTED_WINDOWS = [21, 63, 126, 252] as const;

export async function registerRSRoutes(app: FastifyInstance, deps: ApiDeps) {
  const { pool } = deps;

  /**
   * GET /api/v1/rs/matrix
   * Relative Strength matrix (05 §12.6, 04 §7).
   */
  app.get('/api/v1/rs/matrix', { config: { permission: 'rs:read' } }, async (req) => {
    const rawQuery = req.query as Record<string, unknown>;

    // 1. Validate groupId and baseInstrumentId are supplied
    if (!rawQuery.groupId || typeof rawQuery.groupId !== 'string' || !rawQuery.groupId.trim()) {
      throw new ApiError('VALIDATION_FAILED', 'groupId is required');
    }
    if (
      !rawQuery.baseInstrumentId ||
      typeof rawQuery.baseInstrumentId !== 'string' ||
      !rawQuery.baseInstrumentId.trim()
    ) {
      throw new ApiError('VALIDATION_FAILED', 'baseInstrumentId is required');
    }

    // 2. Validate priceMode if provided
    let priceMode: RSPriceMode = 'ADJUSTED';
    if (rawQuery.priceMode !== undefined) {
      if (rawQuery.priceMode !== 'ADJUSTED' && rawQuery.priceMode !== 'RAW') {
        throw new ApiError('RS_PRICE_MODE_INVALID', 'Not `ADJUSTED` or `RAW`');
      }
      priceMode = rawQuery.priceMode as RSPriceMode;
    }

    // 3. Validate windows if provided
    let windows: RSWindow[] = [21, 63, 126, 252];
    if (rawQuery.windows !== undefined) {
      let rawList: number[] = [];
      if (typeof rawQuery.windows === 'string') {
        rawList = rawQuery.windows
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => parseInt(s, 10));
      } else if (Array.isArray(rawQuery.windows)) {
        rawList = rawQuery.windows.map((w) => (typeof w === 'number' ? w : parseInt(String(w), 10)));
      }

      if (rawList.length === 0) {
        throw new ApiError('RS_WINDOW_INVALID', 'At least one window is required');
      }

      for (const w of rawList) {
        if (!SUPPORTED_WINDOWS.includes(w as RSWindow)) {
          throw new ApiError('RS_WINDOW_INVALID', `Not one of 21, 63, 126, 252 (received ${w})`);
        }
      }
      windows = rawList as RSWindow[];
    }

    // 4. Validate sortWindow if provided
    let sortWindow: RSWindow | undefined = undefined;
    if (rawQuery.sortWindow !== undefined) {
      const sw =
        typeof rawQuery.sortWindow === 'number'
          ? rawQuery.sortWindow
          : parseInt(String(rawQuery.sortWindow), 10);
      if (!SUPPORTED_WINDOWS.includes(sw as RSWindow)) {
        throw new ApiError('RS_WINDOW_INVALID', `Not one of 21, 63, 126, 252 (received ${sw})`);
      }
      sortWindow = sw as RSWindow;
    }

    // 5. Validate asOf date if provided
    let asOf: string | undefined = undefined;
    if (rawQuery.asOf !== undefined) {
      const parseDate = isoDate.safeParse(rawQuery.asOf);
      if (!parseDate.success) {
        throw new ApiError('VALIDATION_FAILED', 'asOf must be an ISO date (YYYY-MM-DD)');
      }
      asOf = parseDate.data;
    }

    const includeAllTrends = rawQuery.includeAllTrends === 'true' || rawQuery.includeAllTrends === true;

    return withClient(pool, async (c) => {
      // Resolve groupId: support UUID or group code
      let resolvedGroupId = rawQuery.groupId as string;
      if (!uuidRegex.test(resolvedGroupId)) {
        const { rows } = await c.query<{ id: string }>(`select id from ref.market_group where code = $1`, [
          resolvedGroupId,
        ]);
        if (rows.length === 0) {
          throw new ApiError('GROUP_NOT_FOUND', `Market group '${resolvedGroupId}' not found`);
        }
        resolvedGroupId = rows[0]!.id;
      }

      // Resolve baseInstrumentId: support UUID or symbol
      let resolvedBaseId = rawQuery.baseInstrumentId as string;
      if (!uuidRegex.test(resolvedBaseId)) {
        const { rows } = await c.query<{ id: string }>(
          `select id from ref.instrument where symbol = $1 and status <> 'DELISTED' limit 1`,
          [resolvedBaseId],
        );
        if (rows.length === 0) {
          throw new ApiError('RS_BASE_INVALID', `Base instrument '${resolvedBaseId}' not found`);
        }
        resolvedBaseId = rows[0]!.id;
      }

      return getRSMatrix(
        c,
        {
          groupId: resolvedGroupId,
          baseInstrumentId: resolvedBaseId,
          windows,
          asOf,
          priceMode,
          sortWindow,
          includeAllTrends,
        },
        { allowCompute: true },
      );
    });
  });

  /**
   * POST /api/v1/rs/compute
   * Explicitly triggers compute of RS matrix snapshots (05 §12.6, 04 §7).
   */
  app.post('/api/v1/rs/compute', { config: { permission: 'rs:read' } }, async (req) => {
    const body = req.body as {
      groupId: string;
      baseInstrumentId: string;
      asOfDate?: string;
      windows?: RSWindow[];
      priceMode?: RSPriceMode;
    };

    if (!body || !body.groupId || !body.baseInstrumentId) {
      throw new ApiError('VALIDATION_FAILED', 'groupId and baseInstrumentId are required');
    }

    return withClient(pool, async (c) => {
      let resolvedGroupId = body.groupId;
      if (!uuidRegex.test(resolvedGroupId)) {
        const { rows } = await c.query<{ id: string }>(`select id from ref.market_group where code = $1`, [
          resolvedGroupId,
        ]);
        if (rows.length === 0) {
          throw new ApiError('GROUP_NOT_FOUND', `Market group '${resolvedGroupId}' not found`);
        }
        resolvedGroupId = rows[0]!.id;
      }

      let resolvedBaseId = body.baseInstrumentId;
      if (!uuidRegex.test(resolvedBaseId)) {
        const { rows } = await c.query<{ id: string }>(
          `select id from ref.instrument where symbol = $1 and status <> 'DELISTED' limit 1`,
          [resolvedBaseId],
        );
        if (rows.length === 0) {
          throw new ApiError('RS_BASE_INVALID', `Base instrument '${resolvedBaseId}' not found`);
        }
        resolvedBaseId = rows[0]!.id;
      }

      return computeRSForGroup(c, resolvedGroupId, resolvedBaseId, {
        asOfDate: body.asOfDate,
        windows: body.windows,
        priceMode: body.priceMode,
      });
    });
  });
}
