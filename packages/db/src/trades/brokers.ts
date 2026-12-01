// Broker adapter abstraction. Read-only: adapters transform broker exports into
// normalized trade legs. No order execution, no fund movement.

import { Decimal } from '@tradesoft/engines';
import { parseDecimalString } from './fifo.ts';

export interface NormalizedLeg {
  instrumentSymbol: string;
  side: 'BUY' | 'SELL';
  quantity: string;
  price: string;
  tradeTimestamp: string;
  brokerage: string;
  taxes: string;
  setup?: string;
}

export interface BrokerAdapter {
  code: string;
  name: string;
  // Returns null if the CSV does not look like this broker's export.
  detect(header: string[]): boolean;
  parse(csv: string): { legs: NormalizedLeg[]; errors: string[] };
}

const ZERO = new Decimal(0).toString();

function positiveDecimal(raw: string | undefined): string | null {
  const value = parseDecimalString(raw);
  return value && value.gt(0) ? value.toString() : null;
}

function positiveMagnitude(raw: string | undefined): string | null {
  const value = parseDecimalString(raw);
  return value && value.abs().gt(0) ? value.abs().toString() : null;
}

function parseCsv(csv: string): string[][] {
  return csv
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((l) => l.split(',').map((c) => c.trim().replace(/^"|"$/g, '')));
}

// Zerodha Tradebook export columns (approx):
// symbol, isin, trade_date, trade_type, quantity, price, trade_id, order_id, exchange, segment
// Charges are in a separate "Charges" report; we approximate brokerage/taxes as 0 here
// and let users reconcile via the generic CSV path if needed.
export const zerodhaAdapter: BrokerAdapter = {
  code: 'ZERODHA',
  name: 'Zerodha (Tradebook CSV)',
  detect(header) {
    const h = header.map((x) => x.toLowerCase());
    return h.includes('trade_type') && h.includes('trade_date') && h.includes('isin');
  },
  parse(csv) {
    const rows = parseCsv(csv);
    if (rows.length < 2) return { legs: [], errors: ['Empty file'] };
    const header = (rows[0] ?? []).map((h) => h.toLowerCase());
    const idx = (n: string) => header.indexOf(n);
    const symI = idx('symbol');
    const typeI = idx('trade_type');
    const qtyI = idx('quantity');
    const priceI = idx('price');
    const dateI = idx('trade_date');
    const legs: NormalizedLeg[] = [];
    const errors: string[] = [];
    for (let i = 1; i < rows.length; i++) {
      const cols = rows[i]!;
      const symbol = symI >= 0 ? (cols[symI] ?? '') : '';
      const type = typeI >= 0 ? (cols[typeI] ?? '').toUpperCase() : '';
      const qty = qtyI >= 0 ? positiveDecimal(cols[qtyI]) : null;
      const price = priceI >= 0 ? positiveDecimal(cols[priceI]) : null;
      const date = dateI >= 0 ? (cols[dateI] ?? '') : '';
      if (!symbol || (type !== 'BUY' && type !== 'SELL') || qty === null || price === null || !date) {
        errors.push(`Row ${i + 1}: invalid fields`);
        continue;
      }
      // Zerodha trade_date is DD-MM-YYYY; convert to ISO date
      const parts = date.split(/[-/]/);
      let isoDate = date;
      if (parts.length === 3 && (parts[2] ?? '').length === 4) {
        isoDate = `${parts[2]!}-${(parts[1] ?? '').padStart(2, '0')}-${(parts[0] ?? '').padStart(2, '0')}`;
      }
      legs.push({
        instrumentSymbol: symbol.toUpperCase(),
        side: type as 'BUY' | 'SELL',
        quantity: qty,
        price,
        tradeTimestamp: `${isoDate}T00:00:00Z`,
        brokerage: ZERO,
        taxes: ZERO,
      });
    }
    return { legs, errors };
  },
};

// Upstox tradebook (approx columns: symbol, isin, trade_date, transaction_type, quantity, price, ...)
export const upstoxAdapter: BrokerAdapter = {
  code: 'UPSTOX',
  name: 'Upstox (Tradebook CSV)',
  detect(header) {
    const h = header.map((x) => x.toLowerCase());
    return h.includes('transaction_type') && h.includes('trade_date');
  },
  parse(csv) {
    const rows = parseCsv(csv);
    if (rows.length < 2) return { legs: [], errors: ['Empty file'] };
    const header = (rows[0] ?? []).map((h) => h.toLowerCase());
    const idx = (n: string) => header.indexOf(n);
    const symI = idx('symbol');
    const typeI = idx('transaction_type');
    const qtyI = idx('quantity');
    const priceI = idx('price');
    const dateI = idx('trade_date');
    const legs: NormalizedLeg[] = [];
    const errors: string[] = [];
    for (let i = 1; i < rows.length; i++) {
      const cols = rows[i]!;
      const symbol = symI >= 0 ? (cols[symI] ?? '') : '';
      const type = typeI >= 0 ? (cols[typeI] ?? '').toUpperCase() : '';
      const qty = qtyI >= 0 ? positiveDecimal(cols[qtyI]) : null;
      const price = priceI >= 0 ? positiveDecimal(cols[priceI]) : null;
      const date = dateI >= 0 ? (cols[dateI] ?? '') : '';
      const side = type === 'BUY' ? 'BUY' : type === 'SELL' ? 'SELL' : null;
      if (!symbol || !side || qty === null || price === null || !date) {
        errors.push(`Row ${i + 1}: invalid fields`);
        continue;
      }
      legs.push({
        instrumentSymbol: symbol.toUpperCase(),
        side,
        quantity: qty,
        price,
        tradeTimestamp: `${date}T00:00:00Z`,
        brokerage: ZERO,
        taxes: ZERO,
      });
    }
    return { legs, errors };
  },
};

// Interactive Brokers Activity Statement (trades section)
function ibkrSideColumn(header: string[]): number {
  const hyphen = header.indexOf('buy-sell');
  return hyphen >= 0 ? hyphen : header.indexOf('buy/sell');
}

export const ibkrAdapter: BrokerAdapter = {
  code: 'IBKR',
  name: 'Interactive Brokers (Activity Statement)',
  detect(header) {
    const h = header.map((x) => x.toLowerCase());
    return h.includes('tradeid') && h.includes('symbol') && ibkrSideColumn(h) >= 0;
  },
  parse(csv) {
    const rows = parseCsv(csv);
    if (rows.length < 2) return { legs: [], errors: ['Empty file'] };
    const header = (rows[0] ?? []).map((h) => h.toLowerCase());
    const idx = (n: string) => header.indexOf(n);
    const symI = idx('symbol');
    const sideI = ibkrSideColumn(header);
    const qtyI = idx('quantity');
    const priceI = idx('tradeprice');
    const dateI = idx('tradedate');
    const legs: NormalizedLeg[] = [];
    const errors: string[] = [];
    for (let i = 1; i < rows.length; i++) {
      const cols = rows[i]!;
      const symbol = symI >= 0 ? (cols[symI] ?? '') : '';
      const side = sideI >= 0 ? (cols[sideI] ?? '').toUpperCase() : '';
      const qty = qtyI >= 0 ? positiveDecimal(cols[qtyI]) : null;
      const price = priceI >= 0 ? positiveDecimal(cols[priceI]) : null;
      const date = dateI >= 0 ? (cols[dateI] ?? '') : '';
      if (!symbol || (side !== 'BUY' && side !== 'SELL') || qty === null || price === null || !date) {
        errors.push('Row ' + (i + 1) + ': invalid fields');
        continue;
      }
      legs.push({
        instrumentSymbol: symbol.toUpperCase(),
        side: side as 'BUY' | 'SELL',
        quantity: qty,
        price,
        tradeTimestamp: date + 'T00:00:00Z',
        brokerage: ZERO,
        taxes: ZERO,
      });
    }
    return { legs, errors };
  },
};

// ThinkorSwim Account Statement
export const tosAdapter: BrokerAdapter = {
  code: 'TOS',
  name: 'ThinkorSwim (Account Statement)',
  detect(header) {
    const h = header.map((x) => x.toLowerCase());
    return h.includes('type') && h.includes('pos effect') && h.includes('symbol');
  },
  parse(csv) {
    const rows = parseCsv(csv);
    if (rows.length < 2) return { legs: [], errors: ['Empty file'] };
    const header = (rows[0] ?? []).map((h) => h.toLowerCase());
    const idx = (n: string) => header.indexOf(n);
    const symI = idx('symbol');
    const sideI = idx('side');
    const qtyI = idx('qty');
    const priceI = idx('price');
    const dateI = idx('date');
    const legs: NormalizedLeg[] = [];
    const errors: string[] = [];
    for (let i = 1; i < rows.length; i++) {
      const cols = rows[i]!;
      const symbol = symI >= 0 ? (cols[symI] ?? '') : '';
      const sideRaw = sideI >= 0 ? (cols[sideI] ?? '').toUpperCase() : '';
      const side = sideRaw === 'BUY' ? 'BUY' : sideRaw === 'SELL' ? 'SELL' : null;
      const qty = qtyI >= 0 ? positiveMagnitude(cols[qtyI]) : null;
      const price = priceI >= 0 ? positiveDecimal(cols[priceI]) : null;
      const date = dateI >= 0 ? (cols[dateI] ?? '') : '';
      if (!symbol || !side || qty === null || price === null || !date) {
        errors.push('Row ' + (i + 1) + ': invalid fields');
        continue;
      }
      legs.push({
        instrumentSymbol: symbol.toUpperCase(),
        side,
        quantity: qty,
        price,
        tradeTimestamp: date + 'T00:00:00Z',
        brokerage: ZERO,
        taxes: ZERO,
      });
    }
    return { legs, errors };
  },
};

// Alpaca trade activity CSV
export const alpacaAdapter: BrokerAdapter = {
  code: 'ALPACA',
  name: 'Alpaca (Trade Activity)',
  detect(header) {
    const h = header.map((x) => x.toLowerCase());
    return h.includes('activity type') && h.includes('symbol') && h.includes('qty');
  },
  parse(csv) {
    const rows = parseCsv(csv);
    if (rows.length < 2) return { legs: [], errors: ['Empty file'] };
    const header = (rows[0] ?? []).map((h) => h.toLowerCase());
    const idx = (n: string) => header.indexOf(n);
    const symI = idx('symbol');
    const typeI = idx('activity type');
    const qtyI = idx('qty');
    const priceI = idx('price');
    const dateI = idx('date');
    const legs: NormalizedLeg[] = [];
    const errors: string[] = [];
    for (let i = 1; i < rows.length; i++) {
      const cols = rows[i]!;
      const symbol = symI >= 0 ? (cols[symI] ?? '') : '';
      const type = typeI >= 0 ? (cols[typeI] ?? '').toLowerCase() : '';
      const side = type === 'buy' ? 'BUY' : type === 'sell' ? 'SELL' : null;
      const qty = qtyI >= 0 ? positiveMagnitude(cols[qtyI]) : null;
      const price = priceI >= 0 ? positiveDecimal(cols[priceI]) : null;
      const date = dateI >= 0 ? (cols[dateI] ?? '') : '';
      if (!symbol || !side || qty === null || price === null || !date) {
        errors.push('Row ' + (i + 1) + ': invalid fields');
        continue;
      }
      legs.push({
        instrumentSymbol: symbol.toUpperCase(),
        side,
        quantity: qty,
        price,
        tradeTimestamp: date + 'T00:00:00Z',
        brokerage: ZERO,
        taxes: ZERO,
      });
    }
    return { legs, errors };
  },
};

export const BROKER_ADAPTERS: BrokerAdapter[] = [
  zerodhaAdapter,
  upstoxAdapter,
  ibkrAdapter,
  tosAdapter,
  alpacaAdapter,
];

export function detectBroker(csv: string): BrokerAdapter | null {
  const firstLine = csv.split(/\r?\n/).find((l) => l.trim().length > 0) ?? '';
  const header = firstLine.split(',').map((h) => h.trim().toLowerCase().replace(/^"|"$/g, ''));
  for (const a of BROKER_ADAPTERS) {
    if (a.detect(header)) return a;
  }
  return null;
}
