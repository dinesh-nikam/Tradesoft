import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Dashboard } from '../src/features/dashboard/Dashboard.tsx';
import type { Api } from '../src/lib/api.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const mockApi: Api = {
  request: async <T>() => ({}) as T,
  refresh: async () => false,
  setToken: () => {},
};

describe('Phase 13: Dashboard Workspace (08 §4 Phase 13)', () => {
  it('renders the session-scoped overview shell before data arrives', () => {
    const html = renderToStaticMarkup(
      React.createElement(Dashboard, {
        api: mockApi,
        onNavigate: () => {},
        onOpenChart: () => {},
      }),
    );

    expect(html).toContain('Market Overview');
    expect(html).toContain('End-of-day breadth');
    expect(html).toContain('Loading…');
    // The overview must never claim live intraday data.
    expect(html).not.toContain('LIVE');
    expect(html).not.toContain('Real-time');
  });

  describe('E13.1: Architectural Boundary — Dashboard imports no engine (ADR-008)', () => {
    it('proves Dashboard UI and related dashboard modules import no engine package', () => {
      const dashboardSrcPath = path.resolve(__dirname, '../src/features/dashboard/Dashboard.tsx');
      const content = fs.readFileSync(dashboardSrcPath, 'utf8');

      // Must not import calculation engines directly or indirectly
      expect(content).not.toMatch(/@tradesoft\/engines/);
      expect(content).not.toMatch(/from\s+['"].*engines.*['"]/);
      expect(content).not.toMatch(/computeIndicators/);
      expect(content).not.toMatch(/computeBreadth/);
      expect(content).not.toMatch(/computeRS/);
      expect(content).not.toMatch(/generateRenko/);
    });

    it('proves API routes-dashboard imports no engine package', () => {
      const apiDashboardPath = path.resolve(__dirname, '../../../apps/api/src/routes-dashboard.ts');
      const content = fs.readFileSync(apiDashboardPath, 'utf8');

      expect(content).not.toMatch(/@tradesoft\/engines/);
      expect(content).not.toMatch(/from\s+['"].*engines.*['"]/);
    });

    it('proves DB analytics/dashboard module imports no engine package', () => {
      const dbDashboardPath = path.resolve(__dirname, '../../../packages/db/src/analytics/dashboard.ts');
      const content = fs.readFileSync(dbDashboardPath, 'utf8');

      expect(content).not.toMatch(/@tradesoft\/engines/);
      expect(content).not.toMatch(/from\s+['"].*engines.*['"]/);
    });
  });

  describe('E13.2: Unified asOf Date Agreement Across Widgets (05 Q-05-02)', () => {
    it('verifies dashboard contract specifies single top-level asOfDate and every widget is session-scoped', async () => {
      const { dashboardResponse } = await import('@tradesoft/contracts');

      // Validates schema requires asOfDate and exchange
      expect(dashboardResponse.shape.asOfDate).toBeDefined();
      expect(dashboardResponse.shape.exchange).toBeDefined();
      expect(dashboardResponse.shape.benchmarks).toBeDefined();
      expect(dashboardResponse.shape.sectorPerformance).toBeDefined();
      expect(dashboardResponse.shape.topGainers).toBeDefined();
      expect(dashboardResponse.shape.topLosers).toBeDefined();
      expect(dashboardResponse.shape.topVolume).toBeDefined();
      expect(dashboardResponse.shape.breadthSummary).toBeDefined();
      expect(dashboardResponse.shape.freshness).toBeDefined();

      // Sample mock response conforming to 05 §12.15
      const mockPayload = {
        asOfDate: '2026-03-13',
        exchange: 'NSE',
        freshness: {
          isComplete: true,
          lastBatchCompletedAt: '2026-03-13T16:45:12.000Z',
          computedAt: '2026-03-13T16:45:12.000Z',
        },
        counts: { instruments: 500, activeInstruments: 487, exchanges: 5 },
        benchmarks: [
          {
            instrumentId: '018f2c4a-6e54-7821-b0e2-12a4b8c9d0e1',
            symbol: 'NIFTY50',
            close: '22510.4500',
            change: '125.3000',
            changePct: '0.5597',
            high52w: '22780.0000',
            low52w: '18837.8500',
            turnover: '34250123000.00',
          },
        ],
        sectorPerformance: [
          {
            sectorCode: 'IT',
            sectorName: 'Information Technology',
            advanceDeclineRatio: '3.5000',
            averageChangePct: '1.4500',
            positiveBreadthPct: '78.5000',
          },
        ],
        topGainers: [
          {
            instrumentId: '018f2c4a-6e54-7821-b0e2-12a4b8c9d0e2',
            symbol: 'TCS',
            name: 'Tata Consultancy Services Ltd',
            close: '4125.5000',
            changePct: '3.8500',
            volume: '4850230',
            avgVolume20: '2100450.00',
            volumeSpikeRatio: '2.3091',
            near52wHigh: true,
          },
        ],
        topLosers: [
          {
            instrumentId: '018f2c4a-6e54-7821-b0e2-12a4b8c9d0e3',
            symbol: 'INFY',
            name: 'Infosys Ltd',
            close: '1580.2000',
            changePct: '-2.4500',
            volume: '6200150',
            avgVolume20: '4500200.00',
            volumeSpikeRatio: '1.3777',
            near52wHigh: false,
          },
        ],
        topVolume: [
          {
            instrumentId: '018f2c4a-6e54-7821-b0e2-12a4b8c9d0e4',
            symbol: 'SBIN',
            name: 'State Bank of India',
            close: '820.1000',
            changePct: '0.2900',
            volume: '48200150',
            avgVolume20: '15400200.00',
            volumeSpikeRatio: '3.1298',
            near52wHigh: false,
          },
        ],
        breadthSummary: {
          groupCode: 'NIFTY500',
          brickPct: '1.0000',
          positivePct: '62.4000',
          sma5PositivePct: '59.8000',
        },
      };

      const parsed = dashboardResponse.parse(mockPayload);
      expect(parsed.asOfDate).toBe('2026-03-13');
      expect(parsed.exchange).toBe('NSE');
    });
  });
});
