import { useEffect, useState, useMemo } from 'react';
import type { Api } from '../../lib/api.ts';
import { IconBreadth, IconSectors } from '../../components/icons.tsx';
import { DataAgeBadge } from '../../components/ui.tsx';

export interface BreadthPoint {
  sessionDate: string;
  totalMembers: number;
  eligibleMembers: number;
  positiveBricks: number;
  negativeBricks: number;
  unchangedBricks: number;
  positivePct: string;
  sma5PositivePct: string | null;
}

export interface BreadthResponse {
  group: { id: string; code: string; name: string };
  timeframe: string;
  brickPct: string;
  points: BreadthPoint[];
  page: { limit: number; hasMore: boolean; nextCursor: string | null };
  meta: { computedAt: string; isStale: boolean };
}

export interface SectorPerformanceItem {
  sectorCode: string;
  sectorName: string;
  advanceDeclineRatio: string | null;
  averageChangePct: string | null;
  positiveBreadthPct: string | null;
}

export interface GroupOption {
  id: string;
  code: string;
  name: string;
  groupType: string;
  isDynamic: boolean;
}

export function BreadthWorkspace({
  api,
  initialView = 'breadth',
}: {
  api: Api;
  initialView?: 'breadth' | 'sectors';
}) {
  const [activeTab, setActiveTab] = useState<'breadth' | 'sectors'>(initialView);
  const [groups, setGroups] = useState<GroupOption[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [timeframe, setTimeframe] = useState<string>('1D');
  const [brickPct, setBrickPct] = useState<number>(1);
  const [breadthData, setBreadthData] = useState<BreadthResponse | null>(null);
  const [sectorPerf, setSectorPerf] = useState<SectorPerformanceItem[]>([]);
  const [sectorQuery, setSectorQuery] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Load groups and sectors on mount
  useEffect(() => {
    void (async () => {
      try {
        const res = await api.request<{ data: GroupOption[] }>('GET', '/groups?limit=100');
        if (res?.data?.length) {
          setGroups(res.data);
          const defaultGroup = res.data.find((g) => g.code === 'NIFTY500') ?? res.data[0];
          if (defaultGroup) setSelectedGroupId(defaultGroup.id);
        }
      } catch (e) {
        console.error('Failed to load groups:', e);
      }
    })();
  }, [api]);

  // Load breadth series when group, timeframe or brick size changes
  useEffect(() => {
    if (!selectedGroupId || activeTab !== 'breadth') return;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const data = await api.request<BreadthResponse>(
          'GET',
          `/breadth?groupId=${selectedGroupId}&timeframe=${timeframe}&brickPct=${brickPct}&limit=250`,
        );
        setBreadthData(data);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Failed to load breadth data');
        setBreadthData(null);
      } finally {
        setLoading(false);
      }
    })();
  }, [api, selectedGroupId, timeframe, brickPct, activeTab]);

  // Load sector performance when sectors tab is active
  useEffect(() => {
    if (activeTab !== 'sectors') return;
    setLoading(true);
    void (async () => {
      try {
        const data = await api.request<{ asOfDate: string; items: SectorPerformanceItem[] }>(
          'GET',
          '/sectors/performance',
        );
        setSectorPerf(data.items ?? []);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Failed to load sector performance');
      } finally {
        setLoading(false);
      }
    })();
  }, [api, activeTab]);

  const latestPoint =
    breadthData?.points && breadthData.points.length > 0
      ? breadthData.points[breadthData.points.length - 1]
      : null;

  const exportBreadthCsv = () => {
    if (!breadthData?.points || breadthData.points.length === 0) return;
    const headers = [
      'Date',
      'Total',
      'Eligible',
      'UP',
      'DOWN',
      'Unchanged',
      'PositivePct',
      'SMA5PositivePct',
    ];
    const rows = breadthData.points.map((p) => [
      p.sessionDate,
      p.totalMembers,
      p.eligibleMembers,
      p.positiveBricks,
      p.negativeBricks,
      p.unchangedBricks,
      p.positivePct,
      p.sma5PositivePct ?? '',
    ]);
    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `breadth-${breadthData.group.code}-${timeframe}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredSectors = useMemo(() => {
    if (!sectorQuery.trim()) return sectorPerf;
    const q = sectorQuery.toLowerCase();
    return sectorPerf.filter(
      (s) => s.sectorName.toLowerCase().includes(q) || s.sectorCode.toLowerCase().includes(q),
    );
  }, [sectorPerf, sectorQuery]);

  const sectorStats = useMemo(() => {
    const advancing = sectorPerf.filter(
      (s) => s.averageChangePct !== null && Number(s.averageChangePct) > 0,
    ).length;
    const declining = sectorPerf.filter(
      (s) => s.averageChangePct !== null && Number(s.averageChangePct) < 0,
    ).length;
    return { total: sectorPerf.length, advancing, declining };
  }, [sectorPerf]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Header and Mode Switcher */}
      <div
        className="ts-card"
        style={{
          padding: '20px 24px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 14,
        }}
      >
        <div style={{ position: 'relative', zIndex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h2 className="ts-page-title" style={{ margin: 0 }}>
              Sectors &amp; Market Breadth
            </h2>
            <DataAgeBadge asOfDate={latestPoint?.sessionDate ?? null} isComplete={null} />
            {breadthData?.meta.isStale && (
              <span className="ts-badge ts-badge-warning" style={{ fontSize: 10 }}>
                STALE SNAPSHOT
              </span>
            )}
          </div>
          <span style={{ fontSize: 13, color: 'var(--ts-text-secondary)' }}>
            Renko-derived constituent trend participation (04 §6), computed end-of-day
          </span>
        </div>
        <div className="ts-tab-bar" style={{ position: 'relative', zIndex: 1 }}>
          <button
            type="button"
            onClick={() => setActiveTab('breadth')}
            className={`ts-tab-item ${activeTab === 'breadth' ? 'ts-tab-item-active' : ''}`}
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          >
            <IconBreadth size={14} />
            <span>Market Breadth</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('sectors')}
            className={`ts-tab-item ${activeTab === 'sectors' ? 'ts-tab-item-active' : ''}`}
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          >
            <IconSectors size={14} />
            <span>Sector Performance</span>
          </button>
        </div>
      </div>

      {activeTab === 'breadth' ? (
        <>
          {/* Breadth Toolbar */}
          <div
            className="ts-card"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 16,
              alignItems: 'center',
              padding: '12px 18px',
              backgroundColor: 'var(--ts-bg-surface)',
            }}
          >
            <div>
              <label className="ts-label">Market Group</label>
              <select
                value={selectedGroupId}
                onChange={(e) => setSelectedGroupId(e.target.value)}
                className="ts-select"
                style={{ width: 220 }}
              >
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.code}) [{g.groupType}]
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="ts-label">Timeframe</label>
              <select
                value={timeframe}
                onChange={(e) => setTimeframe(e.target.value)}
                className="ts-select"
                style={{ width: 130 }}
              >
                <option value="1D">1D (Daily)</option>
                <option value="1W">1W (Weekly)</option>
                <option value="1M">1M (Monthly)</option>
              </select>
            </div>

            <div>
              <label className="ts-label">Renko Brick Size</label>
              <select
                value={brickPct}
                onChange={(e) => setBrickPct(Number(e.target.value))}
                className="ts-select"
                style={{ width: 150 }}
              >
                <option value={0.1}>0.1%</option>
                <option value={0.15}>0.15%</option>
                <option value={0.25}>0.25%</option>
                <option value={0.5}>0.5%</option>
                <option value={1}>1.0% (Default)</option>
                <option value={2}>2.0%</option>
                <option value={3}>3.0%</option>
                <option value={5}>5.0%</option>
              </select>
            </div>

            {latestPoint && (
              <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 }}>
                <span
                  className={`ts-badge ${
                    Number(latestPoint.positivePct) >= 50 ? 'ts-badge-success' : 'ts-badge-danger'
                  }`}
                  style={{ padding: '6px 12px', fontSize: 12 }}
                >
                  {Number(latestPoint.positivePct) >= 50
                    ? 'BULLISH EXPANSION REGIME'
                    : 'BEARISH CONTRACTION REGIME'}
                </span>
                <button
                  type="button"
                  onClick={exportBreadthCsv}
                  className="ts-btn ts-btn-secondary ts-btn-sm"
                  title="Export Breadth Series as CSV"
                >
                  Export CSV
                </button>
              </div>
            )}

            {breadthData?.meta.isStale && (
              <div className="ts-badge ts-badge-warning" style={{ padding: '6px 12px', fontSize: 12 }}>
                Pending EOD reconciliation
              </div>
            )}
          </div>

          {error && (
            <div className="ts-alert ts-alert-error" role="alert">
              <div>{error}</div>
            </div>
          )}
          {loading && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                color: 'var(--ts-text-secondary)',
                padding: 12,
              }}
            >
              <div className="ts-live-dot" />
              <span>Loading breadth data…</span>
            </div>
          )}

          {/* Breadth KPI Cards */}
          {latestPoint && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                gap: 12,
              }}
            >
              <div className="ts-metric-card">
                <div className="ts-metric-label">Session</div>
                <div className="ts-metric-value" style={{ fontSize: 16 }}>
                  {latestPoint.sessionDate}
                </div>
              </div>

              <div className="ts-metric-card">
                <div className="ts-metric-label">Eligible / Total</div>
                <div className="ts-metric-value" style={{ fontSize: 16 }}>
                  {latestPoint.eligibleMembers} / {latestPoint.totalMembers}
                </div>
              </div>

              <div className="ts-metric-card">
                <div className="ts-metric-label" style={{ color: 'var(--ts-bullish)' }}>
                  UP Bricks
                </div>
                <div className="ts-metric-value" style={{ color: 'var(--ts-bullish)' }}>
                  {latestPoint.positiveBricks}
                </div>
              </div>

              <div className="ts-metric-card">
                <div className="ts-metric-label" style={{ color: 'var(--ts-bearish)' }}>
                  DOWN Bricks
                </div>
                <div className="ts-metric-value" style={{ color: 'var(--ts-bearish)' }}>
                  {latestPoint.negativeBricks}
                </div>
              </div>

              <div className="ts-metric-card">
                <div className="ts-metric-label">Unchanged</div>
                <div className="ts-metric-value" style={{ color: 'var(--ts-text-secondary)' }}>
                  {latestPoint.unchangedBricks}
                </div>
              </div>

              <div
                className="ts-metric-card"
                style={{
                  background:
                    Number(latestPoint.positivePct) >= 50
                      ? 'linear-gradient(135deg, var(--ts-bullish-bg) 0%, var(--ts-bg-surface) 100%)'
                      : 'linear-gradient(135deg, var(--ts-bearish-bg) 0%, var(--ts-bg-surface) 100%)',
                }}
              >
                <div className="ts-metric-label">Positive Breadth</div>
                <div
                  className="ts-metric-value"
                  style={{
                    color: Number(latestPoint.positivePct) >= 50 ? 'var(--ts-bullish)' : 'var(--ts-bearish)',
                  }}
                >
                  {Number(latestPoint.positivePct).toFixed(2)}%
                </div>
              </div>

              <div className="ts-metric-card">
                <div className="ts-metric-label">5-Period SMA</div>
                <div className="ts-metric-value" style={{ color: 'var(--ts-primary)' }}>
                  {latestPoint.sma5PositivePct ? `${Number(latestPoint.sma5PositivePct).toFixed(2)}%` : '—'}
                </div>
              </div>
            </div>
          )}

          {/* Breadth Visual Chart */}
          {breadthData?.points && breadthData.points.length > 0 && (
            <div className="ts-card" style={{ padding: 18, backgroundColor: 'var(--ts-bg-surface)' }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  marginBottom: 12,
                  alignItems: 'center',
                }}
              >
                <span style={{ fontWeight: 600, fontSize: 14, color: 'var(--ts-text-primary)' }}>
                  Breadth Participation Trend ({breadthData.group.name})
                </span>
                <span style={{ fontSize: 12, color: 'var(--ts-text-secondary)', display: 'flex', gap: 12 }}>
                  <span style={{ color: 'var(--ts-bullish)', fontWeight: 600 }}>— Positive %</span>
                  <span style={{ color: 'var(--ts-primary)', fontWeight: 600 }}>— 5-Period SMA</span>
                  <span style={{ color: 'var(--ts-text-muted)' }}>--- 50% Benchmark</span>
                </span>
              </div>
              <BreadthChart points={breadthData.points} />
            </div>
          )}

          {/* Breadth Points Table */}
          {breadthData?.points && (
            <div style={{ marginTop: 4 }}>
              <h3
                style={{
                  fontSize: 14,
                  margin: '0 0 10px 0',
                  color: 'var(--ts-text-secondary)',
                  fontWeight: 600,
                }}
              >
                Historical Observations
              </h3>
              <div className="ts-table-container" style={{ maxHeight: 320 }}>
                <table className="ts-table">
                  <thead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
                    <tr>
                      <th style={{ textAlign: 'left' }}>Date</th>
                      <th style={{ textAlign: 'right' }}>Total</th>
                      <th style={{ textAlign: 'right' }}>Eligible</th>
                      <th style={{ textAlign: 'right', color: 'var(--ts-bullish)' }}>UP</th>
                      <th style={{ textAlign: 'right', color: 'var(--ts-bearish)' }}>DOWN</th>
                      <th style={{ textAlign: 'right' }}>Unchanged</th>
                      <th style={{ textAlign: 'right' }}>Positive %</th>
                      <th style={{ textAlign: 'right', color: 'var(--ts-primary)' }}>SMA-5 %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...breadthData.points].reverse().map((p) => (
                      <tr key={p.sessionDate}>
                        <td style={{ textAlign: 'left', fontFamily: 'var(--ts-font-mono)' }}>
                          {p.sessionDate}
                        </td>
                        <td style={{ textAlign: 'right' }} className="tabular-nums">
                          {p.totalMembers}
                        </td>
                        <td style={{ textAlign: 'right' }} className="tabular-nums">
                          {p.eligibleMembers}
                        </td>
                        <td
                          style={{ textAlign: 'right', color: 'var(--ts-bullish)', fontWeight: 600 }}
                          className="tabular-nums"
                        >
                          {p.positiveBricks}
                        </td>
                        <td
                          style={{ textAlign: 'right', color: 'var(--ts-bearish)', fontWeight: 600 }}
                          className="tabular-nums"
                        >
                          {p.negativeBricks}
                        </td>
                        <td
                          style={{ textAlign: 'right', color: 'var(--ts-text-secondary)' }}
                          className="tabular-nums"
                        >
                          {p.unchangedBricks}
                        </td>
                        <td
                          style={{
                            textAlign: 'right',
                            fontWeight: 550,
                            color: Number(p.positivePct) >= 50 ? 'var(--ts-bullish)' : 'var(--ts-bearish)',
                          }}
                          className="tabular-nums"
                        >
                          {Number(p.positivePct).toFixed(2)}%
                        </td>
                        <td
                          style={{ textAlign: 'right', color: 'var(--ts-primary)' }}
                          className="tabular-nums"
                        >
                          {p.sma5PositivePct ? `${Number(p.sma5PositivePct).toFixed(2)}%` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      ) : (
        /* Sector Performance Table with Stats & Search */
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Quick Sector Stats */}
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <div className="ts-metric-card" style={{ padding: '8px 16px' }}>
              <span className="ts-label-tech" style={{ color: 'var(--ts-text-tertiary)' }}>
                Tracked Sectors
              </span>
              <span className="tabular-nums" style={{ fontSize: 16 }}>
                {sectorStats.total}
              </span>
            </div>
            <div className="ts-metric-card" style={{ padding: '8px 16px' }}>
              <span className="ts-label-tech" style={{ color: 'var(--ts-bullish)' }}>
                Advancing
              </span>
              <span className="tabular-nums" style={{ fontSize: 16, color: 'var(--ts-bullish)' }}>
                {sectorStats.advancing}
              </span>
            </div>
            <div className="ts-metric-card" style={{ padding: '8px 16px' }}>
              <span className="ts-label-tech" style={{ color: 'var(--ts-bearish)' }}>
                Declining
              </span>
              <span className="tabular-nums" style={{ fontSize: 16, color: 'var(--ts-bearish)' }}>
                {sectorStats.declining}
              </span>
            </div>
            <div style={{ marginLeft: 'auto', width: 240 }}>
              <input
                type="text"
                placeholder="Filter sector name or code..."
                value={sectorQuery}
                onChange={(e) => setSectorQuery(e.target.value)}
                className="ts-input"
                style={{ fontSize: 12, padding: '6px 10px' }}
              />
            </div>
          </div>

          <div className="ts-table-container">
            <table className="ts-table">
              <thead>
                <tr>
                  <th style={{ textAlign: 'left' }}>Sector</th>
                  <th style={{ textAlign: 'left' }}>Code</th>
                  <th style={{ textAlign: 'right' }}>Advance / Decline</th>
                  <th style={{ textAlign: 'right' }}>Average Change %</th>
                  <th style={{ textAlign: 'right' }}>Positive Breadth % (1%)</th>
                </tr>
              </thead>
              <tbody>
                {filteredSectors.map((s) => {
                  const change = s.averageChangePct === null ? null : Number(s.averageChangePct);
                  return (
                    <tr key={s.sectorCode}>
                      <td style={{ fontWeight: 600, color: 'var(--ts-text-primary)' }}>{s.sectorName}</td>
                      <td>
                        <span className="ts-badge ts-badge-neutral">{s.sectorCode}</span>
                      </td>
                      <td style={{ textAlign: 'right' }} className="tabular-nums">
                        {s.advanceDeclineRatio ? `${Number(s.advanceDeclineRatio).toFixed(2)} : 1` : '—'}
                      </td>
                      <td
                        style={{
                          textAlign: 'right',
                          fontWeight: 600,
                          color:
                            change === null
                              ? 'var(--ts-text-muted)'
                              : change > 0
                                ? 'var(--ts-bullish)'
                                : change < 0
                                  ? 'var(--ts-bearish)'
                                  : 'var(--ts-text-secondary)',
                        }}
                        className="tabular-nums"
                      >
                        {change === null
                          ? '—'
                          : change > 0
                            ? `+${change.toFixed(2)}%`
                            : `${change.toFixed(2)}%`}
                      </td>
                      <td
                        style={{
                          textAlign: 'right',
                          fontWeight: 600,
                          color:
                            s.positiveBreadthPct && Number(s.positiveBreadthPct) >= 50
                              ? 'var(--ts-bullish)'
                              : 'var(--ts-bearish)',
                        }}
                        className="tabular-nums"
                      >
                        {s.positiveBreadthPct ? `${Number(s.positiveBreadthPct).toFixed(2)}%` : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Clean SVG-rendered dual-line breadth chart with 50% benchmark line and hover tooltips.
 */
function BreadthChart({ points }: { points: BreadthPoint[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (points.length === 0) return null;

  const width = 800;
  const height = 240;
  const padding = { top: 20, right: 30, bottom: 30, left: 45 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;

  const x = (idx: number) => padding.left + (idx / Math.max(1, points.length - 1)) * plotWidth;
  const y = (val: number) => padding.top + (1 - val / 100) * plotHeight;

  let positivePath = '';
  let smaPath = '';

  points.forEach((p, idx) => {
    const px = x(idx);
    const py = y(Number(p.positivePct));
    if (idx === 0) positivePath += `M ${px} ${py}`;
    else positivePath += ` L ${px} ${py}`;

    if (p.sma5PositivePct !== null) {
      const sy = y(Number(p.sma5PositivePct));
      if (!smaPath) smaPath += `M ${px} ${sy}`;
      else smaPath += ` L ${px} ${sy}`;
    }
  });

  const benchmarkY = y(50);
  const overboughtY = y(70);
  const oversoldY = y(30);

  return (
    <div style={{ position: 'relative' }}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 'auto', maxHeight: 260, overflow: 'visible' }}
        onMouseLeave={() => setHoveredIdx(null)}
      >
        {/* Overbought / Oversold background zones */}
        <rect
          x={padding.left}
          y={padding.top}
          width={plotWidth}
          height={overboughtY - padding.top}
          fill="var(--ts-bullish-tint)"
        />
        <rect
          x={padding.left}
          y={oversoldY}
          width={plotWidth}
          height={plotHeight - (oversoldY - padding.top)}
          fill="var(--ts-bearish-tint)"
        />

        {/* 50% Benchmark reference line */}
        <line
          x1={padding.left}
          y1={benchmarkY}
          x2={width - padding.right}
          y2={benchmarkY}
          stroke="var(--ts-border-strong)"
          strokeDasharray="4 4"
          strokeWidth="1.5"
        />
        <text
          x={padding.left - 6}
          y={benchmarkY + 4}
          fontSize="11"
          textAnchor="end"
          fill="var(--ts-text-tertiary)"
          className="ts-chart-label"
        >
          50%
        </text>

        {/* 100% and 0% labels */}
        <text
          x={padding.left - 6}
          y={padding.top + 4}
          fontSize="10"
          textAnchor="end"
          fill="var(--ts-text-muted)"
          className="ts-chart-label"
        >
          100%
        </text>
        <text
          x={padding.left - 6}
          y={height - padding.bottom}
          fontSize="10"
          textAnchor="end"
          fill="var(--ts-text-muted)"
          className="ts-chart-label"
        >
          0%
        </text>

        {/* Positive Breadth Line */}
        <path d={positivePath} fill="none" stroke="var(--ts-bullish)" strokeWidth="2.5" />

        {/* SMA5 Line */}
        {smaPath && (
          <path d={smaPath} fill="none" stroke="var(--ts-primary)" strokeWidth="2" strokeDasharray="3 2" />
        )}

        {/* Interactive hover elements */}
        {points.map((p, idx) => {
          const cx = x(idx);
          const cy = y(Number(p.positivePct));
          return (
            <circle
              key={p.sessionDate}
              cx={cx}
              cy={cy}
              r={hoveredIdx === idx ? 5 : 2}
              fill={hoveredIdx === idx ? 'var(--ts-warning)' : 'var(--ts-bullish)'}
              onMouseEnter={() => setHoveredIdx(idx)}
              style={{ cursor: 'pointer' }}
            />
          );
        })}
      </svg>

      {/* Tooltip on hover */}
      {hoveredIdx !== null && points[hoveredIdx] && (
        <div
          style={{
            position: 'absolute',
            top: 20,
            right: 40,
            padding: '8px 14px',
            backgroundColor: 'var(--ts-chart-tooltip-bg)',
            border: '1px solid var(--ts-border-medium)',
            borderRadius: 'var(--ts-radius-md)',
            boxShadow: 'var(--ts-shadow-dropdown)',
            fontSize: 12,
            color: 'var(--ts-text-primary)',
            pointerEvents: 'none',
          }}
        >
          <div style={{ marginBottom: 4 }} className="tabular-nums">
            {points[hoveredIdx].sessionDate}
          </div>
          <div>
            Positive:{' '}
            <strong style={{ color: 'var(--ts-bullish)' }}>
              {Number(points[hoveredIdx].positivePct).toFixed(2)}%
            </strong>
          </div>
          {points[hoveredIdx].sma5PositivePct && (
            <div>
              SMA-5:{' '}
              <strong style={{ color: 'var(--ts-primary)' }}>
                {Number(points[hoveredIdx].sma5PositivePct).toFixed(2)}%
              </strong>
            </div>
          )}
          <div style={{ fontSize: 11, color: 'var(--ts-text-tertiary)', marginTop: 4 }}>
            Bricks: {points[hoveredIdx].positiveBricks} UP, {points[hoveredIdx].negativeBricks} DOWN,{' '}
            {points[hoveredIdx].unchangedBricks} Flat ({points[hoveredIdx].eligibleMembers} eligible)
          </div>
        </div>
      )}
    </div>
  );
}
