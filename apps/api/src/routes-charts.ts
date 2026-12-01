import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CHART_OVERLAYS, TIMEFRAMES, type ChartOverlay } from '@tradesoft/contracts';
import { Decimal } from '@tradesoft/engines';
import { getAdjustmentFactors, adjustBarPrices } from '@tradesoft/db';
import { ApiError, withClient, type ApiDeps } from './platform.ts';

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

const paramsSchema = z.object({
  instrumentId: z.string().min(1).max(64),
});

const INTRADAY_TF = new Set(['15m', '60m', '75m', '120m', '240m']);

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

function checkRangeSpan(timeframe: string, fromDateStr?: string, toDateStr?: string): void {
  if (!fromDateStr || !toDateStr) return;
  const fromMs = Date.parse(fromDateStr);
  const toMs = Date.parse(toDateStr);
  if (fromMs > toMs) {
    throw new ApiError('VALIDATION_FAILED', `from date (${fromDateStr}) must be <= to date (${toDateStr})`);
  }
  const diffDays = (toMs - fromMs) / (1000 * 86400);
  const isIntraday = INTRADAY_TF.has(timeframe);
  if (isIntraday && diffDays > 60) {
    throw new ApiError(
      'BAR_RANGE_TOO_LARGE',
      `intraday range is limited to 60 days; requested ${Math.round(diffDays)}`,
    );
  }
  if (!isIntraday && diffDays > 20 * 365.25) {
    throw new ApiError(
      'BAR_RANGE_TOO_LARGE',
      `daily range is limited to 20 years; requested ${Math.round(diffDays / 365.25)} years`,
    );
  }
}

export function registerChartRoutes(app: FastifyInstance, deps: ApiDeps): void {
  // ------------------------------------------------------------- GET /charts/:instrumentId
  app.get(
    '/api/v1/charts/:instrumentId',
    { config: { permission: 'chart:read' } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      let { instrumentId } = paramsSchema.parse(req.params);
      const q = (req.query ?? {}) as Record<string, unknown>;

      return withClient(deps.pool, async (c) => {
        // 1. Fetch instrument & exchange (404 before 422 per 05 §5.3 error precedence)
        const isUuid = uuidRegex.test(instrumentId);
        const { rows: instRows } = await c.query<{
          id: string;
          symbol: string;
          name: string;
          exchange_code: string;
          instrument_type: string;
          asset_class: string;
          tick_size: string;
        }>(
          `select i.id, i.symbol, i.name, e.code as exchange_code,
                  i.instrument_type, i.asset_class, i.tick_size::text
             from ref.instrument i
             join ref.exchange e on e.id = i.exchange_id
            where ${isUuid ? 'i.id = $1::uuid' : 'upper(i.symbol) = upper($1)'}`,
          [instrumentId],
        );

        if (instRows.length === 0) {
          throw new ApiError('INSTRUMENT_NOT_FOUND', `Instrument not found: ${instrumentId}`);
        }
        const inst = instRows[0]!;
        instrumentId = inst.id;

        const rawTf = typeof q.timeframe === 'string' ? q.timeframe : '1D';
        if (!TIMEFRAMES.includes(rawTf as (typeof TIMEFRAMES)[number])) {
          throw new ApiError('VALIDATION_FAILED', `timeframe must be one of ${TIMEFRAMES.join(', ')}`);
        }
        const timeframe = rawTf;

        const adjustment = q.adjustment === 'RAW' ? 'RAW' : 'ADJUSTED';

        // Parse indicators comma list (max 8) — accepts ?indicators= or ?overlays=
        const rawIndicators =
          typeof q.indicators === 'string'
            ? q.indicators
            : typeof q.overlays === 'string'
              ? q.overlays
              : undefined;

        const indicators: ChartOverlay[] = [];
        if (rawIndicators && rawIndicators.trim().length > 0) {
          const parts = rawIndicators
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          if (parts.length > 8) {
            throw new ApiError('VALIDATION_FAILED', 'At most 8 indicators may be requested');
          }
          for (const p of parts) {
            if (!CHART_OVERLAYS.includes(p as ChartOverlay)) {
              throw new ApiError('CHART_OVERLAY_UNKNOWN', `Unknown indicator overlay code: ${p}`);
            }
            indicators.push(p as ChartOverlay);
          }
        }

        // Rule D-05-15 (E9.4): RAW requested together with indicator overlays -> 422 CHART_ADJUSTMENT_CONFLICT
        if (adjustment === 'RAW' && indicators.length > 0) {
          throw new ApiError(
            'CHART_ADJUSTMENT_CONFLICT',
            'RAW requested together with indicator overlays, which are adjusted-based',
          );
        }

        // Renko parameters validation
        let renkoBrickPct: string | undefined;
        if (q.renkoBrickPct !== undefined && q.renkoBrickPct !== null && q.renkoBrickPct !== '') {
          try {
            const d = new Decimal(String(q.renkoBrickPct));
            const norm = d.toString();
            if (!(norm in RENKO_ALLOWED_PCT_MAP)) {
              throw new ApiError(
                'RENKO_BRICK_PCT_INVALID',
                `renkoBrickPct must be one of 0.1, 0.15, 0.25, 0.5, 1, 2, 3, 5; received ${q.renkoBrickPct}`,
              );
            }
            renkoBrickPct = RENKO_ALLOWED_PCT_MAP[norm]!;
          } catch (err) {
            if (err instanceof ApiError) throw err;
            throw new ApiError('RENKO_BRICK_PCT_INVALID', `Invalid renkoBrickPct: ${q.renkoBrickPct}`);
          }
        }

        let renkoPriceSource: 'CLOSE' | 'HIGH_LOW' = 'CLOSE';
        if (q.renkoPriceSource !== undefined) {
          if (q.renkoPriceSource !== 'CLOSE' && q.renkoPriceSource !== 'HIGH_LOW') {
            throw new ApiError('RENKO_PRICE_SOURCE_INVALID', `renkoPriceSource must be CLOSE or HIGH_LOW`);
          }
          renkoPriceSource = q.renkoPriceSource;
        }

        let renkoReversalBricks = 2;
        if (q.renkoReversalBricks !== undefined) {
          const n = Number(q.renkoReversalBricks);
          if (!Number.isInteger(n) || n < 1 || n > 5) {
            throw new ApiError(
              'RENKO_REVERSAL_INVALID',
              `renkoReversalBricks must be an integer between 1 and 5`,
            );
          }
          renkoReversalBricks = n;
        }

        const includeCorporateActions =
          q.includeCorporateActions !== false && q.includeCorporateActions !== 'false';

        const from = typeof q.from === 'string' && q.from.length > 0 ? q.from : undefined;
        const to = typeof q.to === 'string' && q.to.length > 0 ? q.to : undefined;
        if (from && !isoDateRegex.test(from))
          throw new ApiError('VALIDATION_FAILED', 'from must be YYYY-MM-DD');
        if (to && !isoDateRegex.test(to)) throw new ApiError('VALIDATION_FAILED', 'to must be YYYY-MM-DD');
        checkRangeSpan(timeframe, from, to);

        const isCsv = q.format === 'csv';

        let limit = 2000;
        if (q.limit !== undefined && q.limit !== null && q.limit !== '') {
          const n = Number(q.limit);
          if (!Number.isInteger(n) || n < 1 || n > 5000) {
            throw new ApiError('VALIDATION_FAILED', 'limit must be an integer between 1 and 5000');
          }
          limit = n;
        }

        // 2. Fetch bars (default: latest bars up to limit if from/to absent)
        let barRows: Array<{
          bucket_start: Date;
          session_date: string;
          open: string;
          high: string;
          low: string;
          close: string;
          volume: string;
          turnover: string | null;
          is_partial: boolean;
          quality_status: string;
          revision: number;
          updated_at: Date;
        }> = [];

        if (!from && !to) {
          const { rows } = await c.query<{
            bucket_start: Date;
            session_date: string;
            open: string;
            high: string;
            low: string;
            close: string;
            volume: string;
            turnover: string | null;
            is_partial: boolean;
            quality_status: string;
            revision: number;
            updated_at: Date;
          }>(
            `select * from (
               select bucket_start, to_char(session_date, 'YYYY-MM-DD') as session_date,
                      open::text, high::text, low::text, close::text, volume::text,
                      turnover::text, is_partial, quality_status, revision, updated_at
                 from md.market_bar
                where instrument_id = $1 and timeframe = $2
                order by bucket_start desc
                limit $3
             ) sub
             order by bucket_start asc`,
            [instrumentId, timeframe, limit],
          );
          barRows = rows;
        } else {
          const params: unknown[] = [instrumentId, timeframe];
          let query = `
            select bucket_start, to_char(session_date, 'YYYY-MM-DD') as session_date,
                   open::text, high::text, low::text, close::text, volume::text,
                   turnover::text, is_partial, quality_status, revision, updated_at
              from md.market_bar
             where instrument_id = $1 and timeframe = $2
          `;
          if (from) {
            params.push(from);
            query += ` and session_date >= $${params.length}::date`;
          }
          if (to) {
            params.push(to);
            query += ` and session_date <= $${params.length}::date`;
          }
          query += ` order by bucket_start asc limit $${params.length + 1}`;
          params.push(limit);

          const { rows } = await c.query<{
            bucket_start: Date;
            session_date: string;
            open: string;
            high: string;
            low: string;
            close: string;
            volume: string;
            turnover: string | null;
            is_partial: boolean;
            quality_status: string;
            revision: number;
            updated_at: Date;
          }>(query, params);
          barRows = rows;
        }

        // CSV export format branch (05 D-05-12)
        if (isCsv) {
          const header = 'bucket_start,session_date,open,high,low,close,volume,turnover,quality_status\n';
          const lines = barRows.map((r) => {
            const bStart =
              timeframe === '1D' ? `${r.session_date}T00:00:00.000Z` : r.bucket_start.toISOString();
            return `${bStart},${r.session_date},${r.open},${r.high},${r.low},${r.close},${r.volume},${r.turnover ?? ''},${r.quality_status}`;
          });
          reply.type('text/csv; charset=utf-8');
          reply.header('Content-Disposition', `attachment; filename="${inst.symbol}_${timeframe}.csv"`);
          return reply.send(header + lines.join('\n'));
        }

        // Apply price adjustment if requested (ADJUSTED)
        const factors = adjustment === 'ADJUSTED' ? await getAdjustmentFactors(c, instrumentId) : [];

        let maxBarUpdated = 0;
        const bars = barRows.map((r) => {
          const updatedMs = r.updated_at.getTime();
          if (updatedMs > maxBarUpdated) maxBarUpdated = updatedMs;

          let open = new Decimal(r.open);
          let high = new Decimal(r.high);
          let low = new Decimal(r.low);
          let close = new Decimal(r.close);

          if (adjustment === 'ADJUSTED' && factors.length > 0) {
            const adj = adjustBarPrices({ sessionDate: r.session_date, open, high, low, close }, factors);
            open = adj.open;
            high = adj.high;
            low = adj.low;
            close = adj.close;
          }

          let bucketStartIso = r.bucket_start.toISOString();
          if (timeframe === '1D') {
            bucketStartIso = `${r.session_date}T00:00:00.000Z`;
          }

          return {
            bucketStart: bucketStartIso,
            sessionDate: r.session_date,
            open: open.toFixed(4),
            high: high.toFixed(4),
            low: low.toFixed(4),
            close: close.toFixed(4),
            volume: r.volume,
            isPartial: r.is_partial,
            qualityStatus: r.quality_status,
            revision: r.revision,
          };
        });

        // 3. Fetch indicators series if requested
        const indicatorSeriesResult: Record<
          string,
          Array<{
            bucketStart: string;
            value: string | null;
            upper?: string | null;
            middle?: string | null;
            lower?: string | null;
          }>
        > = {};
        let maxIndicatorUpdated = 0;

        if (indicators.length > 0 && bars.length > 0) {
          const minBucket = barRows[0]!.bucket_start;
          const maxBucket = barRows[barRows.length - 1]!.bucket_start;

          // Expand composite indicator requests (e.g. BB_20_2 -> BB_UPPER_20_2, BB_MIDDLE_20_2, BB_LOWER_20_2)
          const dbCodesToFetch = new Set<string>();
          for (const ind of indicators) {
            if (ind === 'BB_20_2') {
              dbCodesToFetch.add('BB_UPPER_20_2');
              dbCodesToFetch.add('BB_MIDDLE_20_2');
              dbCodesToFetch.add('BB_LOWER_20_2');
            } else if (ind === 'DMI_14') {
              dbCodesToFetch.add('DI_PLUS_14');
              dbCodesToFetch.add('DI_MINUS_14');
              dbCodesToFetch.add('ADX_14');
            } else if (ind === 'DMI_PLUS_14') {
              dbCodesToFetch.add('DI_PLUS_14');
            } else if (ind === 'DMI_MINUS_14') {
              dbCodesToFetch.add('DI_MINUS_14');
            } else {
              dbCodesToFetch.add(ind);
            }
          }

          const { rows: indRows } = await c.query<{
            bucket_start: Date;
            indicator_code: string;
            value: string;
            computed_at: Date;
          }>(
            `select bucket_start, indicator_code, value::text, computed_at
               from an.indicator_value
              where instrument_id = $1
                and timeframe = $2
                and indicator_code = any($3::text[])
                and bucket_start >= $4 and bucket_start <= $5`,
            [instrumentId, timeframe, Array.from(dbCodesToFetch), minBucket, maxBucket],
          );

          // Index indicator rows by code and bucketStart ISO
          const indMap = new Map<string, string>();
          for (const row of indRows) {
            const rawIso = row.bucket_start.toISOString();
            const val = new Decimal(row.value).toFixed(6);
            indMap.set(`${row.indicator_code}:${rawIso}`, val);
            if (timeframe === '1D') {
              const dayIso = `${rawIso.slice(0, 10)}T00:00:00.000Z`;
              indMap.set(`${row.indicator_code}:${dayIso}`, val);
            }
            if (row.computed_at.getTime() > maxIndicatorUpdated) {
              maxIndicatorUpdated = row.computed_at.getTime();
            }
          }

          // Build series for each requested indicator across all bars
          for (const ind of indicators) {
            const points = bars.map((b) => {
              const bStartIso = b.bucketStart;
              if (ind === 'BB_20_2') {
                const upper = indMap.get(`BB_UPPER_20_2:${bStartIso}`) ?? null;
                const middle = indMap.get(`BB_MIDDLE_20_2:${bStartIso}`) ?? null;
                const lower = indMap.get(`BB_LOWER_20_2:${bStartIso}`) ?? null;
                return {
                  bucketStart: bStartIso,
                  value: middle,
                  upper,
                  middle,
                  lower,
                };
              }
              const val =
                indMap.get(
                  `${ind === 'DMI_PLUS_14' ? 'DI_PLUS_14' : ind === 'DMI_MINUS_14' ? 'DI_MINUS_14' : ind}:${bStartIso}`,
                ) ?? null;
              return {
                bucketStart: bStartIso,
                value: val,
              };
            });
            indicatorSeriesResult[ind] = points;
          }
        }

        // 4. Fetch Renko if renkoBrickPct is requested
        let renkoResult: {
          brickPct: string;
          priceSource: string;
          reversalBricks: number;
          brickSizeAbs: string;
          anchorPrice: string;
          revision: number;
          bricks: Array<{
            seq: number;
            bucketStart: string;
            sessionDate: string;
            open: string;
            high: string;
            low: string;
            close: string;
            direction: string;
            isReversal: boolean;
          }>;
          truncated: boolean;
        } | null = null;

        if (renkoBrickPct) {
          const { rows: setRows } = await c.query<{
            id: string;
            brick_pct: string;
            price_source: string;
            reversal_bricks: number;
            brick_size_abs: string;
            anchor_price: string;
            revision: number;
            brick_count: number;
          }>(
            `select id, brick_pct::text, price_source, reversal_bricks,
                    brick_size_abs::text, anchor_price::text, revision, brick_count
               from an.renko_brick_set
              where instrument_id = $1
                and source_timeframe = $2
                and brick_pct = $3::numeric
                and price_source = $4
                and reversal_bricks = $5`,
            [instrumentId, timeframe, renkoBrickPct, renkoPriceSource, renkoReversalBricks],
          );

          if (setRows.length > 0) {
            const set = setRows[0]!;
            const { rows: brickRows } = await c.query<{
              seq: string | number;
              bucket_start: Date;
              session_date: string;
              open: string;
              high: string;
              low: string;
              close: string;
              direction: string;
              is_reversal: boolean;
            }>(
              `select seq, source_bucket_start as bucket_start, to_char(source_session_date, 'YYYY-MM-DD') as session_date,
                      open::text, high::text, low::text, close::text,
                      direction, is_reversal
                 from an.renko_brick
                where brick_set_id = $1
                order by seq desc
                limit 2000`,
              [set.id],
            );

            // Reverse to chronological seq asc
            const sortedBricks = brickRows.reverse().map((b) => ({
              seq: Number(b.seq),
              bucketStart: b.bucket_start.toISOString(),
              sessionDate: b.session_date,
              open: new Decimal(b.open).toFixed(4),
              high: new Decimal(b.high).toFixed(4),
              low: new Decimal(b.low).toFixed(4),
              close: new Decimal(b.close).toFixed(4),
              direction: b.direction,
              isReversal: b.is_reversal,
            }));

            renkoResult = {
              brickPct: new Decimal(set.brick_pct).toFixed(4),
              priceSource: set.price_source,
              reversalBricks: set.reversal_bricks,
              brickSizeAbs: new Decimal(set.brick_size_abs).toFixed(4),
              anchorPrice: new Decimal(set.anchor_price).toFixed(4),
              revision: set.revision,
              bricks: sortedBricks,
              truncated: set.brick_count > sortedBricks.length,
            };
          }
        }

        // 5. Fetch Snapshot & 52-week statistics
        const warnings: string[] = [];
        let snapshotResult: {
          asOfBucket: string;
          rsi14?: string | null;
          adx14?: string | null;
          atr14?: string | null;
          pctFromHigh252?: string | null;
        } | null = null;

        let stats52wResult: {
          asOfDate: string;
          high252: string;
          low252: string;
          high52w?: string;
          low52w?: string;
          close: string;
          pctFromHigh: string;
          pctFromLow: string;
          sessionsUsed: number;
        } | null = null;

        const { rows: stat52Rows } = await c.query<{
          as_of_date: string;
          high_252: string;
          low_252: string;
          close: string;
          pct_from_high: string;
          pct_from_low: string;
          sessions_used: number;
        }>(
          `select to_char(as_of_date, 'YYYY-MM-DD') as as_of_date,
                  high_252::text, low_252::text, close::text,
                  pct_from_high::text, pct_from_low::text, sessions_used
             from md.instrument_stat_52w
            where instrument_id = $1
            order by as_of_date desc
            limit 1`,
          [instrumentId],
        );

        if (stat52Rows.length > 0) {
          const s = stat52Rows[0]!;
          stats52wResult = {
            asOfDate: s.as_of_date,
            high252: new Decimal(s.high_252).toFixed(4),
            low252: new Decimal(s.low_252).toFixed(4),
            high52w: new Decimal(s.high_252).toFixed(4),
            low52w: new Decimal(s.low_252).toFixed(4),
            close: new Decimal(s.close).toFixed(4),
            pctFromHigh: new Decimal(s.pct_from_high).toFixed(4),
            pctFromLow: new Decimal(s.pct_from_low).toFixed(4),
            sessionsUsed: s.sessions_used,
          };
        } else {
          warnings.push('STATS_52W_UNAVAILABLE');
        }

        const { rows: snapRows } = await c.query<{
          as_of_bucket: Date;
          rsi_14: string | null;
          adx_14: string | null;
          atr_14: string | null;
          pct_from_high_252: string | null;
        }>(
          `select as_of_bucket, rsi_14::text, adx_14::text, atr_14::text, pct_from_high_252::text
             from an.indicator_snapshot
            where instrument_id = $1 and timeframe = $2`,
          [instrumentId, timeframe],
        );

        if (snapRows.length > 0) {
          const snap = snapRows[0]!;
          snapshotResult = {
            asOfBucket: snap.as_of_bucket.toISOString(),
            rsi14: snap.rsi_14 !== null ? new Decimal(snap.rsi_14).toFixed(6) : null,
            adx14: snap.adx_14 !== null ? new Decimal(snap.adx_14).toFixed(6) : null,
            atr14: snap.atr_14 !== null ? new Decimal(snap.atr_14).toFixed(4) : null,
            pctFromHigh252:
              snap.pct_from_high_252 !== null ? new Decimal(snap.pct_from_high_252).toFixed(4) : null,
          };
        } else if (stats52wResult) {
          snapshotResult = {
            asOfBucket: bars.length > 0 ? bars[bars.length - 1]!.bucketStart : new Date().toISOString(),
            rsi14: null,
            adx14: null,
            atr14: null,
            pctFromHigh252: stats52wResult.pctFromHigh,
          };
        }

        // 6. Fetch Corporate Actions in range
        let corporateActions: Array<{
          id: string;
          actionType: string;
          exDate: string;
          cashAmount?: string | null;
          ratioFrom?: number | null;
          ratioTo?: number | null;
        }> = [];

        if (includeCorporateActions && bars.length > 0) {
          const minDate = bars[0]!.sessionDate;
          const maxDate = bars[bars.length - 1]!.sessionDate;

          const { rows: caRows } = await c.query<{
            id: string;
            action_type: string;
            ex_date: string;
            cash_amount: string | null;
            ratio_from: string | null;
            ratio_to: string | null;
          }>(
            `select id, action_type, to_char(ex_date, 'YYYY-MM-DD') as ex_date,
                    cash_amount::text, ratio_from::text, ratio_to::text
               from ref.corporate_action
              where instrument_id = $1
                and ex_date >= $2::date and ex_date <= $3::date
              order by ex_date asc`,
            [instrumentId, minDate, maxDate],
          );

          corporateActions = caRows.map((ca) => ({
            id: ca.id,
            actionType: ca.action_type,
            exDate: ca.ex_date,
            cashAmount: ca.cash_amount !== null ? new Decimal(ca.cash_amount).toFixed(4) : null,
            ratioFrom: ca.ratio_from !== null ? Number(ca.ratio_from) : null,
            ratioTo: ca.ratio_to !== null ? Number(ca.ratio_to) : null,
          }));
        }

        // 7. ETag and Caching (05 §7)
        const maxTs = Math.max(maxBarUpdated, maxIndicatorUpdated);
        const etag = `W/"${createHash('sha256')
          .update(`${maxTs}:${bars.length}:${adjustment}:${indicators.join(',')}`)
          .digest('hex')
          .slice(0, 16)}"`;

        reply.header('ETag', etag);
        reply.header(
          'Cache-Control',
          INTRADAY_TF.has(timeframe) ? 'private, max-age=30' : 'private, max-age=300',
        );

        const clientEtag = req.headers['if-none-match'];
        if (clientEtag && clientEtag === etag) {
          return reply.status(304).send();
        }

        const latestBar = bars[bars.length - 1];
        const asOfIso = latestBar ? latestBar.bucketStart : new Date().toISOString();

        return {
          instrument: {
            id: inst.id,
            symbol: inst.symbol,
            name: inst.name,
            exchangeCode: inst.exchange_code,
            instrumentType: inst.instrument_type,
            assetClass: inst.asset_class,
            tickSize: new Decimal(inst.tick_size).toFixed(4),
            pricePrecision: 2,
          },
          timeframe,
          adjustment,
          bars,
          indicators: indicatorSeriesResult,
          overlays: indicatorSeriesResult,
          renko: renkoResult,
          statistics52w: stats52wResult,
          snapshot: snapshotResult,
          corporateActions,
          meta: {
            asOf: asOfIso,
            timeframe,
            adjustment,
            barCount: bars.length,
            renkoTruncated: renkoResult?.truncated ?? false,
            warnings,
          },
        };
      });
    },
  );

  // ------------------------------------------------------------- GET /charts/:instrumentId/export
  app.get(
    '/api/v1/charts/:instrumentId/export',
    { config: { permission: 'chart:read' } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      let { instrumentId } = paramsSchema.parse(req.params);
      const q = (req.query ?? {}) as Record<string, unknown>;

      const rawTf = typeof q.timeframe === 'string' ? q.timeframe : '1D';
      if (!TIMEFRAMES.includes(rawTf as (typeof TIMEFRAMES)[number])) {
        throw new ApiError('VALIDATION_FAILED', `timeframe must be one of ${TIMEFRAMES.join(', ')}`);
      }
      const timeframe = rawTf;

      const from = typeof q.from === 'string' && q.from.length > 0 ? q.from : undefined;
      const to = typeof q.to === 'string' && q.to.length > 0 ? q.to : undefined;
      if (from && !isoDateRegex.test(from))
        throw new ApiError('VALIDATION_FAILED', 'from must be YYYY-MM-DD');
      if (to && !isoDateRegex.test(to)) throw new ApiError('VALIDATION_FAILED', 'to must be YYYY-MM-DD');
      checkRangeSpan(timeframe, from, to);

      return withClient(deps.pool, async (c) => {
        const isUuid = uuidRegex.test(instrumentId);
        const { rows: instRows } = await c.query<{ id: string; symbol: string }>(
          `select id, symbol from ref.instrument where ${isUuid ? 'id = $1::uuid' : 'upper(symbol) = upper($1)'}`,
          [instrumentId],
        );
        if (instRows.length === 0) {
          throw new ApiError('INSTRUMENT_NOT_FOUND', `Instrument not found: ${instrumentId}`);
        }
        const symbol = instRows[0]!.symbol;
        instrumentId = instRows[0]!.id;

        const params: unknown[] = [instrumentId, timeframe];
        let query = `
          select bucket_start, to_char(session_date, 'YYYY-MM-DD') as session_date,
                 open::text, high::text, low::text, close::text, volume::text,
                 turnover::text, quality_status
            from md.market_bar
           where instrument_id = $1 and timeframe = $2
        `;
        if (from) {
          params.push(from);
          query += ` and session_date >= $${params.length}::date`;
        }
        if (to) {
          params.push(to);
          query += ` and session_date <= $${params.length}::date`;
        }
        query += ` order by bucket_start asc`;

        const { rows: barRows } = await c.query<{
          bucket_start: Date;
          session_date: string;
          open: string;
          high: string;
          low: string;
          close: string;
          volume: string;
          turnover: string | null;
          quality_status: string;
        }>(query, params);

        const header = 'bucket_start,session_date,open,high,low,close,volume,turnover,quality_status\n';
        const lines = barRows.map((r) => {
          const bStart =
            timeframe === '1D' ? `${r.session_date}T00:00:00.000Z` : r.bucket_start.toISOString();
          return `${bStart},${r.session_date},${r.open},${r.high},${r.low},${r.close},${r.volume},${r.turnover ?? ''},${r.quality_status}`;
        });

        reply.type('text/csv; charset=utf-8');
        reply.header('Content-Disposition', `attachment; filename="${symbol}_${timeframe}.csv"`);
        return reply.send(header + lines.join('\n'));
      });
    },
  );
}
