import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { TIMEFRAMES } from '@tradesoft/contracts';
import { Decimal } from '@tradesoft/engines';
import { getAdjustmentFactors, adjustBarPrices, type AdjustmentFactorRow } from '@tradesoft/db';
import { ApiError, withClient, type ApiDeps } from './platform.ts';

const uuid = z.string().uuid();
const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
const dateStr = z.string().regex(isoDateRegex, 'Expected YYYY-MM-DD');

const querySchema = z.object({
  instrumentId: uuid,
  timeframe: z.enum(TIMEFRAMES),
  from: dateStr.optional(),
  to: dateStr.optional(),
  adjustment: z.enum(['ADJUSTED', 'RAW']).default('ADJUSTED'),
  includePartial: z.coerce.boolean().default(false),
  includeProvenance: z.coerce.boolean().default(false),
  limit: z.coerce.number().int().min(1).max(5000).default(500),
  cursor: z.string().optional(),
});

const INTRADAY_TF = new Set(['15m', '60m', '75m', '120m', '240m']);

export function registerMarketDataRoutes(app: FastifyInstance, deps: ApiDeps): void {
  // ------------------------------------------------------------- GET /market-data/bars
  app.get(
    '/api/v1/market-data/bars',
    { config: { permission: 'marketdata:read' } },
    async (req: FastifyRequest) => {
      const q = querySchema.parse(req.query);

      // Provenance requires ingestion:read (05 §12.2)
      if (q.includeProvenance) {
        const perms = req.principal?.perms;
        if (!perms?.has('ingestion:read') && !perms?.has('*')) {
          throw new ApiError(
            'BAR_INCLUDE_PROVENANCE_FORBIDDEN',
            'includeProvenance=true requires ingestion:read',
          );
        }
      }

      return withClient(deps.pool, async (c) => {
        // Verify instrument exists and fetch exchange code
        const { rows: instRows } = await c.query<{
          id: string;
          symbol: string;
          exchange_code: string;
        }>(
          `select i.id, i.symbol, e.code as exchange_code
             from ref.instrument i
             join ref.exchange e on e.id = i.exchange_id
            where i.id = $1`,
          [q.instrumentId],
        );
        if (instRows.length === 0) {
          throw new ApiError('RESOURCE_NOT_FOUND', `Instrument not found: ${q.instrumentId}`);
        }
        const inst = instRows[0]!;

        // Resolve date boundaries
        let fromDate = q.from;
        let toDate = q.to;

        if (!toDate) {
          const { rows: latestRow } = await c.query<{ latest_date: string }>(
            `select to_char(max(session_date), 'YYYY-MM-DD') as latest_date
               from md.market_bar
              where instrument_id = $1 and timeframe = $2`,
            [q.instrumentId, q.timeframe],
          );
          toDate = latestRow[0]?.latest_date ?? new Date().toISOString().slice(0, 10);
        }

        if (!fromDate) {
          // Default to toDate - 1 year (or 90 days for intraday)
          const d = new Date(toDate);
          if (INTRADAY_TF.has(q.timeframe)) {
            d.setUTCDate(d.getUTCDate() - 89);
          } else {
            d.setUTCFullYear(d.getUTCFullYear() - 1);
          }
          fromDate = d.toISOString().slice(0, 10);
        }

        if (fromDate > toDate) {
          throw new ApiError('DATE_RANGE_INVALID', `from (${fromDate}) must be <= to (${toDate})`);
        }

        // Validate range span
        const fromTime = new Date(`${fromDate}T00:00:00.000Z`).getTime();
        const toTime = new Date(`${toDate}T00:00:00.000Z`).getTime();
        const diffDays = Math.ceil((toTime - fromTime) / 86_400_000) + 1;

        if (INTRADAY_TF.has(q.timeframe) && diffDays > 90) {
          throw new ApiError(
            'BAR_RANGE_TOO_LARGE',
            `intraday range is limited to 90 days; requested ${diffDays}`,
            { extensions: { limitDays: 90, requestedDays: diffDays } },
          );
        }
        if (!INTRADAY_TF.has(q.timeframe) && diffDays > 7305) {
          throw new ApiError(
            'BAR_RANGE_TOO_LARGE',
            `daily range is limited to 20 years; requested ${diffDays}`,
            { extensions: { limitDays: 7305, requestedDays: diffDays } },
          );
        }

        // Fetch adjustment factors if ADJUSTED
        let factors: AdjustmentFactorRow[] = [];
        if (q.adjustment === 'ADJUSTED') {
          factors = await getAdjustmentFactors(c, q.instrumentId);
        }

        // Fetch bars (limit + 1 to detect hasMore)
        const partialClause = q.includePartial ? '' : 'and is_partial = false';
        const { rows: barRows } = await c.query<{
          bucket_start: Date;
          session_date: string;
          open: string;
          high: string;
          low: string;
          close: string;
          volume: string;
          turnover: string | null;
          delivery_volume: string | null;
          delivery_pct: string | null;
          open_interest: string | null;
          is_partial: boolean;
          quality_status: string;
          revision: number;
          import_batch_id: string | null;
        }>(
          `select bucket_start, to_char(session_date, 'YYYY-MM-DD') as session_date,
                  open::text, high::text, low::text, close::text, volume::text,
                  turnover::text, delivery_volume::text, delivery_pct::text, open_interest::text,
                  is_partial, quality_status, revision, import_batch_id
             from md.market_bar
            where instrument_id = $1
              and timeframe = $2
              and session_date >= $3
              and session_date <= $4
              ${partialClause}
            order by bucket_start asc
            limit $5`,
          [q.instrumentId, q.timeframe, fromDate, toDate, q.limit + 1],
        );

        const hasMore = barRows.length > q.limit;
        const pageRows = barRows.slice(0, q.limit);

        let adjustmentApplied = false;
        const bars = pageRows.map((r) => {
          let open = new Decimal(r.open);
          let high = new Decimal(r.high);
          let low = new Decimal(r.low);
          let close = new Decimal(r.close);

          if (q.adjustment === 'ADJUSTED' && factors.length > 0) {
            const adjusted = adjustBarPrices(
              { sessionDate: r.session_date, open, high, low, close },
              factors,
            );
            if (!adjusted.close.eq(close)) adjustmentApplied = true;
            open = adjusted.open;
            high = adjusted.high;
            low = adjusted.low;
            close = adjusted.close;
          }

          // 05 §12.2: bucketStart for 1D is 00:00:00Z on the session date
          let bucketStartIso = r.bucket_start.toISOString();
          if (q.timeframe === '1D') {
            bucketStartIso = `${r.session_date}T00:00:00.000Z`;
          }

          const barItem: Record<string, unknown> = {
            bucketStart: bucketStartIso,
            sessionDate: r.session_date,
            open: open.toFixed(4),
            high: high.toFixed(4),
            low: low.toFixed(4),
            close: close.toFixed(4),
            volume: r.volume,
            turnover: r.turnover !== null ? new Decimal(r.turnover).toFixed(4) : null,
            deliveryVolume: r.delivery_volume,
            deliveryPct: r.delivery_pct !== null ? new Decimal(r.delivery_pct).toFixed(4) : null,
            openInterest: r.open_interest,
            isPartial: r.is_partial,
            qualityStatus: r.quality_status,
            revision: r.revision,
          };

          if (q.includeProvenance) {
            barItem.importBatchId = r.import_batch_id;
          }

          return barItem;
        });

        return {
          instrument: {
            id: inst.id,
            symbol: inst.symbol,
            exchangeCode: inst.exchange_code,
            timeframe: q.timeframe,
          },
          timeframe: q.timeframe,
          adjustment: q.adjustment,
          bars,
          page: {
            limit: q.limit,
            hasMore,
            nextCursor: null,
          },
          meta: {
            barCount: bars.length,
            firstBarAt: bars.length > 0 ? (bars[0]!.bucketStart as string) : null,
            lastBarAt: bars.length > 0 ? (bars[bars.length - 1]!.bucketStart as string) : null,
            warnings: [],
            computedAt: new Date().toISOString(),
            ...(q.adjustment === 'ADJUSTED' ? { adjustmentApplied } : {}),
          },
        };
      });
    },
  );

  // ------------------------------------------------------------- GET /market-data/bars/latest
  app.get(
    '/api/v1/market-data/bars/latest',
    { config: { permission: 'marketdata:read' } },
    async (req: FastifyRequest) => {
      const q = z
        .object({
          instrumentId: uuid,
          timeframe: z.enum(TIMEFRAMES),
          adjustment: z.enum(['ADJUSTED', 'RAW']).default('ADJUSTED'),
        })
        .parse(req.query);

      return withClient(deps.pool, async (c) => {
        const { rows } = await c.query<{
          bucket_start: Date;
          session_date: string;
          open: string;
          high: string;
          low: string;
          close: string;
          volume: string;
          turnover: string | null;
          delivery_volume: string | null;
          delivery_pct: string | null;
          open_interest: string | null;
          is_partial: boolean;
          quality_status: string;
          revision: number;
        }>(
          `select bucket_start, to_char(session_date, 'YYYY-MM-DD') as session_date,
                  open::text, high::text, low::text, close::text, volume::text,
                  turnover::text, delivery_volume::text, delivery_pct::text, open_interest::text,
                  is_partial, quality_status, revision
             from md.market_bar
            where instrument_id = $1 and timeframe = $2
            order by bucket_start desc
            limit 1`,
          [q.instrumentId, q.timeframe],
        );

        if (rows.length === 0) {
          throw new ApiError('BAR_NOT_FOUND', 'No bar found for instrument and timeframe');
        }

        const r = rows[0]!;
        let open = new Decimal(r.open);
        let high = new Decimal(r.high);
        let low = new Decimal(r.low);
        let close = new Decimal(r.close);

        if (q.adjustment === 'ADJUSTED') {
          const factors = await getAdjustmentFactors(c, q.instrumentId);
          const adjusted = adjustBarPrices({ sessionDate: r.session_date, open, high, low, close }, factors);
          open = adjusted.open;
          high = adjusted.high;
          low = adjusted.low;
          close = adjusted.close;
        }

        let bucketStartIso = r.bucket_start.toISOString();
        if (q.timeframe === '1D') {
          bucketStartIso = `${r.session_date}T00:00:00.000Z`;
        }

        return {
          instrumentId: q.instrumentId,
          timeframe: q.timeframe,
          adjustment: q.adjustment,
          bar: {
            bucketStart: bucketStartIso,
            sessionDate: r.session_date,
            open: open.toFixed(4),
            high: high.toFixed(4),
            low: low.toFixed(4),
            close: close.toFixed(4),
            volume: r.volume,
            turnover: r.turnover !== null ? new Decimal(r.turnover).toFixed(4) : null,
            deliveryVolume: r.delivery_volume,
            deliveryPct: r.delivery_pct !== null ? new Decimal(r.delivery_pct).toFixed(4) : null,
            openInterest: r.open_interest,
            isPartial: r.is_partial,
            qualityStatus: r.quality_status,
            revision: r.revision,
          },
        };
      });
    },
  );

  // ------------------------------------------------------------- GET /market-data/snapshots
  app.get(
    '/api/v1/market-data/snapshots',
    { config: { permission: 'marketdata:read' } },
    async (req: FastifyRequest) => {
      const q = z
        .object({
          instrumentIds: z
            .string()
            .transform((s) => s.split(',').filter(Boolean))
            .refine((arr) => arr.length > 0 && arr.length <= 200, 'Between 1 and 200 IDs allowed'),
          sessionDate: dateStr.optional(),
        })
        .parse(req.query);

      return withClient(deps.pool, async (c) => {
        let sessionDate = q.sessionDate;
        if (!sessionDate) {
          const { rows } = await c.query<{ latest_date: string }>(
            `select to_char(max(session_date), 'YYYY-MM-DD') as latest_date from md.instrument_daily_snapshot`,
          );
          sessionDate = rows[0]?.latest_date ?? new Date().toISOString().slice(0, 10);
        }

        const { rows } = await c.query<{
          instrument_id: string;
          session_date: string;
          open: string;
          high: string;
          low: string;
          close: string;
          prev_close: string | null;
          volume: string;
          turnover: string | null;
          delivery_pct: string | null;
          open_interest: string | null;
          change_pct: string | null;
        }>(
          `select instrument_id, to_char(session_date, 'YYYY-MM-DD') as session_date,
                  open::text, high::text, low::text, close::text, prev_close::text,
                  volume::text, turnover::text, delivery_pct::text, open_interest::text,
                  change_pct::text
             from md.instrument_daily_snapshot
            where instrument_id = any($1) and session_date = $2`,
          [q.instrumentIds, sessionDate],
        );

        return {
          sessionDate,
          snapshots: rows.map((r) => ({
            instrumentId: r.instrument_id,
            sessionDate: r.session_date,
            open: r.open,
            high: r.high,
            low: r.low,
            close: r.close,
            prevClose: r.prev_close,
            volume: r.volume,
            turnover: r.turnover,
            deliveryPct: r.delivery_pct,
            openInterest: r.open_interest,
            changePct: r.change_pct,
          })),
        };
      });
    },
  );

  // ------------------------------------------------------------- GET /instruments/:id/statistics/52w
  app.get(
    '/api/v1/instruments/:id/statistics/52w',
    { config: { permission: 'marketdata:read' } },
    async (req: FastifyRequest) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const q = z
        .object({
          from: dateStr.optional(),
          to: dateStr.optional(),
          limit: z.coerce.number().int().min(1).max(500).default(50),
        })
        .parse(req.query);

      return withClient(deps.pool, async (c) => {
        let where = 'instrument_id = $1';
        const params: unknown[] = [id];

        if (q.from) {
          params.push(q.from);
          where += ` and as_of_date >= $${params.length}`;
        }
        if (q.to) {
          params.push(q.to);
          where += ` and as_of_date <= $${params.length}`;
        }

        params.push(q.limit);
        const limitParam = `$${params.length}`;

        const { rows } = await c.query<{
          instrument_id: string;
          as_of_date: string;
          high_252: string;
          low_252: string;
          close: string;
          pct_from_high: string;
          pct_from_low: string;
          sessions_used: number;
        }>(
          `select instrument_id, to_char(as_of_date, 'YYYY-MM-DD') as as_of_date,
                  high_252::text, low_252::text, close::text,
                  pct_from_high::text, pct_from_low::text, sessions_used
             from md.instrument_stat_52w
            where ${where}
            order by as_of_date desc
            limit ${limitParam}`,
          params,
        );

        return {
          instrumentId: id,
          statistics: rows.map((r) => ({
            asOfDate: r.as_of_date,
            high252: r.high_252,
            low252: r.low_252,
            close: r.close,
            pctFromHigh: r.pct_from_high,
            pctFromLow: r.pct_from_low,
            sessionsUsed: r.sessions_used,
          })),
        };
      });
    },
  );
}
