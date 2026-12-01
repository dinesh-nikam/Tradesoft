import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Scanners } from '../src/features/scanners/Scanners.tsx';
import type { Api } from '../src/lib/api.ts';

const mockApi: Api = {
  request: async <T>() => ({}) as T,
  refresh: async () => false,
  setToken: () => {},
};

describe('Scanner workspace', () => {
  it('renders every documented preset and the session disclaimer', () => {
    const html = renderToStaticMarkup(
      React.createElement(Scanners, {
        api: mockApi,
        onOpenChart: () => {},
      }),
    );

    expect(html).toContain('Scanner');
    expect(html).toContain('52-week high');
    expect(html).toContain('52-week low');
    expect(html).toContain('Volume spike');
    expect(html).toContain('Golden cross');
    expect(html).toContain('Death cross');
    expect(html).toContain('Open = low');
    expect(html).toContain('Open = high');
    expect(html).toContain('MA cross up');
    expect(html).toContain('MA cross down');

    expect(html).toContain('Universe');
    expect(html).toContain('Timeframe');
    expect(html).toContain('Run scan');
    expect(html).toContain('Export CSV');
    expect(html).toContain('session-dated end-of-day findings, not live intraday signals');
  });
});
