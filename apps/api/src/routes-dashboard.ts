import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { ErrorCode } from '@tradesoft/contracts';
import { getDashboardSummary, getDashboardFreshness } from '@tradesoft/db';
import { ApiError, withClient, type ApiDeps } from './platform.ts';

// 05 §12.15–§12.16. The read-model is composed from the canonical daily snapshot, the indicator
// snapshot and the breadth snapshot. Nothing is invented: an absent component is returned as null or [].
const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
const uuid = z.string().uuid();

const asOfParam = z.string().regex(isoDateRegex, 'asOfDate must be YYYY-MM-DD').optional();

const dashboardQuery = z.object({
  exchange: z.string().trim().min(1).max(16).optional(),
  asOfDate: asOfParam,
  limitMovers: z.coerce.number().int().min(5).max(50).default(10),
});

const quotesQuery = z.object({
  exchange: z.string().trim().min(1).max(16).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  groupId: z.string().trim().min(1).optional(),
  sectorCode: z.string().trim().min(2).max(32).optional(),
  asOfDate: asOfParam,
});

const SCAN_PRESETS = [
  'FIFTY_TWO_WEEK_HIGH',
  'FIFTY_TWO_WEEK_LOW',
  'VOLUME_SPIKE',
  'VOLUME_SPIKE_5',
  'VOLUME_SPIKE_10',
  'VOLUME_SPIKE_20',
  'GOLDEN_CROSS',
  'DEATH_CROSS',
  'OPEN_EQ_LOW',
  'OPEN_EQ_HIGH',
  'MA_CROSS_UP',
  'MA_CROSS_DOWN',
] as const;
type ScanPreset = (typeof SCAN_PRESETS)[number];

const SCAN_PRESET_LABELS: Record<ScanPreset, string> = {
  FIFTY_TWO_WEEK_HIGH: '52-week high',
  FIFTY_TWO_WEEK_LOW: '52-week low',
  VOLUME_SPIKE: 'Volume spike',
  VOLUME_SPIKE_5: 'Volume spike (5-day)',
  VOLUME_SPIKE_10: 'Volume spike (10-day)',
  VOLUME_SPIKE_20: 'Volume spike (20-day)',
  GOLDEN_CROSS: 'Golden cross',
  DEATH_CROSS: 'Death cross',
  OPEN_EQ_LOW: 'Open = low',
  OPEN_EQ_HIGH: 'Open = high',
  MA_CROSS_UP: 'Moving-average cross up',
  MA_CROSS_DOWN: 'Moving-average cross down',
};

// Only 20/50/200 are computed and stored by the indicator pipeline (an.indicator_value), so the
// moving-average presets offer exactly those periods rather than silently matching nothing.
const MA_PERIODS = [20, 50, 200] as const;

const scanQuery = z
  .object({
    preset: z.enum(SCAN_PRESETS),
    groupId: z.string().trim().min(1).optional(),
    timeframe: z.enum(['15m', '60m', '75m', '1D', '1W', '1M']).default('1D'),
    limit: z.coerce.number().int().min(1).max(200).default(100),
    lookback: z.coerce
      .number()
      .int()
      .refine((v) => [5, 10, 20].includes(v), {
        message: 'lookback must be one of 5, 10, 20',
      })
      .default(20),
    volumeLookback: z.coerce
      .number()
      .int()
      .refine((v) => [5, 10, 20].includes(v), {
        message: 'volumeLookback must be one of 5, 10, 20',
      })
      .optional(),
    fast: z.coerce
      .number()
      .int()
      .refine((v) => MA_PERIODS.includes(v as (typeof MA_PERIODS)[number]), {
        message: 'fast must be one of 20, 50, 200',
      })
      .default(50),
    slow: z.coerce
      .number()
      .int()
      .refine((v) => MA_PERIODS.includes(v as (typeof MA_PERIODS)[number]), {
        message: 'slow must be one of 20, 50, 200',
      })
      .default(200),
  })
  .refine((q) => q.fast < q.slow, { message: 'fast must be smaller than slow', path: ['fast'] });

// Empty or trailing response fields are null/[]; every figure is a decimal string from Postgres.
const QUOTE_COLUMNS = `
  i.id::text                                           as "instrumentId",
  i.symbol,
  i.name,
  i.instrument_type                                    as "instrumentType",
  e.code                                               as "exchangeCode",
  to_char(s.session_date, 'YYYY-MM-DD')                as "sessionDate",
  s.close::text                                        as "close",
  s.prev_close::text                                   as "prevClose",
  case when s.prev_close is not null then (s.close - s.prev_close)::text end as "change",
  s.change_pct::text                                   as "changePct",
  s.volume::text                                       as "volume",
  s.turnover::text                                     as "turnover",
  ins.avg_volume_5::text                               as "avgVolume5",
  ins.avg_volume_10::text                              as "avgVolume10",
  ins.avg_volume_20::text                              as "avgVolume20",
  case
    when ins.avg_volume_20 is not null and ins.avg_volume_20 > 0
      then (s.volume / ins.avg_volume_20)::numeric(18, 4)::text
  end                                                  as "volumeSpikeRatio",
  coalesce(ins.pct_from_high_252, -100) >= -2          as "near52wHigh",
  ins.high_252::text                                   as "high52w",
  ins.low_252::text                                    as "low52w",
  ins.rsi_14::text                                     as "rsi14"
`;

// The sector is the membership active on the snapshot date, never today's membership applied backwards.
const sectorJoin = (dateExpression: string) => `
  left join lateral (
    select sec.code as "sectorCode", sec.name as "sectorName"
      from ref.instrument_sector_membership m
      join ref.sector sec on sec.id = m.sector_id
     where m.instrument_id = i.id
       and m.effective_from <= ${dateExpression}
       and (m.effective_to is null or m.effective_to > ${dateExpression})
     order by m.effective_from desc
     limit 1
  ) sec on true
`;

interface QuoteRow {
  instrumentId: string;
  symbol: string;
  name: string;
  instrumentType: string;
  exchangeCode: string;
  sessionDate: string;
  close: string;
  prevClose: string | null;
  change: string | null;
  changePct: string | null;
  volume: string;
  turnover: string | null;
  avgVolume5?: string | null;
  avgVolume10?: string | null;
  avgVolume20: string | null;
  volumeSpikeRatio: string | null;
  near52wHigh: boolean;
  high52w: string | null;
  low52w: string | null;
  rsi14: string | null;
  sectorCode?: string | null;
  sectorName?: string | null;
}

async function resolveExchange(c: PoolClient, code: string): Promise<{ id: string; code: string }> {
  const { rows } = await c.query<{ id: string; code: string }>(
    `select id::text as id, code from ref.exchange where upper(code) = upper($1)`,
    [code],
  );
  const row = rows[0];
  if (!row) throw new ApiError('VALIDATION_FAILED', `Unknown exchange: ${code}`);
  return row;
}

async function latestSnapshot(
  c: PoolClient,
  exchangeId: string,
  asOfDate?: string,
): Promise<{ asOfDate: string; computedAt: string | null }> {
  if (asOfDate) {
    const { rows } = await c.query<{ asOfDate: string; computedAt: Date | null }>(
      `select to_char($1::date, 'YYYY-MM-DD') as "asOfDate",
              max(s.computed_at) as "computedAt"
         from md.instrument_daily_snapshot s
         join ref.instrument i on i.id = s.instrument_id
        where s.session_date = $1::date and i.exchange_id = $2
        having count(*) > 0`,
      [asOfDate, exchangeId],
    );
    const row = rows[0];
    if (!row) throw new ApiError('VALIDATION_FAILED', `No completed market data for ${asOfDate}`);
    return { asOfDate: row.asOfDate, computedAt: row.computedAt ? row.computedAt.toISOString() : null };
  }

  const { rows } = await c.query<{ asOfDate: string | null; computedAt: Date | null }>(
    `select to_char(max(s.session_date), 'YYYY-MM-DD') as "asOfDate",
            max(s.computed_at) as "computedAt"
       from md.instrument_daily_snapshot s
       join ref.instrument i on i.id = s.instrument_id
      where i.exchange_id = $1`,
    [exchangeId],
  );
  const row = rows[0];
  if (!row?.asOfDate) {
    throw new ApiError(
      'SERVICE_UNAVAILABLE',
      'No EOD snapshot is available yet. Import and process a market data batch first.',
    );
  }
  return { asOfDate: row.asOfDate, computedAt: row.computedAt ? row.computedAt.toISOString() : null };
}

async function resolveGroupId(c: PoolClient, value: string): Promise<string> {
  if (uuid.safeParse(value).success) return value;
  const { rows } = await c.query<{ id: string }>(
    `select id::text as id from ref.market_group where code = $1`,
    [value],
  );
  if (!rows[0]) throw new ApiError('VALIDATION_FAILED', `Unknown group: ${value}`);
  return rows[0].id;
}

export function registerDashboardRoutes(app: FastifyInstance, deps: ApiDeps): void {
  const { pool } = deps;

  // ------------------------------------------------------------- GET /dashboard (05 §12.15)
  app.get('/api/v1/dashboard', { config: { permission: 'dashboard:read' } }, async (req) => {
    const q = dashboardQuery.parse(req.query ?? {});

    return withClient(pool, async (c) => {
      try {
        return await getDashboardSummary(c, {
          exchange: q.exchange,
          asOfDate: q.asOfDate,
          limitMovers: q.limitMovers,
        });
      } catch (err: unknown) {
        if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
          const de = err as { code: string; message: string };
          throw new ApiError(de.code as ErrorCode, de.message);
        }
        throw err;
      }
    });
  });

  // ------------------------------------------------------------- GET /dashboard/freshness (05 §12.16)
  app.get('/api/v1/dashboard/freshness', { config: { permission: 'dashboard:read' } }, async () =>
    withClient(pool, async (c) => getDashboardFreshness(c)),
  );

  // ------------------------------------------------------------- GET /market/quotes (05 D-05-16 cap 200)
  app.get('/api/v1/market/quotes', { config: { permission: 'instrument:read' } }, async (req) => {
    const q = quotesQuery.parse(req.query ?? {});

    return withClient(pool, async (c) => {
      const exchange = await resolveExchange(c, q.exchange ?? 'NSE');
      const latest = await latestSnapshot(c, exchange.id, q.asOfDate);
      const asOf = latest.asOfDate;

      const params: unknown[] = [asOf, exchange.id, q.limit];
      const clauses = [
        `s.session_date = $1::date`,
        `e.id = $2`,
        `i.status = 'ACTIVE'`,
        `i.instrument_type in ('EQUITY', 'ETF')`,
        `s.volume > 0`,
      ];

      if (q.groupId) {
        const groupId = await resolveGroupId(c, q.groupId);
        params.push(groupId);
        clauses.push(`exists (
          select 1 from ref.market_group_member m
           where m.group_id = $${params.length}::uuid
             and m.instrument_id = i.id
             and m.added_on <= $1::date
             and (m.removed_on is null or m.removed_on > $1::date)
        )`);
      }
      if (q.sectorCode) {
        params.push(q.sectorCode);
        clauses.push(`sec."sectorCode" = $${params.length}`);
      }

      const { rows } = await c.query<QuoteRow>(
        `select ${QUOTE_COLUMNS}, sec."sectorCode", sec."sectorName"
           from md.instrument_daily_snapshot s
           join ref.instrument i on i.id = s.instrument_id
           join ref.exchange e on e.id = i.exchange_id
           left join an.indicator_snapshot ins
             on ins.instrument_id = i.id and ins.timeframe = '1D'
           ${sectorJoin('$1::date')}
          where ${clauses.join(' and ')}
          order by s.volume desc, i.symbol
          limit $3`,
        params,
      );

      return { asOfDate: asOf, computedAt: latest.computedAt, items: rows };
    });
  });

  // ------------------------------------------------------------- GET /scanners/run
  // A synchronous preset scan over stored bars and indicator snapshots. It never persists a run row, so
  // the response carries its own asOf and runAt; the UI must present it as of that session, never "live".
  app.get('/api/v1/scanners/run', { config: { permission: 'scanner:read' } }, async (req) => {
    const q = scanQuery.parse(req.query ?? {});
    const preset = q.preset;
    const runAt = new Date().toISOString();

    return withClient(pool, async (c) => {
      const params: unknown[] = [q.timeframe];
      let groupClause = '';
      if (q.groupId) {
        const groupId = await resolveGroupId(c, q.groupId);
        params.push(groupId);
        groupClause = `and exists (
          select 1 from ref.market_group_member m
           where m.group_id = $${params.length}::uuid
             and m.instrument_id = i.id
             and m.added_on <= latest.d
             and (m.removed_on is null or m.removed_on > latest.d)
        )`;
      }

      const universeCte = `
        with latest as (
          select max(b.session_date) as d
            from md.market_bar b
           where b.timeframe = $1 and b.is_partial = false and b.quality_status <> 'QUARANTINED'
        ),
        universe as (
          select i.id, i.symbol, i.name, e.code as exchange_code
            from ref.instrument i
            join ref.exchange e on e.id = i.exchange_id
            cross join latest
           where latest.d is not null
             and i.status = 'ACTIVE'
             and i.instrument_type in ('EQUITY', 'ETF')
             ${groupClause}
        )`;

      const { rows: universeRows } = await c.query<{ count: number }>(
        `${universeCte} select count(*)::int as count from universe`,
        params,
      );
      const universeCount = universeRows[0]?.count ?? 0;

      const { rows: asOfRows } = await c.query<{ asOfDate: string | null }>(
        `${universeCte} select to_char(latest.d, 'YYYY-MM-DD') as "asOfDate" from latest`,
        params,
      );
      const asOfDate = asOfRows[0]?.asOfDate ?? null;

      // The MA presets read an.indicator_value, whose newest bucket must belong to the same session as
      // the bars being scanned. A stale indicator layer yields no rows and reports its own bucket.
      let indicatorAsOf: string | null = null;
      let maBoundary: string | null = null;
      if (preset === 'MA_CROSS_UP' || preset === 'MA_CROSS_DOWN') {
        const { rows: indRows } = await c.query<{ bucket: string | null; day: string | null }>(
          `select max(bucket_start)::text as bucket,
                  to_char(max(bucket_start), 'YYYY-MM-DD') as day
             from an.indicator_value
            where timeframe = $1`,
          [q.timeframe],
        );
        const bucket = indRows[0]?.bucket ?? null;
        const day = indRows[0]?.day ?? null;
        if (bucket && asOfDate && day === asOfDate) {
          maBoundary = bucket;
          indicatorAsOf = day;
        }
      }

      const scanParams = [...params, q.limit];
      const limitRef = `$${scanParams.length}`;

      let extraJoins = '';
      let condition: string;
      let orderBy = 's.change_pct desc nulls last, u.symbol';
      let signal: string;

      switch (preset) {
        case 'FIFTY_TWO_WEEK_HIGH':
          condition = 'ins.high_252 is not null and s.close >= ins.high_252';
          signal = 'Close at or above the 252-session high';
          break;
        case 'FIFTY_TWO_WEEK_LOW':
          condition = 'ins.low_252 is not null and s.close <= ins.low_252';
          signal = 'Close at or below the 252-session low';
          orderBy = 's.change_pct asc nulls last, u.symbol';
          break;
        case 'VOLUME_SPIKE':
        case 'VOLUME_SPIKE_5':
        case 'VOLUME_SPIKE_10':
        case 'VOLUME_SPIKE_20': {
          const effectiveLookback =
            preset === 'VOLUME_SPIKE_5'
              ? 5
              : preset === 'VOLUME_SPIKE_10'
                ? 10
                : preset === 'VOLUME_SPIKE_20'
                  ? 20
                  : (q.volumeLookback ?? q.lookback ?? 20);
          const volCol =
            effectiveLookback === 5
              ? 'avg_volume_5'
              : effectiveLookback === 10
                ? 'avg_volume_10'
                : 'avg_volume_20';
          condition = `ins.${volCol} is not null and ins.${volCol} > 0
                       and s.volume >= 2 * ins.${volCol}`;
          signal = `Volume at least 2× the ${effectiveLookback}-session average`;
          orderBy = `(s.volume / ins.${volCol}) desc nulls last, u.symbol`;
          break;
        }
        case 'GOLDEN_CROSS':
          condition = `ins.sma_50 is not null and ins.sma_200 is not null
                       and ins.prev_sma_50 is not null and ins.prev_sma_200 is not null
                       and ins.sma_50 > ins.sma_200 and ins.prev_sma_50 <= ins.prev_sma_200`;
          signal = 'SMA 50 crossed above SMA 200';
          break;
        case 'DEATH_CROSS':
          condition = `ins.sma_50 is not null and ins.sma_200 is not null
                       and ins.prev_sma_50 is not null and ins.prev_sma_200 is not null
                       and ins.sma_50 < ins.sma_200 and ins.prev_sma_50 >= ins.prev_sma_200`;
          signal = 'SMA 50 crossed below SMA 200';
          orderBy = 's.change_pct asc nulls last, u.symbol';
          break;
        case 'OPEN_EQ_LOW':
        case 'OPEN_EQ_HIGH':
          extraJoins = `join lateral (
                          select b.open, b.low, b.high
                            from md.market_bar b
                           where b.instrument_id = u.id
                             and b.timeframe = $1
                             and b.session_date = latest.d
                             and b.is_partial = false
                             and b.quality_status <> 'QUARANTINED'
                           order by b.bucket_start desc
                           limit 1
                        ) b on true`;
          condition = preset === 'OPEN_EQ_LOW' ? 'b.open = b.low' : 'b.open = b.high';
          signal =
            preset === 'OPEN_EQ_LOW'
              ? `Open equals low on ${q.timeframe} timeframe`
              : `Open equals high on ${q.timeframe} timeframe`;
          orderBy =
            preset === 'OPEN_EQ_LOW'
              ? 's.change_pct asc nulls last, u.symbol'
              : 's.change_pct desc nulls last, u.symbol';
          break;
        case 'MA_CROSS_UP':
        case 'MA_CROSS_DOWN': {
          scanParams.push(`SMA_${q.fast}`, `SMA_${q.slow}`);
          const fastRef = `$${scanParams.length - 1}`;
          const slowRef = `$${scanParams.length}`;
          scanParams.push(maBoundary);
          const boundaryRef = `$${scanParams.length}`;
          extraJoins = `
            join lateral (
              select (array_agg(v order by bucket_start desc))[1] as f_now,
                     (array_agg(v order by bucket_start desc))[2] as f_prev
                from (
                  select distinct on (bucket_start) bucket_start, value as v
                    from an.indicator_value
                   where instrument_id = u.id and timeframe = $1 and indicator_code = ${fastRef}
                     and (${boundaryRef}::timestamptz is null or bucket_start <= ${boundaryRef}::timestamptz)
                   order by bucket_start desc, computed_at desc
                   limit 2
                ) x
            ) f on true
            join lateral (
              select (array_agg(v order by bucket_start desc))[1] as s_now,
                     (array_agg(v order by bucket_start desc))[2] as s_prev
                from (
                  select distinct on (bucket_start) bucket_start, value as v
                    from an.indicator_value
                   where instrument_id = u.id and timeframe = $1 and indicator_code = ${slowRef}
                     and (${boundaryRef}::timestamptz is null or bucket_start <= ${boundaryRef}::timestamptz)
                   order by bucket_start desc, computed_at desc
                   limit 2
                ) x
            ) sl on true`;
          condition =
            preset === 'MA_CROSS_UP'
              ? `f.f_prev is not null and sl.s_prev is not null
                 and f.f_prev <= sl.s_prev and f.f_now > sl.s_now`
              : `f.f_prev is not null and sl.s_prev is not null
                 and f.f_prev >= sl.s_prev and f.f_now < sl.s_now`;
          signal = `SMA ${q.fast} crossed ${preset === 'MA_CROSS_UP' ? 'above' : 'below'} SMA ${q.slow}`;
          break;
        }
      }

      const { rows } = await c.query<QuoteRow>(
        `${universeCte}
         select ${QUOTE_COLUMNS}, sec."sectorCode", sec."sectorName"
           from universe u
           cross join latest
           join md.instrument_daily_snapshot s
             on s.instrument_id = u.id and s.session_date = latest.d
           join ref.instrument i on i.id = u.id
           join ref.exchange e on e.id = i.exchange_id
           left join an.indicator_snapshot ins
             on ins.instrument_id = u.id and ins.timeframe = $1 and ins.session_date = latest.d
           ${sectorJoin('latest.d')}
           ${extraJoins}
          where ${condition}
          order by ${orderBy}
          limit ${limitRef}`,
        scanParams,
      );

      return {
        preset,
        label: SCAN_PRESET_LABELS[preset],
        signal,
        timeframe: q.timeframe,
        groupId: q.groupId ?? null,
        asOfDate,
        indicatorAsOf,
        runAt,
        universeCount,
        matchedCount: rows.length,
        items: rows,
      };
    });
  });
}
