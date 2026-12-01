import { describe, expect, it } from 'vitest';
import { Decimal } from '../src/decimal.ts';
import { buildLevelsPlan } from '../src/levels/plan.ts';
import {
  computeCamarillaPivots,
  computeClassicPivots,
  computeFibonacciPivots,
  computePivots,
} from '../src/levels/pivots.ts';
import { computePositionSize } from '../src/levels/sizing.ts';
import {
  clusterSwingPivots,
  detectSwingPivots,
  nearestZones,
  type SwingPivot,
} from '../src/levels/swings.ts';
import type { LevelBar } from '../src/levels/types.ts';

const bar = (high: string, low: string, close: string, sessionDate = '2026-11-27'): LevelBar => ({
  sessionDate,
  high,
  low,
  close,
});

const series = (count: number, start = 100): LevelBar[] =>
  Array.from({ length: count }, (_, i) => {
    const close = new Decimal(start + i);
    return {
      sessionDate: `2026-11-${String(i + 1).padStart(2, '0')}`,
      high: close.plus(1),
      low: close.minus(1),
      close,
    };
  });

describe('Levels engine: pivot points (04 §11.4)', () => {
  it('computes classic floor-trader pivots from H=110, L=100, C=105', () => {
    const pivots = computeClassicPivots(bar('110', '100', '105'));
    expect(pivots.method).toBe('CLASSIC');
    expect(pivots.pivot.toFixed(4)).toBe('105.0000');
    expect(pivots.r1.toFixed(4)).toBe('110.0000');
    expect(pivots.s1.toFixed(4)).toBe('100.0000');
    expect(pivots.r2.toFixed(4)).toBe('115.0000');
    expect(pivots.s2.toFixed(4)).toBe('95.0000');
    expect(pivots.r3.toFixed(4)).toBe('120.0000');
    expect(pivots.s3.toFixed(4)).toBe('90.0000');
  });

  it('computes Fibonacci pivots at 38.2%, 61.8% and 100% of the prior range', () => {
    const pivots = computeFibonacciPivots(bar('110', '100', '105'));
    expect(pivots.pivot.toFixed(4)).toBe('105.0000');
    expect(pivots.r1.toFixed(4)).toBe('108.8200');
    expect(pivots.r2.toFixed(4)).toBe('111.1800');
    expect(pivots.r3.toFixed(4)).toBe('115.0000');
    expect(pivots.s1.toFixed(4)).toBe('101.1800');
    expect(pivots.s2.toFixed(4)).toBe('98.8200');
    expect(pivots.s3.toFixed(4)).toBe('95.0000');
  });

  it('computes Camarilla pivots around the prior close', () => {
    const pivots = computeCamarillaPivots(bar('110', '100', '105'));
    expect(pivots.pivot.toFixed(4)).toBe('105.0000');
    expect(pivots.r1.toFixed(4)).toBe('105.9167');
    expect(pivots.r2.toFixed(4)).toBe('106.8333');
    expect(pivots.r3.toFixed(4)).toBe('107.7500');
    expect(pivots.s1.toFixed(4)).toBe('104.0833');
    expect(pivots.s2.toFixed(4)).toBe('103.1667');
    expect(pivots.s3.toFixed(4)).toBe('102.2500');
  });

  it('returns the requested methods in order and rejects duplicates or unknown methods', () => {
    expect(computePivots(bar('110', '100', '105'), ['CAMARILLA', 'CLASSIC']).map((p) => p.method)).toEqual([
      'CAMARILLA',
      'CLASSIC',
    ]);
    expect(() => computePivots(bar('110', '100', '105'), ['CLASSIC', 'CLASSIC'])).toThrow(RangeError);
    expect(() => computePivots(bar('110', '100', '105'), ['NOPE' as never])).toThrow(RangeError);
  });

  it('rejects a bar whose high is below its low', () => {
    expect(() => computeClassicPivots(bar('90', '100', '95'))).toThrow(RangeError);
  });
});

describe('Levels engine: swing support and resistance', () => {
  it('confirms only fully formed fractal pivots', () => {
    const bars: LevelBar[] = [
      bar('20', '10', '15', '2026-11-01'),
      bar('19', '9', '14', '2026-11-02'),
      bar('18', '8', '13', '2026-11-03'),
      bar('17', '7', '12', '2026-11-04'),
      bar('16', '5', '10', '2026-11-05'),
      bar('17', '7', '12', '2026-11-06'),
      bar('18', '8', '13', '2026-11-07'),
      bar('19', '9', '14', '2026-11-08'),
      bar('20', '10', '15', '2026-11-09'),
    ];
    const pivots = detectSwingPivots(bars, 2);
    expect(pivots).toHaveLength(1);
    expect(pivots[0]!.kind).toBe('SUPPORT');
    expect(pivots[0]!.price.toFixed(4)).toBe('5.0000');
    expect(pivots[0]!.sessionDate).toBe('2026-11-05');
  });

  it('merges pivots within the tolerance band and counts touches', () => {
    const pivots: SwingPivot[] = [
      { kind: 'SUPPORT', price: new Decimal('100'), sessionDate: '2026-11-01' },
      { kind: 'SUPPORT', price: new Decimal('100.3'), sessionDate: '2026-11-05' },
      { kind: 'SUPPORT', price: new Decimal('101.5'), sessionDate: '2026-11-07' },
      { kind: 'SUPPORT', price: new Decimal('102'), sessionDate: '2026-11-09' },
    ];
    const zones = clusterSwingPivots(pivots, '0.5').sort((a, b) => a.price.comparedTo(b.price));
    expect(zones).toHaveLength(2);
    expect(zones[0]!.touches).toBe(2);
    expect(zones[0]!.low.toFixed(4)).toBe('100.0000');
    expect(zones[0]!.high.toFixed(4)).toBe('100.3000');
    expect(zones[0]!.lastSessionDate).toBe('2026-11-05');
    expect(zones[1]!.touches).toBe(2);
    expect(zones[1]!.price.toFixed(4)).toBe('101.7500');
  });

  it('splits zones by the reference price, relabels them, and keeps the nearest first', () => {
    const zones = clusterSwingPivots(
      [
        { kind: 'SUPPORT', price: new Decimal('100'), sessionDate: '2026-11-01' },
        { kind: 'SUPPORT', price: new Decimal('98'), sessionDate: '2026-11-02' },
        { kind: 'RESISTANCE', price: new Decimal('103'), sessionDate: '2026-11-03' },
        { kind: 'RESISTANCE', price: new Decimal('105'), sessionDate: '2026-11-04' },
        { kind: 'RESISTANCE', price: new Decimal('99'), sessionDate: '2026-11-05' },
      ],
      '0.5',
    );
    const { support, resistance } = nearestZones(zones, '101', 2);
    expect(support.map((z) => z.price.toFixed(0))).toEqual(['100', '99']);
    expect(support.every((z) => z.kind === 'SUPPORT')).toBe(true);
    expect(resistance.map((z) => z.price.toFixed(0))).toEqual(['103', '105']);
    expect(resistance.every((z) => z.kind === 'RESISTANCE')).toBe(true);
  });

  it('returns nothing when history is too short for the lookback', () => {
    expect(detectSwingPivots(series(4), 2)).toEqual([]);
  });
});

describe('Levels engine: position sizing', () => {
  it('sizes units from the risk budget and derives reward/risk from the target', () => {
    const plan = computePositionSize({
      capital: '100000',
      riskPct: '1',
      entry: '100',
      stop: '95',
      target: '110',
    });
    expect(plan.direction).toBe('LONG');
    expect(plan.units).toBe(200);
    expect(plan.riskAmount.toFixed(2)).toBe('1000.00');
    expect(plan.stopDistance.toFixed(4)).toBe('5.0000');
    expect(plan.notional.toFixed(2)).toBe('20000.00');
    expect(plan.targetDistance!.toFixed(4)).toBe('10.0000');
    expect(plan.rewardRiskRatio!.toFixed(4)).toBe('2.0000');
  });

  it('caps notional at the configured percentage of capital', () => {
    const plan = computePositionSize({
      capital: '100000',
      riskPct: '1',
      entry: '100',
      stop: '95',
      maxNotionalPct: '10',
    });
    expect(plan.units).toBe(100);
    expect(plan.notional.toFixed(2)).toBe('10000.00');
  });

  it('floors units to whole lots and detects short direction', () => {
    const plan = computePositionSize({
      capital: '100000',
      riskPct: '1',
      entry: '100',
      stop: '96.7',
      lotSize: 25,
    });
    expect(plan.direction).toBe('LONG');
    expect(plan.units).toBe(300);

    const short = computePositionSize({
      capital: '100000',
      riskPct: '1',
      entry: '100',
      stop: '105',
    });
    expect(short.direction).toBe('SHORT');
    expect(short.units).toBe(200);
  });

  it('returns zero units when the risk budget cannot buy one lot', () => {
    const plan = computePositionSize({ capital: '100', riskPct: '1', entry: '100', stop: '95' });
    expect(plan.units).toBe(0);
    expect(plan.notional.toFixed(2)).toBe('0.00');
  });

  it('rejects invalid inputs', () => {
    expect(() => computePositionSize({ capital: '0', riskPct: '1', entry: '100', stop: '95' })).toThrow(
      RangeError,
    );
    expect(() => computePositionSize({ capital: '100000', riskPct: '0', entry: '100', stop: '95' })).toThrow(
      RangeError,
    );
    expect(() => computePositionSize({ capital: '100000', riskPct: '1', entry: '100', stop: '100' })).toThrow(
      RangeError,
    );
    expect(() =>
      computePositionSize({ capital: '100000', riskPct: '1', entry: '100', stop: '95', lotSize: 0 }),
    ).toThrow(RangeError);
  });
});

describe('Levels engine: composed trade plan', () => {
  it('builds a long plan from an uptrend with an ATR stop and a sized position', () => {
    const plan = buildLevelsPlan({
      bars: series(20),
      capital: '100000',
      riskPct: '1',
    });

    expect(plan.sessionDate).toBe('2026-11-20');
    expect(plan.close.toFixed(4)).toBe('119.0000');
    expect(plan.atr!.toFixed(4)).toBe('2.0000');
    expect(plan.bias).toBe('LONG');
    expect(plan.pivots.map((p) => p.method)).toEqual(['CLASSIC', 'FIBONACCI', 'CAMARILLA']);
    expect(plan.sizePlan).not.toBeNull();
    expect(plan.sizePlan!.direction).toBe('LONG');
    expect(plan.sizePlan!.stopDistance.toFixed(4)).toBe('3.0000');
    expect(plan.sizePlan!.units).toBe(333);
    expect(plan.notes).toEqual([]);
  });

  it('omits sizing when no capital is supplied and notes a neutral bias', () => {
    const flat = Array.from({ length: 20 }, (_, i) =>
      bar('101', '99', '100', `2026-11-${String(i + 1).padStart(2, '0')}`),
    );
    const plan = buildLevelsPlan({ bars: flat });
    expect(plan.bias).toBe('NEUTRAL');
    expect(plan.sizePlan).toBeNull();
    expect(plan.notes[0]).toContain('no directional plan');
  });

  it('exposes fractal support and resistance zones on an oscillating series', () => {
    const bars = Array.from({ length: 40 }, (_, i) => {
      const close = new Decimal(100)
        .plus(new Decimal(i).times('0.5'))
        .plus(new Decimal(Math.sin(i / 2).toFixed(4)).times(3));
      return {
        sessionDate: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
        high: close.plus(1),
        low: close.minus(1),
        close,
      };
    });
    const plan = buildLevelsPlan({ bars });
    expect(plan.support.length).toBeGreaterThan(0);
    expect(plan.support.every((zone) => zone.price.lt(plan.close))).toBe(true);
    expect(plan.resistance.every((zone) => zone.price.gte(plan.close))).toBe(true);
    expect(plan.support.length + plan.resistance.length).toBeLessThanOrEqual(6);
  });

  it('rejects history shorter than the ATR warm-up and unknown method sets', () => {
    expect(() => buildLevelsPlan({ bars: series(10) })).toThrow(RangeError);
    expect(() => buildLevelsPlan({ bars: series(20), methods: [] })).toThrow(RangeError);
    expect(() => buildLevelsPlan({ bars: series(20), atrMultiple: '0' })).toThrow(RangeError);
  });
});
