import type pg from 'pg';
import { Decimal, round4 } from '@tradesoft/engines';

export interface AdjustmentFactorRow {
  instrumentId: string;
  sessionDate: string; // YYYY-MM-DD
  factor: Decimal;
  sourceActionIds: string[];
}

/**
 * Rebuild bar adjustment factors from ref.corporate_action (04 §7.2, 05 §12.2.1).
 * Factor(action) = ratio_from / ratio_to for action_type in ('SPLIT', 'BONUS').
 * Stores in md.bar_adjustment_factor keyed by (instrument_id, session_date).
 */
export async function rebuildAdjustments(
  client: pg.ClientBase | pg.Pool,
  options?: { instrumentId?: string | undefined; fromDate?: string | undefined },
): Promise<{ processedInstruments: number; factorsWritten: number }> {
  const params: unknown[] = [];
  const whereClauses: string[] = ["action_type in ('SPLIT', 'BONUS')"];

  if (options?.instrumentId) {
    params.push(options.instrumentId);
    whereClauses.push(`instrument_id = $${params.length}`);
  }
  if (options?.fromDate) {
    params.push(options.fromDate);
    whereClauses.push(`ex_date >= $${params.length}`);
  }

  const { rows } = await client.query<{
    id: string;
    instrument_id: string;
    ex_date: string;
    ratio_from: string;
    ratio_to: string;
  }>(
    `select id, instrument_id, to_char(ex_date, 'YYYY-MM-DD') as ex_date,
            ratio_from::text, ratio_to::text
       from ref.corporate_action
      where ${whereClauses.join(' and ')}
      order by instrument_id, ex_date asc`,
    params,
  );

  // Group by (instrument_id, ex_date)
  const grouped = new Map<
    string,
    { instrumentId: string; exDate: string; factor: Decimal; actionIds: string[] }
  >();
  for (const r of rows) {
    const key = `${r.instrument_id}:${r.ex_date}`;
    const ratioFrom = new Decimal(r.ratio_from);
    const ratioTo = new Decimal(r.ratio_to);
    const actionFactor = ratioFrom.div(ratioTo);

    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, {
        instrumentId: r.instrument_id,
        exDate: r.ex_date,
        factor: actionFactor,
        actionIds: [r.id],
      });
    } else {
      existing.factor = existing.factor.mul(actionFactor);
      existing.actionIds.push(r.id);
    }
  }

  const instrumentSet = new Set<string>();
  let factorsWritten = 0;

  for (const item of grouped.values()) {
    instrumentSet.add(item.instrumentId);
    await client.query(
      `insert into md.bar_adjustment_factor (instrument_id, session_date, factor, source_action_ids, computed_at)
       values ($1, $2, $3, $4, now())
       on conflict (instrument_id, session_date)
       do update set factor = excluded.factor,
                     source_action_ids = excluded.source_action_ids,
                     computed_at = now()`,
      [item.instrumentId, item.exDate, item.factor.toFixed(10), item.actionIds],
    );
    factorsWritten++;
  }

  return {
    processedInstruments: instrumentSet.size,
    factorsWritten,
  };
}

/**
 * Fetch all adjustment factor events for an instrument (05 §12.2.1).
 */
export async function getAdjustmentFactors(
  client: pg.ClientBase | pg.Pool,
  instrumentId: string,
): Promise<AdjustmentFactorRow[]> {
  const { rows } = await client.query<{
    instrument_id: string;
    session_date: string;
    factor: string;
    source_action_ids: string[];
  }>(
    `select instrument_id, to_char(session_date, 'YYYY-MM-DD') as session_date,
            factor::text, source_action_ids
       from md.bar_adjustment_factor
      where instrument_id = $1
      order by session_date asc`,
    [instrumentId],
  );

  return rows.map((r) => ({
    instrumentId: r.instrument_id,
    sessionDate: r.session_date,
    factor: new Decimal(r.factor),
    sourceActionIds: r.source_action_ids,
  }));
}

/**
 * Apply cumulative back-adjustment factors to a bar (05 §12.2.1).
 * For a bar on sessionDate, factor = product of all factors where factor.sessionDate > bar.sessionDate.
 */
export function calculateCumulativeFactor(
  sessionDate: string,
  factors: readonly AdjustmentFactorRow[],
): Decimal {
  let cumulative = new Decimal(1);
  for (const f of factors) {
    if (f.sessionDate > sessionDate) {
      cumulative = cumulative.mul(f.factor);
    }
  }
  return cumulative;
}

/**
 * Adjust a single bar's OHLC prices by the cumulative adjustment factor.
 */
export function adjustBarPrices<
  T extends { sessionDate: string; open: Decimal; high: Decimal; low: Decimal; close: Decimal },
>(bar: T, factors: readonly AdjustmentFactorRow[]): T {
  const cumFactor = calculateCumulativeFactor(bar.sessionDate, factors);
  if (cumFactor.eq(1)) return bar;

  return {
    ...bar,
    open: round4(bar.open.mul(cumFactor)),
    high: round4(bar.high.mul(cumFactor)),
    low: round4(bar.low.mul(cumFactor)),
    close: round4(bar.close.mul(cumFactor)),
  };
}
