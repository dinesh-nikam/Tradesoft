import { Decimal } from '../decimal.ts';
import { computeBrickSize } from './brick-size.ts';

export interface RenkoBarInput {
  bucketStart: Date;
  sessionDate: string;
  open: Decimal | number | string;
  high: Decimal | number | string;
  low: Decimal | number | string;
  close: Decimal | number | string;
  isPartial?: boolean | undefined;
  qualityStatus?: string | undefined;
}

export interface RenkoConfig {
  brickPct: Decimal | number | string;
  reversalBricks?: number | undefined; // default 2
  priceSource?: 'CLOSE' | 'HIGH_LOW' | undefined; // default 'CLOSE'
  tickSize?: Decimal | number | string | undefined; // default '0.05'
}

export interface RenkoBrickOutput {
  seq: number;
  direction: 'UP' | 'DOWN';
  open: Decimal;
  high: Decimal;
  low: Decimal;
  close: Decimal;
  brickSize: Decimal;
  isReversal: boolean;
  sourceBucketStart: Date;
  sourceSessionDate: string;
}

export interface RenkoState {
  anchorPrice: Decimal;
  anchorBucket: Date;
  brickSizeAbs: Decimal;
  lastClose: Decimal;
  direction: 'NONE' | 'UP' | 'DOWN';
  seq: number;
  lastBrickAt: Date | null;
  lastBrickClose: Decimal | null;
  brickCount: number;
}

export interface RenkoResult {
  bricks: RenkoBrickOutput[];
  state: RenkoState;
}

/**
 * Pure Renko brick generator (04 §5).
 * Follows Rules P1–P5: pure, deterministic, decimal.js, no I/O, exact arithmetic.
 */
export function generateRenko(
  bars: readonly RenkoBarInput[],
  config: RenkoConfig,
  initialState?: RenkoState,
): RenkoResult {
  const reversalBricks = config.reversalBricks ?? 2;
  const priceSource = config.priceSource ?? 'CLOSE';
  const tickSize = new Decimal(config.tickSize ?? '0.05');
  const brickPct = new Decimal(config.brickPct);

  // 1. Filter eligible bars (04 §5.3)
  // Eligibility: isPartial = false, qualityStatus <> 'QUARANTINED', and close > 0
  const eligibleBars: Array<{
    bucketStart: Date;
    sessionDate: string;
    open: Decimal;
    high: Decimal;
    low: Decimal;
    close: Decimal;
  }> = [];

  for (const b of bars) {
    if (b.isPartial) continue;
    if (b.qualityStatus === 'QUARANTINED') break; // Refuse to advance past quarantined bar (04 §3.2, §5.3)
    const close = new Decimal(b.close);
    if (close.isZero() || close.isNegative()) continue;

    eligibleBars.push({
      bucketStart: b.bucketStart,
      sessionDate: b.sessionDate,
      open: new Decimal(b.open),
      high: new Decimal(b.high),
      low: new Decimal(b.low),
      close,
    });
  }

  // If no eligible bars and no initial state, return empty result
  if (eligibleBars.length === 0 && !initialState) {
    return {
      bricks: [],
      state: {
        anchorPrice: new Decimal(0),
        anchorBucket: new Date(0),
        brickSizeAbs: new Decimal(0),
        lastClose: new Decimal(0),
        direction: 'NONE',
        seq: 0,
        lastBrickAt: null,
        lastBrickClose: null,
        brickCount: 0,
      },
    };
  }

  // 2. Initialize or resume state (04 §5.3, §5.11)
  let anchorPrice: Decimal;
  let anchorBucket: Date;
  let brickSizeAbs: Decimal;
  let lastClose: Decimal;
  let direction: 'NONE' | 'UP' | 'DOWN';
  let seq: number;
  let lastBrickAt: Date | null;
  let lastBrickClose: Decimal | null;
  let brickCount: number;
  let startIndex = 0;

  if (initialState) {
    anchorPrice = new Decimal(initialState.anchorPrice);
    anchorBucket = new Date(initialState.anchorBucket);
    brickSizeAbs = new Decimal(initialState.brickSizeAbs);
    lastClose = new Decimal(initialState.lastClose);
    direction = initialState.direction;
    seq = initialState.seq;
    lastBrickAt = initialState.lastBrickAt ? new Date(initialState.lastBrickAt) : null;
    lastBrickClose = initialState.lastBrickClose ? new Decimal(initialState.lastBrickClose) : null;
    brickCount = initialState.brickCount;
    startIndex = 0;
  } else {
    const firstBar = eligibleBars[0]!;
    anchorPrice = firstBar.close;
    anchorBucket = firstBar.bucketStart;
    brickSizeAbs = computeBrickSize(anchorPrice, brickPct, tickSize);
    lastClose = anchorPrice;
    direction = 'NONE';
    seq = 0;
    lastBrickAt = null;
    lastBrickClose = null;
    brickCount = 0;
    // At anchor, nothing is emitted from the close of the first bar (04 §5.10)
    startIndex = 1;
  }

  const reversalDistance = brickSizeAbs.times(new Decimal(reversalBricks));
  const bricks: RenkoBrickOutput[] = [];

  // Helper to emit a single brick
  function emitBrick(
    dir: 'UP' | 'DOWN',
    open: Decimal,
    close: Decimal,
    isReversal: boolean,
    barBucket: Date,
    barSessionDate: string,
  ) {
    seq++;
    brickCount++;
    const brick: RenkoBrickOutput = {
      seq,
      direction: dir,
      open,
      high: dir === 'UP' ? close : open,
      low: dir === 'UP' ? open : close,
      close,
      brickSize: brickSizeAbs,
      isReversal,
      sourceBucketStart: barBucket,
      sourceSessionDate: barSessionDate,
    };
    bricks.push(brick);
    lastBrickAt = barBucket;
    lastBrickClose = close;
  }

  // Helper to process a price level against current state (04 §5.5, §5.6)
  function stepPrice(p: Decimal, barBucket: Date, barSessionDate: string) {
    if (direction === 'NONE') {
      while (p.greaterThanOrEqualTo(lastClose.plus(brickSizeAbs))) {
        const nextClose = lastClose.plus(brickSizeAbs);
        emitBrick('UP', lastClose, nextClose, false, barBucket, barSessionDate);
        lastClose = nextClose;
        direction = 'UP';
      }

      while (p.lessThanOrEqualTo(lastClose.minus(brickSizeAbs))) {
        const nextClose = lastClose.minus(brickSizeAbs);
        emitBrick('DOWN', lastClose, nextClose, false, barBucket, barSessionDate);
        lastClose = nextClose;
        direction = 'DOWN';
      }
    } else if (direction === 'UP') {
      // Reversal threshold check: last_close - reversal_distance
      const reversalThreshold = lastClose.minus(reversalDistance);

      if (p.lessThanOrEqualTo(reversalThreshold)) {
        // Emit reversal bricks
        for (let k = 1; k <= reversalBricks; k++) {
          const nextClose = lastClose.minus(brickSizeAbs);
          emitBrick('DOWN', lastClose, nextClose, k === 1, barBucket, barSessionDate);
          lastClose = nextClose;
        }
        direction = 'DOWN';

        // Continue down on the remainder of movement
        while (p.lessThanOrEqualTo(lastClose.minus(brickSizeAbs))) {
          const nextClose = lastClose.minus(brickSizeAbs);
          emitBrick('DOWN', lastClose, nextClose, false, barBucket, barSessionDate);
          lastClose = nextClose;
        }
      } else {
        // Continuation up
        while (p.greaterThanOrEqualTo(lastClose.plus(brickSizeAbs))) {
          const nextClose = lastClose.plus(brickSizeAbs);
          emitBrick('UP', lastClose, nextClose, false, barBucket, barSessionDate);
          lastClose = nextClose;
        }
      }
    } else if (direction === 'DOWN') {
      // Reversal threshold check: last_close + reversal_distance
      const reversalThreshold = lastClose.plus(reversalDistance);

      if (p.greaterThanOrEqualTo(reversalThreshold)) {
        // Emit reversal bricks
        for (let k = 1; k <= reversalBricks; k++) {
          const nextClose = lastClose.plus(brickSizeAbs);
          emitBrick('UP', lastClose, nextClose, k === 1, barBucket, barSessionDate);
          lastClose = nextClose;
        }
        direction = 'UP';

        // Continue up on the remainder of movement
        while (p.greaterThanOrEqualTo(lastClose.plus(brickSizeAbs))) {
          const nextClose = lastClose.plus(brickSizeAbs);
          emitBrick('UP', lastClose, nextClose, false, barBucket, barSessionDate);
          lastClose = nextClose;
        }
      } else {
        // Continuation down
        while (p.lessThanOrEqualTo(lastClose.minus(brickSizeAbs))) {
          const nextClose = lastClose.minus(brickSizeAbs);
          emitBrick('DOWN', lastClose, nextClose, false, barBucket, barSessionDate);
          lastClose = nextClose;
        }
      }
    }
  }

  // 3. Process bars
  for (let i = startIndex; i < eligibleBars.length; i++) {
    const bar = eligibleBars[i]!;

    if (priceSource === 'CLOSE') {
      stepPrice(bar.close, bar.bucketStart, bar.sessionDate);
    } else {
      // HIGH_LOW mode (04 §5.7)
      const upDistance = bar.high.minus(lastClose);
      const downDistance = lastClose.minus(bar.low);

      let processHighFirst: boolean;
      if (upDistance.greaterThan(downDistance)) {
        processHighFirst = true;
      } else if (downDistance.greaterThan(upDistance)) {
        processHighFirst = false;
      } else {
        // Tie-breaker: close >= open -> up first, else down first
        processHighFirst = bar.close.greaterThanOrEqualTo(bar.open);
      }

      if (processHighFirst) {
        stepPrice(bar.high, bar.bucketStart, bar.sessionDate);
        stepPrice(bar.low, bar.bucketStart, bar.sessionDate);
      } else {
        stepPrice(bar.low, bar.bucketStart, bar.sessionDate);
        stepPrice(bar.high, bar.bucketStart, bar.sessionDate);
      }
    }
  }

  return {
    bricks,
    state: {
      anchorPrice,
      anchorBucket,
      brickSizeAbs,
      lastClose,
      direction,
      seq,
      lastBrickAt,
      lastBrickClose,
      brickCount,
    },
  };
}
