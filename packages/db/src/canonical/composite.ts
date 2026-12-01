import type pg from 'pg';
import {
  Decimal,
  computeSyntheticCompositeBar,
  type MemberBarOnSession,
  type MemberBasePrice,
  type SourceBar,
} from '@tradesoft/engines';

export interface CompositeResult {
  compositeBarsWritten: number;
}

/**
 * Compute synthetic GS Composite 1D bars (04 §7.8, Assumption A11, INV-D2).
 * Writes md.market_bar rows with import_batch_id = null and is_synthetic = true.
 */
export async function computeGSCompositeBars(
  client: pg.ClientBase | pg.Pool,
  options?: { fromDate?: string; toDate?: string },
): Promise<CompositeResult> {
  // 1. Locate synthetic GS Composite instrument
  const { rows: instRows } = await client.query<{ id: string; exchange_id: string }>(
    `select id, exchange_id
       from ref.instrument
      where symbol = 'GS_COMPOSITE' and is_synthetic = true
      limit 1`,
  );
  if (instRows.length === 0) return { compositeBarsWritten: 0 };
  const compositeInst = instRows[0]!;

  // 2. Locate GS_COMPOSITE market group and active members
  const { rows: memberRows } = await client.query<{ instrument_id: string }>(
    `select m.instrument_id
       from ref.market_group_member m
       join ref.market_group g on g.id = m.group_id
      where g.code = 'GS_COMPOSITE' and m.removed_on is null`,
  );
  if (memberRows.length === 0) return { compositeBarsWritten: 0 };
  const memberIds = memberRows.map((r) => r.instrument_id);

  // 3. Find base session = first session where all members have a 1D bar
  const { rows: commonSessions } = await client.query<{ session_date: string }>(
    `select to_char(session_date, 'YYYY-MM-DD') as session_date
       from md.market_bar
      where instrument_id = any($1) and timeframe = '1D'
      group by session_date
     having count(distinct instrument_id) = $2
      order by session_date asc`,
    [memberIds, memberIds.length],
  );

  if (commonSessions.length === 0) return { compositeBarsWritten: 0 };
  const baseSessionDate = commonSessions[0]!.session_date;

  // 4. Fetch base closes
  const { rows: baseRows } = await client.query<{ instrument_id: string; close: string }>(
    `select instrument_id, close::text
       from md.market_bar
      where instrument_id = any($1) and timeframe = '1D' and session_date = $2`,
    [memberIds, baseSessionDate],
  );

  const basePrices: MemberBasePrice[] = baseRows.map((r) => ({
    instrumentId: r.instrument_id,
    baseClose: new Decimal(r.close),
  }));

  if (basePrices.length < memberIds.length) return { compositeBarsWritten: 0 };

  // 5. Fetch calendar session opens for the composite exchange
  const { rows: calRows } = await client.query<{
    session_date: string;
    session_open_at: Date;
  }>(
    `select to_char(calendar_date, 'YYYY-MM-DD') as session_date, session_open_at
       from ref.trading_calendar
      where exchange_id = $1 and is_trading_day = true`,
    [compositeInst.exchange_id],
  );
  const calMap = new Map<string, Date>();
  for (const c of calRows) calMap.set(c.session_date, c.session_open_at);

  // 6. Filter sessions to compute
  let sessionsToCompute = commonSessions;
  if (options?.fromDate) {
    sessionsToCompute = sessionsToCompute.filter((s) => s.session_date >= options.fromDate!);
  }
  if (options?.toDate) {
    sessionsToCompute = sessionsToCompute.filter((s) => s.session_date <= options.toDate!);
  }

  let written = 0;
  for (const session of sessionsToCompute) {
    const sDate = session.session_date;

    // Fetch bars of all members for this session
    const { rows: barRows } = await client.query<{
      instrument_id: string;
      bucket_start: Date;
      open: string;
      high: string;
      low: string;
      close: string;
      volume: string;
      turnover: string | null;
    }>(
      `select instrument_id, bucket_start, open::text, high::text, low::text, close::text,
              volume::text, turnover::text
         from md.market_bar
        where instrument_id = any($1) and timeframe = '1D' and session_date = $2`,
      [memberIds, sDate],
    );

    if (barRows.length < memberIds.length) continue; // Q-05-01: skip if incomplete

    const memberBars: MemberBarOnSession[] = barRows.map((r) => {
      const b: SourceBar = {
        bucketStart: r.bucket_start,
        sessionDate: sDate,
        open: new Decimal(r.open),
        high: new Decimal(r.high),
        low: new Decimal(r.low),
        close: new Decimal(r.close),
        volume: BigInt(r.volume),
        turnover: r.turnover !== null ? new Decimal(r.turnover) : null,
        deliveryVolume: null,
        openInterest: null,
        isPartial: false,
        qualityStatus: 'VALIDATED',
      };
      return { instrumentId: r.instrument_id, bar: b };
    });

    const bucketStart = calMap.get(sDate) ?? memberBars[0]!.bar.bucketStart;
    const compositeBar = computeSyntheticCompositeBar(sDate, bucketStart, memberBars, basePrices);
    if (!compositeBar) continue;

    // Insert into md.market_bar (import_batch_id = null is allowed for is_synthetic per INV-D2)
    await client.query(
      `insert into md.market_bar (
         instrument_id, timeframe, session_date, bucket_start,
         open, high, low, close, volume, turnover, delivery_volume, delivery_pct,
         open_interest, is_partial, quality_status, import_batch_id, updated_at
       ) values (
         $1, '1D', $2, $3,
         $4, $5, $6, $7, $8, $9, null, null,
         null, false, 'VALIDATED', null, now()
       )
       on conflict (instrument_id, timeframe, bucket_start)
       do update set
         open = excluded.open,
         high = excluded.high,
         low = excluded.low,
         close = excluded.close,
         volume = excluded.volume,
         turnover = excluded.turnover,
         is_partial = false,
         quality_status = 'VALIDATED',
         import_batch_id = null,
         updated_at = now()`,
      [
        compositeInst.id,
        sDate,
        compositeBar.bucketStart,
        compositeBar.open.toFixed(4),
        compositeBar.high.toFixed(4),
        compositeBar.low.toFixed(4),
        compositeBar.close.toFixed(4),
        compositeBar.volume.toString(),
        compositeBar.turnover !== null ? compositeBar.turnover.toFixed(4) : null,
      ],
    );
    written++;
  }

  return { compositeBarsWritten: written };
}
