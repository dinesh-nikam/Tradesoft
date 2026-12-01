import type pg from 'pg';
import { DomainError } from '@tradesoft/domain';
import type {
  DashboardBenchmark,
  DashboardFreshnessResponse,
  DashboardMover,
  DashboardResponse,
} from '@tradesoft/contracts';
import { getSectorPerformance } from './breadth.ts';

export interface DashboardSummaryOptions {
  exchange?: string | undefined;
  asOfDate?: string | undefined;
  limitMovers?: number | undefined;
}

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
  avgVolume20: string | null;
  volumeSpikeRatio: string | null;
  near52wHigh: boolean;
  high52w: string | null;
  low52w: string | null;
  rsi14: string | null;
  sectorCode?: string | null;
  sectorName?: string | null;
}

export async function resolveExchange(c: pg.ClientBase, code: string): Promise<{ id: string; code: string }> {
  const { rows } = await c.query<{ id: string; code: string }>(
    `select id::text as id, code from ref.exchange where upper(code) = upper($1)`,
    [code],
  );
  const row = rows[0];
  if (!row) {
    throw new DomainError('VALIDATION_FAILED', `Unknown exchange: ${code}`);
  }
  return row;
}

export async function latestSnapshot(
  c: pg.ClientBase,
  exchangeId: string,
  asOfDate?: string | undefined,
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
    if (!row) {
      throw new DomainError('VALIDATION_FAILED', `No completed market data for ${asOfDate}`);
    }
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
    throw new DomainError(
      'SERVICE_UNAVAILABLE',
      'No EOD snapshot is available yet. Import and process a market data batch first.',
    );
  }
  return { asOfDate: row.asOfDate, computedAt: row.computedAt ? row.computedAt.toISOString() : null };
}

async function quoteRows(
  c: pg.ClientBase,
  exchangeId: string,
  asOfDate: string,
  limit: number,
  orderBy: string,
): Promise<QuoteRow[]> {
  const { rows } = await c.query<QuoteRow>(
    `select ${QUOTE_COLUMNS}, sec."sectorCode", sec."sectorName"
       from md.instrument_daily_snapshot s
       join ref.instrument i on i.id = s.instrument_id
       join ref.exchange e on e.id = i.exchange_id
       left join an.indicator_snapshot ins
         on ins.instrument_id = i.id and ins.timeframe = '1D'
       ${sectorJoin('$1::date')}
      where s.session_date = $1::date
        and e.id = $2
        and i.status = 'ACTIVE'
        and i.instrument_type in ('EQUITY', 'ETF')
        and s.volume > 0
      order by ${orderBy}
      limit $3`,
    [asOfDate, exchangeId, limit],
  );
  return rows;
}

/**
 * 08 §4 Phase 13 Deliverable: summary(date) read model.
 * Answers "what did the market do today" entirely from precomputed aggregates (ADR-008).
 * Carries one asOfDate across all widgets (05 Q-05-02).
 */
export async function summary(
  c: pg.ClientBase,
  date?: string | undefined,
  opts?: { exchange?: string | undefined; limitMovers?: number | undefined } | undefined,
): Promise<DashboardResponse> {
  const exchangeCode = opts?.exchange ?? 'NSE';
  const limitMovers = opts?.limitMovers ?? 10;
  const exchange = await resolveExchange(c, exchangeCode);
  const latest = await latestSnapshot(c, exchange.id, date);
  const asOf = latest.asOfDate;

  const benchmarks = await c.query<QuoteRow>(
    `select ${QUOTE_COLUMNS}
       from md.instrument_daily_snapshot s
       join ref.instrument i on i.id = s.instrument_id
       join ref.exchange e on e.id = i.exchange_id
       left join an.indicator_snapshot ins
         on ins.instrument_id = i.id and ins.timeframe = '1D'
      where s.session_date = $1::date
        and e.id = $2
        and i.status = 'ACTIVE'
        and i.instrument_type = 'INDEX'
      order by i.symbol
      limit 12`,
    [asOf, exchange.id],
  );

  const gainers = await quoteRows(
    c,
    exchange.id,
    asOf,
    limitMovers,
    's.change_pct desc nulls last, i.symbol asc',
  );
  const losers = await quoteRows(
    c,
    exchange.id,
    asOf,
    limitMovers,
    's.change_pct asc nulls last, i.symbol asc',
  );
  const volumeLeaders = await quoteRows(c, exchange.id, asOf, limitMovers, 's.volume desc, i.symbol asc');

  const sectorPerformance = await getSectorPerformance(c, asOf);

  const { rows: breadthRows } = await c.query<{
    groupCode: string;
    brickPct: string;
    positivePct: string;
    sma5PositivePct: string | null;
  }>(
    `select g.code as "groupCode",
            b.brick_pct::text as "brickPct",
            b.positive_pct::text as "positivePct",
            b.sma5_positive_pct::text as "sma5PositivePct"
       from an.breadth_snapshot b
       join ref.market_group g on g.id = b.group_id
      where b.timeframe = '1D' and b.brick_pct = 1
      order by (g.code = 'NIFTY500') desc, b.session_date desc
      limit 1`,
  );

  const { rows: freshnessRows } = await c.query<{
    hasBars: boolean;
    isComplete: boolean;
    lastBatchCompletedAt: Date | null;
  }>(
    `select
       exists (select 1 from md.market_bar b
                where b.session_date = $1::date and b.timeframe = '1D') as "hasBars",
       not exists (select 1 from md.market_bar b
                    where b.session_date = $1::date and b.timeframe = '1D'
                      and (b.is_partial or b.quality_status = 'QUARANTINED')) as "isComplete",
       (select max(ib.completed_at) from md.import_batch ib
         where ib.status = 'COMPLETED' and ib.exchange_id = $2) as "lastBatchCompletedAt"`,
    [asOf, exchange.id],
  );
  const freshness = freshnessRows[0];

  const { rows: countRows } = await c.query<{
    instruments: number;
    activeInstruments: number;
    exchanges: number;
  }>(
    `select count(*)::int as instruments,
            count(*) filter (where status = 'ACTIVE')::int as "activeInstruments",
            (select count(*)::int from ref.exchange) as exchanges
       from ref.instrument`,
  );

  const toMover = (r: QuoteRow): DashboardMover =>
    ({
      instrumentId: r.instrumentId,
      symbol: r.symbol,
      name: r.name,
      close: r.close,
      changePct: r.changePct,
      volume: r.volume,
      avgVolume20: r.avgVolume20,
      volumeSpikeRatio: r.volumeSpikeRatio,
      near52wHigh: r.near52wHigh,
    }) as unknown as DashboardMover;

  const res: DashboardResponse = {
    asOfDate: asOf,
    exchange: exchange.code,
    freshness: {
      isComplete: Boolean(freshness?.hasBars && freshness.isComplete),
      lastBatchCompletedAt: freshness?.lastBatchCompletedAt
        ? freshness.lastBatchCompletedAt.toISOString()
        : null,
      computedAt: latest.computedAt,
    },
    counts: countRows[0] ?? { instruments: 0, activeInstruments: 0, exchanges: 0 },
    benchmarks: benchmarks.rows.map(
      (r): DashboardBenchmark =>
        ({
          instrumentId: r.instrumentId,
          symbol: r.symbol,
          close: r.close,
          change: r.change,
          changePct: r.changePct,
          high52w: r.high52w,
          low52w: r.low52w,
          turnover: r.turnover,
        }) as unknown as DashboardBenchmark,
    ),
    sectorPerformance: sectorPerformance.items as unknown as DashboardResponse['sectorPerformance'],
    topGainers: gainers.map(toMover),
    topLosers: losers.map(toMover),
    topVolume: volumeLeaders.map(toMover),
    breadthSummary: breadthRows[0]
      ? ({
          groupCode: breadthRows[0].groupCode,
          brickPct: Number(breadthRows[0].brickPct).toFixed(4),
          positivePct: breadthRows[0].positivePct,
          sma5PositivePct: breadthRows[0].sma5PositivePct,
        } as unknown as DashboardResponse['breadthSummary'])
      : null,
  };
  return res;
}

export async function getDashboardSummary(
  c: pg.ClientBase,
  options?: DashboardSummaryOptions | undefined,
): Promise<DashboardResponse> {
  return summary(c, options?.asOfDate, {
    exchange: options?.exchange,
    limitMovers: options?.limitMovers,
  });
}

export async function getDashboardFreshness(c: pg.ClientBase): Promise<DashboardFreshnessResponse> {
  const { rows } = await c.query<{
    exchange: string;
    latestBucket: Date | null;
    updatedAt: Date | null;
  }>(
    `select e.code as exchange,
            max(s.session_date)::timestamptz as "latestBucket",
            max(s.computed_at) as "updatedAt"
       from ref.exchange e
       left join ref.instrument i on i.exchange_id = e.id
       left join md.instrument_daily_snapshot s on s.instrument_id = i.id
      group by e.code
      order by e.code`,
  );

  return {
    asOf: new Date().toISOString(),
    freshness: rows.map((r) => ({
      exchange: r.exchange,
      timeframe: '1D',
      latestBucket: r.latestBucket ? r.latestBucket.toISOString() : null,
      isComplete: r.latestBucket !== null,
      updatedAt: (r.updatedAt ?? new Date()).toISOString(),
    })),
  };
}
