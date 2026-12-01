import type { SeriesMarker, Time } from 'lightweight-charts';

/** Marker as returned by the journal chart endpoint. Presentation hints are optional so the
 * endpoint can emit only a time and a kind without a coordinated UI release. */
export interface ChartMarkerData {
  id?: string;
  /** ISO timestamp, session date, or chart bucket start. */
  time?: string | number;
  timestamp?: string | number;
  bucketStart?: string | number;
  /** ENTRY, EXIT or JOURNAL; supplies shape, position and color when those are omitted. */
  kind?: string;
  position?: 'aboveBar' | 'belowBar' | 'inBar' | 'atPriceTop' | 'atPriceBottom' | 'atPriceMiddle';
  shape?: 'circle' | 'square' | 'arrowUp' | 'arrowDown';
  color?: string;
  text?: string;
  label?: string;
  /** Decimal string, resolved to a chart coordinate only at the charting API boundary. */
  price?: string | null;
}

/** Charting-layer marker; `price` is a numeric canvas coordinate, not a decimal domain value. */
export type NormalizedChartMarker = SeriesMarker<Time>;

/** Resolves a CSS custom property name to a literal canvas color. The default keeps this
 * module DOM-free; the chart passes its computed-style reader at the rendering boundary. */
export type MarkerColorResolver = (token: string) => string;

const DEFAULT_COLOR_RESOLVER: MarkerColorResolver = () => '';

/** Session dates use a calendar-day string; intraday buckets use whole UTC seconds. */
export function parseBarTime(bucketStart: string, isIntraday: boolean): string | number {
  if (!isIntraday) {
    return bucketStart.slice(0, 10);
  }
  return Math.floor(new Date(bucketStart).getTime() / 1000);
}

export function markerTime(raw: string | number | null | undefined, isIntraday: boolean): Time | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? (raw as Time) : null;
  if (!raw) return null;
  const time = parseBarTime(raw, isIntraday);
  if (typeof time === 'number' && !Number.isFinite(time)) return null;
  return time as Time;
}

/** Converts wire decimal strings into the numeric coordinates the canvas API requires.
 * No arithmetic is performed on prices here. */
export function normalizeMarkers(
  markers: readonly ChartMarkerData[],
  isIntraday: boolean,
  resolveColor: MarkerColorResolver = DEFAULT_COLOR_RESOLVER,
): NormalizedChartMarker[] {
  const normalized: NormalizedChartMarker[] = [];
  for (const marker of markers) {
    const time = markerTime(marker.time ?? marker.timestamp ?? marker.bucketStart, isIntraday);
    if (time === null) continue;

    const kind = (marker.kind ?? '').toUpperCase();
    const isEntry = kind === 'ENTRY';
    const isExit = kind === 'EXIT';
    const position = marker.position ?? (isEntry ? 'belowBar' : isExit ? 'aboveBar' : 'inBar');
    const atPrice = position.startsWith('atPrice');
    const price = toChartPrice(marker.price);

    const color =
      marker.color ?? resolveColor(isEntry ? '--ts-bullish' : isExit ? '--ts-bearish' : '--ts-warning');
    const text =
      marker.text ?? marker.label ?? (kind ? `${kind.charAt(0)}${kind.slice(1).toLowerCase()}` : '');

    const common = {
      time,
      color,
      text,
      ...(marker.id !== undefined ? { id: marker.id } : {}),
    };

    if (atPrice) {
      if (price === undefined) continue;
      normalized.push({
        ...common,
        position: position as 'atPriceTop' | 'atPriceBottom' | 'atPriceMiddle',
        shape: marker.shape ?? 'circle',
        price,
      });
    } else {
      normalized.push({
        ...common,
        position: position as 'aboveBar' | 'belowBar' | 'inBar',
        shape: marker.shape ?? (isEntry ? 'arrowUp' : isExit ? 'arrowDown' : 'circle'),
        ...(price !== undefined ? { price } : {}),
      });
    }
  }
  return normalized;
}

function toChartPrice(raw: string | null | undefined): number | undefined {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
    return undefined;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}
