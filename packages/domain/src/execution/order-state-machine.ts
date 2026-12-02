// Pure order state machine. Zero I/O, no clock, no randomness.
// 01 §3: every transition is explicit; terminal states are enforced by the matrix.
import { Decimal } from 'decimal.js';
import type { OrderRecord, OrderStatus } from '@tradesoft/contracts';

export class OrderStateInvariantError extends Error {
  override readonly name = 'OrderStateInvariantError';
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(code: string, message: string, details: Readonly<Record<string, unknown>> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export type OrderEvent =
  | { kind: 'ORDER_ACCEPTED'; status: 'CREATED' }
  | { kind: 'RISK_APPROVED' }
  | { kind: 'RISK_REJECTED'; reason: string }
  | { kind: 'SUBMITTED_TO_BROKER' }
  | { kind: 'FILL'; brokerFillId: string; fillQty: string; fillPrice: string; fillTimestamp: string }
  | { kind: 'CANCEL_REQUESTED' }
  | { kind: 'CANCELLED' }
  | { kind: 'BROKER_REJECTED'; code: string; reason: string }
  | { kind: 'EXPIRED' };

const TERMINAL_STATES: ReadonlySet<OrderStatus> = new Set([
  'RISK_REJECTED',
  'BROKER_REJECTED',
  'FILLED',
  'CANCELLED',
  'EXPIRED',
]);

function isSameTerminalEvent(order: OrderRecord, event: OrderEvent): boolean {
  const status = order.status as OrderStatus;
  if (status === 'FILLED' && event.kind === 'FILL') return true;
  if (status === 'CANCELLED' && event.kind === 'CANCELLED') return true;
  if (status === 'RISK_REJECTED' && event.kind === 'RISK_REJECTED') return true;
  if (status === 'BROKER_REJECTED' && event.kind === 'BROKER_REJECTED') return true;
  if (status === 'EXPIRED' && event.kind === 'EXPIRED') return true;
  return false;
}
export function applyOrderEvent(order: OrderRecord, event: OrderEvent): OrderRecord {
  const next: Record<string, unknown> = { ...order };

  if (TERMINAL_STATES.has(order.status as OrderStatus)) {
    if (isSameTerminalEvent(order, event)) return order;
    throw new OrderStateInvariantError(
      'ORDER_STATE_TERMINAL',
      `Order ${order.orderId} is in terminal state ${order.status}; no further transitions allowed`,
      { orderId: order.orderId, currentStatus: order.status, eventKind: event.kind },
    );
  }

  switch (event.kind) {
    case 'ORDER_ACCEPTED':
      if (order.status !== 'CREATED')
        throw new OrderStateInvariantError(
          'ORDER_STATE_INVALID_TRANSITION',
          `ORDER_ACCEPTED is only valid in CREATED state, current: ${order.status}`,
          { orderId: order.orderId, currentStatus: order.status },
        );
      next.status = 'CREATED';
      break;
    case 'RISK_APPROVED':
      if (order.status !== 'CREATED')
        throw new OrderStateInvariantError(
          'ORDER_STATE_INVALID_TRANSITION',
          `RISK_APPROVED is only valid in CREATED state, current: ${order.status}`,
          { orderId: order.orderId, currentStatus: order.status },
        );
      next.status = 'RISK_APPROVED';
      break;
    case 'RISK_REJECTED':
      if (order.status !== 'CREATED')
        throw new OrderStateInvariantError(
          'ORDER_STATE_INVALID_TRANSITION',
          `RISK_REJECTED is only valid in CREATED state, current: ${order.status}`,
          { orderId: order.orderId, currentStatus: order.status },
        );
      next.status = 'RISK_REJECTED';
      break;
    case 'SUBMITTED_TO_BROKER':
      if (order.status !== 'RISK_APPROVED')
        throw new OrderStateInvariantError(
          'ORDER_STATE_INVALID_TRANSITION',
          `SUBMITTED_TO_BROKER is only valid in RISK_APPROVED state, current: ${order.status}`,
          { orderId: order.orderId, currentStatus: order.status },
        );
      next.status = 'SUBMITTING';
      break;
    default:
      return applyOrderEventRest(order, event, next);
  }

  next.updatedAt = order.updatedAt;
  return next as OrderRecord;
}
function applyOrderEventRest(
  order: OrderRecord,
  event: OrderEvent,
  next: Record<string, unknown>,
): OrderRecord {
  switch (event.kind) {
    case 'FILL': {
      if (order.status !== 'SUBMITTING' && order.status !== 'OPEN' && order.status !== 'PARTIAL_FILL')
        throw new OrderStateInvariantError(
          'ORDER_STATE_INVALID_TRANSITION',
          `FILL is not allowed in state ${order.status}`,
          { orderId: order.orderId, currentStatus: order.status },
        );

      const brokerFillIds = (order as unknown as { brokerFillIds?: string[] }).brokerFillIds ?? [];
      if (brokerFillIds.includes(event.brokerFillId)) return order;

      const qty = new Decimal(order.quantity);
      const filled = new Decimal(order.filledQuantity);
      const fillQty = new Decimal(event.fillQty);
      if (fillQty.lte(0))
        throw new OrderStateInvariantError('ORDER_STATE_INVALID_FILL', 'Fill quantity must be positive', {
          orderId: order.orderId,
          fillQty: event.fillQty,
        });

      const newFilled = filled.plus(fillQty);
      if (newFilled.gt(qty))
        throw new OrderStateInvariantError(
          'ORDER_STATE_OVERFILL',
          `Fill of ${fillQty} would exceed remaining quantity ${qty.minus(filled)}`,
          {
            orderId: order.orderId,
            quantity: qty.toString(),
            filledQuantity: filled.toString(),
            fillQty: event.fillQty,
            wouldBeFilled: newFilled.toString(),
          },
        );

      const prevCost = filled.mul(new Decimal(order.averageFillPrice ?? '0'));
      const newCost = prevCost.plus(fillQty.mul(new Decimal(event.fillPrice)));
      const newAvgPrice = newFilled.gt(0) ? newCost.div(newFilled) : new Decimal(0);

      next.filledQuantity = newFilled.toString();
      next.remainingQuantity = qty.minus(newFilled).toString();
      next.averageFillPrice = newAvgPrice.toString();
      (next as unknown as { brokerFillIds?: string[] }).brokerFillIds = [
        ...brokerFillIds,
        event.brokerFillId,
      ];

      if (newFilled.eq(qty)) next.status = 'FILLED';
      else if (order.status === 'SUBMITTING') next.status = 'OPEN';
      else next.status = 'PARTIAL_FILL';
      next.updatedAt = event.fillTimestamp;
      return next as OrderRecord;
    }
    case 'CANCEL_REQUESTED':
      if (order.status === 'SUBMITTING') next.status = 'CANCELLED';
      else if (order.status === 'OPEN' || order.status === 'PARTIAL_FILL') next.status = 'CANCEL_PENDING';
      else
        throw new OrderStateInvariantError(
          'ORDER_STATE_INVALID_TRANSITION',
          `CANCEL_REQUESTED is not allowed in state ${order.status}`,
          { orderId: order.orderId, currentStatus: order.status },
        );
      break;
    case 'CANCELLED':
      if (
        order.status !== 'RISK_APPROVED' &&
        order.status !== 'SUBMITTING' &&
        order.status !== 'OPEN' &&
        order.status !== 'PARTIAL_FILL' &&
        order.status !== 'CANCEL_PENDING'
      )
        throw new OrderStateInvariantError(
          'ORDER_STATE_INVALID_TRANSITION',
          `CANCELLED is not allowed in state ${order.status}`,
          { orderId: order.orderId, currentStatus: order.status },
        );
      next.status = 'CANCELLED';
      break;
    case 'BROKER_REJECTED':
      if (order.status !== 'SUBMITTING' && order.status !== 'OPEN')
        throw new OrderStateInvariantError(
          'ORDER_STATE_INVALID_TRANSITION',
          `BROKER_REJECTED is not allowed in state ${order.status}`,
          { orderId: order.orderId, currentStatus: order.status },
        );
      next.status = 'BROKER_REJECTED';
      break;
    case 'EXPIRED':
      if (order.status !== 'OPEN' && order.status !== 'PARTIAL_FILL')
        throw new OrderStateInvariantError(
          'ORDER_STATE_INVALID_TRANSITION',
          `EXPIRED is not allowed in state ${order.status}`,
          { orderId: order.orderId, currentStatus: order.status },
        );
      next.status = 'EXPIRED';
      break;
  }
  next.updatedAt = order.updatedAt;
  return next as OrderRecord;
}
