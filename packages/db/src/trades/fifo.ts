// Pure FIFO matching and P&L arithmetic for trade imports.
// Financial values are decimal strings end to end; no float arithmetic, no clocks.

import { Decimal } from '@tradesoft/engines';

export interface FifoLeg {
  id: string;
  instrumentSymbol: string;
  side: 'BUY' | 'SELL';
  quantity: string;
  price: string;
  tradeTimestamp: string;
  brokerage: string;
  taxes: string;
  setupCode?: string | null;
}

export interface FifoMatchedTrade {
  entryLegId: string;
  exitLegId: string;
  side: 'LONG' | 'SHORT';
  quantity: string;
  entryPrice: string;
  exitPrice: string;
  entryTimestamp: string;
  exitTimestamp: string;
  holdingMinutes: number | null;
  grossPnl: string;
  charges: string;
  netPnl: string;
  setupCode: string | null;
}

/** Validate a wire/database decimal string. Returns null instead of throwing. */
export function parseDecimalString(raw: string | null | undefined): Decimal | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const value = new Decimal(trimmed);
    return value.isFinite() ? value : null;
  } catch {
    return null;
  }
}

function decimalOrZero(raw: string | null | undefined): Decimal {
  return parseDecimalString(raw) ?? new Decimal(0);
}

function holdingMinutes(entryTimestamp: string, exitTimestamp: string): number | null {
  const entry = Date.parse(entryTimestamp);
  const exit = Date.parse(exitTimestamp);
  if (!Number.isFinite(entry) || !Number.isFinite(exit)) return null;
  return Math.round((exit - entry) / 60000);
}

interface OpenLeg {
  id: string;
  remaining: Decimal;
  price: Decimal;
  tradeTimestamp: string;
  brokerage: Decimal;
  taxes: Decimal;
  setupCode: string | null;
}

/**
 * Match BUY/SELL legs FIFO per call-ordered stream and compute P&L exactly.
 * Callers group and timestamp-sort legs before passing them in.
 */
export function matchFifoTrades(legs: readonly FifoLeg[]): FifoMatchedTrade[] {
  const buys: OpenLeg[] = [];
  const sells: OpenLeg[] = [];

  for (const leg of legs) {
    const quantity = parseDecimalString(leg.quantity);
    const price = parseDecimalString(leg.price);
    if (!quantity || !price || !quantity.gt(0) || !price.gt(0)) continue;
    const open: OpenLeg = {
      id: leg.id,
      remaining: quantity,
      price,
      tradeTimestamp: leg.tradeTimestamp,
      brokerage: decimalOrZero(leg.brokerage),
      taxes: decimalOrZero(leg.taxes),
      setupCode: leg.setupCode ?? null,
    };
    if (leg.side === 'BUY') buys.push(open);
    else sells.push(open);
  }

  const trades: FifoMatchedTrade[] = [];
  let buyIndex = 0;
  let sellIndex = 0;

  while (buyIndex < buys.length && sellIndex < sells.length) {
    const buy = buys[buyIndex]!;
    const sell = sells[sellIndex]!;
    const quantity = buy.remaining.lte(sell.remaining) ? buy.remaining : sell.remaining;
    const isLong = Date.parse(buy.tradeTimestamp) <= Date.parse(sell.tradeTimestamp);
    const entry = isLong ? buy : sell;
    const exit = isLong ? sell : buy;
    const priceDelta = isLong ? exit.price.minus(entry.price) : entry.price.minus(exit.price);
    const grossPnl = priceDelta.mul(quantity);
    const charges = buy.brokerage.plus(buy.taxes).plus(sell.brokerage).plus(sell.taxes);

    trades.push({
      entryLegId: entry.id,
      exitLegId: exit.id,
      side: isLong ? 'LONG' : 'SHORT',
      quantity: quantity.toString(),
      entryPrice: entry.price.toString(),
      exitPrice: exit.price.toString(),
      entryTimestamp: entry.tradeTimestamp,
      exitTimestamp: exit.tradeTimestamp,
      holdingMinutes: holdingMinutes(entry.tradeTimestamp, exit.tradeTimestamp),
      grossPnl: grossPnl.toString(),
      charges: charges.toString(),
      netPnl: grossPnl.minus(charges).toString(),
      setupCode: buy.setupCode ?? sell.setupCode ?? null,
    });

    buy.remaining = buy.remaining.minus(quantity);
    sell.remaining = sell.remaining.minus(quantity);
    if (buy.remaining.lte(0)) buyIndex += 1;
    if (sell.remaining.lte(0)) sellIndex += 1;
  }

  return trades;
}
