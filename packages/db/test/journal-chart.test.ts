import { describe, expect, it } from 'vitest';
import {
  buildJournalChartMarkers,
  nearestSessionDate,
  type JournalChartBar,
  type JournalChartTrade,
} from '../src/trades/journal-chart.ts';
import type { JournalEntry } from '../src/trades/journal.ts';

const trade: JournalChartTrade = {
  id: '11111111-1111-4111-8111-111111111111',
  instrumentId: '22222222-2222-4222-8222-222222222222',
  instrumentSymbol: 'RELIANCE',
  side: 'LONG',
  quantity: '10',
  entryPrice: '100.0000',
  exitPrice: '110.0000',
  entryTimestamp: '2024-02-01T23:30:00.000Z',
  exitTimestamp: '2024-02-02T23:30:00.000Z',
  grossPnl: '100.0000',
  charges: '1.0000',
  netPnl: '99.0000',
  rMultiple: null,
  setupCode: null,
};

const entry: JournalEntry = {
  id: '33333333-3333-4333-8333-333333333333',
  tradeId: trade.id,
  instrumentSymbol: 'RELIANCE',
  entryTimestamp: '2024-02-01T23:45:00.000Z',
  thesis: 'Breakout above prior session high',
  entryReasoning: null,
  riskPlan: null,
  exitReasoning: null,
  postTradeReview: null,
  tags: [],
  createdAt: '2024-02-03T00:00:00.000Z',
  updatedAt: '2024-02-03T00:00:00.000Z',
};

const bars: JournalChartBar[] = [
  {
    bucketStart: '2024-02-01T18:30:00.000Z',
    sessionDate: '2024-02-01',
    open: '99',
    high: '102',
    low: '98',
    close: '101',
    volume: '1000',
    isPartial: false,
    qualityStatus: 'VALIDATED',
    revision: 1,
  },
  {
    bucketStart: '2024-02-02T18:30:00.000Z',
    sessionDate: '2024-02-02',
    open: '101',
    high: '112',
    low: '100',
    close: '110',
    volume: '1200',
    isPartial: false,
    qualityStatus: 'VALIDATED',
    revision: 1,
  },
  {
    bucketStart: '2024-02-05T18:30:00.000Z',
    sessionDate: '2024-02-05',
    open: '110',
    high: '114',
    low: '109',
    close: '112',
    volume: '900',
    isPartial: false,
    qualityStatus: 'VALIDATED',
    revision: 1,
  },
];

describe('Journal chart markers', () => {
  it('snaps UTC events to the nearest daily bar session date', () => {
    expect(nearestSessionDate(trade.entryTimestamp, bars)).toBe('2024-02-01');
    expect(nearestSessionDate('2024-02-02T23:35:00.000Z', bars)).toBe('2024-02-02');
    expect(nearestSessionDate('2024-02-03T23:00:00.000Z', bars)).toBe('2024-02-02');
    expect(nearestSessionDate('2024-02-04T20:00:00.000Z', bars)).toBe('2024-02-05');
  });

  it('falls back to the UTC date when no bars are available', () => {
    expect(nearestSessionDate(trade.entryTimestamp, [])).toBe('2024-02-01');
  });

  it('emits session-aligned, deterministic markers with decimal strings verbatim', () => {
    const markers = buildJournalChartMarkers(trade, [entry], bars);
    expect(markers.map((m) => ({ id: m.id, kind: m.kind, time: m.time }))).toEqual([
      { id: `${trade.id}:ENTRY`, kind: 'ENTRY', time: '2024-02-01' },
      { id: `${entry.id}:JOURNAL`, kind: 'JOURNAL', time: '2024-02-01' },
      { id: `${trade.id}:EXIT`, kind: 'EXIT', time: '2024-02-02' },
    ]);
    expect(markers[0]?.text).toBe('ENTRY LONG @ 100.0000');
    expect(markers[2]?.text).toBe('EXIT @ 110.0000');
  });
});
