import React from 'react';
import type { ChartBarData, RenkoBrickData } from './types.ts';

export interface ChartTooltipProps {
  bar: ChartBarData | null;
  brick?: RenkoBrickData | null;
  mode: 'CANDLE' | 'RENKO';
  overlays?: Record<string, string | null>;
}

/**
 * ChartTooltip renders OHLCV and indicator values.
 *
 * CRITICAL (E9.3, R-17): Prices and quantities are passed directly from the API
 * response as exact decimal strings. They MUST NOT be cast to JavaScript `Number`
 * or formatted with `Number.prototype.toFixed()`, which would introduce binary
 * floating-point rounding errors.
 */
export const ChartTooltip: React.FC<ChartTooltipProps> = ({ bar, brick, mode, overlays = {} }) => {
  if (mode === 'RENKO') {
    if (!brick) return null;
    return (
      <div
        data-testid="chart-tooltip"
        style={{
          position: 'absolute',
          top: 12,
          left: 12,
          zIndex: 10,
          background: 'var(--ts-chart-tooltip-bg)',
          border: '1px solid var(--ts-chart-tooltip-border)',
          borderRadius: 6,
          padding: '8px 12px',
          fontSize: 12,
          fontFamily: 'var(--ts-font-mono, monospace)',
          lineHeight: 1.5,
          color: 'var(--ts-text-primary)',
          boxShadow: 'var(--ts-shadow-dropdown)',
          backdropFilter: 'blur(8px)',
          pointerEvents: 'none',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
          <strong>Brick #{brick.seq}</strong> ({brick.direction}){' '}
          {brick.isReversal && (
            <span style={{ color: 'var(--ts-warning)', fontWeight: 600 }}>[REVERSAL]</span>
          )}
        </div>
        <div style={{ color: 'var(--ts-text-secondary)', fontSize: 11, marginBottom: 2 }}>
          Date:{' '}
          <span data-testid="tooltip-date" style={{ color: 'var(--ts-text-primary)' }}>
            {brick.sessionDate}
          </span>
        </div>
        <div>
          O: <span data-testid="tooltip-open">{brick.open}</span> H:{' '}
          <span data-testid="tooltip-high">{brick.high}</span> L:{' '}
          <span data-testid="tooltip-low">{brick.low}</span> C:{' '}
          <span data-testid="tooltip-close" style={{ fontWeight: 'bold' }}>
            {brick.close}
          </span>
        </div>
      </div>
    );
  }

  if (!bar) return null;

  return (
    <div
      data-testid="chart-tooltip"
      style={{
        position: 'absolute',
        top: 12,
        left: 12,
        zIndex: 10,
        background: 'var(--ts-chart-tooltip-bg)',
        border: '1px solid var(--ts-chart-tooltip-border)',
        borderRadius: 6,
        padding: '8px 12px',
        fontSize: 12,
        fontFamily: 'var(--ts-font-mono, monospace)',
        lineHeight: 1.5,
        color: 'var(--ts-text-primary)',
        boxShadow: 'var(--ts-shadow-dropdown)',
        backdropFilter: 'blur(8px)',
        pointerEvents: 'none',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
        <span style={{ color: 'var(--ts-text-secondary)' }}>Date:</span>{' '}
        <span data-testid="tooltip-date" style={{ color: 'var(--ts-text-primary)' }}>
          {bar.sessionDate}
        </span>{' '}
        {bar.isPartial && <span style={{ color: 'var(--ts-bearish)', fontWeight: 600 }}>[PARTIAL]</span>}
        {bar.qualityStatus === 'QUARANTINED' && (
          <span style={{ color: 'var(--ts-bearish)', fontWeight: 600 }}>[QUARANTINED]</span>
        )}
      </div>
      <div>
        O: <span data-testid="tooltip-open">{bar.open}</span> H:{' '}
        <span data-testid="tooltip-high">{bar.high}</span> L: <span data-testid="tooltip-low">{bar.low}</span>{' '}
        C:{' '}
        <span data-testid="tooltip-close" style={{ fontWeight: 'bold' }}>
          {bar.close}
        </span>{' '}
        Vol: <span data-testid="tooltip-volume">{bar.volume}</span>
      </div>
      {Object.keys(overlays).length > 0 && (
        <div
          style={{
            marginTop: 6,
            borderTop: '1px solid var(--ts-border-subtle)',
            paddingTop: 4,
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          {Object.entries(overlays).map(([name, val]) => (
            <span key={name} style={{ color: 'var(--ts-text-secondary)', fontSize: 11 }}>
              {name}:{' '}
              <span data-testid={`tooltip-overlay-${name}`} style={{ fontWeight: '600' }}>
                {val ?? '—'}
              </span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};
