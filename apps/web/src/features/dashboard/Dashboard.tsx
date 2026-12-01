import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconDashboard, IconChart, IconRenko, IconRefresh, IconSearch } from '../../components/icons.tsx';
import {
  DataAgeBadge,
  EmptyState,
  ErrorState,
  MetricCard,
  PageHeader,
  SkeletonRows,
  changeColor,
  formatPct,
  formatPrice,
  formatRatio,
  formatVolume,
  DASH,
} from '../../components/ui.tsx';

interface Benchmark {
  instrumentId: string;
  symbol: string;
  close: string;
  changePct: string | null;
  high52w: string | null;
  low52w: string | null;
}

interface Mover {
  instrumentId: string;
  symbol: string;
  name: string;
  close: string;
  changePct: string | null;
  volume: string;
  avgVolume20: string | null;
  volumeSpikeRatio: string | null;
}

interface SectorRow {
  sectorCode: string;
  sectorName: string;
  advanceDeclineRatio: string | null;
  averageChangePct: string | null;
  positiveBreadthPct: string | null;
}

interface DashboardPayload {
  asOfDate: string;
  exchange: string;
  freshness: { isComplete: boolean; lastBatchCompletedAt: string | null; computedAt?: string | null };
  counts?: { instruments: number; activeInstruments: number; exchanges: number };
  benchmarks: Benchmark[];
  sectorPerformance: SectorRow[];
  topGainers: Mover[];
  topLosers: Mover[];
  topVolume?: Mover[];
  breadthSummary: {
    groupCode: string;
    brickPct: number;
    positivePct: string;
    sma5PositivePct: string | null;
  } | null;
}

type MoverTab = 'gainers' | 'losers' | 'volume';

const MOVER_TABS: { id: MoverTab; label: string }[] = [
  { id: 'gainers', label: 'Gainers' },
  { id: 'losers', label: 'Losers' },
  { id: 'volume', label: 'Volume leaders' },
];

export function Dashboard({
  api,
  onNavigate,
  onOpenChart,
}: {
  api: Api;
  onNavigate: (path: string) => void;
  onOpenChart: (id: string, mode: 'CANDLE' | 'RENKO') => void;
}) {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<MoverTab>('gainers');
  const [sectorFilter, setSectorFilter] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.request<DashboardPayload>('GET', '/dashboard?limitMovers=8'));
    } catch (err) {
      setData(null);
      setError(problemMessage(err, 'The market overview could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const movers = useMemo<Mover[]>(() => {
    if (!data) return [];
    if (tab === 'gainers') return data.topGainers;
    if (tab === 'losers') return data.topLosers;
    return data.topVolume ?? [];
  }, [data, tab]);

  const sectors = useMemo(() => {
    if (!data) return [];
    const needle = sectorFilter.trim().toLowerCase();
    if (!needle) return data.sectorPerformance;
    return data.sectorPerformance.filter(
      (s) => s.sectorName.toLowerCase().includes(needle) || s.sectorCode.toLowerCase().includes(needle),
    );
  }, [data, sectorFilter]);

  const breadth = data?.breadthSummary ?? null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        icon={<IconDashboard size={24} style={{ color: 'var(--ts-primary)' }} />}
        title="Market Overview"
        subtitle="End-of-day breadth, sector rotation, benchmark levels and the session's leading movers, composed from the stored daily snapshot."
        badge={
          data ? (
            <DataAgeBadge
              asOfDate={data.asOfDate}
              isComplete={data.freshness.isComplete}
              updatedAt={data.freshness.computedAt ?? data.freshness.lastBatchCompletedAt}
            />
          ) : undefined
        }
        actions={
          <button
            type="button"
            className="ts-btn ts-btn-secondary ts-btn-sm"
            onClick={() => void load()}
            disabled={loading}
          >
            <IconRefresh size={13} />
            <span>{loading ? 'Loading…' : 'Refresh'}</span>
          </button>
        }
      />

      {error && <ErrorState message={error} onRetry={() => void load()} />}

      {!error && !data && loading && (
        <div
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}
        >
          {Array.from({ length: 4 }, (_, i) => (
            <div className="ts-metric-card ts-metric-card--panel" key={i} aria-hidden="true">
              <span className="ts-metric-label">Loading</span>
              <div
                style={{
                  height: 24,
                  width: '50%',
                  borderRadius: 4,
                  backgroundColor: 'var(--ts-bg-surface-secondary)',
                }}
              />
            </div>
          ))}
        </div>
      )}

      {!error && data && (
        <>
          {data.benchmarks.length > 0 ? (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                gap: 12,
              }}
            >
              {data.benchmarks.map((b) => (
                <button
                  key={b.instrumentId}
                  type="button"
                  className="ts-metric-card ts-metric-card--panel"
                  onClick={() => onOpenChart(b.instrumentId, 'CANDLE')}
                  style={{
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                  title={`Open ${b.symbol} chart`}
                >
                  <span className="ts-metric-label">{b.symbol}</span>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                    <span className="ts-metric-value tabular-nums">{formatPrice(b.close)}</span>
                    <span
                      className="tabular-nums"
                      style={{ fontSize: 13, fontWeight: 600, color: changeColor(b.changePct) }}
                    >
                      {formatPct(b.changePct)}
                    </span>
                  </div>
                  <span
                    className="ts-metric-detail tabular-nums"
                    style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}
                  >
                    52W {formatPrice(b.high52w)} / {formatPrice(b.low52w)}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <EmptyState
              title="No benchmark series in this session"
              detail={`No INDEX instrument has a ${data.exchange} snapshot for ${data.asOfDate}. Index bars must be imported and processed to populate this strip.`}
            />
          )}

          <div
            style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14 }}
          >
            <MetricCard
              label="Monitored universe"
              value={data.counts ? data.counts.instruments.toLocaleString('en-IN') : DASH}
              detail={
                data.counts
                  ? `${data.counts.activeInstruments.toLocaleString('en-IN')} active across ${data.counts.exchanges} exchanges`
                  : 'Counts unavailable'
              }
            />
            <MetricCard
              label="Breadth (1% bricks)"
              value={breadth ? `${Number(breadth.positivePct).toFixed(1)}%` : DASH}
              tone={breadth ? changeColor(Number(breadth.positivePct) - 50) : 'var(--ts-text-primary)'}
              detail={
                breadth
                  ? `${breadth.groupCode} positive bricks · 5-session ${
                      breadth.sma5PositivePct ? `${Number(breadth.sma5PositivePct).toFixed(1)}%` : DASH
                    }`
                  : 'No breadth snapshot for this session'
              }
            />
            <MetricCard
              label="Session completeness"
              value={data.freshness.isComplete ? 'COMPLETE' : 'PARTIAL'}
              tone={data.freshness.isComplete ? 'var(--ts-bullish)' : 'var(--ts-warning)'}
              detail={
                data.freshness.lastBatchCompletedAt
                  ? `Last batch ${new Date(data.freshness.lastBatchCompletedAt).toLocaleString()}`
                  : 'No completed import batch recorded'
              }
            />
            <MetricCard
              label="Session date"
              value={data.asOfDate}
              detail={`${data.exchange} end-of-day snapshot, not intraday`}
            />
          </div>

          <div className="ts-dashboard-split">
            <div className="ts-card" style={{ padding: 0 }}>
              <div className="ts-card-header ts-panel-header">
                <div>
                  <h3 className="ts-card-title">Session movers</h3>
                  <span className="ts-card-subtitle">
                    Ranked by {tab === 'volume' ? 'traded volume' : 'close-to-close change'} on{' '}
                    {data.asOfDate}
                  </span>
                </div>
                <div className="ts-tab-bar">
                  {MOVER_TABS.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`ts-tab-item ${tab === t.id ? 'ts-tab-item-active' : ''}`}
                      onClick={() => setTab(t.id)}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="ts-table-container" style={{ marginTop: 12 }}>
                <table className="ts-table">
                  <thead>
                    <tr>
                      <th>Symbol</th>
                      <th style={{ textAlign: 'right' }}>Close</th>
                      <th style={{ textAlign: 'right' }}>Change</th>
                      <th style={{ textAlign: 'right' }}>Volume</th>
                      <th style={{ textAlign: 'right' }}>vs 20D</th>
                      <th style={{ textAlign: 'right' }}>Chart</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading ? (
                      <SkeletonRows rows={6} columns={6} />
                    ) : movers.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          style={{ textAlign: 'center', padding: 28, color: 'var(--ts-text-muted)' }}
                        >
                          No instruments matched this ranking for {data.asOfDate}.
                        </td>
                      </tr>
                    ) : (
                      movers.map((m) => (
                        <tr key={m.instrumentId}>
                          <td>
                            <div style={{ fontWeight: 600, color: 'var(--ts-primary)' }}>{m.symbol}</div>
                            <div
                              style={{
                                fontSize: 11,
                                color: 'var(--ts-text-muted)',
                                maxWidth: 200,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={m.name}
                            >
                              {m.name}
                            </div>
                          </td>
                          <td className="tabular-nums" style={{ textAlign: 'right', fontWeight: 600 }}>
                            {formatPrice(m.close)}
                          </td>
                          <td
                            className="tabular-nums"
                            style={{ textAlign: 'right', fontWeight: 600, color: changeColor(m.changePct) }}
                          >
                            {formatPct(m.changePct)}
                          </td>
                          <td className="tabular-nums" style={{ textAlign: 'right' }}>
                            {formatVolume(m.volume)}
                          </td>
                          <td className="tabular-nums" style={{ textAlign: 'right' }}>
                            {m.volumeSpikeRatio ? `${Number(m.volumeSpikeRatio).toFixed(1)}×` : DASH}
                          </td>
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <button
                              type="button"
                              className="ts-btn ts-btn-secondary ts-btn-sm"
                              style={{ padding: '2px 6px', marginRight: 4 }}
                              onClick={() => onOpenChart(m.instrumentId, 'CANDLE')}
                              title={`Candlestick chart for ${m.symbol}`}
                            >
                              <IconChart size={12} />
                            </button>
                            <button
                              type="button"
                              className="ts-btn ts-btn-secondary ts-btn-sm"
                              style={{ padding: '2px 6px' }}
                              onClick={() => onOpenChart(m.instrumentId, 'RENKO')}
                              title={`Renko chart for ${m.symbol}`}
                            >
                              <IconRenko size={12} />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="ts-card" style={{ padding: 0 }}>
              <div className="ts-card-header ts-panel-header">
                <div>
                  <h3 className="ts-card-title">Sector performance</h3>
                  <span className="ts-card-subtitle">Advance/decline and breadth on {data.asOfDate}</span>
                </div>
                <div style={{ position: 'relative' }}>
                  <input
                    type="search"
                    className="ts-input"
                    placeholder="Filter sectors…"
                    value={sectorFilter}
                    onChange={(e) => setSectorFilter(e.target.value)}
                    style={{ height: 28, fontSize: 12, paddingLeft: 26, width: 150 }}
                    aria-label="Filter sectors"
                  />
                  <IconSearch
                    size={12}
                    style={{
                      position: 'absolute',
                      left: 8,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      color: 'var(--ts-text-muted)',
                    }}
                  />
                </div>
              </div>
              <div className="ts-table-container" style={{ marginTop: 12 }}>
                <table className="ts-table">
                  <thead>
                    <tr>
                      <th>Sector</th>
                      <th style={{ textAlign: 'right' }}>A / D</th>
                      <th style={{ textAlign: 'right' }}>Avg change</th>
                      <th style={{ textAlign: 'right' }}>Breadth</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading ? (
                      <SkeletonRows rows={6} columns={4} />
                    ) : sectors.length === 0 ? (
                      <tr>
                        <td
                          colSpan={4}
                          style={{ textAlign: 'center', padding: 28, color: 'var(--ts-text-muted)' }}
                        >
                          No sector has computed performance for {data.asOfDate}.
                        </td>
                      </tr>
                    ) : (
                      sectors.map((s) => (
                        <tr key={s.sectorCode}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{s.sectorName}</div>
                            <div style={{ fontSize: 10, color: 'var(--ts-text-muted)' }}>{s.sectorCode}</div>
                          </td>
                          <td className="tabular-nums" style={{ textAlign: 'right' }}>
                            {formatRatio(s.advanceDeclineRatio)}
                          </td>
                          <td
                            className="tabular-nums"
                            style={{
                              textAlign: 'right',
                              fontWeight: 600,
                              color: changeColor(s.averageChangePct),
                            }}
                          >
                            {formatPct(s.averageChangePct)}
                          </td>
                          <td className="tabular-nums" style={{ textAlign: 'right' }}>
                            {s.positiveBreadthPct ? `${Number(s.positiveBreadthPct).toFixed(1)}%` : DASH}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="ts-btn ts-btn-secondary" onClick={() => onNavigate('/charts')}>
              Price terminal
            </button>
            <button type="button" className="ts-btn ts-btn-secondary" onClick={() => onNavigate('/scanners')}>
              Scanner presets
            </button>
            <button type="button" className="ts-btn ts-btn-secondary" onClick={() => onNavigate('/breadth')}>
              Breadth engine
            </button>
            <button
              type="button"
              className="ts-btn ts-btn-secondary"
              onClick={() => onNavigate('/rs-matrix')}
            >
              RS matrix
            </button>
          </div>
        </>
      )}
    </div>
  );
}
