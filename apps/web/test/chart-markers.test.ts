import { describe, expect, it } from 'vitest';
import {
  markerTime,
  normalizeMarkers,
  parseBarTime,
  type ChartMarkerData,
} from '../src/features/chart/marker-normalization.ts';

const ISO = '2026-03-13T09:15:00.000Z';
const UTC_SECONDS = 1773393300;

// A visible resolver keeps token selection assertable without getComputedStyle or a DOM.
const tokenResolver = (token: string): string => token;

describe('chart marker time normalization', () => {
  it('slices session dates for daily bars', () => {
    expect(parseBarTime(ISO, false)).toBe('2026-03-13');
    expect(parseBarTime('2026-03-13T23:59:59+05:30', false)).toBe('2026-03-13');
    expect(markerTime(ISO, false)).toBe('2026-03-13');
    expect(markerTime('2026-03-13', false)).toBe('2026-03-13');
    expect(markerTime('', false)).toBeNull();
  });

  it('uses whole UTC seconds for intraday buckets', () => {
    expect(parseBarTime(ISO, true)).toBe(UTC_SECONDS);
    expect(markerTime(ISO, true)).toBe(UTC_SECONDS);
    expect(markerTime(UTC_SECONDS, true)).toBe(UTC_SECONDS);
    expect(markerTime(123.9, true)).toBe(123.9);
    expect(markerTime(Number.NaN, true)).toBeNull();
    expect(markerTime(Number.POSITIVE_INFINITY, true)).toBeNull();
    expect(markerTime('not-a-date', true)).toBeNull();
  });

  it('accepts time, timestamp and bucketStart aliases in priority order', () => {
    const markers: ChartMarkerData[] = [{ time: ISO }, { timestamp: ISO }, { bucketStart: ISO }];
    expect(normalizeMarkers(markers, true, tokenResolver).map((marker) => marker.time)).toEqual([
      UTC_SECONDS,
      UTC_SECONDS,
      UTC_SECONDS,
    ]);

    const [preferred] = normalizeMarkers(
      [{ time: '2026-03-13', timestamp: ISO, bucketStart: ISO }],
      false,
      tokenResolver,
    );
    expect(preferred?.time).toBe('2026-03-13');

    const [alias] = normalizeMarkers([{ timestamp: '2026-03-13' }], false, tokenResolver);
    expect(alias?.time).toBe('2026-03-13');
  });
});

describe('chart marker presentation normalization', () => {
  it('applies ENTRY defaults and resolves the bullish color token', () => {
    const [entry] = normalizeMarkers([{ id: 'e-1', time: ISO, kind: 'entry' }], true, tokenResolver);
    expect(entry).toEqual({
      id: 'e-1',
      time: UTC_SECONDS,
      color: '--ts-bullish',
      text: 'Entry',
      position: 'belowBar',
      shape: 'arrowUp',
    });
  });

  it('applies EXIT defaults and resolves the bearish color token', () => {
    const [exit] = normalizeMarkers([{ time: ISO, kind: 'EXIT' }], true, tokenResolver);
    expect(exit).toEqual({
      time: UTC_SECONDS,
      color: '--ts-bearish',
      text: 'Exit',
      position: 'aboveBar',
      shape: 'arrowDown',
    });
  });

  it('falls back to an empty color without a DOM and a warning token for plain kinds', () => {
    const [entry, journal] = normalizeMarkers(
      [
        { time: ISO, kind: 'ENTRY' },
        { time: ISO, kind: 'JOURNAL' },
      ],
      false,
    );
    expect(entry?.color).toBe('');
    expect(journal).toEqual({
      time: '2026-03-13',
      color: '',
      text: 'Journal',
      position: 'inBar',
      shape: 'circle',
    });
    expect(normalizeMarkers([{ time: ISO, kind: 'JOURNAL' }], false, tokenResolver)[0]?.color).toBe(
      '--ts-warning',
    );
  });

  it('honours explicit presentation hints over kind defaults', () => {
    const [custom] = normalizeMarkers(
      [
        {
          time: ISO,
          kind: 'ENTRY',
          position: 'inBar',
          shape: 'square',
          color: '#123456',
          text: 'custom',
          label: 'ignored',
          price: '10.5000',
        },
      ],
      false,
      tokenResolver,
    );
    expect(custom).toEqual({
      time: '2026-03-13',
      color: '#123456',
      text: 'custom',
      position: 'inBar',
      shape: 'square',
      price: 10.5,
    });
  });

  it('rejects atPrice markers without a finite decimal price', () => {
    const invalid: ChartMarkerData[] = [
      { time: ISO, position: 'atPriceTop' },
      { time: ISO, position: 'atPriceBottom', price: null },
      { time: ISO, position: 'atPriceMiddle', price: 'not-a-number' },
      { time: ISO, position: 'atPriceTop', price: '   ' },
      { time: ISO, position: 'atPriceBottom', price: 'Infinity' },
    ];
    expect(normalizeMarkers(invalid, false, tokenResolver)).toEqual([]);
  });

  it('keeps atPrice positions with a numeric chart coordinate', () => {
    expect(
      normalizeMarkers(
        [
          { time: ISO, position: 'atPriceTop', price: '2854.120000', color: '#fff' },
          { time: ISO, position: 'atPriceBottom', price: '10.5', shape: 'square' },
          { time: ISO, position: 'atPriceMiddle', price: '7' },
        ],
        true,
        tokenResolver,
      ),
    ).toEqual([
      {
        time: UTC_SECONDS,
        color: '#fff',
        text: '',
        position: 'atPriceTop',
        shape: 'circle',
        price: 2854.12,
      },
      {
        time: UTC_SECONDS,
        color: '--ts-warning',
        text: '',
        position: 'atPriceBottom',
        shape: 'square',
        price: 10.5,
      },
      {
        time: UTC_SECONDS,
        color: '--ts-warning',
        text: '',
        position: 'atPriceMiddle',
        shape: 'circle',
        price: 7,
      },
    ]);
  });

  it('converts decimal price strings only at the charting boundary', () => {
    const marker: ChartMarkerData = { time: ISO, kind: 'ENTRY', price: '2854.120000' };
    const [normalized] = normalizeMarkers([marker], false, tokenResolver);
    expect(marker.price).toBe('2854.120000');
    expect(typeof normalized?.price).toBe('number');
    expect(normalized?.price).toBe(Number('2854.120000'));

    const [lowPrecision] = normalizeMarkers([{ time: ISO, price: '0.100000' }], false, tokenResolver);
    expect(lowPrecision?.price).toBe(0.1);

    const [badPrice] = normalizeMarkers([{ time: ISO, price: 'oops' }], false, tokenResolver);
    expect(badPrice).toEqual({
      time: '2026-03-13',
      color: '--ts-warning',
      text: '',
      position: 'inBar',
      shape: 'circle',
    });

    expect(normalizeMarkers([], false)).toEqual([]);
  });
});
