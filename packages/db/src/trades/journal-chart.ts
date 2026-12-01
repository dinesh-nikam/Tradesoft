import type { PoolClient } from 'pg';
import { Decimal } from '@tradesoft/engines';
import { listJournalEntries, type JournalEntry } from './journal.ts';

export interface JournalChartTrade {
  id: string;
  instrumentId: string | null;
  instrumentSymbol: string;
  side: 'LONG' | 'SHORT';
  quantity: string;
  entryPrice: string;
  exitPrice: string;
  entryTimestamp: string;
  exitTimestamp: string;
  grossPnl: string;
  charges: string;
  netPnl: string;
  rMultiple: string | null;
  setupCode: string | null;
}

export interface JournalChartBar {
  bucketStart: string;
  sessionDate: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  isPartial: boolean;
  qualityStatus: string;
  revision: number;
}

export type JournalChartMarkerKind = 'ENTRY' | 'EXIT' | 'JOURNAL';
export type JournalChartMarkerPosition = 'aboveBar' | 'belowBar' | 'inBar';
export type JournalChartMarkerShape = 'arrowUp' | 'arrowDown' | 'circle' | 'square';

export interface JournalChartMarker {
  id: string;
  kind: JournalChartMarkerKind;
  time: string;
  position: JournalChartMarkerPosition;
  color: string;
  shape: JournalChartMarkerShape;
  text: string;
  journalEntryId?: string | undefined;
}

export interface JournalChart {
  trade: JournalChartTrade;
  bars: JournalChartBar[];
  markers: JournalChartMarker[];
  journalEntries: JournalEntry[];
}

const ENTRY_COLOR = '#22c55e';
const EXIT_WIN_COLOR = '#22c55e';
const EXIT_LOSS_COLOR = '#ef4444';
const JOURNAL_COLOR = '#60a5fa';
const MARKER_KIND_ORDER: Record<JournalChartMarkerKind, number> = {
  ENTRY: 0,
  JOURNAL: 1,
  EXIT: 2,
};

function nullableString(value: unknown): string | null {
  return value == null ? null : String(value);
}

function toIsoString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) throw new Error(`Invalid UTC timestamp: ${String(value)}`);
  return parsed.toISOString();
}

function shiftIsoDate(isoDay: string, days: number): string {
  const date = new Date(`${isoDay}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid ISO date: ${isoDay}`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function rowToTrade(row: Record<string, unknown>, instrumentId: string | null): JournalChartTrade {
  return {
    id: String(row.id),
    instrumentId,
    instrumentSymbol: String(row.instrument_symbol),
    side: String(row.side) as 'LONG' | 'SHORT',
    quantity: String(row.quantity),
    entryPrice: String(row.entry_price),
    exitPrice: String(row.exit_price),
    entryTimestamp: toIsoString(row.entry_timestamp),
    exitTimestamp: toIsoString(row.exit_timestamp),
    grossPnl: String(row.gross_pnl),
    charges: String(row.charges),
    netPnl: String(row.net_pnl),
    rMultiple: nullableString(row.r_multiple),
    setupCode: nullableString(row.setup_code),
  };
}

function rowToBar(row: Record<string, unknown>): JournalChartBar {
  return {
    bucketStart: toIsoString(row.bucket_start),
    sessionDate: String(row.session_date).slice(0, 10),
    open: String(row.open),
    high: String(row.high),
    low: String(row.low),
    close: String(row.close),
    volume: String(row.volume),
    isPartial: Boolean(row.is_partial),
    qualityStatus: String(row.quality_status),
    revision: Number(row.revision),
  };
}

function compactNote(entry: JournalEntry): string {
  const note =
    entry.thesis ??
    entry.entryReasoning ??
    entry.riskPlan ??
    entry.exitReasoning ??
    entry.postTradeReview ??
    '';
  return note.replace(/\s+/g, ' ').trim().slice(0, 80) || 'JOURNAL';
}

/** Resolves a UTC event to the session date of the nearest stored daily bar.
 * This keeps markers on their candle when the exchange session date differs from the UTC date. */
export function nearestSessionDate(iso: string, bars: JournalChartBar[]): string {
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp) || bars.length === 0) return iso.slice(0, 10);
  let best: JournalChartBar | null = null;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const bar of bars) {
    const bucket = Date.parse(bar.bucketStart);
    if (!Number.isFinite(bucket)) continue;
    const delta = Math.abs(bucket - timestamp);
    if (delta < bestDelta) {
      bestDelta = delta;
      best = bar;
    }
  }
  return best ? best.sessionDate : iso.slice(0, 10);
}

export function buildJournalChartMarkers(
  trade: JournalChartTrade,
  entries: JournalEntry[],
  bars: JournalChartBar[],
): JournalChartMarker[] {
  const exitColor = new Decimal(trade.netPnl).isNegative() ? EXIT_LOSS_COLOR : EXIT_WIN_COLOR;
  const markers: JournalChartMarker[] = [
    {
      id: `${trade.id}:ENTRY`,
      kind: 'ENTRY',
      time: nearestSessionDate(trade.entryTimestamp, bars),
      position: 'belowBar',
      color: ENTRY_COLOR,
      shape: 'arrowUp',
      text: `ENTRY ${trade.side} @ ${trade.entryPrice}`,
    },
    {
      id: `${trade.id}:EXIT`,
      kind: 'EXIT',
      time: nearestSessionDate(trade.exitTimestamp, bars),
      position: 'aboveBar',
      color: exitColor,
      shape: 'arrowDown',
      text: `EXIT @ ${trade.exitPrice}`,
    },
  ];

  for (const entry of entries) {
    if (!entry.entryTimestamp) continue;
    markers.push({
      id: `${entry.id}:JOURNAL`,
      kind: 'JOURNAL',
      time: nearestSessionDate(entry.entryTimestamp, bars),
      position: 'inBar',
      color: JOURNAL_COLOR,
      shape: 'circle',
      text: compactNote(entry),
      journalEntryId: entry.id,
    });
  }

  return markers.sort((a, b) => {
    const byTime = a.time.localeCompare(b.time);
    if (byTime !== 0) return byTime;
    const byKind = MARKER_KIND_ORDER[a.kind] - MARKER_KIND_ORDER[b.kind];
    if (byKind !== 0) return byKind;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Loads the stored context needed to overlay a completed trade on its daily price chart.
 * The trade is always scoped to the owner; instrument resolution is a reference-data lookup.
 */
export async function getJournalChart(
  client: PoolClient,
  userId: string,
  tradeId: string,
): Promise<JournalChart | null> {
  const { rows: tradeRows } = await client.query(
    `select id, instrument_id, instrument_symbol, side, quantity, entry_price, exit_price,
            entry_timestamp, exit_timestamp, gross_pnl, charges, net_pnl, r_multiple, setup_code
       from trd.completed_trade
      where id = $1 and user_id = $2`,
    [tradeId, userId],
  );
  const tradeRow = tradeRows[0] as Record<string, unknown> | undefined;
  if (!tradeRow) return null;

  let instrumentId = nullableString(tradeRow.instrument_id);
  if (!instrumentId) {
    const { rows: instrumentRows } = await client.query(
      'select id from ref.instrument where symbol = $1 limit 1',
      [String(tradeRow.instrument_symbol)],
    );
    instrumentId = instrumentRows[0] ? String((instrumentRows[0] as Record<string, unknown>).id) : null;
  }

  const trade = rowToTrade(tradeRow, instrumentId);
  let bars: JournalChartBar[] = [];
  if (instrumentId) {
    const entryDate = trade.entryTimestamp.slice(0, 10);
    const exitDate = trade.exitTimestamp.slice(0, 10);
    const fromDate = shiftIsoDate(entryDate, -1);
    const toDate = shiftIsoDate(exitDate < entryDate ? entryDate : exitDate, 1);
    const { rows: barRows } = await client.query(
      `select bucket_start, session_date,
              open::text as open, high::text as high, low::text as low, close::text as close,
              volume::text as volume, is_partial, quality_status, revision::int as revision
         from md.market_bar
        where instrument_id = $1 and timeframe = '1D'
          and session_date between $2::date and $3::date
        order by bucket_start asc`,
      [instrumentId, fromDate, toDate],
    );
    bars = barRows.map((row) => rowToBar(row as Record<string, unknown>));
  }

  const journalEntries = await listJournalEntries(client, userId, tradeId);
  return {
    trade,
    bars,
    markers: buildJournalChartMarkers(trade, journalEntries, bars),
    journalEntries,
  };
}
