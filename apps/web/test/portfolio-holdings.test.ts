import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Api } from '../src/lib/api.ts';
import { PortfolioHoldings } from '../src/features/portfolio/PortfolioHoldings.tsx';
import { NAV, visibleNav } from '../src/lib/nav.ts';

const mockApi = {
  request: async () => ({}),
  setToken: () => {},
} as unknown as Api;

describe('Portfolio & MF Holdings (Read-Only) UI', () => {
  it('gates /portfolio-holdings navigation behind execution:read permission', () => {
    expect(NAV.some((item) => item.path === '/portfolio-holdings')).toBe(true);
    expect(visibleNav(new Set(['dashboard:read'])).map((i) => i.path)).not.toContain('/portfolio-holdings');
    expect(visibleNav(new Set(['execution:read'])).map((i) => i.path)).toContain('/portfolio-holdings');
  });

  it('renders PortfolioHoldings with read-only sync badge, KPIs, and equity/MF sections', () => {
    const html = renderToStaticMarkup(
      React.createElement(PortfolioHoldings, {
        api: mockApi,
        perms: new Set(['execution:read', 'execution:write']),
      }),
    );
    expect(html).toContain('Portfolio &amp; MF Holdings (Read-Only)');
    expect(html).toContain('READ-ONLY SYNC');
    expect(html).toContain('Sync from Kite');
    expect(html).toContain('Demat Equity &amp; ETF Holdings');
    expect(html).toContain('Mutual Fund Holdings (Read-Only)');
  });
});
