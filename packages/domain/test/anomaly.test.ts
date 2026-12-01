import { describe, expect, it } from 'vitest';
import { computeAnomalySurface, type AnomalyDay } from '../src/index.ts';

describe('computeAnomalySurface', () => {
  it('flags robust MAD outliers, scores them as decimal strings and sorts by absolute score', () => {
    const days: AnomalyDay[] = [
      { date: '2024-02-01', pnl: '10', tradeCount: 2 },
      { date: '2024-02-02', pnl: '11', tradeCount: 1 },
      { date: '2024-02-03', pnl: '9', tradeCount: 3 },
      { date: '2024-02-04', pnl: '10', tradeCount: 1 },
      { date: '2024-02-05', pnl: '500', tradeCount: 1 },
      { date: '2024-02-06', pnl: '-100', tradeCount: 1 },
    ];

    expect(computeAnomalySurface(days)).toEqual({
      summary: {
        dayCount: 6,
        anomalyCount: 2,
        totalPnl: '440.000000',
        medianPnl: '10.000000',
        dispersion: '1.000000',
        dispersionMethod: 'MAD',
        threshold: '2.000000',
      },
      items: [
        {
          date: '2024-02-05',
          pnl: '500',
          tradeCount: 1,
          deviation: '490.000000',
          score: '330.505000',
          direction: 'SPIKE',
        },
        {
          date: '2024-02-06',
          pnl: '-100',
          tradeCount: 1,
          deviation: '-110.000000',
          score: '-74.195000',
          direction: 'DROP',
        },
      ],
    });
  });

  it('falls back to the population standard deviation when MAD is zero', () => {
    const days: AnomalyDay[] = [
      ...Array.from({ length: 10 }, (_, index) => ({
        date: `2024-03-${String(index + 1).padStart(2, '0')}`,
        pnl: '10',
        tradeCount: 1,
      })),
      { date: '2024-03-11', pnl: '100', tradeCount: 1 },
    ];

    const surface = computeAnomalySurface(days);
    expect(surface.summary).toEqual({
      dayCount: 11,
      anomalyCount: 1,
      totalPnl: '200.000000',
      medianPnl: '10.000000',
      dispersion: '25.873181',
      dispersionMethod: 'STDEV',
      threshold: '2.000000',
    });
    expect(surface.items).toEqual([
      {
        date: '2024-03-11',
        pnl: '100',
        tradeCount: 1,
        deviation: '90.000000',
        score: '2.346252',
        direction: 'SPIKE',
      },
    ]);
  });

  it('reports zero scores when every day has the same P&L', () => {
    const surface = computeAnomalySurface([
      { date: '2024-04-01', pnl: '25.5', tradeCount: 2 },
      { date: '2024-04-02', pnl: '25.5', tradeCount: 1 },
    ]);

    expect(surface.summary).toMatchObject({
      dayCount: 2,
      anomalyCount: 0,
      totalPnl: '51.000000',
      medianPnl: '25.500000',
      dispersion: '0.000000',
      dispersionMethod: 'NONE',
    });
    expect(surface.items).toEqual([]);
  });

  it('returns an empty surface without throwing for no days', () => {
    expect(computeAnomalySurface([])).toEqual({
      summary: {
        dayCount: 0,
        anomalyCount: 0,
        totalPnl: '0.000000',
        medianPnl: '0.000000',
        dispersion: '0.000000',
        dispersionMethod: 'NONE',
        threshold: '2.000000',
      },
      items: [],
    });
  });

  it('breaks equal-score ties by ascending date and keeps decimal P&L exact', () => {
    const surface = computeAnomalySurface([
      { date: '2024-05-05', pnl: '25.1', tradeCount: 1 },
      { date: '2024-05-02', pnl: '-4.9', tradeCount: 1 },
      { date: '2024-05-01', pnl: '10.1', tradeCount: 1 },
      { date: '2024-05-03', pnl: '11.1', tradeCount: 1 },
      { date: '2024-05-04', pnl: '9.1', tradeCount: 1 },
      { date: '2024-05-06', pnl: '10.1', tradeCount: 1 },
    ]);

    expect(surface.summary).toMatchObject({
      medianPnl: '10.100000',
      dispersion: '1.000000',
      dispersionMethod: 'MAD',
      totalPnl: '60.600000',
    });
    expect(surface.items).toEqual([
      {
        date: '2024-05-02',
        pnl: '-4.9',
        tradeCount: 1,
        deviation: '-15.000000',
        score: '-10.117500',
        direction: 'DROP',
      },
      {
        date: '2024-05-05',
        pnl: '25.1',
        tradeCount: 1,
        deviation: '15.000000',
        score: '10.117500',
        direction: 'SPIKE',
      },
    ]);
  });
});
