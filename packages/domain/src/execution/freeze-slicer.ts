// Deterministic NFO/exchange freeze-quantity slicer. Pure, zero I/O.
// Splits an order into child slices each <= freezeQuantity and an exact multiple of lotSize.
import { Decimal } from 'decimal.js';
import type { DecimalString, OrderRecord } from '@tradesoft/contracts';

export class FreezeSliceError extends Error {
  override readonly name = 'FreezeSliceError';
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(code: string, message: string, details: Readonly<Record<string, unknown>> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export interface FreezeSliceInput {
  order: OrderRecord;
  freezeQuantity: string;
  lotSize: string;
  parentIdempotencyKey: string;
}

export interface FreezeSliceResult {
  slices: OrderRecord[];
  sliceCount: number;
}

/**
 * Validates quantity > 0 and quantity % lotSize === 0, then splits into deterministic
 * child slices. If quantity <= freezeQuantity, returns a single slice preserving the
 * parent idempotency key. Otherwise assigns child keys `${parent}:slice:${index}`.
 */
export function sliceOrderByFreezeLimit(input: FreezeSliceInput): FreezeSliceResult {
  const { order, parentIdempotencyKey } = input;
  const freezeQuantity = new Decimal(input.freezeQuantity);
  const lotSize = new Decimal(input.lotSize);
  const quantity = new Decimal(order.quantity);

  if (quantity.lte(0)) {
    throw new FreezeSliceError('FREEZE_INVALID_QUANTITY', 'Order quantity must be positive', {
      orderId: order.orderId,
      quantity: order.quantity,
    });
  }
  if (lotSize.lte(0)) {
    throw new FreezeSliceError('FREEZE_INVALID_LOT_SIZE', 'Lot size must be positive', {
      orderId: order.orderId,
      lotSize: input.lotSize,
    });
  }
  if (!quantity.mod(lotSize).isZero()) {
    throw new FreezeSliceError(
      'FREEZE_LOT_MISMATCH',
      `Quantity ${quantity} is not a multiple of lot size ${lotSize}`,
      { orderId: order.orderId, quantity: order.quantity, lotSize: input.lotSize },
    );
  }
  if (freezeQuantity.lte(0)) {
    throw new FreezeSliceError('FREEZE_INVALID_FREEZE', 'Freeze quantity must be positive', {
      orderId: order.orderId,
      freezeQuantity: input.freezeQuantity,
    });
  }
  if (!freezeQuantity.mod(lotSize).isZero()) {
    throw new FreezeSliceError(
      'FREEZE_LOT_MISMATCH',
      `Freeze quantity ${freezeQuantity} is not a multiple of lot size ${lotSize}`,
      { orderId: order.orderId, freezeQuantity: input.freezeQuantity, lotSize: input.lotSize },
    );
  }

  // Single slice: quantity fits under the freeze limit.
  if (quantity.lte(freezeQuantity)) {
    const single: OrderRecord = {
      ...order,
      idempotencyKey: parentIdempotencyKey,
    };
    return { slices: [single], sliceCount: 1 };
  }

  // Split into deterministic child slices.
  const slices: OrderRecord[] = [];
  let remaining = quantity;
  let sliceIndex = 0;
  while (remaining.gt(0)) {
    const sliceQty = remaining.gt(freezeQuantity) ? freezeQuantity : remaining;
    const child: OrderRecord = {
      ...order,
      orderId: order.orderId,
      quantity: sliceQty.toString() as DecimalString,
      remainingQuantity: sliceQty.toString() as DecimalString,
      filledQuantity: '0' as DecimalString,
      idempotencyKey: `${parentIdempotencyKey}:slice:${sliceIndex}`,
    };
    slices.push(child);
    remaining = remaining.minus(sliceQty);
    sliceIndex++;
  }

  return { slices, sliceCount: slices.length };
}
