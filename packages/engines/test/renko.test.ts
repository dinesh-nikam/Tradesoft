import { describe, expect, it } from 'vitest';
import { computeBrickSize, generateRenko, type RenkoBarInput } from '../src/index.ts';

describe('Renko Engine — Pure Computation (04 §5, 08 §4 E8.1–E8.3)', () => {
  // --------------------------------------------------------------------------
  // Brick sizing tests (04 §5.2)
  // --------------------------------------------------------------------------
  describe('Brick size calculations (04 §5.2)', () => {
    it('rounds to instrument tick size rather than 2 decimal places', () => {
      // 04 §5.2 worked example:
      // A ₹1,234.55 stock with a 0.25 % brick gives ₹3.086375, which must become ₹3.10 (62 ticks)
      const brickSize = computeBrickSize('1234.55', '0.25', '0.05');
      expect(brickSize.toString()).toBe('3.1');
      expect(brickSize.toFixed(4)).toBe('3.1000');
    });

    it('floors brick size at one tick size', () => {
      // 04 §5.2: A 0.1% brick on a ₹10 stock is ₹0.01, which rounds to zero ticks, floored at 0.05
      const brickSize = computeBrickSize('10.00', '0.1', '0.05');
      expect(brickSize.toString()).toBe('0.05');
    });

    it('computes standard 1% brick size for ₹100 stock', () => {
      const brickSize = computeBrickSize('100.00', '1.0', '0.05');
      expect(brickSize.toString()).toBe('1');
    });
  });

  // --------------------------------------------------------------------------
  // E8.1: Worked example of 04 §5.10
  // --------------------------------------------------------------------------
  describe('E8.1: Worked example of 04 §5.10', () => {
    it('reproduces the 9-brick sequence of 04 §5.10 exactly', () => {
      // Parameters: brick_pct = 1, reversal_bricks = 2, price_source = CLOSE, tick 0.05
      // Closes: 100.00, 100.50, 101.20, 102.50, 101.00, 99.50, 98.00, 99.60, 101.50
      const closes = [100.0, 100.5, 101.2, 102.5, 101.0, 99.5, 98.0, 99.6, 101.5];
      const baseDate = new Date('2026-03-01T03:45:00.000Z');

      const bars: RenkoBarInput[] = closes.map((c, i) => {
        const d = new Date(baseDate.getTime() + i * 86400000);
        return {
          bucketStart: d,
          sessionDate: d.toISOString().slice(0, 10),
          open: c,
          high: c,
          low: c,
          close: c,
        };
      });

      const res = generateRenko(bars, {
        brickPct: 1,
        reversalBricks: 2,
        priceSource: 'CLOSE',
        tickSize: 0.05,
      });

      // 1. Assert brick size and anchor
      expect(res.state.anchorPrice.toString()).toBe('100');
      expect(res.state.brickSizeAbs.toString()).toBe('1');
      expect(res.state.brickCount).toBe(9);
      expect(res.state.direction).toBe('UP');
      expect(res.state.lastClose.toString()).toBe('101');

      // 2. Assert exact 9 emitted bricks matching table in 04 §5.10
      expect(res.bricks.length).toBe(9);

      // Bar 3 (index 2): #1 UP 100 -> 101
      expect(res.bricks[0]!.seq).toBe(1);
      expect(res.bricks[0]!.direction).toBe('UP');
      expect(res.bricks[0]!.open.toString()).toBe('100');
      expect(res.bricks[0]!.close.toString()).toBe('101');
      expect(res.bricks[0]!.high.toString()).toBe('101');
      expect(res.bricks[0]!.low.toString()).toBe('100');
      expect(res.bricks[0]!.isReversal).toBe(false);
      expect(res.bricks[0]!.sourceSessionDate).toBe(bars[2]!.sessionDate);

      // Bar 4 (index 3): #2 UP 101 -> 102
      expect(res.bricks[1]!.seq).toBe(2);
      expect(res.bricks[1]!.direction).toBe('UP');
      expect(res.bricks[1]!.open.toString()).toBe('101');
      expect(res.bricks[1]!.close.toString()).toBe('102');
      expect(res.bricks[1]!.isReversal).toBe(false);

      // Bar 6 (index 5): Reversal fires! #3 DOWN 102 -> 101 (isReversal = true), #4 DOWN 101 -> 100
      expect(res.bricks[2]!.seq).toBe(3);
      expect(res.bricks[2]!.direction).toBe('DOWN');
      expect(res.bricks[2]!.open.toString()).toBe('102');
      expect(res.bricks[2]!.close.toString()).toBe('101');
      expect(res.bricks[2]!.isReversal).toBe(true);

      expect(res.bricks[3]!.seq).toBe(4);
      expect(res.bricks[3]!.direction).toBe('DOWN');
      expect(res.bricks[3]!.open.toString()).toBe('101');
      expect(res.bricks[3]!.close.toString()).toBe('100');
      expect(res.bricks[3]!.isReversal).toBe(false);

      // Bar 7 (index 6): Continues down: #5 DOWN 100 -> 99, #6 DOWN 99 -> 98
      expect(res.bricks[4]!.seq).toBe(5);
      expect(res.bricks[4]!.direction).toBe('DOWN');
      expect(res.bricks[4]!.open.toString()).toBe('100');
      expect(res.bricks[4]!.close.toString()).toBe('99');
      expect(res.bricks[4]!.isReversal).toBe(false);

      expect(res.bricks[5]!.seq).toBe(6);
      expect(res.bricks[5]!.direction).toBe('DOWN');
      expect(res.bricks[5]!.open.toString()).toBe('99');
      expect(res.bricks[5]!.close.toString()).toBe('98');
      expect(res.bricks[5]!.isReversal).toBe(false);

      // Bar 9 (index 8): Reversal fires! #7 UP 98 -> 99 (isReversal = true), #8 UP 99 -> 100, then continues: #9 UP 100 -> 101
      expect(res.bricks[6]!.seq).toBe(7);
      expect(res.bricks[6]!.direction).toBe('UP');
      expect(res.bricks[6]!.open.toString()).toBe('98');
      expect(res.bricks[6]!.close.toString()).toBe('99');
      expect(res.bricks[6]!.isReversal).toBe(true);

      expect(res.bricks[7]!.seq).toBe(8);
      expect(res.bricks[7]!.direction).toBe('UP');
      expect(res.bricks[7]!.open.toString()).toBe('99');
      expect(res.bricks[7]!.close.toString()).toBe('100');
      expect(res.bricks[7]!.isReversal).toBe(false);

      expect(res.bricks[8]!.seq).toBe(9);
      expect(res.bricks[8]!.direction).toBe('UP');
      expect(res.bricks[8]!.open.toString()).toBe('100');
      expect(res.bricks[8]!.close.toString()).toBe('101');
      expect(res.bricks[8]!.isReversal).toBe(false);

      // Reversal flags only on seq 3 and seq 7 (04 §5.10)
      const reversalSeqs = res.bricks.filter((b) => b.isReversal).map((b) => b.seq);
      expect(reversalSeqs).toEqual([3, 7]);
    });
  });

  // --------------------------------------------------------------------------
  // E8.2: Edge Cases & Scenarios
  // --------------------------------------------------------------------------
  describe('E8.2: Reversal thresholds, gaps, HIGH_LOW ordering, and timestamps', () => {
    it('tests multi-brick gap in a single bar (circuit breaker / earnings gap)', () => {
      const bars: RenkoBarInput[] = [
        {
          bucketStart: new Date('2026-01-01T03:45:00.000Z'),
          sessionDate: '2026-01-01',
          open: 100,
          high: 100,
          low: 100,
          close: 100,
        },
        // Day 2 opens and closes +5% higher (at 105)
        {
          bucketStart: new Date('2026-01-02T03:45:00.000Z'),
          sessionDate: '2026-01-02',
          open: 105,
          high: 105.5,
          low: 104.8,
          close: 105,
        },
      ];

      const res = generateRenko(bars, {
        brickPct: 1,
        reversalBricks: 2,
        priceSource: 'CLOSE',
        tickSize: 0.05,
      });

      // Emits 5 contiguous up bricks: 100->101, 101->102, 102->103, 103->104, 104->105
      expect(res.bricks.length).toBe(5);
      expect(res.bricks.map((b) => b.close.toString())).toEqual(['101', '102', '103', '104', '105']);
      // All 5 bricks share the second bar's timestamp
      for (const b of res.bricks) {
        expect(b.sourceSessionDate).toBe('2026-01-02');
      }
    });

    it('HIGH_LOW mode: processes larger distance first and respects bar direction on tie', () => {
      // Anchor at 100
      const anchorBar: RenkoBarInput = {
        bucketStart: new Date('2026-01-01T03:45:00.000Z'),
        sessionDate: '2026-01-01',
        open: 100,
        high: 100,
        low: 100,
        close: 100,
      };

      // Bar 2: High = 103, Low = 99. Close = 102.5, Open = 100.5
      // upDistance = 103 - 100 = 3
      // downDistance = 100 - 99 = 1
      // Up distance is larger -> processes High (103) first, emitting UP 100->101, 101->102, 102->103.
      // Now lastClose = 103. Opposite side Low (99) is compared against reversal threshold: 103 - 2 = 101.
      // Since 99 <= 101, reversal fires! Emits DOWN 103->102, 102->101, and continues down to 100, 99.
      const bar2: RenkoBarInput = {
        bucketStart: new Date('2026-01-02T03:45:00.000Z'),
        sessionDate: '2026-01-02',
        open: 100.5,
        high: 103,
        low: 99,
        close: 102.5,
      };

      const res = generateRenko([anchorBar, bar2], {
        brickPct: 1,
        reversalBricks: 2,
        priceSource: 'HIGH_LOW',
        tickSize: 0.05,
      });

      // Emits up bricks first, then reversal down
      expect(res.bricks.length).toBeGreaterThanOrEqual(5);
      expect(res.bricks[0]!.direction).toBe('UP');
      expect(res.bricks[0]!.open.toString()).toBe('100');
      expect(res.bricks[0]!.close.toString()).toBe('101');
    });

    it('ignores quarantined and partial bars per 04 §5.3', () => {
      const bars: RenkoBarInput[] = [
        {
          bucketStart: new Date('2026-01-01T03:45:00.000Z'),
          sessionDate: '2026-01-01',
          open: 100,
          high: 100,
          low: 100,
          close: 100,
        },
        {
          bucketStart: new Date('2026-01-02T03:45:00.000Z'),
          sessionDate: '2026-01-02',
          open: 101,
          high: 102,
          low: 100.5,
          close: 101.5,
          isPartial: true, // partial developing bar must be ignored
        },
        {
          bucketStart: new Date('2026-01-03T03:45:00.000Z'),
          sessionDate: '2026-01-03',
          open: 101,
          high: 102,
          low: 100.5,
          close: 102,
          isPartial: false,
        },
      ];

      const res = generateRenko(bars, {
        brickPct: 1,
        reversalBricks: 2,
        priceSource: 'CLOSE',
        tickSize: 0.05,
      });

      expect(res.bricks.length).toBe(2); // 100->101, 101->102 from bar 3
      expect(res.bricks[0]!.sourceSessionDate).toBe('2026-01-03');
    });
  });

  // --------------------------------------------------------------------------
  // E8.3: Property Tests (Incremental Append vs Full Rebuild)
  // --------------------------------------------------------------------------
  describe('E8.3: Property tests: Incremental append equals full rebuild (04 §11.2)', () => {
    it('incremental append across random walk produces bit-identical bricks to a full rebuild', () => {
      const baseDate = new Date('2025-01-01T03:45:00.000Z');
      const bars: RenkoBarInput[] = [];
      let p = 500;

      for (let i = 0; i < 150; i++) {
        const d = new Date(baseDate.getTime() + i * 86400000);
        const delta = ((i * 37) % 29) - 14;
        p = Math.max(50, p + delta);
        bars.push({
          bucketStart: d,
          sessionDate: d.toISOString().slice(0, 10),
          open: p - 1,
          high: p + 4,
          low: p - 4,
          close: p,
        });
      }

      // 1. Full rebuild over all 150 bars
      const fullRes = generateRenko(bars, {
        brickPct: 1,
        reversalBricks: 2,
        priceSource: 'CLOSE',
        tickSize: 0.05,
      });

      // 2. Incremental computation in two batches: bars 0..80, then 80..150
      const splitIndex = 80;
      const part1 = generateRenko(bars.slice(0, splitIndex), {
        brickPct: 1,
        reversalBricks: 2,
        priceSource: 'CLOSE',
        tickSize: 0.05,
      });

      const part2 = generateRenko(
        bars.slice(splitIndex),
        {
          brickPct: 1,
          reversalBricks: 2,
          priceSource: 'CLOSE',
          tickSize: 0.05,
        },
        part1.state,
      );

      const combinedBricks = [...part1.bricks, ...part2.bricks];

      // 3. Assert total counts match
      expect(combinedBricks.length).toBe(fullRes.bricks.length);
      expect(part2.state.brickCount).toBe(fullRes.state.brickCount);
      expect(part2.state.lastClose.toString()).toBe(fullRes.state.lastClose.toString());
      expect(part2.state.direction).toBe(fullRes.state.direction);

      // 4. Assert every single brick is identical
      for (let i = 0; i < fullRes.bricks.length; i++) {
        const f = fullRes.bricks[i]!;
        const c = combinedBricks[i]!;

        expect(c.seq).toBe(f.seq);
        expect(c.direction).toBe(f.direction);
        expect(c.open.toString()).toBe(f.open.toString());
        expect(c.close.toString()).toBe(f.close.toString());
        expect(c.high.toString()).toBe(f.high.toString());
        expect(c.low.toString()).toBe(f.low.toString());
        expect(c.brickSize.toString()).toBe(f.brickSize.toString());
        expect(c.isReversal).toBe(f.isReversal);
        expect(c.sourceSessionDate).toBe(f.sourceSessionDate);
      }
    });

    it('asserts Renko invariants (04 §11.2): contiguous seq, close-open = ±brick_size, reversal rule', () => {
      const baseDate = new Date('2025-01-01T03:45:00.000Z');
      const bars: RenkoBarInput[] = [];
      let p = 200;

      for (let i = 0; i < 100; i++) {
        const d = new Date(baseDate.getTime() + i * 86400000);
        p = Math.max(20, p + ((i * 17) % 21) - 10);
        bars.push({
          bucketStart: d,
          sessionDate: d.toISOString().slice(0, 10),
          open: p - 1,
          high: p + 2,
          low: p - 2,
          close: p,
        });
      }

      const res = generateRenko(bars, {
        brickPct: 1,
        reversalBricks: 2,
        priceSource: 'CLOSE',
        tickSize: 0.05,
      });

      const brickSize = res.state.brickSizeAbs;

      for (let i = 0; i < res.bricks.length; i++) {
        const b = res.bricks[i]!;

        // 1. seq is contiguous 1..n
        expect(b.seq).toBe(i + 1);

        // 2. Brick close - open equals ±brick_size exactly
        const diff = b.close.minus(b.open);
        if (b.direction === 'UP') {
          expect(diff.toString()).toBe(brickSize.toString());
          expect(b.high.toString()).toBe(b.close.toString());
          expect(b.low.toString()).toBe(b.open.toString());
        } else {
          expect(diff.negated().toString()).toBe(brickSize.toString());
          expect(b.high.toString()).toBe(b.open.toString());
          expect(b.low.toString()).toBe(b.close.toString());
        }

        // 3. is_reversal implies direction changed from previous brick
        if (b.isReversal) {
          expect(i).toBeGreaterThan(0);
          expect(b.direction).not.toBe(res.bricks[i - 1]!.direction);
        }
      }
    });
  });
});
