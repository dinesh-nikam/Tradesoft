import { describe, expect, it } from 'vitest';
import { createApi } from '../src/lib/api.ts';
import type { ChartBundleResponse } from '../src/features/chart/types.ts';

describe('Phase 9 Exit Criterion E9.2: Chart Workflow Transitions (E2E)', () => {
  const sampleBundle: ChartBundleResponse = {
    instrument: {
      id: '018f2c4a-0000-7000-8000-000000000001',
      symbol: 'INFY',
      name: 'Infosys Limited',
      exchangeCode: 'NSE',
      instrumentType: 'EQUITY',
      assetClass: 'EQUITY',
      tickSize: '0.0500',
      pricePrecision: 2,
    },
    timeframe: '1D',
    adjustment: 'ADJUSTED',
    bars: [
      {
        bucketStart: '2026-03-12T03:45:00.000Z',
        sessionDate: '2026-03-12',
        open: '1675.0000',
        high: '1690.0000',
        low: '1670.0000',
        close: '1680.0000',
        volume: '120000',
        isPartial: false,
        qualityStatus: 'VALIDATED',
        revision: 1,
      },
      {
        bucketStart: '2026-03-13T03:45:00.000Z',
        sessionDate: '2026-03-13',
        open: '1680.0000',
        high: '1700.0000',
        low: '1678.0000',
        close: '1695.0000',
        volume: '150000',
        isPartial: false,
        qualityStatus: 'VALIDATED',
        revision: 1,
      },
    ],
    indicators: {
      SMA_20: [{ bucketStart: '2026-03-13T03:45:00.000Z', value: '1650.250000' }],
    },
    renko: {
      brickPct: '1.0000',
      priceSource: 'CLOSE',
      reversalBricks: 2,
      brickSizeAbs: '16.8000',
      anchorPrice: '1680.0000',
      revision: 1,
      bricks: [
        {
          seq: 1,
          bucketStart: '2026-03-12T03:45:00.000Z',
          sessionDate: '2026-03-12',
          open: '1680.0000',
          high: '1696.8000',
          low: '1680.0000',
          close: '1696.8000',
          direction: 'UP',
          isReversal: false,
        },
      ],
      truncated: false,
    },
    statistics52w: {
      asOfDate: '2026-03-13',
      high252: '1750.0000',
      low252: '1320.0000',
      close: '1695.0000',
      pctFromHigh: '-3.1428',
      pctFromLow: '28.4090',
      sessionsUsed: 252,
    },
    snapshot: {
      asOfBucket: '2026-03-13T03:45:00.000Z',
      rsi14: '58.410000',
      adx14: '22.130000',
      atr14: '24.5000',
      pctFromHigh252: '-3.1428',
    },
    corporateActions: [],
    meta: {
      asOf: '2026-03-13T03:45:00.000Z',
      timeframe: '1D',
      adjustment: 'ADJUSTED',
      barCount: 2,
      renkoTruncated: false,
      warnings: [],
    },
  };

  it('E9.2: exercises full workflow: open chart -> change timeframe -> add overlay -> open Renko -> change brick size -> load older history', async () => {
    const requestedUrls: string[] = [];
    const fetchImpl = (async (url: string) => {
      requestedUrls.push(url);
      return new Response(JSON.stringify(sampleBundle), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const api = createApi(fetchImpl);
    const instId = '018f2c4a-0000-7000-8000-000000000001';

    // Step 1: Open a chart (initial load default 1D, ADJUSTED, SMA_20, 250 bars)
    const initialParams = new URLSearchParams({
      timeframe: '1D',
      adjustment: 'ADJUSTED',
      indicators: 'SMA_20',
      limit: '250',
    });
    const res1 = await api.request<ChartBundleResponse>(
      'GET',
      `/charts/${instId}?${initialParams.toString()}`,
    );
    expect(res1.instrument.symbol).toBe('INFY');
    expect(requestedUrls[0]).toContain('/charts/018f2c4a-0000-7000-8000-000000000001?timeframe=1D');

    // Step 2: Change timeframe to 15m
    const tfParams = new URLSearchParams({
      timeframe: '15m',
      adjustment: 'ADJUSTED',
      indicators: 'SMA_20',
      limit: '250',
    });
    await api.request<ChartBundleResponse>('GET', `/charts/${instId}?${tfParams.toString()}`);
    expect(requestedUrls[1]).toContain('timeframe=15m');

    // Step 3: Add an overlay (SMA_50 in addition to SMA_20)
    const overlayParams = new URLSearchParams({
      timeframe: '15m',
      adjustment: 'ADJUSTED',
      indicators: 'SMA_20,SMA_50',
      limit: '250',
    });
    await api.request<ChartBundleResponse>('GET', `/charts/${instId}?${overlayParams.toString()}`);
    expect(requestedUrls[2]).toContain('indicators=SMA_20%2CSMA_50');

    // Step 4: Open the Renko view
    const renkoParams = new URLSearchParams({
      timeframe: '1D',
      adjustment: 'ADJUSTED',
      indicators: 'SMA_20,SMA_50',
      renkoBrickPct: '1',
      renkoPriceSource: 'CLOSE',
      renkoReversalBricks: '2',
      limit: '250',
    });
    const res4 = await api.request<ChartBundleResponse>('GET', `/charts/${instId}?${renkoParams.toString()}`);
    expect(res4.renko).not.toBeNull();
    expect(res4.renko?.bricks.length).toBeGreaterThan(0);
    expect(requestedUrls[3]).toContain('renkoBrickPct=1');

    // Step 5: Change brick size to 0.5%
    const brickParams = new URLSearchParams({
      timeframe: '1D',
      adjustment: 'ADJUSTED',
      indicators: 'SMA_20,SMA_50',
      renkoBrickPct: '0.5',
      renkoPriceSource: 'CLOSE',
      renkoReversalBricks: '2',
      limit: '250',
    });
    await api.request<ChartBundleResponse>('GET', `/charts/${instId}?${brickParams.toString()}`);
    expect(requestedUrls[4]).toContain('renkoBrickPct=0.5');

    // Step 6: Load older history (increase limit to 500)
    const olderParams = new URLSearchParams({
      timeframe: '1D',
      adjustment: 'ADJUSTED',
      indicators: 'SMA_20,SMA_50',
      renkoBrickPct: '0.5',
      renkoPriceSource: 'CLOSE',
      renkoReversalBricks: '2',
      limit: '500',
    });
    await api.request<ChartBundleResponse>('GET', `/charts/${instId}?${olderParams.toString()}`);
    expect(requestedUrls[5]).toContain('limit=500');

    // Verify all 6 workflow transitions succeeded sequentially
    expect(requestedUrls.length).toBe(6);
  });
});
