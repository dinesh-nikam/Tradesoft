import { describe, expect, it } from 'vitest';
import { aggregatePortfolioPositions } from '../src/trades/portfolio.ts';

describe('Portfolio position aggregation', () => {
  it('value-weights entry price by absolute traded quantity', () => {
    const positions = aggregatePortfolioPositions([
      {
        instrument_symbol: 'RELIANCE',
        side: 'LONG',
        quantity: '1',
        entry_price: '100',
        sector_code: 'FIN',
        setup_code: 'breakout',
      },
      {
        instrument_symbol: 'RELIANCE',
        side: 'LONG',
        quantity: '9',
        entry_price: '200',
        sector_code: 'FIN',
        setup_code: 'breakout',
      },
    ]);

    expect(positions).toEqual([
      {
        instrumentSymbol: 'RELIANCE',
        sectorCode: 'FIN',
        quantity: '10',
        entryPrice: '190',
        currentPrice: '190',
        side: 'LONG',
        strategyCode: 'breakout',
      },
    ]);
  });

  it('nets opposing legs and keeps the value-weighted entry price', () => {
    const positions = aggregatePortfolioPositions([
      { instrument_symbol: 'TCS', side: 'LONG', quantity: '10', entry_price: '100' },
      { instrument_symbol: 'TCS', side: 'SHORT', quantity: '4', entry_price: '200' },
    ]);

    expect(positions).toHaveLength(1);
    expect(positions[0]?.quantity).toBe('6');
    expect(positions[0]?.side).toBe('LONG');
    expect(positions[0]?.entryPrice).toBe('128.5714285714285714285714286');
  });

  it('drops symbols that net to zero', () => {
    expect(
      aggregatePortfolioPositions([
        { instrument_symbol: 'INFY', side: 'LONG', quantity: '5', entry_price: '100' },
        { instrument_symbol: 'INFY', side: 'SHORT', quantity: '5', entry_price: '110' },
      ]),
    ).toEqual([]);
  });
});
