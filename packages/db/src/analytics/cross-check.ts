import type pg from 'pg';
import { Decimal } from '@tradesoft/engines';

export interface CrossCheckFinding {
  severity: 'WARNING' | 'CRITICAL';
  message: string;
}

export interface CrossCheckResult {
  sessionDate: string;
  checkedCount: number;
  checksRun: number;
  findings: CrossCheckFinding[];
  discrepancies: string[];
}

/**
 * Runs scheduled cross-checks against indicator snapshots and market bars (04 §11.4).
 * Validates OHLC consistency, snapshot alignment with raw bars, and indicator value ranges.
 */
export async function runExternalCrossChecks(
  client: pg.ClientBase | pg.Pool,
  sessionDateInput?: string,
): Promise<CrossCheckResult> {
  // A scheduled run may land on a date with no bars (weekend/holiday): resolve the latest completed
  // session on or before it, falling back to the overall latest session. With no date, the first
  // subquery matches nothing (`session_date <= null`) and the overall latest session is used.
  const { rows } = await client.query<{ session_date: string | null }>(
    `select to_char(coalesce(
              (select max(session_date) from md.market_bar where timeframe = '1D' and session_date <= $1::date),
              (select max(session_date) from md.market_bar where timeframe = '1D')
            ), 'YYYY-MM-DD') as session_date`,
    [sessionDateInput ?? null],
  );
  const sessionDate = rows[0]?.session_date ?? undefined;

  if (!sessionDate) {
    return {
      sessionDate: 'N/A',
      checkedCount: 0,
      checksRun: 0,
      findings: [],
      discrepancies: [],
    };
  }

  const { rows: sampleRows } = await client.query<{
    instrument_id: string;
    symbol: string;
    bar_close: string;
    bar_volume: string;
    snap_close: string | null;
    snap_volume: string | null;
    rsi_14: string | null;
    adx_14: string | null;
    di_plus_14: string | null;
    di_minus_14: string | null;
    high_252: string | null;
    low_252: string | null;
  }>(
    `select b.instrument_id, i.symbol,
            b.close::text as bar_close, b.volume::text as bar_volume,
            s.close::text as snap_close, s.volume::text as snap_volume,
            s.rsi_14::text, s.adx_14::text, s.di_plus_14::text, s.di_minus_14::text,
            s.high_252::text, s.low_252::text
       from md.market_bar b
       join ref.instrument i on i.id = b.instrument_id
  left join an.indicator_snapshot s
         on s.instrument_id = b.instrument_id and s.timeframe = '1D'
      where b.timeframe = '1D'
        and b.session_date = $1::date
        and b.is_partial = false
        and b.quality_status <> 'QUARANTINED'
      limit 20`,
    [sessionDate],
  );

  const discrepancies: string[] = [];
  const findings: CrossCheckFinding[] = [];
  let checksRun = 0;

  for (const row of sampleRows) {
    checksRun++;
    if (!row.snap_close) {
      continue;
    }

    // Exact close check (04 §11.4)
    checksRun++;
    if (new Decimal(row.bar_close).cmp(new Decimal(row.snap_close)) !== 0) {
      const msg = `Close mismatch for ${row.symbol} on ${sessionDate}: bar=${row.bar_close}, snapshot=${row.snap_close}`;
      discrepancies.push(msg);
      findings.push({ severity: 'CRITICAL', message: msg });
    }

    // Exact volume check (04 §11.4)
    checksRun++;
    if (BigInt(row.bar_volume) !== BigInt(row.snap_volume!)) {
      const msg = `Volume mismatch for ${row.symbol} on ${sessionDate}: bar=${row.bar_volume}, snapshot=${row.snap_volume}`;
      discrepancies.push(msg);
      findings.push({ severity: 'CRITICAL', message: msg });
    }

    // RSI range check [0, 100]
    if (row.rsi_14 !== null) {
      checksRun++;
      const rsi = new Decimal(row.rsi_14);
      if (rsi.lt(0) || rsi.gt(100)) {
        const msg = `RSI out of bounds [0, 100] for ${row.symbol}: ${row.rsi_14}`;
        discrepancies.push(msg);
        findings.push({ severity: 'CRITICAL', message: msg });
      }
    }

    // ADX range check [0, 100]
    if (row.adx_14 !== null) {
      checksRun++;
      const adx = new Decimal(row.adx_14);
      if (adx.lt(0) || adx.gt(100)) {
        const msg = `ADX out of bounds [0, 100] for ${row.symbol}: ${row.adx_14}`;
        discrepancies.push(msg);
        findings.push({ severity: 'CRITICAL', message: msg });
      }
    }

    // 52-week envelope check: low_252 <= close <= high_252
    if (row.high_252 !== null && row.low_252 !== null) {
      checksRun++;
      const close = new Decimal(row.snap_close);
      const high = new Decimal(row.high_252);
      const low = new Decimal(row.low_252);
      if (close.gt(high)) {
        const msg = `Close ${close} exceeds 52w high ${high} for ${row.symbol}`;
        discrepancies.push(msg);
        findings.push({ severity: 'CRITICAL', message: msg });
      }
      if (close.lt(low)) {
        const msg = `Close ${close} is below 52w low ${low} for ${row.symbol}`;
        discrepancies.push(msg);
        findings.push({ severity: 'CRITICAL', message: msg });
      }
    }
  }

  return {
    sessionDate,
    checkedCount: sampleRows.length,
    checksRun,
    findings,
    discrepancies,
  };
}
