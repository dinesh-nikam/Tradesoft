import { describe, expect, it } from 'vitest';
import { expandGrid, type GridPoint } from '../src/backtest/grid.ts';

describe('expandGrid (K-3)', () => {
  it('expands a single dimension deterministically', () => {
    const points = expandGrid(
      [{ name: 'fastPeriod', start: '5', end: '15', step: '5' }],
      500,
    );
    expect(points).toHaveLength(3);
    expect(points.map((p) => p.combinationIndex)).toEqual([0, 1, 2]);
    expect(points[0].parameters.get('fastPeriod')?.toString()).toBe('5');
    expect(points[1].parameters.get('fastPeriod')?.toString()).toBe('10');
    expect(points[2].parameters.get('fastPeriod')?.toString()).toBe('15');
  });

  it('expands multiple dimensions in lexicographic order (first dimension slowest)', () => {
    const points = expandGrid(
      [
        { name: 'fast', start: '5', end: '10', step: '5' },
        { name: 'slow', start: '20', end: '30', step: '10' },
      ],
      500,
    );
    expect(points).toHaveLength(4);
    // Order: (fast=5,slow=20), (fast=5,slow=30), (fast=10,slow=20), (fast=10,slow=30)
    expect(points[0].parameters.get('fast')?.toString()).toBe('5');
    expect(points[0].parameters.get('slow')?.toString()).toBe('20');
    expect(points[1].parameters.get('fast')?.toString()).toBe('5');
    expect(points[1].parameters.get('slow')?.toString()).toBe('30');
    expect(points[2].parameters.get('fast')?.toString()).toBe('10');
    expect(points[2].parameters.get('slow')?.toString()).toBe('20');
    expect(points[3].parameters.get('fast')?.toString()).toBe('10');
    expect(points[3].parameters.get('slow')?.toString()).toBe('30');
  });

  it('returns null when combinations exceed maxCombinations', () => {
    const result = expandGrid(
      [{ name: 'x', start: '1', end: '1000', step: '1' }],
      500,
    );
    expect(result).toBeNull();
  });

  it('returns null when step is not positive', () => {
    const result = expandGrid(
      [{ name: 'x', start: '1', end: '10', step: '0' }],
      500,
    );
    expect(result).toBeNull();
  });

  it('returns null when end < start', () => {
    const result = expandGrid(
      [{ name: 'x', start: '10', end: '1', step: '1' }],
      500,
    );
    expect(result).toBeNull();
  });

  it('uses decimal arithmetic without floating-point drift', () => {
    const points = expandGrid(
      [{ name: 'x', start: '0.1', end: '0.3', step: '0.1' }],
      500,
    );
    expect(points).toHaveLength(3);
    expect(points[0].parameters.get('x')?.toString()).toBe('0.1');
    expect(points[1].parameters.get('x')?.toString()).toBe('0.2');
    expect(points[2].parameters.get('x')?.toString()).toBe('0.3');
  });

  it('each GridPoint has a ReadonlyMap', () => {
    const points = expandGrid([{ name: 'x', start: '1', end: '2', step: '1' }], 500)!;
    expect(points[0].parameters).toBeInstanceOf(Map);
    expect((points[0].parameters as Map<string, unknown>).get('x')).toBeDefined();
  });
});
