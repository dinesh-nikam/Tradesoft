import { describe, expect, it } from 'vitest';
import {
  alpacaAdapter,
  BROKER_ADAPTERS,
  detectBroker,
  ibkrAdapter,
  tosAdapter,
  upstoxAdapter,
  zerodhaAdapter,
} from '../src/trades/brokers.ts';

const zerodhaHeader = [
  'symbol',
  'isin',
  'trade_date',
  'trade_type',
  'quantity',
  'price',
  'trade_id',
  'order_id',
  'exchange',
  'segment',
];
const upstoxHeader = ['symbol', 'isin', 'trade_date', 'transaction_type', 'quantity', 'price'];
const ibkrHeader = ['TradeID', 'Symbol', 'Buy/Sell', 'Quantity', 'TradePrice', 'TradeDate'];
const tosHeader = ['Type', 'Date', 'Symbol', 'Side', 'Qty', 'Price', 'Pos Effect'];
const alpacaHeader = ['Activity Type', 'Symbol', 'Qty', 'Price', 'Date'];

describe('Broker adapters', () => {
  describe('registry and broker detection', () => {
    it('exposes all adapters in detection priority order', () => {
      expect(BROKER_ADAPTERS.map((adapter) => adapter.code)).toEqual([
        'ZERODHA',
        'UPSTOX',
        'IBKR',
        'TOS',
        'ALPACA',
      ]);
      expect(BROKER_ADAPTERS).toEqual([
        zerodhaAdapter,
        upstoxAdapter,
        ibkrAdapter,
        tosAdapter,
        alpacaAdapter,
      ]);
    });

    it('selects the right adapter from each mixed-case header', () => {
      expect(detectBroker(['SYMBOL', 'ISIN', 'Trade_Date', 'TRADE_TYPE', 'Quantity'].join(','))).toBe(
        zerodhaAdapter,
      );
      expect(detectBroker(['SYMBOL', 'ISIN', 'TRADE_DATE', 'Transaction_Type'].join(','))).toBe(
        upstoxAdapter,
      );
      expect(detectBroker(['tradeid', 'SYMBOL', 'BUY/SELL', 'Quantity'].join(','))).toBe(ibkrAdapter);
      expect(detectBroker(['TYPE', 'DATE', 'SYMBOL', 'SIDE', 'QTY', 'PRICE', 'POS EFFECT'].join(','))).toBe(
        tosAdapter,
      );
      expect(detectBroker(['ACTIVITY TYPE', 'SYMBOL', 'QTY', 'PRICE', 'DATE'].join(','))).toBe(alpacaAdapter);
    });

    it('skips leading blank lines and trims quoted headers', () => {
      const csv = ['', '   ', '"Activity Type",Symbol,Qty,Price,Date', 'Buy,aapl,-5,150.25,2024-02-01'].join(
        '\n',
      );
      expect(detectBroker(csv)).toBe(alpacaAdapter);
    });

    it('returns null for unknown headers and empty input', () => {
      expect(detectBroker('foo,bar,baz\n1,2,3')).toBeNull();
      expect(detectBroker('')).toBeNull();
      expect(detectBroker('\n \n')).toBeNull();
    });
  });

  describe('Zerodha', () => {
    it('detects a Zerodha header case-insensitively and rejects unrelated headers', () => {
      expect(zerodhaAdapter.detect(['SYMBOL', 'ISIN', 'Trade_Date', 'TRADE_TYPE', 'Quantity'])).toBe(true);
      expect(zerodhaAdapter.detect(['Activity Type', 'Symbol', 'Qty', 'Price', 'Date'])).toBe(false);
      expect(zerodhaAdapter.detect(['TradeID', 'Symbol', 'Buy-Sell', 'Quantity'])).toBe(false);
      expect(zerodhaAdapter.detect([])).toBe(false);
    });

    it('parses valid rows into exact normalized legs', () => {
      const csv = [
        zerodhaHeader.join(','),
        'reliance,INE002A01018,01-02-2024,buy,10,100.5,T1,O1,NSE,EQ',
        'infosys,INE009A01021,03/04/2024,sell,5,200.25,T2,O2,NSE,EQ',
      ].join('\n');

      expect(zerodhaAdapter.parse(csv)).toEqual({
        legs: [
          {
            instrumentSymbol: 'RELIANCE',
            side: 'BUY',
            quantity: '10',
            price: '100.5',
            tradeTimestamp: '2024-02-01T00:00:00Z',
            brokerage: '0',
            taxes: '0',
          },
          {
            instrumentSymbol: 'INFOSYS',
            side: 'SELL',
            quantity: '5',
            price: '200.25',
            tradeTimestamp: '2024-04-03T00:00:00Z',
            brokerage: '0',
            taxes: '0',
          },
        ],
        errors: [],
      });
    });

    it('preserves high-precision decimal strings without float rounding', () => {
      const csv = [
        zerodhaHeader.join(','),
        'abc,INE001,01-02-2024,BUY,3,0.1234567890123456789012345678,T1,O1,NSE,EQ',
      ].join('\n');

      expect(zerodhaAdapter.parse(csv).legs[0]).toEqual({
        instrumentSymbol: 'ABC',
        side: 'BUY',
        quantity: '3',
        price: '0.1234567890123456789012345678',
        tradeTimestamp: '2024-02-01T00:00:00Z',
        brokerage: '0',
        taxes: '0',
      });
    });

    it('normalizes DD-MM-YYYY, DD/MM/YYYY and already-ISO dates', () => {
      const csv = [
        zerodhaHeader.join(','),
        'abc,INE001,1-2-2024,BUY,1,10.5,T1,O1,NSE,EQ',
        'abc,INE001,03/04/2024,BUY,1,10.5,T2,O2,NSE,EQ',
        'abc,INE001,2024-05-06,BUY,1,10.5,T3,O3,NSE,EQ',
      ].join('\n');

      const parsed = zerodhaAdapter.parse(csv);
      expect(parsed.errors).toEqual([]);
      expect(parsed.legs.map((leg) => leg.tradeTimestamp)).toEqual([
        '2024-02-01T00:00:00Z',
        '2024-04-03T00:00:00Z',
        '2024-05-06T00:00:00Z',
      ]);
    });

    it('reports per-row errors and skips invalid rows', () => {
      const csv = [
        zerodhaHeader.join(','),
        'reliance,INE001,01-02-2024,BUY,10,100.5,T1,O1,NSE,EQ',
        ',INE001,01-02-2024,BUY,10,100.5,T2,O2,NSE,EQ',
        'infosys,INE001,01-02-2024,HOLD,10,100.5,T3,O3,NSE,EQ',
        'tcs,INE001,01-02-2024,SELL,0,100.5,T4,O4,NSE,EQ',
        'hdfc,INE001,01-02-2024,SELL,2,0,T5,O5,NSE,EQ',
        'wipro,INE001,01-02-2024,SELL,2,100.5,T6,O6,NSE,EQ',
      ].join('\n');

      const parsed = zerodhaAdapter.parse(csv);
      expect(parsed.errors).toEqual([
        'Row 3: invalid fields',
        'Row 4: invalid fields',
        'Row 5: invalid fields',
        'Row 6: invalid fields',
      ]);
      expect(parsed.legs.map((leg) => leg.instrumentSymbol)).toEqual(['RELIANCE', 'WIPRO']);
    });
  });

  describe('Upstox', () => {
    it('detects an Upstox header case-insensitively and rejects unrelated headers', () => {
      expect(upstoxAdapter.detect(['SYMBOL', 'ISIN', 'TRADE_DATE', 'Transaction_Type', 'Quantity'])).toBe(
        true,
      );
      expect(upstoxAdapter.detect(['SYMBOL', 'ISIN', 'TRADE_DATE', 'TRADE_TYPE'])).toBe(false);
      expect(upstoxAdapter.detect(['TradeID', 'Symbol', 'Buy-Sell', 'Quantity'])).toBe(false);
      expect(upstoxAdapter.detect([])).toBe(false);
    });

    it('parses valid rows into exact normalized legs', () => {
      const csv = [
        upstoxHeader.join(','),
        'reliance,INE002A01018,2024-02-01,sell,7,95.5',
        'tcs,INE002A01021,2024-02-02,BUY,3,120.75',
      ].join('\n');

      expect(upstoxAdapter.parse(csv)).toEqual({
        legs: [
          {
            instrumentSymbol: 'RELIANCE',
            side: 'SELL',
            quantity: '7',
            price: '95.5',
            tradeTimestamp: '2024-02-01T00:00:00Z',
            brokerage: '0',
            taxes: '0',
          },
          {
            instrumentSymbol: 'TCS',
            side: 'BUY',
            quantity: '3',
            price: '120.75',
            tradeTimestamp: '2024-02-02T00:00:00Z',
            brokerage: '0',
            taxes: '0',
          },
        ],
        errors: [],
      });
    });

    it('reports per-row errors and skips invalid rows', () => {
      const csv = [
        upstoxHeader.join(','),
        'reliance,INE001,2024-02-01,BUY,7,95.5',
        ',INE001,2024-02-01,BUY,7,95.5',
        'infosys,INE001,2024-02-01,HOLD,7,95.5',
        'tcs,INE001,2024-02-01,SELL,-1,95.5',
        'hdfc,INE001,2024-02-01,SELL,2,0',
        'wipro,INE001,2024-02-01,SELL,2,95.5',
      ].join('\n');

      const parsed = upstoxAdapter.parse(csv);
      expect(parsed.errors).toEqual([
        'Row 3: invalid fields',
        'Row 4: invalid fields',
        'Row 5: invalid fields',
        'Row 6: invalid fields',
      ]);
      expect(parsed.legs.map((leg) => leg.instrumentSymbol)).toEqual(['RELIANCE', 'WIPRO']);
    });
  });

  describe('IBKR', () => {
    it('detects an IBKR header case-insensitively and rejects unrelated headers', () => {
      expect(ibkrAdapter.detect(['tradeid', 'SYMBOL', 'BUY/SELL', 'Quantity', 'TradePrice'])).toBe(true);
      expect(ibkrAdapter.detect(['Symbol', 'ISIN', 'Trade Date', 'Transaction Type'])).toBe(false);
      expect(ibkrAdapter.detect(['Activity Type', 'Symbol', 'Qty', 'Price', 'Date'])).toBe(false);
      expect(ibkrAdapter.detect([])).toBe(false);
    });

    it('parses TradeID/Symbol/Buy/Sell rows into exact normalized legs', () => {
      const csv = [
        ibkrHeader.join(','),
        '1,aapl,buy,4,150.25,2024-02-01',
        '2,MSFT,sell,2,300.5,2024-02-02',
      ].join('\n');

      expect(ibkrAdapter.parse(csv)).toEqual({
        legs: [
          {
            instrumentSymbol: 'AAPL',
            side: 'BUY',
            quantity: '4',
            price: '150.25',
            tradeTimestamp: '2024-02-01T00:00:00Z',
            brokerage: '0',
            taxes: '0',
          },
          {
            instrumentSymbol: 'MSFT',
            side: 'SELL',
            quantity: '2',
            price: '300.5',
            tradeTimestamp: '2024-02-02T00:00:00Z',
            brokerage: '0',
            taxes: '0',
          },
        ],
        errors: [],
      });
    });

    it('reports per-row errors and skips invalid rows', () => {
      const csv = [
        ibkrHeader.join(','),
        '1,aapl,BUY,4,150.25,2024-02-01',
        '2,,BUY,4,150.25,2024-02-01',
        '3,msft,B,4,150.25,2024-02-01',
        '4,googl,SELL,0,150.25,2024-02-01',
        '5,tsla,SELL,2,-1,2024-02-01',
        '6,nvda,SELL,2,150.25,2024-02-01',
      ].join('\n');

      const parsed = ibkrAdapter.parse(csv);
      expect(parsed.errors).toEqual([
        'Row 3: invalid fields',
        'Row 4: invalid fields',
        'Row 5: invalid fields',
        'Row 6: invalid fields',
      ]);
      expect(parsed.legs.map((leg) => leg.instrumentSymbol)).toEqual(['AAPL', 'NVDA']);
    });
  });

  describe('ThinkorSwim', () => {
    it('detects a TOS header case-insensitively and rejects unrelated headers', () => {
      expect(tosAdapter.detect(['TYPE', 'DATE', 'SYMBOL', 'SIDE', 'QTY', 'PRICE', 'POS EFFECT'])).toBe(true);
      expect(tosAdapter.detect(['Activity Type', 'Symbol', 'Qty', 'Price', 'Date'])).toBe(false);
      expect(tosAdapter.detect(['Symbol', 'ISIN', 'Trade Date', 'Trade Type'])).toBe(false);
      expect(tosAdapter.detect([])).toBe(false);
    });

    it('parses valid rows, normalizes sides and turns negative qty positive', () => {
      const csv = [
        tosHeader.join(','),
        'Trade,2024-02-01,aapl,BUY,-3,120.5,OPENING',
        'Trade,2024-02-02,msft,sell,2,300.25,CLOSING',
      ].join('\n');

      expect(tosAdapter.parse(csv)).toEqual({
        legs: [
          {
            instrumentSymbol: 'AAPL',
            side: 'BUY',
            quantity: '3',
            price: '120.5',
            tradeTimestamp: '2024-02-01T00:00:00Z',
            brokerage: '0',
            taxes: '0',
          },
          {
            instrumentSymbol: 'MSFT',
            side: 'SELL',
            quantity: '2',
            price: '300.25',
            tradeTimestamp: '2024-02-02T00:00:00Z',
            brokerage: '0',
            taxes: '0',
          },
        ],
        errors: [],
      });
    });

    it('normalizes a negative quantity to its absolute value', () => {
      const csv = [tosHeader.join(','), 'Trade,2024-02-01,aapl,BUY,-3,120.5,OPENING'].join('\n');
      const parsed = tosAdapter.parse(csv);
      expect(parsed.errors).toEqual([]);
      expect(parsed.legs[0]?.quantity).toBe('3');
    });

    it('reports per-row errors and skips invalid rows', () => {
      const csv = [
        tosHeader.join(','),
        'Trade,2024-02-01,aapl,BUY,3,120.5,OPENING',
        'Trade,2024-02-01,,BUY,3,120.5,OPENING',
        'Trade,2024-02-01,msft,BUY TO OPEN,3,120.5,OPENING',
        'Trade,2024-02-01,googl,SELL,abc,120.5,OPENING',
        'Trade,2024-02-01,tsla,SELL,2,0,OPENING',
        'Trade,2024-02-01,nvda,SELL,2,120.5,OPENING',
      ].join('\n');

      const parsed = tosAdapter.parse(csv);
      expect(parsed.errors).toEqual([
        'Row 3: invalid fields',
        'Row 4: invalid fields',
        'Row 5: invalid fields',
        'Row 6: invalid fields',
      ]);
      expect(parsed.legs.map((leg) => leg.instrumentSymbol)).toEqual(['AAPL', 'NVDA']);
    });
  });

  describe('Alpaca', () => {
    it('detects an Alpaca header case-insensitively and rejects unrelated headers', () => {
      expect(alpacaAdapter.detect(['ACTIVITY TYPE', 'SYMBOL', 'QTY', 'PRICE', 'DATE'])).toBe(true);
      expect(alpacaAdapter.detect(['Type', 'Date', 'Symbol', 'Side', 'Qty', 'Price', 'Pos Effect'])).toBe(
        false,
      );
      expect(alpacaAdapter.detect(['Symbol', 'ISIN', 'Trade Date', 'Transaction Type'])).toBe(false);
      expect(alpacaAdapter.detect([])).toBe(false);
    });

    it('parses valid rows, normalizes activity type and turns negative qty positive', () => {
      const csv = [
        alpacaHeader.join(','),
        'Buy,aapl,-5,150.25,2024-02-01',
        'sell,msft,2,300.5,2024-02-02',
      ].join('\n');

      expect(alpacaAdapter.parse(csv)).toEqual({
        legs: [
          {
            instrumentSymbol: 'AAPL',
            side: 'BUY',
            quantity: '5',
            price: '150.25',
            tradeTimestamp: '2024-02-01T00:00:00Z',
            brokerage: '0',
            taxes: '0',
          },
          {
            instrumentSymbol: 'MSFT',
            side: 'SELL',
            quantity: '2',
            price: '300.5',
            tradeTimestamp: '2024-02-02T00:00:00Z',
            brokerage: '0',
            taxes: '0',
          },
        ],
        errors: [],
      });
    });

    it('normalizes a negative quantity to its absolute value', () => {
      const csv = [alpacaHeader.join(','), 'Buy,aapl,-5,150.25,2024-02-01'].join('\n');
      const parsed = alpacaAdapter.parse(csv);
      expect(parsed.errors).toEqual([]);
      expect(parsed.legs[0]?.quantity).toBe('5');
    });

    it('reports per-row errors and skips invalid rows', () => {
      const csv = [
        alpacaHeader.join(','),
        'Buy,aapl,5,150.25,2024-02-01',
        'DIVIDEND,aapl,5,150.25,2024-02-01',
        'Buy,,5,150.25,2024-02-01',
        'Buy,msft,0,150.25,2024-02-01',
        'sell,googl,2,-1,2024-02-01',
        'sell,tsla,2,150.25,2024-02-01',
      ].join('\n');

      const parsed = alpacaAdapter.parse(csv);
      expect(parsed.errors).toEqual([
        'Row 3: invalid fields',
        'Row 4: invalid fields',
        'Row 5: invalid fields',
        'Row 6: invalid fields',
      ]);
      expect(parsed.legs.map((leg) => leg.instrumentSymbol)).toEqual(['AAPL', 'TSLA']);
    });
  });

  describe('CSV parsing limitations (documented)', () => {
    it('trims surrounding quotes from simple quoted values', () => {
      const csv = [
        zerodhaHeader.join(','),
        '"RELIANCE",INE002A01018,01-02-2024,BUY,10,100.5,T1,O1,NSE,EQ',
      ].join('\n');
      expect(zerodhaAdapter.parse(csv).legs[0]?.instrumentSymbol).toBe('RELIANCE');
    });

    it('does not honor quoted commas: a comma inside quotes shifts columns and invalidates the row', () => {
      const csv = [
        zerodhaHeader.join(','),
        '"RE,LIANCE",INE002A01018,01-02-2024,BUY,10,100.5,T1,O1,NSE,EQ',
      ].join('\n');
      expect(zerodhaAdapter.parse(csv)).toEqual({ legs: [], errors: ['Row 2: invalid fields'] });
    });

    it('recognizes and parses an IBKR Buy-Sell (hyphen) header', () => {
      const header = ['TradeID', 'Symbol', 'Buy-Sell', 'Quantity', 'TradePrice', 'TradeDate'];
      expect(ibkrAdapter.detect(header)).toBe(true);
      expect(detectBroker(header.join(','))).toBe(ibkrAdapter);
      expect(ibkrAdapter.parse([header.join(','), '1,aapl,BUY,4,150.25,2024-02-01'].join('\n'))).toEqual({
        legs: [
          {
            instrumentSymbol: 'AAPL',
            side: 'BUY',
            quantity: '4',
            price: '150.25',
            tradeTimestamp: '2024-02-01T00:00:00Z',
            brokerage: '0',
            taxes: '0',
          },
        ],
        errors: [],
      });
    });
  });

  it('rejects rows with a missing trade date instead of inventing a timestamp', () => {
    expect(ibkrAdapter.parse([ibkrHeader.join(','), '1,aapl,BUY,4,150.25,'].join('\n'))).toEqual({
      legs: [],
      errors: ['Row 2: invalid fields'],
    });
    expect(tosAdapter.parse([tosHeader.join(','), 'Trade,,aapl,BUY,4,120.5,OPENING'].join('\n'))).toEqual({
      legs: [],
      errors: ['Row 2: invalid fields'],
    });
    expect(alpacaAdapter.parse([alpacaHeader.join(','), 'Buy,aapl,4,150.25,'].join('\n'))).toEqual({
      legs: [],
      errors: ['Row 2: invalid fields'],
    });
  });

  for (const { name, adapter, header } of [
    { name: 'Zerodha', adapter: zerodhaAdapter, header: zerodhaHeader },
    { name: 'Upstox', adapter: upstoxAdapter, header: upstoxHeader },
    { name: 'IBKR', adapter: ibkrAdapter, header: ibkrHeader },
    { name: 'ThinkorSwim', adapter: tosAdapter, header: tosHeader },
    { name: 'Alpaca', adapter: alpacaAdapter, header: alpacaHeader },
  ]) {
    describe(`${name} empty input`, () => {
      it('reports Empty file for empty, whitespace-only and header-only input', () => {
        expect(adapter.parse('')).toEqual({ legs: [], errors: ['Empty file'] });
        expect(adapter.parse('\n \n')).toEqual({ legs: [], errors: ['Empty file'] });
        expect(adapter.parse(header.join(','))).toEqual({ legs: [], errors: ['Empty file'] });
      });
    });
  }
});
