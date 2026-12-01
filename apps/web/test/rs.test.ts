import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RSMatrix } from '../src/features/rs/RSMatrix.tsx';
import type { Api } from '../src/lib/api.ts';

const mockApi: Api = {
  request: async <T>() => ({ items: [], rows: [] }) as unknown as T,
  refresh: async () => false,
  setToken: () => {},
};

describe('Phase 11 Frontend: RS Matrix Component (08 Phase 11, 04 §7)', () => {
  it('renders RS Matrix workspace with controls, selectors, windows and table', () => {
    const html = renderToStaticMarkup(
      React.createElement(RSMatrix, {
        api: mockApi,
        onOpenChart: () => {},
      }),
    );

    // Title and description
    expect(html).toContain('Relative Strength (RS) Matrix');
    expect(html).toContain('Ratio-of-returns methodology (04 §7)');

    // Controls
    expect(html).toContain('UNIVERSE / GROUP');
    expect(html).toContain('BENCHMARK (BASE)');
    expect(html).toContain('PRICE BASIS');
    expect(html).toContain('Adjusted');
    expect(html).toContain('Raw');
    expect(html).toContain('WINDOWS (SESSIONS)');
    expect(html).toContain('21D');
    expect(html).toContain('63D');
    expect(html).toContain('126D');
    expect(html).toContain('252D');

    // Table Headers
    expect(html).toContain('Rank');
    expect(html).toContain('Instrument');
    expect(html).toContain('Sector');
    expect(html).toContain('Close');
    expect(html).toContain('RS 21D');
    expect(html).toContain('RS 63D');
    expect(html).toContain('Percentile');
    expect(html).toContain('Classification');
    expect(html).toContain('Actions');

    // Action buttons
    expect(html).toContain('Recompute');
  });
});
