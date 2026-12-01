// Pure daily P&L anomaly detection. No I/O, no clock, no randomness.
// All financial values and scores are decimal strings; all math uses decimal.js.

import { Decimal } from 'decimal.js';

export interface AnomalyDay {
  date: string;
  pnl: string;
  tradeCount: number;
}

export type AnomalyDirection = 'SPIKE' | 'DROP';
export type AnomalyDispersionMethod = 'MAD' | 'STDEV' | 'NONE';

export interface AnomalySummary {
  dayCount: number;
  anomalyCount: number;
  totalPnl: string;
  medianPnl: string;
  dispersion: string;
  dispersionMethod: AnomalyDispersionMethod;
  threshold: string;
}

export interface AnomalyItem {
  date: string;
  pnl: string;
  tradeCount: number;
  deviation: string;
  score: string;
  direction: AnomalyDirection;
}

export interface AnomalySurface {
  summary: AnomalySummary;
  items: AnomalyItem[];
}

const ROBUST_SCALE = '0.6745';
const ANOMALY_THRESHOLD = '2';
const OUTPUT_DP = 6;

function medianOf(values: Decimal[]): Decimal {
  if (values.length === 0) return new Decimal(0);
  const ordered = [...values].sort((a, b) => a.cmp(b));
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 1 ? ordered[middle]! : ordered[middle - 1]!.plus(ordered[middle]!).div(2);
}

function populationStdDev(values: Decimal[], mean: Decimal): Decimal {
  if (values.length === 0) return new Decimal(0);
  const variance = values
    .reduce((acc, value) => acc.plus(value.minus(mean).pow(2)), new Decimal(0))
    .div(values.length);
  return variance.sqrt();
}

/**
 * Robust anomaly detection over daily P&L scores.
 *
 * The dispersion is the Median Absolute Deviation (MAD) of P&L around its median.
 * When MAD is zero, the population standard deviation replaces it as the scale;
 * when every day has the same P&L all scores are zero. A day is anomalous when
 * |0.6745 * (pnl - median) / dispersion| >= 2. Items are ordered by descending
 * absolute score, then by ascending ISO date.
 */
export function computeAnomalySurface(days: AnomalyDay[]): AnomalySurface {
  const values = days.map((day) => new Decimal(day.pnl));
  const totalPnl = values.reduce((acc, value) => acc.plus(value), new Decimal(0));
  const medianPnl = medianOf(values);
  const threshold = new Decimal(ANOMALY_THRESHOLD);

  if (days.length === 0) {
    return {
      summary: {
        dayCount: 0,
        anomalyCount: 0,
        totalPnl: totalPnl.toFixed(OUTPUT_DP),
        medianPnl: medianPnl.toFixed(OUTPUT_DP),
        dispersion: '0.000000',
        dispersionMethod: 'NONE',
        threshold: threshold.toFixed(OUTPUT_DP),
      },
      items: [],
    };
  }

  const deviations = values.map((value) => value.minus(medianPnl));
  const mad = medianOf(deviations.map((deviation) => deviation.abs()));
  const stdDev = populationStdDev(values, totalPnl.div(values.length));
  const dispersion = mad.gt(0) ? mad : stdDev;
  const dispersionMethod: AnomalyDispersionMethod = mad.gt(0) ? 'MAD' : stdDev.gt(0) ? 'STDEV' : 'NONE';

  const scored = days.map((day, index) => {
    const deviation = deviations[index]!;
    const score = dispersion.gt(0)
      ? new Decimal(ROBUST_SCALE).mul(deviation).div(dispersion)
      : new Decimal(0);
    return { day, deviation, score };
  });

  const items: AnomalyItem[] = scored
    .filter((entry) => entry.score.abs().gte(threshold))
    .sort((a, b) => {
      const byScore = b.score.abs().cmp(a.score.abs());
      if (byScore !== 0) return byScore;
      if (a.day.date < b.day.date) return -1;
      if (a.day.date > b.day.date) return 1;
      return 0;
    })
    .map(({ day, deviation, score }) => ({
      date: day.date,
      pnl: day.pnl,
      tradeCount: day.tradeCount,
      deviation: deviation.toFixed(OUTPUT_DP),
      score: score.toFixed(OUTPUT_DP),
      direction: score.gt(0) ? 'SPIKE' : 'DROP',
    }));

  return {
    summary: {
      dayCount: days.length,
      anomalyCount: items.length,
      totalPnl: totalPnl.toFixed(OUTPUT_DP),
      medianPnl: medianPnl.toFixed(OUTPUT_DP),
      dispersion: dispersion.toFixed(OUTPUT_DP),
      dispersionMethod,
      threshold: threshold.toFixed(OUTPUT_DP),
    },
    items,
  };
}
