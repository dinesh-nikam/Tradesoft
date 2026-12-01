/**
 * Canonical timeframe bucketing engine (04 §2).
 * Purity contract: Pure functions, deterministic, no I/O, no clocks (04 §1.1).
 */

export const BUCKETING_VERSION = 'time-series-bucketing/v1';

export type IntradayTimeframe = '15m' | '60m' | '75m' | '120m' | '240m';
export type HigherTimeframe = '1W' | '1M' | '3M' | '1Y';
export type TimeframeCode = IntradayTimeframe | HigherTimeframe | '1D';

export const INTRADAY_TIMEFRAME_MINUTES: Record<IntradayTimeframe, number> = {
  '15m': 15,
  '60m': 60,
  '75m': 75,
  '120m': 120,
  '240m': 240,
};

export interface SessionWindow {
  /** UTC instant of session open (inclusive). */
  sessionOpenAt: Date;
  /** UTC instant of session close (exclusive or terminal bound). */
  sessionCloseAt: Date;
  /** Exchange-local session date YYYY-MM-DD. */
  sessionDate: string;
}

export interface IntradayBucket {
  index: number;
  bucketStart: Date;
  bucketEnd: Date;
  durationMinutes: number;
  isPartial: boolean;
  sessionDate: string;
}

/**
 * Compute all scheduled intraday buckets for a session (04 §2.2).
 */
export function computeIntradayBuckets(
  session: SessionWindow,
  timeframe: IntradayTimeframe,
): IntradayBucket[] {
  const tfMinutes = INTRADAY_TIMEFRAME_MINUTES[timeframe];
  const openMs = session.sessionOpenAt.getTime();
  const closeMs = session.sessionCloseAt.getTime();
  if (closeMs <= openMs) return [];

  const sessionMinutes = Math.ceil((closeMs - openMs) / 60_000);
  const count = Math.ceil(sessionMinutes / tfMinutes);
  const buckets: IntradayBucket[] = [];

  for (let k = 0; k < count; k++) {
    const bStartMs = openMs + k * tfMinutes * 60_000;
    const bEndMs = Math.min(openMs + (k + 1) * tfMinutes * 60_000, closeMs);
    const durationMin = Math.round((bEndMs - bStartMs) / 60_000);
    const isPartial = durationMin < tfMinutes;

    buckets.push({
      index: k,
      bucketStart: new Date(bStartMs),
      bucketEnd: new Date(bEndMs),
      durationMinutes: durationMin,
      isPartial,
      sessionDate: session.sessionDate,
    });
  }

  return buckets;
}

/**
 * Map an instant `barStart` to its containing intraday bucket (04 §2.1, §2.2).
 * Returns null if barStart falls outside [sessionOpenAt, sessionCloseAt).
 */
export function bucketForIntraday(
  barStart: Date,
  session: SessionWindow,
  timeframe: IntradayTimeframe,
): IntradayBucket | null {
  const t = barStart.getTime();
  const openMs = session.sessionOpenAt.getTime();
  const closeMs = session.sessionCloseAt.getTime();

  if (t < openMs || t >= closeMs) return null;

  const tfMinutes = INTRADAY_TIMEFRAME_MINUTES[timeframe];
  const offsetMin = Math.floor((t - openMs) / 60_000);
  const k = Math.floor(offsetMin / tfMinutes);

  const bStartMs = openMs + k * tfMinutes * 60_000;
  const bEndMs = Math.min(openMs + (k + 1) * tfMinutes * 60_000, closeMs);
  const durationMin = Math.round((bEndMs - bStartMs) / 60_000);
  const isPartial = durationMin < tfMinutes;

  return {
    index: k,
    bucketStart: new Date(bStartMs),
    bucketEnd: new Date(bEndMs),
    durationMinutes: durationMin,
    isPartial,
    sessionDate: session.sessionDate,
  };
}

/**
 * Return ISO week key YYYY-Www for a calendar date (04 §2.5).
 * Monday-start per ISO 8601.
 */
export function getIsoWeekKey(dateStr: string): string {
  const [yearStr, monthStr, dayStr] = dateStr.split('-');
  const y = Number(yearStr);
  const m = Number(monthStr) - 1;
  const d = Number(dayStr);
  const date = new Date(Date.UTC(y, m, d));

  // ISO week calculation: Thursday in current week determines the year
  const dayNum = (date.getUTCDay() + 6) % 7; // Monday = 0, Sunday = 6
  date.setUTCDate(date.getUTCDate() - dayNum + 3); // Nearest Thursday
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  const weekNum =
    1 +
    Math.round(
      ((date.getTime() - firstThursday.getTime()) / 86_400_000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) /
        7,
    );

  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return `${date.getUTCFullYear()}-W${pad(weekNum)}`;
}

/**
 * Return calendar month key YYYY-MM (04 §2.5).
 */
export function getMonthKey(dateStr: string): string {
  return dateStr.slice(0, 7);
}

/**
 * Return calendar quarter key YYYY-Q1..Q4 (04 §2.5).
 */
export function getQuarterKey(dateStr: string): string {
  const [year, monthStr] = dateStr.split('-');
  const m = Number(monthStr);
  const q = Math.ceil(m / 3);
  return `${year}-Q${q}`;
}

/**
 * Return calendar year key YYYY (04 §2.5).
 */
export function getYearKey(dateStr: string): string {
  return dateStr.slice(0, 4);
}

/**
 * Partition key for higher timeframe bucketing (04 §2.5).
 */
export function higherTimeframeKey(sessionDate: string, timeframe: HigherTimeframe): string {
  switch (timeframe) {
    case '1W':
      return getIsoWeekKey(sessionDate);
    case '1M':
      return getMonthKey(sessionDate);
    case '3M':
      return getQuarterKey(sessionDate);
    case '1Y':
      return getYearKey(sessionDate);
  }
}
