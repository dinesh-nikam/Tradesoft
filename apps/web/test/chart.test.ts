import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChartTooltip } from '../src/features/chart/ChartTooltip.tsx';
import type { ChartBarData, RenkoBrickData } from '../src/features/chart/types.ts';

describe('Phase 9 Frontend: Chart & Decimal Tooltip (E9.3, R-17)', () => {
  it('E9.3: asserts price shown in tooltip equals API decimal string exactly without binary float rounding', () => {
    // Exact decimal values with varying precisions and known IEEE 754 binary floating point pitfalls
    // In IEEE 754:
    // 0.1 + 0.2 = 0.30000000000000004
    // 145.700000 -> parseFloat turns into 145.7 (losing precision/zeros)
    // 2854.120000 -> parseFloat turns into 2854.12
    // 19999.9995 -> binary float can drift
    const testBar: ChartBarData = {
      bucketStart: '2026-03-13T09:15:00.000Z',
      sessionDate: '2026-03-13',
      open: '2854.120000',
      high: '2899.990000',
      low: '2840.050000',
      close: '2874.300000',
      volume: '1542039',
      isPartial: false,
      qualityStatus: 'VALIDATED',
    };

    const overlays = {
      SMA_20: '2850.123456',
      EMA_20: '2862.987654',
      RSI_14: '62.451200',
    };

    const html = renderToStaticMarkup(
      React.createElement(ChartTooltip, {
        bar: testBar,
        mode: 'CANDLE',
        overlays,
      }),
    );

    // E9.3 Assertion: The rendered output contains the exact strings passed from the API
    expect(html).toContain('data-testid="tooltip-open">2854.120000</span>');
    expect(html).toContain('data-testid="tooltip-high">2899.990000</span>');
    expect(html).toContain('data-testid="tooltip-low">2840.050000</span>');
    expect(html).toContain('data-testid="tooltip-close" style="font-weight:bold">2874.300000</span>');
    expect(html).toContain('data-testid="tooltip-volume">1542039</span>');

    // Overlays exact strings preserved
    expect(html).toContain('data-testid="tooltip-overlay-SMA_20" style="font-weight:600">2850.123456</span>');
    expect(html).toContain('data-testid="tooltip-overlay-EMA_20" style="font-weight:600">2862.987654</span>');
    expect(html).toContain('data-testid="tooltip-overlay-RSI_14" style="font-weight:600">62.451200</span>');

    // Negative assertions: assert NO floating-point mangling or stripping of zeros occurred
    expect(html).not.toContain('2854.12<'); // No stripped trailing zeros
    expect(html).not.toContain('2874.3<'); // No stripped trailing zeros
    expect(html).not.toContain('2850.123456000000'); // No float drift
  });

  it('E9.3 (Renko): asserts Renko brick prices in tooltip equal API decimal string exactly', () => {
    const testBrick: RenkoBrickData = {
      seq: 42,
      bucketStart: '2026-03-13T10:00:00.000Z',
      sessionDate: '2026-03-13',
      open: '2874.0000',
      high: '2902.7400',
      low: '2874.0000',
      close: '2902.7400',
      direction: 'UP',
      isReversal: true,
    };

    const html = renderToStaticMarkup(
      React.createElement(ChartTooltip, {
        bar: null,
        brick: testBrick,
        mode: 'RENKO',
      }),
    );

    expect(html).toContain('Brick #42');
    expect(html).toContain('[REVERSAL]');
    expect(html).toContain('data-testid="tooltip-open">2874.0000</span>');
    expect(html).toContain('data-testid="tooltip-high">2902.7400</span>');
    expect(html).toContain('data-testid="tooltip-low">2874.0000</span>');
    expect(html).toContain('data-testid="tooltip-close" style="font-weight:bold">2902.7400</span>');
  });

  it('handles null bar gracefully and renders nothing', () => {
    const html = renderToStaticMarkup(
      React.createElement(ChartTooltip, {
        bar: null,
        mode: 'CANDLE',
      }),
    );
    expect(html).toBe('');
  });
});
