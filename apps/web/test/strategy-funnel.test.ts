import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Api } from '../src/lib/api.ts';
import { StrategyFunnel } from '../src/features/agents/StrategyFunnel.tsx';
import { NAV, visibleNav } from '../src/lib/nav.ts';

const mockApi = {
  request: async () => ({}),
  setToken: () => {},
} as unknown as Api;

describe('Control Plane Strategy Graduation & PnL Attribution UI', () => {
  it('gates /execution/funnel navigation behind execution:read permission', () => {
    expect(NAV.some((item) => item.path === '/execution/funnel')).toBe(true);
    expect(visibleNav(new Set(['dashboard:read'])).map((i) => i.path)).not.toContain('/execution/funnel');
    expect(visibleNav(new Set(['execution:read'])).map((i) => i.path)).toContain('/execution/funnel');
  });

  it('renders StrategyFunnel with two-step Emergency Kill-Switch and header', () => {
    const html = renderToStaticMarkup(
      React.createElement(StrategyFunnel, {
        api: mockApi,
        perms: new Set(['execution:read', 'strategy:promote', 'killswitch:manage', 'execution:write']),
      }),
    );
    expect(html).toContain('Strategy Graduation &amp; PnL Attribution');
    expect(html).toContain('Step 1: Arm Emergency Halt');
    expect(html).toContain('WFO Verified');
    expect(html).toContain('Shadow Live');
    expect(html).toContain('Canary 10%');
    expect(html).toContain('Production Live');
    expect(html).toContain('Live Market Stream &amp; Shadow Execution Desk');
    expect(html).toContain('Place Shadow Order');
    expect(html).toContain('OMS SHADOW');
    expect(html).toContain('Verify 08:45 Readiness');
    expect(html).toContain('Reconcile Positions');
    expect(html).toContain('Daily Kite Session');
    expect(html).toContain('Activate Kite Session');
  });
});
