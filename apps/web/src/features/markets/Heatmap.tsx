import { useEffect, useMemo, useState } from 'react';
import { problemMessage, type Api } from '../../lib/api.ts';
import { IconChart, IconRenko, IconSearch } from '../../components/icons.tsx';
import {
  DASH,
  DataAgeBadge,
  EmptyState,
  ErrorState,
  SkeletonRows,
  changeColor,
  formatPct,
  formatPrice,
  formatSessionDate,
  formatVolume,
} from '../../components/ui.tsx';

interface Quote {
  instrumentId: string;
  symbol: string;
  name: string;
  instrumentType: string;
  exchangeCode: string;
  sessionDate: string;
  close: string;
  changePct: string | null;
  volume: string | null;
  turnover: string | null;
  volumeSpikeRatio: string | null;
  near52wHigh: boolean;
  rsi14: string | null;
  sectorCode: string | null;
  sectorName: string | null;
}

interface QuotesResponse {
  asOfDate: string | null;
  computedAt: string | null;
  items: Quote[];
}

export interface HeatmapProps {
  api: Api;
  onOpenChart: (instrumentId: string, mode: 'CANDLE' | 'RENKO') => void;
}

function asNumber(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// Intensity is mixed from the theme's market tokens; weak moves stay a soft tint so the strong ones stand out.
function tileBackground(change: number): string {
  if (change >= 3.0) return 'var(--ts-bullish)';
  if (change >= 1.5) return 'color-mix(in srgb, var(--ts-bullish) 82%, var(--ts-bg-surface))';
  if (change > 0) return 'var(--ts-bullish-bg)';
  if (change <= -3.0) return 'var(--ts-bearish)';
  if (change <= -1.5) return 'color-mix(in srgb, var(--ts-bearish) 82%, var(--ts-bg-surface))';
  if (change < 0) return 'var(--ts-bearish-bg)';
  return 'var(--ts-bg-surface-secondary)';
}

function tileForeground(change: number): string {
  if (Math.abs(change) >= 1.5) return 'var(--ts-text-inverse)';
  if (change > 0) return 'var(--ts-bullish-text)';
  if (change < 0) return 'var(--ts-bearish-text)';
  return 'var(--ts-text-secondary)';
}

export function Heatmap({ api, onOpenChart }: HeatmapProps) {
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [asOfDate, setAsOfDate] = useState<string | null>(null);
  const [computedAt, setComputedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedSector, setSelectedSector] = useState<string>('ALL');
  const [viewMode, setViewMode] = useState<'weighted' | 'equal'>('weighted');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [hovered, setHovered] = useState<Quote | null>(null);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const res = await api.request<QuotesResponse>('GET', '/market/quotes?limit=200');
        if (!mounted) return;
        setQuotes(res.items ?? []);
        setAsOfDate(res.asOfDate ?? null);
        setComputedAt(res.computedAt ?? null);
      } catch (err) {
        if (mounted) setError(problemMessage(err, 'Failed to load session quotes'));
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [api]);

  const maxVolume = useMemo(
    () => quotes.reduce((max, q) => Math.max(max, asNumber(q.volume) ?? 0), 0),
    [quotes],
  );

  const sectors = useMemo(() => {
    const set = new Set<string>();
    for (const q of quotes) if (q.sectorName) set.add(q.sectorName);
    return ['ALL', ...Array.from(set).sort()];
  }, [quotes]);

  const filtered = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    return quotes.filter((q) => {
      const matchesSector = selectedSector === 'ALL' || q.sectorName === selectedSector;
      const matchesSearch =
        needle.length === 0 ||
        q.symbol.toLowerCase().includes(needle) ||
        q.name.toLowerCase().includes(needle);
      return matchesSector && matchesSearch;
    });
  }, [quotes, selectedSector, searchQuery]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="ts-card" style={{ padding: '16px 20px' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div>
            <h3 className="ts-card-title" style={{ fontSize: 15 }}>
              Market Heatmap
            </h3>
            <span className="ts-card-subtitle">
              Tile colour is the session change %; tile area reflects traded volume. Values come from the{' '}
              {asOfDate ? formatSessionDate(asOfDate) : 'latest'} end-of-day snapshot — not intraday prices.
            </span>
          </div>
          <DataAgeBadge asOfDate={asOfDate} isComplete={null} updatedAt={computedAt} />
        </div>
      </div>

      {error && <ErrorState message={error} />}

      {!error && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div className="ts-tab-bar" style={{ flexWrap: 'wrap' }}>
            {sectors.map((s) => (
              <button
                key={s}
                type="button"
                className={`ts-tab-item ${selectedSector === s ? 'ts-tab-item-active' : ''}`}
                onClick={() => setSelectedSector(s)}
              >
                {s}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div className="ts-tab-bar">
              <button
                type="button"
                className={`ts-tab-item ${viewMode === 'weighted' ? 'ts-tab-item-active' : ''}`}
                onClick={() => setViewMode('weighted')}
                title="Larger tiles for heavier-traded instruments"
              >
                Volume Weighted
              </button>
              <button
                type="button"
                className={`ts-tab-item ${viewMode === 'equal' ? 'ts-tab-item-active' : ''}`}
                onClick={() => setViewMode('equal')}
                title="Uniform tile size"
              >
                Equal Grid
              </button>
            </div>

            <div style={{ position: 'relative' }}>
              <input
                type="search"
                placeholder="Search symbol…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Search heatmap symbols"
                className="ts-input"
                style={{ height: 32, fontSize: 12, paddingLeft: 28, width: 150 }}
              />
              <span
                style={{
                  position: 'absolute',
                  left: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--ts-text-tertiary)',
                }}
              >
                <IconSearch size={14} />
              </span>
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <div className="ts-card" style={{ padding: 0 }}>
          <table className="ts-table">
            <tbody>
              <SkeletonRows rows={6} columns={4} />
            </tbody>
          </table>
        </div>
      ) : !error && filtered.length === 0 ? (
        <EmptyState
          title={quotes.length === 0 ? 'No quotes in this session' : 'No instrument matches this filter'}
          detail={
            quotes.length === 0
              ? 'The selected exchange has no end-of-day snapshot rows with traded volume. Import and process a session to populate the heatmap.'
              : 'Clear the search box or choose a different sector.'
          }
        />
      ) : !error ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns:
              viewMode === 'weighted'
                ? 'repeat(auto-fill, minmax(130px, 1fr))'
                : 'repeat(auto-fill, minmax(140px, 1fr))',
            gap: 8,
          }}
        >
          {filtered.map((q) => {
            const change = asNumber(q.changePct);
            const volume = asNumber(q.volume) ?? 0;
            const isSpan = viewMode === 'weighted' && maxVolume > 0 && volume >= maxVolume * 0.5;
            const bg = change === null ? 'var(--ts-bg-surface-secondary)' : tileBackground(change);
            const fg = change === null ? 'var(--ts-text-secondary)' : tileForeground(change);
            return (
              <button
                key={q.instrumentId}
                type="button"
                className="ts-card ts-card-hover"
                onMouseEnter={() => setHovered(q)}
                onMouseLeave={() => setHovered(null)}
                onFocus={() => setHovered(q)}
                onBlur={() => setHovered(null)}
                onClick={() => onOpenChart(q.instrumentId, 'CANDLE')}
                title={`${q.symbol} — ${q.name}${q.sectorName ? ` (${q.sectorName})` : ''}. Open chart.`}
                style={{
                  gridColumn: isSpan ? 'span 2' : 'span 1',
                  minHeight: isSpan ? 110 : 90,
                  background: bg,
                  border: '1px solid var(--ts-border-medium)',
                  padding: '10px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  textAlign: 'left',
                  color: fg,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: 6,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: isSpan ? 15 : 13, letterSpacing: '-0.01em' }}>
                      {q.symbol}
                    </div>
                    <div
                      style={{
                        fontSize: 10,
                        opacity: 0.85,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        maxWidth: isSpan ? 160 : 85,
                      }}
                    >
                      {q.name}
                    </div>
                  </div>
                  {q.sectorCode && (
                    <span
                      style={{
                        fontSize: 9,
                        fontWeight: 700,
                        padding: '1px 5px',
                        borderRadius: 3,
                        backgroundColor: 'color-mix(in srgb, currentColor 14%, transparent)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {q.sectorCode}
                    </span>
                  )}
                </div>

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-end',
                    marginTop: 8,
                    gap: 6,
                  }}
                >
                  <span className="tabular-nums" style={{ fontSize: isSpan ? 15 : 13, fontWeight: 700 }}>
                    {formatPrice(q.close)}
                  </span>
                  <span className="tabular-nums" style={{ fontSize: isSpan ? 14 : 12, fontWeight: 700 }}>
                    {formatPct(change)}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      ) : null}

      {hovered && (
        <div
          className="ts-card"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            padding: '10px 16px',
            border: '1px solid var(--ts-border-strong)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 16, fontWeight: 700, color: 'var(--ts-primary)' }}>
              {hovered.symbol}
            </span>
            <span style={{ fontSize: 13, color: 'var(--ts-text-secondary)' }}>
              {hovered.name}
              {hovered.sectorName ? ` (${hovered.sectorName})` : ''}
            </span>
            <span className="tabular-nums" style={{ fontSize: 13, fontWeight: 600 }}>
              Close {formatPrice(hovered.close)}
            </span>
            <span
              className="tabular-nums"
              style={{ fontSize: 13, fontWeight: 700, color: changeColor(hovered.changePct) }}
            >
              {formatPct(hovered.changePct)}
            </span>
            <span className="tabular-nums" style={{ fontSize: 12, color: 'var(--ts-text-tertiary)' }}>
              RSI(14) {hovered.rsi14 ? Number(hovered.rsi14).toFixed(1) : DASH} · Vol{' '}
              {formatVolume(hovered.volume)}
              {hovered.volumeSpikeRatio ? ` (${Number(hovered.volumeSpikeRatio).toFixed(1)}× 20D)` : ''}
            </span>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="ts-btn ts-btn-primary ts-btn-sm"
              onClick={() => onOpenChart(hovered.instrumentId, 'CANDLE')}
            >
              <IconChart size={12} />
              <span>Candlestick</span>
            </button>
            <button
              type="button"
              className="ts-btn ts-btn-secondary ts-btn-sm"
              onClick={() => onOpenChart(hovered.instrumentId, 'RENKO')}
            >
              <IconRenko size={12} />
              <span>Renko Bricks</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
