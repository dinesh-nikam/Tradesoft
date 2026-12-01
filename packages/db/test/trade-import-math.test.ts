import { describe, expect, it } from 'vitest';
import { matchFifoTrades, parseDecimalString, type FifoLeg } from '../src/trades/fifo.ts';

function leg(
  overrides: Pick<FifoLeg, 'id' | 'side' | 'quantity' | 'price' | 'tradeTimestamp'> & Partial<FifoLeg>,
): FifoLeg {
  return {
    instrumentSymbol: 'TEST',
    brokerage: '0',
    taxes: '0',
    setupCode: null,
    ...overrides,
  };
}

describe('trade import FIFO math', () => {
  it('matches long legs FIFO across partial fills with exact charges', () => {
    const trades = matchFifoTrades([
      leg({
        id: 'b1',
        side: 'BUY',
        quantity: '3',
        price: '10.1',
        tradeTimestamp: '2024-01-01T00:00:00Z',
        brokerage: '0.1',
        taxes: '0.2',
      }),
      leg({
        id: 'b2',
        side: 'BUY',
        quantity: '2',
        price: '20',
        tradeTimestamp: '2024-01-02T00:00:00Z',
      }),
      leg({
        id: 's1',
        side: 'SELL',
        quantity: '4',
        price: '15',
        tradeTimestamp: '2024-01-03T00:00:00Z',
        brokerage: '0.1',
        taxes: '0.2',
      }),
      leg({
        id: 's2',
        side: 'SELL',
        quantity: '1',
        price: '30',
        tradeTimestamp: '2024-01-04T00:00:00Z',
      }),
    ]);

    expect(trades).toEqual([
      {
        entryLegId: 'b1',
        exitLegId: 's1',
        side: 'LONG',
        quantity: '3',
        entryPrice: '10.1',
        exitPrice: '15',
        entryTimestamp: '2024-01-01T00:00:00Z',
        exitTimestamp: '2024-01-03T00:00:00Z',
        holdingMinutes: 2880,
        grossPnl: '14.7',
        charges: '0.6',
        netPnl: '14.1',
        setupCode: null,
      },
      {
        entryLegId: 'b2',
        exitLegId: 's1',
        side: 'LONG',
        quantity: '1',
        entryPrice: '20',
        exitPrice: '15',
        entryTimestamp: '2024-01-02T00:00:00Z',
        exitTimestamp: '2024-01-03T00:00:00Z',
        holdingMinutes: 1440,
        grossPnl: '-5',
        charges: '0.3',
        netPnl: '-5.3',
        setupCode: null,
      },
      {
        entryLegId: 'b2',
        exitLegId: 's2',
        side: 'LONG',
        quantity: '1',
        entryPrice: '20',
        exitPrice: '30',
        entryTimestamp: '2024-01-02T00:00:00Z',
        exitTimestamp: '2024-01-04T00:00:00Z',
        holdingMinutes: 2880,
        grossPnl: '10',
        charges: '0',
        netPnl: '10',
        setupCode: null,
      },
    ]);
  });

  it('matches short legs FIFO with the sell leg as entry', () => {
    const trades = matchFifoTrades([
      leg({
        id: 's1',
        side: 'SELL',
        quantity: '5',
        price: '100',
        tradeTimestamp: '2024-01-01T00:00:00Z',
        brokerage: '0.05',
      }),
      leg({
        id: 'b1',
        side: 'BUY',
        quantity: '2',
        price: '90',
        tradeTimestamp: '2024-01-02T00:00:00Z',
        taxes: '0.05',
      }),
      leg({
        id: 'b2',
        side: 'BUY',
        quantity: '3',
        price: '80',
        tradeTimestamp: '2024-01-03T00:00:00Z',
      }),
    ]);

    expect(trades).toEqual([
      {
        entryLegId: 's1',
        exitLegId: 'b1',
        side: 'SHORT',
        quantity: '2',
        entryPrice: '100',
        exitPrice: '90',
        entryTimestamp: '2024-01-01T00:00:00Z',
        exitTimestamp: '2024-01-02T00:00:00Z',
        holdingMinutes: 1440,
        grossPnl: '20',
        charges: '0.1',
        netPnl: '19.9',
        setupCode: null,
      },
      {
        entryLegId: 's1',
        exitLegId: 'b2',
        side: 'SHORT',
        quantity: '3',
        entryPrice: '100',
        exitPrice: '80',
        entryTimestamp: '2024-01-01T00:00:00Z',
        exitTimestamp: '2024-01-03T00:00:00Z',
        holdingMinutes: 2880,
        grossPnl: '60',
        charges: '0.05',
        netPnl: '59.95',
        setupCode: null,
      },
    ]);
  });

  it('classifies direction from timestamps even when legs arrive out of order', () => {
    const trades = matchFifoTrades([
      leg({
        id: 'b1',
        side: 'BUY',
        quantity: '1',
        price: '95',
        tradeTimestamp: '2024-01-03T00:00:00Z',
      }),
      leg({
        id: 's1',
        side: 'SELL',
        quantity: '1',
        price: '105',
        tradeTimestamp: '2024-01-01T00:00:00Z',
      }),
    ]);

    expect(trades).toHaveLength(1);
    expect(trades[0]).toMatchObject({
      entryLegId: 's1',
      exitLegId: 'b1',
      side: 'SHORT',
      entryPrice: '105',
      exitPrice: '95',
      entryTimestamp: '2024-01-01T00:00:00Z',
      exitTimestamp: '2024-01-03T00:00:00Z',
      grossPnl: '10',
      netPnl: '10',
    });
  });

  it('keeps repeating-decimal prices and charge sums exact', () => {
    const trades = matchFifoTrades([
      leg({
        id: 'b1',
        side: 'BUY',
        quantity: '3',
        price: '1',
        tradeTimestamp: '2024-01-01T00:00:00Z',
        brokerage: '0.1',
        taxes: '0.2',
      }),
      leg({
        id: 's1',
        side: 'SELL',
        quantity: '3',
        price: '1.3333333333333333333333333333',
        tradeTimestamp: '2024-01-02T00:00:00Z',
        brokerage: '0.1',
        taxes: '0.2',
      }),
    ]);

    expect(trades[0]).toMatchObject({
      quantity: '3',
      entryPrice: '1',
      exitPrice: '1.3333333333333333333333333333',
      grossPnl: '0.9999999999999999999999999999',
      charges: '0.6',
      netPnl: '0.3999999999999999999999999999',
    });
    // Float math would yield 0.30000000000000004 and a net P&L off by 4e-16.
    expect((0.1 + 0.2).toString()).toBe('0.30000000000000004');
  });

  it('uses exact decimal arithmetic for fractional quantities and prices', () => {
    const trades = matchFifoTrades([
      leg({
        id: 'b1',
        side: 'BUY',
        quantity: '0.1',
        price: '0.3',
        tradeTimestamp: '2024-01-01T00:00:00Z',
      }),
      leg({
        id: 's1',
        side: 'SELL',
        quantity: '0.2',
        price: '0.4',
        tradeTimestamp: '2024-01-02T00:00:00Z',
      }),
    ]);

    expect(trades).toHaveLength(1);
    expect(trades[0]).toMatchObject({
      quantity: '0.1',
      grossPnl: '0.01',
      charges: '0',
      netPnl: '0.01',
    });
  });

  it('carries the setup code through matching and rejects non-decimal strings', () => {
    const trades = matchFifoTrades([
      leg({
        id: 'b1',
        side: 'BUY',
        quantity: '1',
        price: '10',
        tradeTimestamp: '2024-01-01T00:00:00Z',
        setupCode: 'BREAKOUT',
      }),
      leg({
        id: 's1',
        side: 'SELL',
        quantity: '1',
        price: '12',
        tradeTimestamp: '2024-01-02T00:00:00Z',
      }),
    ]);

    expect(trades[0]?.setupCode).toBe('BREAKOUT');
    expect(parseDecimalString('0.1')?.toString()).toBe('0.1');
    expect(parseDecimalString('-2.5')?.toString()).toBe('-2.5');
    expect(parseDecimalString('')).toBeNull();
    expect(parseDecimalString('   ')).toBeNull();
    expect(parseDecimalString('abc')).toBeNull();
    expect(parseDecimalString('Infinity')).toBeNull();
    expect(parseDecimalString(null)).toBeNull();
    expect(parseDecimalString(undefined)).toBeNull();
  });
});
