// Pure portfolio risk calculations. No I/O, no clock, no randomness.
// Exposure values are decimal strings; no JavaScript floating-point money math.

import { Decimal } from 'decimal.js';

export interface PositionInput {
  instrumentSymbol: string;
  sectorCode: string | null;
  quantity: string;
  entryPrice: string;
  currentPrice: string;
  side: 'LONG' | 'SHORT';
  strategyCode: string | null;
}

export interface ExposureSlice {
  sector: string;
  exposure: string;
  pct: string;
}

export interface RiskReport {
  totalExposure: string;
  topConcentrationPct: string;
  sectorExposure: ExposureSlice[];
  strategyExposure: { strategy: string; exposure: string; pct: string }[];
  positionSizeBuckets: { bucket: string; count: number }[];
  maxSinglePositionPct: string;
}

function D(v: string | null | undefined): Decimal {
  return new Decimal(v ?? '0');
}

function exposureOf(p: PositionInput): Decimal {
  return D(p.quantity).mul(D(p.currentPrice)).abs();
}

function pctOf(value: Decimal, total: Decimal): Decimal {
  return total.gt(0) ? value.div(total).mul(100) : new Decimal(0);
}

export function computePortfolioRisk(positions: PositionInput[]): RiskReport {
  if (positions.length === 0) {
    return {
      totalExposure: '0',
      topConcentrationPct: '0',
      sectorExposure: [],
      strategyExposure: [],
      positionSizeBuckets: [],
      maxSinglePositionPct: '0',
    };
  }

  const exposures = positions.map(exposureOf);
  const total = exposures.reduce((acc, v) => acc.plus(v), new Decimal(0));

  const sectorMap = new Map<string, Decimal>();
  const stratMap = new Map<string, Decimal>();
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i]!;
    const exposure = exposures[i]!;
    const sector = p.sectorCode ?? 'UNKNOWN';
    const strategy = p.strategyCode ?? 'UNCLASSIFIED';
    sectorMap.set(sector, (sectorMap.get(sector) ?? new Decimal(0)).plus(exposure));
    stratMap.set(strategy, (stratMap.get(strategy) ?? new Decimal(0)).plus(exposure));
  }

  const sectorExposure: ExposureSlice[] = [...sectorMap.entries()]
    .sort((a, b) => b[1].cmp(a[1]))
    .map(([sector, exposure]) => ({
      sector,
      exposure: exposure.toFixed(4),
      pct: pctOf(exposure, total).toFixed(4),
    }));

  const strategyExposure = [...stratMap.entries()]
    .sort((a, b) => b[1].cmp(a[1]))
    .map(([strategy, exposure]) => ({
      strategy,
      exposure: exposure.toFixed(4),
      pct: pctOf(exposure, total).toFixed(4),
    }));

  let maxSingle = new Decimal(0);
  const buckets = { small: 0, medium: 0, large: 0 };
  for (const exposure of exposures) {
    if (exposure.gt(maxSingle)) maxSingle = exposure;
    const pct = pctOf(exposure, total);
    if (pct.lt(5)) buckets.small += 1;
    else if (pct.lt(15)) buckets.medium += 1;
    else buckets.large += 1;
  }
  const topConcentrationPct = pctOf(maxSingle, total);

  return {
    totalExposure: total.toFixed(4),
    topConcentrationPct: topConcentrationPct.toFixed(4),
    sectorExposure,
    strategyExposure,
    positionSizeBuckets: [
      { bucket: '<5%', count: buckets.small },
      { bucket: '5-15%', count: buckets.medium },
      { bucket: '>15%', count: buckets.large },
    ],
    maxSinglePositionPct: topConcentrationPct.toFixed(4),
  };
}

export function computeDrawdownSeries(equity: string[]): { maxDrawdown: string; maxDrawdownPct: string } {
  if (equity.length === 0) return { maxDrawdown: '0', maxDrawdownPct: '0' };
  let peak = D(equity[0]);
  let maxDd = new Decimal(0);
  for (const point of equity) {
    const v = D(point);
    if (v.gt(peak)) peak = v;
    const dd = peak.minus(v);
    if (dd.gt(maxDd)) maxDd = dd;
  }
  const maxDrawdownPct = peak.gt(0) ? maxDd.div(peak).mul(100) : new Decimal(0);
  return { maxDrawdown: maxDd.toFixed(4), maxDrawdownPct: maxDrawdownPct.toFixed(4) };
}
