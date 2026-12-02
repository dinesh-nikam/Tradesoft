import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Api } from '../src/lib/api.ts';
import { FoDesk } from '../src/features/fo/FoDesk.tsx';
import { NAV, visibleNav } from '../src/lib/nav.ts';

const mockApi = {
  request: async () => ({}),
  setToken: () => {},
} as unknown as Api;

describe('F&O & Option-Chain Desk UI', () => {
  it('gates /fo-desk navigation behind execution:read permission', () => {
    expect(NAV.some((item) => item.path === '/fo-desk')).toBe(true);
    expect(visibleNav(new Set(['dashboard:read'])).map((i) => i.path)).not.toContain('/fo-desk');
    expect(visibleNav(new Set(['execution:read'])).map((i) => i.path)).toContain('/fo-desk');
  });

  it('renders FoDesk option-chain ladder and one-click multi-leg spread builder', () => {
    const html = renderToStaticMarkup(
      React.createElement(FoDesk, {
        api: mockApi,
        perms: new Set(['execution:read', 'execution:write']),
      }),
    );
    expect(html).toContain('F&amp;O &amp; Option Chain');
    expect(html).toContain('One-Click Multi-Leg Spread Builder');
    expect(html).toContain('Bull Call Spread');
    expect(html).toContain('Bear Put Spread');
    expect(html).toContain('Long Straddle');
    expect(html).toContain('Iron Condor');
    expect(html).toContain('Option-Chain Ladder');
    expect(html).toContain('PCR (OI)');
    expect(html).toContain('Max Pain Strike');
  });
});
