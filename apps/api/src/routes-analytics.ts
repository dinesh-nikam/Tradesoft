import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { TIMEFRAMES } from '@tradesoft/contracts';
import { Decimal, computeZigZag, round6 } from '@tradesoft/engines';
import { ApiError, withClient, type ApiDeps } from './platform.ts';

const uuid = z.string().uuid();
const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
const dateStr = z.string().regex(isoDateRegex, 'Expected YYYY-MM-DD');

const paramsSchema = z.object({
  id: uuid,
});

const indicatorsQuerySchema = z.object({
  timeframe: z.enum(TIMEFRAMES).default('1D'),
  indicators: z.string().optional(),
  from: dateStr.optional(),
  to: dateStr.optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(1000),
});

const latestSnapshotQuerySchema = z.object({
  timeframe: z.enum(TIMEFRAMES).default('1D'),
});

const zigzagQuerySchema = z.object({
  timeframe: z.enum(TIMEFRAMES).default('1D'),
  threshold: z.coerce.number().min(0.5).max(50.0).default(3.0),
  from: dateStr.optional(),
  to: dateStr.optional(),
  maxPivots: z.coerce.number().int().min(2).max(500).default(100),
});

export function registerAnalyticsRoutes(app: FastifyInstance, deps: ApiDeps): void {
  // ------------------------------------------------------------- GET /instruments/:id/indicators
  app.get(
    '/api/v1/instruments/:id/indicators',
    { config: { permission: 'analytics:read' } },
    async (req: FastifyRequest) => {
      const { id } = paramsSchema.parse(req.params);
      const q = indicatorsQuerySchema.parse(req.query);

      return withClient(deps.pool, async (c) => {
        // Verify instrument exists
        const { rows: instRows } = await c.query('select id from ref.instrument where id = $1', [id]);
        if (instRows.length === 0) {
          throw new ApiError('RESOURCE_NOT_FOUND', `Instrument not found: ${id}`);
        }

        const requestedIndicators = q.indicators
          ? q.indicators
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;

        let query = `
          select bucket_start, indicator_code, value
            from an.indicator_value
           where instrument_id = $1
             and timeframe = $2
        `;
        const params: unknown[] = [id, q.timeframe];

        if (requestedIndicators && requestedIndicators.length > 0) {
          params.push(requestedIndicators);
          query += ` and indicator_code = any($${params.length}::text[])`;
        }

        if (q.from) {
          params.push(q.from);
          query += ` and bucket_start >= $${params.length}::date`;
        }

        if (q.to) {
          params.push(q.to);
          query += ` and bucket_start <= ($${params.length}::date + time '23:59:59.999')`;
        }

        query += ` order by bucket_start asc, indicator_code asc limit $${params.length + 1}`;
        params.push(q.limit);

        const { rows } = await c.query<{
          bucket_start: Date;
          indicator_code: string;
          value: string;
        }>(query, params);

        return {
          instrumentId: id,
          timeframe: q.timeframe,
          series: rows.map((r) => ({
            bucketStart: r.bucket_start.toISOString(),
            indicatorCode: r.indicator_code,
            value: r.value,
          })),
        };
      });
    },
  );

  // ------------------------------------------------------------- GET /instruments/:id/indicators/latest
  app.get(
    '/api/v1/instruments/:id/indicators/latest',
    { config: { permission: 'analytics:read' } },
    async (req: FastifyRequest) => {
      const { id } = paramsSchema.parse(req.params);
      const q = latestSnapshotQuerySchema.parse(req.query);

      return withClient(deps.pool, async (c) => {
        const { rows } = await c.query<Record<string, unknown>>(
          `select * from an.indicator_snapshot
            where instrument_id = $1 and timeframe = $2`,
          [id, q.timeframe],
        );

        if (rows.length === 0) {
          throw new ApiError('RESOURCE_NOT_FOUND', `Indicator snapshot not found for instrument ${id}`);
        }

        const r = rows[0]!;
        return {
          instrumentId: r.instrument_id,
          timeframe: r.timeframe,
          asOfBucket: (r.as_of_bucket as Date).toISOString(),
          sessionDate: (r.session_date as Date | string).toString().slice(0, 10),
          paramsHash: r.params_hash,
          close: r.close,
          prevClose: r.prev_close,
          volume: r.volume?.toString(),
          prevVolume: r.prev_volume?.toString(),
          deliveryPct: r.delivery_pct,
          sma20: r.sma_20,
          sma50: r.sma_50,
          sma200: r.sma_200,
          prevSma50: r.prev_sma_50,
          prevSma200: r.prev_sma_200,
          ema20: r.ema_20,
          ema50: r.ema_50,
          prevEma20: r.prev_ema_20,
          rsi14: r.rsi_14,
          adx14: r.adx_14,
          diPlus14: r.di_plus_14,
          diMinus14: r.di_minus_14,
          atr14: r.atr_14,
          bbUpper202: r.bb_upper_20_2,
          bbMiddle202: r.bb_middle_20_2,
          bbLower202: r.bb_lower_20_2,
          avgVolume20: r.avg_volume_20,
          avgVolume50: r.avg_volume_50,
          high52w: r.high_252,
          low52w: r.low_252,
          pctFromHigh52w: r.pct_from_high_252,
          pctFromLow52w: r.pct_from_low_252,
          extra: r.extra,
        };
      });
    },
  );

  // ------------------------------------------------------------- GET /instruments/:id/zigzag
  app.get(
    '/api/v1/instruments/:id/zigzag',
    { config: { permission: 'analytics:read' } },
    async (req: FastifyRequest) => {
      const { id } = paramsSchema.parse(req.params);
      const q = zigzagQuerySchema.parse(req.query);

      return withClient(deps.pool, async (c) => {
        // Fetch bars for instrument
        let query = `
          select session_date::text as date, close
            from md.market_bar
           where instrument_id = $1
             and timeframe = $2
             and quality_status <> 'QUARANTINED'
             and is_partial = false
        `;
        const params: unknown[] = [id, q.timeframe];

        if (q.from) {
          params.push(q.from);
          query += ` and session_date >= $${params.length}::date`;
        }
        if (q.to) {
          params.push(q.to);
          query += ` and session_date <= $${params.length}::date`;
        }

        query += ` order by bucket_start asc`;

        const { rows: bars } = await c.query<{ date: string; close: string }>(query, params);

        if (bars.length === 0) {
          return {
            instrumentId: id,
            timeframe: q.timeframe,
            thresholdPct: q.threshold,
            pivots: [],
            currentLevels: [],
            truncated: false,
          };
        }

        const res = computeZigZag(bars, q.threshold, q.maxPivots);

        return {
          instrumentId: id,
          timeframe: q.timeframe,
          thresholdPct: q.threshold,
          pivots: res.pivots.map((p) => ({
            index: p.index,
            date: p.date,
            price: round6(p.price).toString(),
            type: p.type,
            provisional: p.provisional,
          })),
          currentLevels: res.currentLevels.map((l) => ({
            ratio: l.ratio,
            price: round6(l.price).toString(),
          })),
          truncated: res.truncated,
        };
      });
    },
  );

  // ------------------------------------------------------------- GET /instruments/:id/renko (05 §12.4)
  const RENKO_ALLOWED_PCT_MAP: Record<string, string> = {
    '0.1': '0.1000',
    '0.15': '0.1500',
    '0.25': '0.2500',
    '0.5': '0.5000',
    '1': '1.0000',
    '2': '2.0000',
    '3': '3.0000',
    '5': '5.0000',
  };

  app.get(
    '/api/v1/instruments/:id/renko',
    { config: { permission: 'analytics:read' } },
    async (req: FastifyRequest) => {
      const { id } = paramsSchema.parse(req.params);
      const rawQuery = (req.query ?? {}) as Record<string, unknown>;

      if (!rawQuery.brickPct) {
        throw new ApiError('VALIDATION_FAILED', 'brickPct is required');
      }

      let normBrickPct: string;
      try {
        const d = new Decimal(String(rawQuery.brickPct));
        const normalized = d.toString();
        if (!(normalized in RENKO_ALLOWED_PCT_MAP)) {
          throw new ApiError(
            'RENKO_BRICK_PCT_INVALID',
            `brickPct must be one of 0.1, 0.15, 0.25, 0.5, 1, 2, 3, 5; received ${rawQuery.brickPct}`,
          );
        }
        normBrickPct = RENKO_ALLOWED_PCT_MAP[normalized]!;
      } catch (err) {
        if (err instanceof ApiError) throw err;
        throw new ApiError(
          'RENKO_BRICK_PCT_INVALID',
          `brickPct must be a valid number: ${rawQuery.brickPct}`,
        );
      }

      let reversalBricks = 2;
      if (rawQuery.reversalBricks !== undefined) {
        const n = Number(rawQuery.reversalBricks);
        if (!Number.isInteger(n) || n < 1 || n > 5) {
          throw new ApiError(
            'RENKO_REVERSAL_INVALID',
            `reversalBricks must be an integer between 1 and 5; received ${rawQuery.reversalBricks}`,
          );
        }
        reversalBricks = n;
      }

      let priceSource: 'CLOSE' | 'HIGH_LOW' = 'CLOSE';
      if (rawQuery.priceSource !== undefined) {
        if (rawQuery.priceSource !== 'CLOSE' && rawQuery.priceSource !== 'HIGH_LOW') {
          throw new ApiError(
            'RENKO_PRICE_SOURCE_INVALID',
            `priceSource must be CLOSE or HIGH_LOW; received ${rawQuery.priceSource}`,
          );
        }
        priceSource = rawQuery.priceSource;
      }

      const sourceTimeframe = typeof rawQuery.sourceTimeframe === 'string' ? rawQuery.sourceTimeframe : '1D';
      if (!['15m', '60m', '75m', '1D'].includes(sourceTimeframe)) {
        throw new ApiError('VALIDATION_FAILED', `Invalid sourceTimeframe: ${sourceTimeframe}`);
      }

      let limit = 300;
      if (rawQuery.limit !== undefined) {
        const l = Number(rawQuery.limit);
        if (!Number.isInteger(l) || l < 1 || l > 2000) {
          throw new ApiError(
            'RENKO_RANGE_TOO_LARGE',
            `limit must be between 1 and 2000; received ${rawQuery.limit}`,
          );
        }
        limit = l;
      }

      const from = typeof rawQuery.from === 'string' ? rawQuery.from : undefined;
      const to = typeof rawQuery.to === 'string' ? rawQuery.to : undefined;
      if (from && !isoDateRegex.test(from)) {
        throw new ApiError('VALIDATION_FAILED', 'from must be YYYY-MM-DD');
      }
      if (to && !isoDateRegex.test(to)) {
        throw new ApiError('VALIDATION_FAILED', 'to must be YYYY-MM-DD');
      }
      if (from && to && from > to) {
        throw new ApiError('VALIDATION_FAILED', `from (${from}) must be <= to (${to})`);
      }

      const cursor =
        rawQuery.cursor !== undefined && rawQuery.cursor !== null && rawQuery.cursor !== ''
          ? Number(rawQuery.cursor)
          : undefined;

      return withClient(deps.pool, async (c) => {
        // Verify instrument exists
        const { rows: instRows } = await c.query<{ id: string; symbol: string }>(
          'select id, symbol from ref.instrument where id = $1',
          [id],
        );
        if (instRows.length === 0) {
          throw new ApiError('RESOURCE_NOT_FOUND', `Instrument not found: ${id}`);
        }

        const { rows: setRows } = await c.query<{
          id: string;
          instrument_id: string;
          source_timeframe: string;
          brick_pct: string;
          price_source: 'CLOSE' | 'HIGH_LOW';
          reversal_bricks: number;
          brick_size_abs: string;
          anchor_price: string;
          anchor_bucket: Date;
          revision: number;
          brick_count: number;
          last_brick_close: string | null;
          last_brick_at: Date | null;
          computed_at: Date | null;
        }>(
          `select id, instrument_id, source_timeframe, brick_pct::text, price_source,
                  reversal_bricks, brick_size_abs::text, anchor_price::text, anchor_bucket,
                  revision, brick_count, last_brick_close::text, last_brick_at, computed_at
             from an.renko_brick_set
            where instrument_id = $1
              and source_timeframe = $2
              and brick_pct = $3::numeric
              and price_source = $4
              and reversal_bricks = $5`,
          [id, sourceTimeframe, normBrickPct, priceSource, reversalBricks],
        );

        if (setRows.length === 0) {
          throw new ApiError(
            'RENKO_SET_NOT_FOUND',
            `No Renko brick set found for instrument ${id} with brickPct=${normBrickPct}, sourceTimeframe=${sourceTimeframe}, priceSource=${priceSource}, reversalBricks=${reversalBricks}`,
          );
        }
        const setRow = setRows[0]!;

        let pageRows: Array<{
          seq: number;
          bucket_start: Date;
          session_date: string;
          open: string;
          high: string;
          low: string;
          close: string;
          direction: 'UP' | 'DOWN';
          is_reversal: boolean;
        }> = [];
        let hasMore = false;
        let nextCursor: string | null = null;
        let truncated = false;

        if (cursor !== undefined || from !== undefined || to !== undefined) {
          const params: unknown[] = [setRow.id];
          let query = `
            select seq, source_bucket_start as bucket_start, to_char(source_session_date, 'YYYY-MM-DD') as session_date,
                   open::text, high::text, low::text, close::text,
                   direction, is_reversal
              from an.renko_brick
             where brick_set_id = $1
          `;
          if (cursor !== undefined) {
            params.push(cursor);
            query += ` and seq > $${params.length}`;
          }
          if (from !== undefined) {
            params.push(from);
            query += ` and source_session_date >= $${params.length}::date`;
          }
          if (to !== undefined) {
            params.push(to);
            query += ` and source_session_date <= $${params.length}::date`;
          }
          query += ` order by seq asc limit $${params.length + 1}`;
          params.push(limit + 1);

          const { rows } = await c.query<{
            seq: number;
            bucket_start: Date;
            session_date: string;
            open: string;
            high: string;
            low: string;
            close: string;
            direction: 'UP' | 'DOWN';
            is_reversal: boolean;
          }>(query, params);

          hasMore = rows.length > limit;
          pageRows = rows.slice(0, limit);
          nextCursor = hasMore && pageRows.length > 0 ? String(pageRows[pageRows.length - 1]!.seq) : null;
          truncated = (pageRows[0]?.seq ?? 1) > 1 || hasMore;
        } else {
          // Default: latest limit bricks in ascending seq order
          const { rows } = await c.query<{
            seq: number;
            bucket_start: Date;
            session_date: string;
            open: string;
            high: string;
            low: string;
            close: string;
            direction: 'UP' | 'DOWN';
            is_reversal: boolean;
          }>(
            `select * from (
               select seq, source_bucket_start as bucket_start, to_char(source_session_date, 'YYYY-MM-DD') as session_date,
                      open::text, high::text, low::text, close::text,
                      direction, is_reversal
                 from an.renko_brick
                where brick_set_id = $1
                order by seq desc
                limit $2
             ) sub
             order by seq asc`,
            [setRow.id, limit + 1],
          );

          if (rows.length > limit) {
            truncated = true;
            pageRows = rows.slice(rows.length - limit);
          } else {
            pageRows = rows;
            truncated = (pageRows[0]?.seq ?? 1) > 1;
          }
          hasMore = false;
          nextCursor = null;
        }

        return {
          instrument: {
            id: instRows[0]!.id,
            symbol: instRows[0]!.symbol,
          },
          set: {
            id: setRow.id,
            sourceTimeframe: setRow.source_timeframe,
            brickPct: new Decimal(setRow.brick_pct).toFixed(4),
            priceSource: setRow.price_source,
            reversalBricks: setRow.reversal_bricks,
            brickSizeAbs: new Decimal(setRow.brick_size_abs).toFixed(4),
            anchorPrice: new Decimal(setRow.anchor_price).toFixed(4),
            anchorBucket: setRow.anchor_bucket.toISOString(),
            revision: setRow.revision,
            brickCount: setRow.brick_count,
            lastBrickClose:
              setRow.last_brick_close !== null ? new Decimal(setRow.last_brick_close).toFixed(4) : null,
            lastBrickAt: setRow.last_brick_at !== null ? setRow.last_brick_at.toISOString() : null,
            computedAt: setRow.computed_at !== null ? setRow.computed_at.toISOString() : null,
          },
          bricks: pageRows.map((b) => ({
            seq: Number(b.seq),
            bucketStart: b.bucket_start.toISOString(),
            sessionDate: b.session_date,
            open: new Decimal(b.open).toFixed(4),
            high: new Decimal(b.high).toFixed(4),
            low: new Decimal(b.low).toFixed(4),
            close: new Decimal(b.close).toFixed(4),
            direction: b.direction,
            isReversal: b.is_reversal,
          })),
          page: {
            limit,
            hasMore,
            nextCursor,
          },
          truncated,
        };
      });
    },
  );

  // ------------------------------------------------------------- GET /instruments/:id/renko/sets
  app.get(
    '/api/v1/instruments/:id/renko/sets',
    { config: { permission: 'analytics:read' } },
    async (req: FastifyRequest) => {
      const { id } = paramsSchema.parse(req.params);

      return withClient(deps.pool, async (c) => {
        const { rows: instRows } = await c.query<{ id: string; symbol: string }>(
          'select id, symbol from ref.instrument where id = $1',
          [id],
        );
        if (instRows.length === 0) {
          throw new ApiError('RESOURCE_NOT_FOUND', `Instrument not found: ${id}`);
        }

        const { rows: setRows } = await c.query<{
          id: string;
          source_timeframe: string;
          brick_pct: string;
          price_source: 'CLOSE' | 'HIGH_LOW';
          reversal_bricks: number;
          brick_size_abs: string;
          anchor_price: string;
          anchor_bucket: Date;
          revision: number;
          brick_count: number;
          last_brick_close: string | null;
          last_brick_at: Date | null;
          computed_at: Date | null;
        }>(
          `select id, source_timeframe, brick_pct::text, price_source, reversal_bricks,
                  brick_size_abs::text, anchor_price::text, anchor_bucket, revision,
                  brick_count, last_brick_close::text, last_brick_at, computed_at
             from an.renko_brick_set
            where instrument_id = $1
            order by brick_pct asc, source_timeframe asc`,
          [id],
        );

        return {
          instrument: {
            id: instRows[0]!.id,
            symbol: instRows[0]!.symbol,
          },
          sets: setRows.map((s) => ({
            id: s.id,
            sourceTimeframe: s.source_timeframe,
            brickPct: new Decimal(s.brick_pct).toFixed(4),
            priceSource: s.price_source,
            reversalBricks: s.reversal_bricks,
            brickSizeAbs: new Decimal(s.brick_size_abs).toFixed(4),
            anchorPrice: new Decimal(s.anchor_price).toFixed(4),
            anchorBucket: s.anchor_bucket.toISOString(),
            revision: s.revision,
            brickCount: s.brick_count,
            lastBrickClose: s.last_brick_close !== null ? new Decimal(s.last_brick_close).toFixed(4) : null,
            lastBrickAt: s.last_brick_at !== null ? s.last_brick_at.toISOString() : null,
            computedAt: s.computed_at !== null ? s.computed_at.toISOString() : null,
          })),
        };
      });
    },
  );
}
