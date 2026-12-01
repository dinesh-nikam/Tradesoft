import React, { useEffect, useRef, useState } from 'react';
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  ColorType,
  type IChartApi,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { ChartBarData, RenkoBrickData } from './types.ts';
import { ChartTooltip } from './ChartTooltip.tsx';
import { normalizeMarkers, parseBarTime, type ChartMarkerData } from './marker-normalization.ts';

export type { ChartMarkerData } from './marker-normalization.ts';

// The chart paints axis text on a canvas, which cannot resolve CSS custom properties; this mirrors --ts-font-mono.
const CHART_FONT_FAMILY = "'Geist Mono', ui-monospace, Consolas, monospace";
const CHART_FONT_SIZE = 10;

// The canvas cannot read CSS variables either, so every chart color is resolved from a theme token at draw time.
// Chart tokens hold literal colors (no color-mix) so the values parse on the canvas.
const readToken = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const OVERLAY_COLOR_TOKENS: Record<string, string> = {
  SMA_20: '--ts-chart-ind-sma',
  SMA_50: '--ts-chart-series-5',
  SMA_200: '--ts-chart-series-2',
  EMA_20: '--ts-chart-ind-ema',
  EMA_50: '--ts-chart-series-3',
  ADX_14: '--ts-chart-ind-adx',
  DMI_PLUS_14: '--ts-chart-ind-dmi-pos',
  DMI_MINUS_14: '--ts-chart-ind-dmi-neg',
};

const readChartChrome = () => {
  const grid = readToken('--ts-chart-grid');
  const crosshair = readToken('--ts-chart-crosshair');
  return {
    layout: {
      background: { type: ColorType.Solid, color: readToken('--ts-chart-bg') } as const,
      textColor: readToken('--ts-chart-axis'),
    },
    grid: { vertLines: { color: grid }, horzLines: { color: grid } },
    crosshair: { vertLine: { color: crosshair }, horzLine: { color: crosshair } },
    timeScale: { borderColor: grid },
    rightPriceScale: { borderColor: grid },
  };
};

export interface PriceChartProps {
  bars: ChartBarData[];
  indicators?: Record<
    string,
    Array<{
      bucketStart: string;
      value: string | null;
      upper?: string | null;
      middle?: string | null;
      lower?: string | null;
    }>
  >;
  renkoBricks?: RenkoBrickData[];
  markers?: ChartMarkerData[];
  mode: 'CANDLE' | 'RENKO';
  activeOverlays?: string[];
  height?: number;
}

// A shared empty array keeps the chart effect stable when no markers are supplied.
const NO_MARKERS: ChartMarkerData[] = [];

export const PriceChart: React.FC<PriceChartProps> = ({
  bars,
  indicators = {},
  renkoBricks = [],
  markers = NO_MARKERS,
  mode,
  activeOverlays = [],
  height = 500,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  const [hoveredBar, setHoveredBar] = useState<ChartBarData | null>(null);
  const [hoveredBrick, setHoveredBrick] = useState<RenkoBrickData | null>(null);
  const [hoveredOverlays, setHoveredOverlays] = useState<Record<string, string | null>>({});

  // Maps to retain exact string representation for tooltip lookup (E9.3)
  const barMapRef = useRef<Map<string | number, ChartBarData>>(new Map());
  const brickMapRef = useRef<Map<number, RenkoBrickData>>(new Map());
  const indicatorMapRef = useRef<Map<string, Map<string | number, string | null>>>(new Map());

  // Detect intraday from bucketStart timestamps
  const isIntraday =
    bars.length > 1 && bars[0]!.bucketStart.slice(0, 10) === bars[1]!.bucketStart.slice(0, 10);

  // Populate lookups
  useEffect(() => {
    const barMap = new Map<string | number, ChartBarData>();
    for (const b of bars) {
      const t = parseBarTime(b.bucketStart, isIntraday);
      barMap.set(t, b);
    }
    barMapRef.current = barMap;

    const bMap = new Map<number, RenkoBrickData>();
    for (const rb of renkoBricks) {
      bMap.set(rb.seq, rb);
    }
    brickMapRef.current = bMap;

    const indMap = new Map<string, Map<string | number, string | null>>();
    for (const [code, series] of Object.entries(indicators)) {
      const sMap = new Map<string | number, string | null>();
      for (const pt of series) {
        const t = parseBarTime(pt.bucketStart, isIntraday);
        sMap.set(t, pt.value);
      }
      indMap.set(code, sMap);
    }
    indicatorMapRef.current = indMap;
  }, [bars, renkoBricks, indicators, isIntraday]);

  // Set default hover to latest
  useEffect(() => {
    if (mode === 'CANDLE' && bars.length > 0) {
      const latest = bars[bars.length - 1]!;
      setHoveredBar(latest);
      const ov: Record<string, string | null> = {};
      const t = parseBarTime(latest.bucketStart, isIntraday);
      for (const code of activeOverlays) {
        ov[code] = indicatorMapRef.current.get(code)?.get(t) ?? null;
      }
      setHoveredOverlays(ov);
    } else if (mode === 'RENKO' && renkoBricks.length > 0) {
      setHoveredBrick(renkoBricks[renkoBricks.length - 1]!);
    }
  }, [bars, renkoBricks, mode, activeOverlays, isIntraday]);

  // Initialize and update Lightweight Charts
  useEffect(() => {
    if (!containerRef.current) return;

    const chrome = readChartChrome();
    const candleUp = readToken('--ts-chart-candle-up');
    const candleDown = readToken('--ts-chart-candle-down');
    const volumeUp = readToken('--ts-chart-volume-up');
    const volumeDown = readToken('--ts-chart-volume-down');

    const chart = createChart(containerRef.current, {
      width: containerRef.current.clientWidth,
      height,
      layout: {
        ...chrome.layout,
        fontFamily: CHART_FONT_FAMILY,
        fontSize: CHART_FONT_SIZE,
      },
      grid: chrome.grid,
      crosshair: {
        mode: 1, // Normal crosshair
        vertLine: { ...chrome.crosshair.vertLine, width: 1, style: 3 },
        horzLine: { ...chrome.crosshair.horzLine, width: 1, style: 3 },
      },
      timeScale: {
        ...chrome.timeScale,
        timeVisible: isIntraday,
      },
      rightPriceScale: chrome.rightPriceScale,
    });
    chartRef.current = chart;

    // Theme toggle swaps the token values; re-read them so the canvas follows.
    const themeObserver = new MutationObserver(() => {
      chart.applyOptions(readChartChrome());
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    if (mode === 'CANDLE') {
      // 1. Candlestick series
      const candleSeries = chart.addSeries(CandlestickSeries, {
        upColor: candleUp,
        downColor: candleDown,
        borderVisible: false,
        wickUpColor: candleUp,
        wickDownColor: candleDown,
      });

      const candleData = bars.map((b) => ({
        time: parseBarTime(b.bucketStart, isIntraday) as Time,
        open: Number(b.open),
        high: Number(b.high),
        low: Number(b.low),
        close: Number(b.close),
      }));
      candleSeries.setData(candleData);

      // Journal markers attach to the candle series. Without markers no plugin is created,
      // so the existing chart is byte-for-byte unchanged.
      if (markers.length > 0) {
        const seriesMarkers = normalizeMarkers(markers, isIntraday, readToken);
        if (seriesMarkers.length > 0) {
          createSeriesMarkers<Time>(candleSeries, seriesMarkers);
        }
      }

      // 2. Volume series
      const volumeSeries = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: '', // Overlay scale
      });
      volumeSeries.priceScale().applyOptions({
        scaleMargins: {
          top: 0.8,
          bottom: 0,
        },
      });

      const volumeData = bars.map((b) => ({
        time: parseBarTime(b.bucketStart, isIntraday) as Time,
        value: Number(b.volume),
        color: Number(b.close) >= Number(b.open) ? volumeUp : volumeDown,
      }));
      volumeSeries.setData(volumeData);

      // 3. Overlays (SMA, EMA, Bollinger)

      for (const overlayCode of activeOverlays) {
        const seriesData = indicators[overlayCode];
        if (!seriesData) continue;

        if (overlayCode === 'BB_20_2') {
          // Bollinger Bands has upper, middle, lower
          const bandColor = readToken('--ts-chart-ind-bollinger');
          const upperSeries = chart.addSeries(LineSeries, {
            color: bandColor,
            lineWidth: 1,
            lineStyle: 2, // Dashed
          });
          const middleSeries = chart.addSeries(LineSeries, {
            color: readToken('--ts-chart-ind-sma'),
            lineWidth: 1,
          });
          const lowerSeries = chart.addSeries(LineSeries, {
            color: bandColor,
            lineWidth: 1,
            lineStyle: 2,
          });

          const upperPts: Array<{ time: Time; value: number }> = [];
          const middlePts: Array<{ time: Time; value: number }> = [];
          const lowerPts: Array<{ time: Time; value: number }> = [];

          for (const pt of seriesData) {
            const time = parseBarTime(pt.bucketStart, isIntraday) as Time;
            if (pt.upper !== null && pt.upper !== undefined) upperPts.push({ time, value: Number(pt.upper) });
            if (pt.middle !== null && pt.middle !== undefined)
              middlePts.push({ time, value: Number(pt.middle) });
            if (pt.lower !== null && pt.lower !== undefined) lowerPts.push({ time, value: Number(pt.lower) });
          }

          upperSeries.setData(upperPts);
          middleSeries.setData(middlePts);
          lowerSeries.setData(lowerPts);
        } else if (overlayCode === 'RSI_14') {
          // RSI pane (separate scale / pane 1)
          const rsiSeries = chart.addSeries(
            LineSeries,
            {
              color: readToken('--ts-chart-ind-rsi'),
              lineWidth: 2,
            },
            1, // pane 1
          );
          const rsiPts: Array<{ time: Time; value: number }> = [];
          for (const pt of seriesData) {
            if (pt.value !== null && pt.value !== undefined) {
              rsiPts.push({
                time: parseBarTime(pt.bucketStart, isIntraday) as Time,
                value: Number(pt.value),
              });
            }
          }
          rsiSeries.setData(rsiPts);
        } else if (overlayCode === 'ADX_14') {
          // ADX trend strength pane (pane 2)
          const adxSeries = chart.addSeries(
            LineSeries,
            {
              color: readToken('--ts-chart-ind-adx'),
              lineWidth: 2,
            },
            2, // pane 2
          );
          const adxPts: Array<{ time: Time; value: number }> = [];
          for (const pt of seriesData) {
            if (pt.value !== null && pt.value !== undefined) {
              adxPts.push({
                time: parseBarTime(pt.bucketStart, isIntraday) as Time,
                value: Number(pt.value),
              });
            }
          }
          adxSeries.setData(adxPts);
        } else if (overlayCode === 'DMI_PLUS_14' || overlayCode === 'DMI_MINUS_14') {
          const colorToken =
            overlayCode === 'DMI_PLUS_14' ? '--ts-chart-ind-dmi-pos' : '--ts-chart-ind-dmi-neg';
          const dmiSeries = chart.addSeries(
            LineSeries,
            {
              color: readToken(colorToken),
              lineWidth: 1,
            },
            2,
          );
          const dmiPts: Array<{ time: Time; value: number }> = [];
          for (const pt of seriesData) {
            if (pt.value !== null && pt.value !== undefined) {
              dmiPts.push({
                time: parseBarTime(pt.bucketStart, isIntraday) as Time,
                value: Number(pt.value),
              });
            }
          }
          dmiSeries.setData(dmiPts);
        } else {
          // Standard line overlay (SMA, EMA)
          const line = chart.addSeries(LineSeries, {
            color: readToken(OVERLAY_COLOR_TOKENS[overlayCode] ?? '--ts-chart-series-1'),
            lineWidth: 2,
          });
          const pts: Array<{ time: Time; value: number }> = [];
          for (const pt of seriesData) {
            if (pt.value !== null && pt.value !== undefined) {
              pts.push({ time: parseBarTime(pt.bucketStart, isIntraday) as Time, value: Number(pt.value) });
            }
          }
          line.setData(pts);
        }
      }

      // 4. Fibonacci Retracement Levels
      if (activeOverlays.includes('FIBONACCI') && bars.length > 0) {
        let maxPrice = -Infinity;
        let minPrice = Infinity;
        for (const b of bars) {
          const h = Number(b.high);
          const l = Number(b.low);
          if (h > maxPrice) maxPrice = h;
          if (l < minPrice) minPrice = l;
        }
        if (isFinite(maxPrice) && isFinite(minPrice) && maxPrice > minPrice) {
          const range = maxPrice - minPrice;
          const fibRatios = [
            { ratio: 0.0, label: '0.0% (High)' },
            { ratio: 0.236, label: '23.6%' },
            { ratio: 0.382, label: '38.2%' },
            { ratio: 0.5, label: '50.0%' },
            { ratio: 0.618, label: '61.8% (Golden)' },
            { ratio: 0.786, label: '78.6%' },
            { ratio: 1.0, label: '100.0% (Low)' },
          ];
          for (const fib of fibRatios) {
            candleSeries.createPriceLine({
              price: maxPrice - range * fib.ratio,
              color: fib.ratio === 0.618 ? readToken('--ts-warning') : readToken('--ts-chart-ind-fibonacci'),
              lineWidth: fib.ratio === 0.618 ? 2 : 1,
              lineStyle: 2,
              axisLabelVisible: true,
              title: `Fib ${fib.label}`,
            });
          }
        }
      }

      // Crosshair subscription
      chart.subscribeCrosshairMove((param) => {
        if (!param.time) {
          if (bars.length > 0) {
            const latest = bars[bars.length - 1]!;
            setHoveredBar(latest);
            const ov: Record<string, string | null> = {};
            const t = parseBarTime(latest.bucketStart, isIntraday);
            for (const c of activeOverlays) {
              ov[c] = indicatorMapRef.current.get(c)?.get(t) ?? null;
            }
            setHoveredOverlays(ov);
          }
          return;
        }

        const timeKey: string | number =
          typeof param.time === 'object' && param.time !== null
            ? `${param.time.year}-${String(param.time.month).padStart(2, '0')}-${String(param.time.day).padStart(2, '0')}`
            : (param.time as string | number);

        const b = barMapRef.current.get(timeKey);
        if (b) {
          setHoveredBar(b);
          const ov: Record<string, string | null> = {};
          for (const c of activeOverlays) {
            ov[c] = indicatorMapRef.current.get(c)?.get(timeKey) ?? null;
          }
          setHoveredOverlays(ov);
        }
      });
    } else {
      // RENKO VIEW: Bricks plotted as sequential candlesticks
      const renkoSeries = chart.addSeries(CandlestickSeries, {
        upColor: candleUp,
        downColor: candleDown,
        borderVisible: false,
        wickUpColor: candleUp,
        wickDownColor: candleDown,
      });

      const renkoData = renkoBricks.map((b) => {
        // Sequential artificial timestamp from brick seq to preserve monotonic ordering
        const baseTime = 1700000000 + b.seq * 60;
        return {
          time: baseTime as UTCTimestamp,
          open: Number(b.open),
          high: Number(b.high),
          low: Number(b.low),
          close: Number(b.close),
        };
      });
      renkoSeries.setData(renkoData);

      chart.subscribeCrosshairMove((param) => {
        if (!param.time) {
          if (renkoBricks.length > 0) setHoveredBrick(renkoBricks[renkoBricks.length - 1]!);
          return;
        }
        const seq = (Number(param.time) - 1700000000) / 60;
        const brick = brickMapRef.current.get(seq);
        if (brick) setHoveredBrick(brick);
      });
    }

    // Auto-fit content
    chart.timeScale().fitContent();

    // Resize observer
    const handleResize = () => {
      if (containerRef.current && chartRef.current) {
        chartRef.current.applyOptions({ width: containerRef.current.clientWidth });
      }
    };
    window.addEventListener('resize', handleResize);

    // Canvas text drawn before the webfont arrives uses the fallback face; repaint once Geist Mono is ready.
    let disposed = false;
    void document.fonts.load(`${CHART_FONT_SIZE}px 'Geist Mono'`).then(() => {
      if (!disposed) chart.applyOptions({ layout: { fontFamily: CHART_FONT_FAMILY } });
    });

    return () => {
      disposed = true;
      window.removeEventListener('resize', handleResize);
      themeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [bars, indicators, renkoBricks, markers, mode, activeOverlays, height, isIntraday]);

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        border: '1px solid var(--ts-border-subtle)',
        borderRadius: 'var(--ts-radius-lg)',
        overflow: 'hidden',
        backgroundColor: 'var(--ts-bg-input)',
        boxShadow: 'var(--ts-shadow-card)',
      }}
    >
      <ChartTooltip bar={hoveredBar} brick={hoveredBrick} mode={mode} overlays={hoveredOverlays} />
      <div ref={containerRef} style={{ width: '100%', height }} />
      <div
        data-testid="chart-attribution"
        style={{
          padding: '8px 14px',
          background: 'var(--ts-bg-surface)',
          borderTop: '1px solid var(--ts-border-subtle)',
          fontSize: 11,
          color: 'var(--ts-text-tertiary)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          fontFamily: 'var(--ts-font-sans)',
        }}
      >
        <span>
          Powered by{' '}
          <strong style={{ color: 'var(--ts-text-secondary)' }}>TradingView Lightweight Charts™</strong>{' '}
          (Apache-2.0 License)
        </span>
        <span className="tabular-nums" style={{ color: 'var(--ts-text-secondary)' }}>
          Mode: <span style={{ color: 'var(--ts-primary)', fontWeight: 600 }}>{mode}</span> | Bars:{' '}
          {mode === 'CANDLE' ? bars.length : renkoBricks.length}
        </span>
      </div>
    </div>
  );
};
