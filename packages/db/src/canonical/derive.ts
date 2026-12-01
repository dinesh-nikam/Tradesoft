import type pg from 'pg';
import {
  Decimal,
  computeIntradayBuckets,
  bucketForIntraday,
  higherTimeframeKey,
  aggregateBars,
  type IntradayTimeframe,
  type HigherTimeframe,
  type SourceBar,
  type SessionWindow,
} from '@tradesoft/engines';

export interface DeriveOptions {
  batchId?: string | undefined;
  instrumentIds?: string[] | undefined;
  sessionDates?: string[] | undefined;
  timeframes?: string[] | undefined;
}

export interface DeriveResult {
  derivedBarsWritten: number;
  instrumentsProcessed: number;
}

interface PendingDerivedBar {
  instrument_id: string;
  timeframe: string;
  session_date: string;
  bucket_start: Date;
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
}

const INTRADAY_TARGETS: IntradayTimeframe[] = ['60m', '75m', '120m', '240m'];
const HIGHER_TARGETS: HigherTimeframe[] = ['1W', '1M', '3M', '1Y'];

async function flushDerivedBars(client: pg.ClientBase | pg.Pool, bars: PendingDerivedBar[]): Promise<number> {
  if (bars.length === 0) return 0;
  const count = bars.length;

  const instrumentIds: string[] = [];
  const timeframes: string[] = [];
  const sessionDates: string[] = [];
  const bucketStarts: Date[] = [];
  const opens: string[] = [];
  const highs: string[] = [];
  const lows: string[] = [];
  const closes: string[] = [];
  const volumes: string[] = [];
  const turnovers: (string | null)[] = [];
  const deliveryVolumes: (string | null)[] = [];
  const deliveryPcts: (string | null)[] = [];
  const openInterests: (string | null)[] = [];
  const isPartials: boolean[] = [];
  const qualityStatuses: string[] = [];

  for (const b of bars) {
    instrumentIds.push(b.instrument_id);
    timeframes.push(b.timeframe);
    sessionDates.push(b.session_date);
    bucketStarts.push(b.bucket_start);
    opens.push(b.open);
    highs.push(b.high);
    lows.push(b.low);
    closes.push(b.close);
    volumes.push(b.volume);
    turnovers.push(b.turnover);
    deliveryVolumes.push(b.delivery_volume);
    deliveryPcts.push(b.delivery_pct);
    openInterests.push(b.open_interest);
    isPartials.push(b.is_partial);
    qualityStatuses.push(b.quality_status);
  }

  await client.query(
    `insert into md.market_bar (
       instrument_id, timeframe, session_date, bucket_start,
       open, high, low, close, volume, turnover, delivery_volume, delivery_pct,
       open_interest, is_partial, quality_status, import_batch_id, updated_at
     )
     select u.instrument_id, u.timeframe, u.session_date, u.bucket_start,
            u.open, u.high, u.low, u.close, u.volume, u.turnover, u.delivery_volume, u.delivery_pct,
            u.open_interest, u.is_partial, u.quality_status, null::uuid, now()
       from unnest(
         $1::uuid[],
         $2::text[],
         $3::date[],
         $4::timestamptz[],
         $5::numeric[],
         $6::numeric[],
         $7::numeric[],
         $8::numeric[],
         $9::bigint[],
         $10::numeric[],
         $11::bigint[],
         $12::numeric[],
         $13::bigint[],
         $14::boolean[],
         $15::text[]
       ) as u(
         instrument_id, timeframe, session_date, bucket_start,
         open, high, low, close, volume, turnover, delivery_volume, delivery_pct,
         open_interest, is_partial, quality_status
       )
     on conflict (instrument_id, timeframe, bucket_start)
     do update set
       open = excluded.open,
       high = excluded.high,
       low = excluded.low,
       close = excluded.close,
       volume = excluded.volume,
       turnover = excluded.turnover,
       delivery_volume = excluded.delivery_volume,
       delivery_pct = excluded.delivery_pct,
       open_interest = excluded.open_interest,
       is_partial = excluded.is_partial,
       quality_status = excluded.quality_status,
       import_batch_id = null,
       updated_at = now()`,
    [
      instrumentIds,
      timeframes,
      sessionDates,
      bucketStarts,
      opens,
      highs,
      lows,
      closes,
      volumes,
      turnovers,
      deliveryVolumes,
      deliveryPcts,
      openInterests,
      isPartials,
      qualityStatuses,
    ],
  );

  bars.length = 0;
  return count;
}

/**
 * Derive 60m, 75m, 120m, 240m bars from authoritative 15m bars (04 §2.1–§2.4).
 * INV-D1: All derived bars have import_batch_id = null.
 */
export async function deriveIntradayTimeframes(
  client: pg.ClientBase | pg.Pool,
  options: DeriveOptions = {},
): Promise<DeriveResult> {
  const targetTfs = (options.timeframes?.filter((t): t is IntradayTimeframe =>
    INTRADAY_TARGETS.includes(t as IntradayTimeframe),
  ) ?? INTRADAY_TARGETS) as IntradayTimeframe[];

  if (targetTfs.length === 0) return { derivedBarsWritten: 0, instrumentsProcessed: 0 };

  // Identify instruments to process
  let instQuery = `
    select distinct b.instrument_id, i.exchange_id
      from md.market_bar b
      join ref.instrument i on i.id = b.instrument_id
     where b.timeframe = '15m'
  `;
  const params: unknown[] = [];
  if (options.batchId) {
    params.push(options.batchId);
    instQuery += ` and b.import_batch_id = $${params.length}`;
  }
  if (options.instrumentIds && options.instrumentIds.length > 0) {
    params.push(options.instrumentIds);
    instQuery += ` and b.instrument_id = any($${params.length})`;
  }
  if (options.sessionDates && options.sessionDates.length > 0) {
    params.push(options.sessionDates);
    instQuery += ` and b.session_date = any($${params.length}::date[])`;
  }

  const { rows: instruments } = await client.query<{
    instrument_id: string;
    exchange_id: string;
  }>(instQuery, params);

  if (instruments.length === 0) return { derivedBarsWritten: 0, instrumentsProcessed: 0 };

  // Pre-fetch all trading calendar windows once
  const { rows: calRows } = await client.query<{
    exchange_id: string;
    calendar_date: string;
    session_open_at: Date;
    session_close_at: Date;
  }>(
    `select exchange_id, to_char(calendar_date, 'YYYY-MM-DD') as calendar_date,
            session_open_at, session_close_at
       from ref.trading_calendar
      where is_trading_day = true`,
  );
  const calendarMap = new Map<string, SessionWindow>();
  for (const c of calRows) {
    calendarMap.set(`${c.exchange_id}:${c.calendar_date}`, {
      sessionOpenAt: c.session_open_at,
      sessionCloseAt: c.session_close_at,
      sessionDate: c.calendar_date,
    });
  }

  let totalWritten = 0;
  const pendingBars: PendingDerivedBar[] = [];

  for (const item of instruments) {
    // Advisory lock per instrument to serialise concurrent derivations
    await client.query(`select pg_advisory_xact_lock(hashtext($1))`, [
      `tradesoft:derive:${item.instrument_id}`,
    ]);

    // Load source 15m bars for this instrument
    let barQuery = `
      select bucket_start, to_char(session_date, 'YYYY-MM-DD') as session_date,
             open::text, high::text, low::text, close::text, volume::text,
             turnover::text, delivery_volume::text, open_interest::text,
             is_partial, quality_status
        from md.market_bar
       where instrument_id = $1 and timeframe = '15m'
    `;
    const barParams: unknown[] = [item.instrument_id];
    if (options.batchId) {
      barParams.push(options.batchId);
      barQuery += ` and import_batch_id = $${barParams.length}`;
    }
    if (options.sessionDates && options.sessionDates.length > 0) {
      barParams.push(options.sessionDates);
      barQuery += ` and session_date = any($${barParams.length}::date[])`;
    }
    barQuery += ` order by bucket_start asc`;

    const { rows: rawBars } = await client.query<{
      bucket_start: Date;
      session_date: string;
      open: string;
      high: string;
      low: string;
      close: string;
      volume: string;
      turnover: string | null;
      delivery_volume: string | null;
      open_interest: string | null;
      is_partial: boolean;
      quality_status: 'VALIDATED' | 'CORRECTED' | 'SUSPECT' | 'QUARANTINED';
    }>(barQuery, barParams);

    if (rawBars.length === 0) continue;

    // Group source bars by session_date
    const sessionGroups = new Map<string, SourceBar[]>();
    for (const r of rawBars) {
      let g = sessionGroups.get(r.session_date);
      if (!g) {
        g = [];
        sessionGroups.set(r.session_date, g);
      }
      g.push({
        bucketStart: r.bucket_start,
        sessionDate: r.session_date,
        open: new Decimal(r.open),
        high: new Decimal(r.high),
        low: new Decimal(r.low),
        close: new Decimal(r.close),
        volume: BigInt(r.volume),
        turnover: r.turnover !== null ? new Decimal(r.turnover) : null,
        deliveryVolume: r.delivery_volume !== null ? BigInt(r.delivery_volume) : null,
        openInterest: r.open_interest !== null ? BigInt(r.open_interest) : null,
        isPartial: r.is_partial,
        qualityStatus: r.quality_status,
      });
    }

    for (const [sDate, sBars] of sessionGroups) {
      const sessionWin = calendarMap.get(`${item.exchange_id}:${sDate}`);
      if (!sessionWin) continue;

      for (const tf of targetTfs) {
        const buckets = computeIntradayBuckets(sessionWin, tf);
        for (const bucket of buckets) {
          const contributingBars = sBars.filter((b) => {
            const mapped = bucketForIntraday(b.bucketStart, sessionWin, tf);
            return mapped !== null && mapped.index === bucket.index;
          });

          if (contributingBars.length === 0) continue;

          const agg = aggregateBars(contributingBars, bucket.bucketStart, sDate, bucket.isPartial);
          if (!agg) continue;

          pendingBars.push({
            instrument_id: item.instrument_id,
            timeframe: tf,
            session_date: agg.sessionDate,
            bucket_start: agg.bucketStart,
            open: agg.open.toFixed(4),
            high: agg.high.toFixed(4),
            low: agg.low.toFixed(4),
            close: agg.close.toFixed(4),
            volume: agg.volume.toString(),
            turnover: agg.turnover !== null ? agg.turnover.toFixed(4) : null,
            delivery_volume: agg.deliveryVolume !== null ? agg.deliveryVolume.toString() : null,
            delivery_pct: agg.deliveryPct !== null ? agg.deliveryPct.toFixed(4) : null,
            open_interest: agg.openInterest !== null ? agg.openInterest.toString() : null,
            is_partial: agg.isPartial,
            quality_status: agg.qualityStatus,
          });

          if (pendingBars.length >= 5000) {
            totalWritten += await flushDerivedBars(client, pendingBars);
          }
        }
      }
    }
  }

  if (pendingBars.length > 0) {
    totalWritten += await flushDerivedBars(client, pendingBars);
  }

  return {
    derivedBarsWritten: totalWritten,
    instrumentsProcessed: instruments.length,
  };
}

/**
 * Derive 1W, 1M, 3M, 1Y bars from authoritative 1D bars (04 §2.5, §2.6).
 * INV-D1: import_batch_id is null.
 * INV-D2: daily bars are never derived from intraday bars.
 */
export async function deriveHigherTimeframes(
  client: pg.ClientBase | pg.Pool,
  options: DeriveOptions = {},
): Promise<DeriveResult> {
  const targetTfs = (options.timeframes?.filter((t): t is HigherTimeframe =>
    HIGHER_TARGETS.includes(t as HigherTimeframe),
  ) ?? HIGHER_TARGETS) as HigherTimeframe[];

  if (targetTfs.length === 0) return { derivedBarsWritten: 0, instrumentsProcessed: 0 };

  // Identify instruments to process
  let instQuery = `
    select distinct b.instrument_id, i.exchange_id
      from md.market_bar b
      join ref.instrument i on i.id = b.instrument_id
     where b.timeframe = '1D'
  `;
  const params: unknown[] = [];
  if (options.batchId) {
    params.push(options.batchId);
    instQuery += ` and b.import_batch_id = $${params.length}`;
  }
  if (options.instrumentIds && options.instrumentIds.length > 0) {
    params.push(options.instrumentIds);
    instQuery += ` and b.instrument_id = any($${params.length})`;
  }

  const { rows: instruments } = await client.query<{
    instrument_id: string;
    exchange_id: string;
  }>(instQuery, params);

  if (instruments.length === 0) return { derivedBarsWritten: 0, instrumentsProcessed: 0 };

  // Pre-fetch all calendar rows for all exchanges
  const { rows: calRows } = await client.query<{
    exchange_id: string;
    session_date: string;
    session_open_at: Date;
    session_close_at: Date;
  }>(
    `select exchange_id, to_char(calendar_date, 'YYYY-MM-DD') as session_date,
            session_open_at, session_close_at
       from ref.trading_calendar
      where is_trading_day = true
      order by calendar_date asc`,
  );

  const calMap = new Map<string, { sessionOpenAt: Date; sessionCloseAt: Date }>();
  const calGroupsByExchange = new Map<string, Map<HigherTimeframe, Map<string, string[]>>>();

  for (const c of calRows) {
    calMap.set(`${c.exchange_id}:${c.session_date}`, {
      sessionOpenAt: c.session_open_at,
      sessionCloseAt: c.session_close_at,
    });

    let exTfMap = calGroupsByExchange.get(c.exchange_id);
    if (!exTfMap) {
      exTfMap = new Map();
      calGroupsByExchange.set(c.exchange_id, exTfMap);
    }
    for (const tf of HIGHER_TARGETS) {
      let tfMap = exTfMap.get(tf);
      if (!tfMap) {
        tfMap = new Map();
        exTfMap.set(tf, tfMap);
      }
      const key = higherTimeframeKey(c.session_date, tf);
      let g = tfMap.get(key);
      if (!g) {
        g = [];
        tfMap.set(key, g);
      }
      g.push(c.session_date);
    }
  }

  let totalWritten = 0;
  const pendingBars: PendingDerivedBar[] = [];

  for (const item of instruments) {
    await client.query(`select pg_advisory_xact_lock(hashtext($1))`, [
      `tradesoft:derive:${item.instrument_id}`,
    ]);

    // Fetch all 1D bars for this instrument
    const { rows: rawDailyBars } = await client.query<{
      bucket_start: Date;
      session_date: string;
      open: string;
      high: string;
      low: string;
      close: string;
      volume: string;
      turnover: string | null;
      delivery_volume: string | null;
      open_interest: string | null;
      is_partial: boolean;
      quality_status: 'VALIDATED' | 'CORRECTED' | 'SUSPECT' | 'QUARANTINED';
    }>(
      `select bucket_start, to_char(session_date, 'YYYY-MM-DD') as session_date,
              open::text, high::text, low::text, close::text, volume::text,
              turnover::text, delivery_volume::text, open_interest::text,
              is_partial, quality_status
         from md.market_bar
        where instrument_id = $1 and timeframe = '1D'
        order by session_date asc`,
      [item.instrument_id],
    );

    if (rawDailyBars.length === 0) continue;

    const sourceBars: SourceBar[] = rawDailyBars.map((r) => ({
      bucketStart: r.bucket_start,
      sessionDate: r.session_date,
      open: new Decimal(r.open),
      high: new Decimal(r.high),
      low: new Decimal(r.low),
      close: new Decimal(r.close),
      volume: BigInt(r.volume),
      turnover: r.turnover !== null ? new Decimal(r.turnover) : null,
      deliveryVolume: r.delivery_volume !== null ? BigInt(r.delivery_volume) : null,
      openInterest: r.open_interest !== null ? BigInt(r.open_interest) : null,
      isPartial: r.is_partial,
      qualityStatus: r.quality_status,
    }));

    const exTfMap = calGroupsByExchange.get(item.exchange_id);

    for (const tf of targetTfs) {
      // Group daily bars by period key
      const periodGroups = new Map<string, SourceBar[]>();
      for (const bar of sourceBars) {
        const key = higherTimeframeKey(bar.sessionDate, tf);
        let g = periodGroups.get(key);
        if (!g) {
          g = [];
          periodGroups.set(key, g);
        }
        g.push(bar);
      }

      const calGroups = exTfMap?.get(tf);

      for (const [periodKey, periodBars] of periodGroups.entries()) {
        if (periodBars.length === 0) continue;

        const firstBar = periodBars[0]!;
        const lastBar = periodBars[periodBars.length - 1]!;

        // 04 §2.5: bucket_start = session_open_at of the first session in that set
        const firstCal = calMap.get(`${item.exchange_id}:${firstBar.sessionDate}`);
        const bucketStart = firstCal ? firstCal.sessionOpenAt : firstBar.bucketStart;
        const sessionDate = lastBar.sessionDate;

        // 04 §2.6: partial higher-timeframe bars
        // is_partial is false if the period has reached its last calendar trading day
        const allTradingDaysInPeriod = calGroups?.get(periodKey) ?? [];
        const lastTradingDayInPeriod = allTradingDaysInPeriod[allTradingDaysInPeriod.length - 1];
        const isPartial =
          lastTradingDayInPeriod !== undefined && lastBar.sessionDate < lastTradingDayInPeriod;

        const agg = aggregateBars(periodBars, bucketStart, sessionDate, isPartial);
        if (!agg) continue;

        pendingBars.push({
          instrument_id: item.instrument_id,
          timeframe: tf,
          session_date: agg.sessionDate,
          bucket_start: agg.bucketStart,
          open: agg.open.toFixed(4),
          high: agg.high.toFixed(4),
          low: agg.low.toFixed(4),
          close: agg.close.toFixed(4),
          volume: agg.volume.toString(),
          turnover: agg.turnover !== null ? agg.turnover.toFixed(4) : null,
          delivery_volume: agg.deliveryVolume !== null ? agg.deliveryVolume.toString() : null,
          delivery_pct: agg.deliveryPct !== null ? agg.deliveryPct.toFixed(4) : null,
          open_interest: agg.openInterest !== null ? agg.openInterest.toString() : null,
          is_partial: agg.isPartial,
          quality_status: agg.qualityStatus,
        });

        if (pendingBars.length >= 5000) {
          totalWritten += await flushDerivedBars(client, pendingBars);
        }
      }
    }
  }

  if (pendingBars.length > 0) {
    totalWritten += await flushDerivedBars(client, pendingBars);
  }

  return {
    derivedBarsWritten: totalWritten,
    instrumentsProcessed: instruments.length,
  };
}

/**
 * Handle invalidation cascade for corrected bars (04 §1.7).
 */
export async function invalidateAndRecompute(
  client: pg.ClientBase | pg.Pool,
  instrumentId: string,
  timeframe: string,
  sessionDate: string,
): Promise<void> {
  if (timeframe === '15m') {
    // Delete derived intraday bars for that session and re-derive
    await client.query(
      `delete from md.market_bar
        where instrument_id = $1 and timeframe in ('60m', '75m', '120m', '240m') and session_date = $2`,
      [instrumentId, sessionDate],
    );
    await deriveIntradayTimeframes(client, {
      instrumentIds: [instrumentId],
      sessionDates: [sessionDate],
    });
  } else if (timeframe === '1D') {
    // Recompute containing higher timeframe bars
    await deriveHigherTimeframes(client, {
      instrumentIds: [instrumentId],
    });
  }
}
