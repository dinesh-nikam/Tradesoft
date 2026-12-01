import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BreadthWorkspace } from '../src/features/breadth/BreadthWorkspace.tsx';
import { GroupBuilder } from '../src/features/groups/GroupBuilder.tsx';
import type { Api } from '../src/lib/api.ts';

const mockApi: Api = {
  request: async <T>() => ({ data: [] }) as unknown as T,
  refresh: async () => false,
  setToken: () => {},
};

describe('Phase 10 Frontend: Breadth & Dynamic Group Builder (08 Phase 10)', () => {
  it('renders Breadth Workspace in market breadth mode with controls and KPIs', () => {
    const html = renderToStaticMarkup(
      React.createElement(BreadthWorkspace, {
        api: mockApi,
        initialView: 'breadth',
      }),
    );

    expect(html).toContain('Sectors &amp; Market Breadth');
    expect(html).toContain('Renko-derived constituent trend participation (04 §6)');
    expect(html).toContain('Market Group');
    expect(html).toContain('Timeframe');
    expect(html).toContain('Renko Brick Size');
    expect(html).toContain('1.0% (Default)');
    expect(html).toContain('Market Breadth');
    expect(html).toContain('Sector Performance');
  });

  it('renders Breadth Workspace in sector performance mode', () => {
    const html = renderToStaticMarkup(
      React.createElement(BreadthWorkspace, {
        api: mockApi,
        initialView: 'sectors',
      }),
    );

    expect(html).toContain('Sector');
    expect(html).toContain('Advance / Decline');
    expect(html).toContain('Average Change %');
    expect(html).toContain('Positive Breadth % (1%)');
  });

  it('renders GroupBuilder with closed predicate set and materialise action', () => {
    const html = renderToStaticMarkup(
      React.createElement(GroupBuilder, {
        api: mockApi,
      }),
    );

    expect(html).toContain('Dynamic Group Rule Builder');
    expect(html).toContain('Group Code');
    expect(html).toContain('Group Name');
    expect(html).toContain('ALL conditions (AND)');
    expect(html).toContain('Save &amp; Materialise Group');
    expect(html).toContain('Exchange');
    expect(html).toContain('Instrument Type');
    expect(html).toContain('Status');
  });
});
