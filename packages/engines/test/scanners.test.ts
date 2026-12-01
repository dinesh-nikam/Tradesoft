import { describe, expect, it } from 'vitest';
import {
  compileScanner,
  getScannerConditionsRegistry,
  SCANNER_CONDITION_REGISTRY,
  SYSTEM_SCANNERS,
  validateConditionTree,
  validateScannerDefinition,
  type ScannerConditionTree,
  type ScannerNode,
  type ScannerLogicalNode,
  type ScannerAllowedTimeframe,
} from '../src/scanners/index.ts';

describe('Phase 12: Scanner Engine Unit Tests', () => {
  it('registers all 37 condition types across 6 groups', () => {
    const registry = getScannerConditionsRegistry();
    expect(registry.conditions.length).toBe(37);
    expect(Object.keys(SCANNER_CONDITION_REGISTRY).length).toBe(37);

    const groups = new Set(registry.conditions.map((c: { group: string }) => c.group));
    expect(groups).toEqual(
      new Set(['TREND', 'MOMENTUM', 'VOLATILITY', 'VOLUME', 'RELATIVE_STRENGTH', 'PRICE_ACTION']),
    );
  });

  it('validates all 18 system scanners cleanly without errors', () => {
    expect(SYSTEM_SCANNERS.length).toBe(18);

    for (const sys of SYSTEM_SCANNERS) {
      const res = validateScannerDefinition({
        universe: sys.universe,
        timeframe: sys.timeframe,
        conditions: sys.conditions,
        parameters: sys.parameters,
      });
      expect(res.valid).toBe(true);
      expect(res.normalized?.nodeCount).toBeGreaterThan(0);

      const compiled = compileScanner({
        universe: sys.universe,
        timeframe: sys.timeframe,
        conditions: sys.conditions,
        parameters: sys.parameters,
      });
      expect(compiled.sql).toContain('select');
      expect(compiled.sql).toContain('from an.indicator_snapshot s');
      expect(compiled.params.length).toBeGreaterThan(0);
    }
  });

  describe('Validation & Invariant Enforcement', () => {
    it('rejects condition tree depth > 6 (SCANNER_CONDITION_DEPTH_EXCEEDED)', () => {
      // Create deeply nested tree (depth 7)
      let deepNode: ScannerNode = { type: 'CLOSE_ABOVE_SMA', period: 200 } as unknown as ScannerNode;
      for (let i = 0; i < 6; i++) {
        deepNode = { op: 'AND', children: [deepNode] };
      }
      const tree: ScannerConditionTree = {
        schema: 'scanner-conditions/v1',
        root: deepNode as ScannerLogicalNode,
      };

      expect(() => validateConditionTree(tree, '1D')).toThrowError(/depth/i);
    });

    it('rejects condition tree with > 25 nodes (SCANNER_CONDITION_COUNT_EXCEEDED)', () => {
      const children: ScannerNode[] = [];
      for (let i = 0; i < 26; i++) {
        children.push({ type: 'PRICE_ABOVE', value: '100' });
      }
      const tree: ScannerConditionTree = {
        schema: 'scanner-conditions/v1',
        root: { op: 'AND', children },
      };

      expect(() => validateConditionTree(tree, '1D')).toThrowError(/node count/i);
    });

    it('rejects more than one MTF_ALIGN condition (SCANNER_MTF_LIMIT_EXCEEDED)', () => {
      const tree: ScannerConditionTree = {
        schema: 'scanner-conditions/v1',
        root: {
          op: 'AND',
          children: [
            { type: 'MTF_ALIGN', other_timeframe: '1W', rule: 'UP_TREND' },
            { type: 'MTF_ALIGN', other_timeframe: '1M', rule: 'ABOVE_SMA200' },
          ],
        },
      };

      expect(() => validateConditionTree(tree, '1D')).toThrowError(/MTF alignment/i);
    });

    it('rejects unscannable timeframe (SCANNER_TIMEFRAME_NOT_SCANNABLE)', () => {
      const tree: ScannerConditionTree = {
        schema: 'scanner-conditions/v1',
        root: {
          op: 'AND',
          children: [{ type: 'CLOSE_ABOVE_SMA', period: 200 }],
        },
      };

      expect(() => validateConditionTree(tree, '240m' as unknown as ScannerAllowedTimeframe)).toThrowError(
        /not scannable/i,
      );
    });

    it('rejects invalid parameters outside allowed sets (SCANNER_PARAM_INVALID)', () => {
      const tree: ScannerConditionTree = {
        schema: 'scanner-conditions/v1',
        root: {
          op: 'AND',
          children: [{ type: 'CLOSE_ABOVE_SMA', period: 21 }], // 21 is not in 20, 50, 200
        },
      };

      expect(() => validateConditionTree(tree, '1D')).toThrowError(/not in allowed set/i);
    });

    it('rejects explicit INSTRUMENTS universe with > 5000 IDs (SCANNER_UNIVERSE_TOO_LARGE)', () => {
      const ids: string[] = [];
      for (let i = 0; i < 5001; i++) {
        ids.push('00000000-0000-0000-0000-000000000000');
      }

      expect(() =>
        validateScannerDefinition({
          universe: { type: 'INSTRUMENTS', ids },
          timeframe: '1D',
          conditions: {
            schema: 'scanner-conditions/v1',
            root: { op: 'AND', children: [{ type: 'NEW_52W_HIGH' }] },
          },
        }),
      ).toThrowError(/exceeding limit of 5000/i);
    });
  });

  describe('Compiler & Null Safety', () => {
    it('compiles null guards for every leaf predicate (04 §8.6)', () => {
      const compiled = compileScanner({
        universe: { type: 'GROUP', code: 'NIFTY500' },
        timeframe: '1D',
        conditions: {
          schema: 'scanner-conditions/v1',
          root: {
            op: 'AND',
            children: [
              { type: 'CLOSE_ABOVE_SMA', period: 200 },
              { type: 'RSI_BELOW', value: '40' },
              { type: 'VOLUME_SPIKE', multiple: '2.0', reference: 'AVG_20' },
            ],
          },
        },
      });

      // Null guards
      expect(compiled.sql).toContain('s.close is not null and s.sma_200 is not null');
      expect(compiled.sql).toContain('s.rsi_14 is not null and s.rsi_14 <');
      expect(compiled.sql).toContain('s.volume is not null and s.avg_volume_20 is not null');
    });

    it('correctly handles multi-timeframe condition joining mtf alias', () => {
      const compiled = compileScanner({
        universe: { type: 'GROUP', code: 'NIFTY500' },
        timeframe: '1D',
        conditions: {
          schema: 'scanner-conditions/v1',
          root: {
            op: 'AND',
            children: [
              { type: 'SMA_CROSS_ABOVE', fast: 50, slow: 200 },
              { type: 'VOLUME_SPIKE', multiple: '2.0', reference: 'AVG_20', timeframe: '60m' },
            ],
          },
        },
      });

      expect(compiled.sql).toContain('left join an.indicator_snapshot mtf');
      expect(compiled.sql).toContain('mtf.volume is not null and mtf.avg_volume_20 is not null');
      expect(compiled.warnings.length).toBeGreaterThan(0);
    });
  });
});
