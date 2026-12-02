import { Decimal } from 'decimal.js';

/**
 * MarketDataPort (03 §1): the live/historical bar subscription port.
 * Declared in the pure domain layer; adapters live in packages/db (ingestion).
 */

/** A canonical bar as it travels through the stream layer. All prices/volume are decimal strings. */
export interface StreamBar {
  readonly instrumentId: string;
  readonly timeframe: string;
  readonly barTimestamp: string; // ISO-8601 UTC, millisecond precision
  readonly sessionDate: string; // YYYY-MM-DD exchange-local date
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
  readonly volume: string;
  readonly isPartial: boolean;
  readonly sourceId: string;
  readonly revision: number;
}

/** Event emitted on a bar subscription stream. */
export type BarStreamEvent =
  | { readonly kind: 'bar'; readonly bar: StreamBar }
  | { readonly kind: 'heartbeat'; readonly at: string }
  | {
      readonly kind: 'gap_detected';
      readonly instrumentId: string;
      readonly timeframe: string;
      readonly expectedAt: string;
      readonly lastAt: string | null;
    }
  | { readonly kind: 'reconnecting'; readonly attempt: number }
  | { readonly kind: 'error'; readonly code: string; readonly message: string; readonly fatal: boolean };

/** Sink callback receiving stream events. */
export type BarSink = (event: BarStreamEvent) => void | Promise<void>;

/** Subscription request. */
export interface SubscribeBarsRequest {
  readonly instrumentIds: ReadonlyArray<string>;
  readonly timeframes: ReadonlyArray<string>;
  readonly mode: 'realtime' | 'replay';
  readonly speedMultiplier?: number; // 1 = realtime, >1 accelerated
}

/** Handle returned by subscribeBars. */
export interface SubscriptionHandle {
  readonly id: string;
  /** Stop the stream and release resources. Idempotent. */
  unsubscribe(): void;
  /** Current subscription health. */
  health(): { readonly connected: boolean; readonly lastEventAt: string | null; readonly errorCount: number };
}

/** Validation result for a single bar. */
export interface BarValidationVerdict {
  readonly valid: boolean;
  readonly code?: string;
  readonly message?: string;
}

/** The MarketDataPort interface. */
export interface MarketDataPort {
  subscribeBars(sub: SubscribeBarsRequest, sink: BarSink): Promise<SubscriptionHandle>;
}

/**
 * Pure validation of a streamed bar. Returns a verdict without side effects.
 * OHLC sanity: low <= open, close <= high. All prices positive and finite.
 * Monotonicity and gap detection are stateful and handled by the caller.
 */
export function validateStreamBar(bar: StreamBar, previousClose: string | null): BarValidationVerdict {
  const open = new Decimal(bar.open);
  const high = new Decimal(bar.high);
  const low = new Decimal(bar.low);
  const close = new Decimal(bar.close);
  const volume = new Decimal(bar.volume);

  const fields: ReadonlyArray<readonly [string, Decimal]> = [
    ['open', open],
    ['high', high],
    ['low', low],
    ['close', close],
    ['volume', volume],
  ];
  for (const [name, value] of fields) {
    if (!value.isFinite()) return { valid: false, code: 'NON_FINITE', message: `${name} is not finite` };
    if (value.isNegative() || value.isZero())
      return { valid: false, code: 'NON_POSITIVE', message: `${name} must be positive` };
  }

  if (high.lessThan(low)) return { valid: false, code: 'OHLC_INVALID', message: 'high < low' };
  if (high.lessThan(open) || high.lessThan(close))
    return { valid: false, code: 'OHLC_INVALID', message: 'high below open or close' };
  if (low.greaterThan(open) || low.greaterThan(close))
    return { valid: false, code: 'OHLC_INVALID', message: 'low above open or close' };

  // Gap detection hint: when a previous close exists, the next open should be reasonably close.
  // This is advisory only; the caller decides whether to emit gap_detected.
  if (previousClose !== null) {
    const prev = new Decimal(previousClose);
    if (prev.isPositive() && open.isPositive()) {
      const deviation = open.minus(prev).abs().dividedBy(prev).times(100);
      // > 20% gap between prior close and current open is noteworthy.
      if (deviation.greaterThan(20)) {
        return {
          valid: true,
          code: 'GAP_DETECTED',
          message: `Open deviates ${deviation.toFixed(2)}% from prior close`,
        };
      }
    }
  }

  return { valid: true };
}

/**
 * Determines whether a bar timestamp represents a missed interval relative to the previous bar.
 * Returns the expected next timestamp if a gap exists, or null.
 */
export function detectGap(
  previousTimestamp: string | null,
  currentTimestamp: string,
  timeframe: string,
): { gap: boolean; expectedAt: string | null } {
  if (previousTimestamp === null) return { gap: false, expectedAt: null };
  const expected = addInterval(previousTimestamp, timeframe);
  if (expected === null) return { gap: false, expectedAt: null };
  const current = new Date(currentTimestamp).getTime();
  const expectedTime = new Date(expected).getTime();
  return { gap: current > expectedTime + 1_000, expectedAt: expected }; // >1s tolerance
}

/** Add one timeframe interval to an ISO timestamp. Returns null on unknown timeframe. */
function addInterval(iso: string, timeframe: string): string | null {
  const d = new Date(iso);
  const base = d.getTime();
  let ms = 0;
  const m = /^(\d+)(m|h|D|W|M)$/.exec(timeframe);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2];
  switch (unit) {
    case 'm':
      ms = n * 60_000;
      break;
    case 'h':
      ms = n * 3_600_000;
      break;
    case 'D':
      ms = n * 86_400_000;
      break;
    case 'W':
      ms = n * 7 * 86_400_000;
      break;
    case 'M':
      ms = n * 30 * 86_400_000;
      break; // approximate
    default:
      return null;
  }
  return new Date(base + ms).toISOString();
}
