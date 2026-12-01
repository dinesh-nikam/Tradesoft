import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import {
  IconMatrix,
  IconChart,
  IconRenko,
  IconSearch,
  IconRefresh,
  IconAlertTriangle,
} from '../../components/icons.tsx';
import { DASH, EmptyState, ErrorState, SkeletonRows, formatSessionDate } from '../../components/ui.tsx';
import type {
  RSMatrixResponse,
  RSMatrixRow,
  RSMatrixFinding,
  RSWindow,
  RSPriceMode,
} from '@tradesoft/contracts';

interface GroupOption {
  id: string;
  code: string;
  name: string;
  groupType: string;
}

interface InstrumentOption {
  id: string;
  symbol: string;
  name: string;
  instrumentType: string;
}

const DEFAULT_WINDOWS: RSWindow[] = [21, 63, 126, 252];
const BENCHMARK_TYPE_ORDER = ['INDEX', 'ETF', 'EQUITY'];

export function RSMatrix({
  api,
  onOpenChart,
}: {
  api: Api;
  onOpenChart: (id: string, mode: 'CANDLE' | 'RENKO') => void;
}) {
  // Config state
  const [groups, setGroups] = useState<GroupOption[]>([]);
  const [configError, setConfigError] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [benchmarks, setBenchmarks] = useState<InstrumentOption[]>([]);
  const [baseInstrumentId, setBaseInstrumentId] = useState<string>('');
  const [priceMode, setPriceMode] = useState<RSPriceMode>('ADJUSTED');
  const [selectedWindows, setSelectedWindows] = useState<RSWindow[]>([21, 63, 126, 252]);
  const [sortWindow, setSortWindow] = useState<RSWindow>(63);

  // Data & loading state
  const [matrixData, setMatrixData] = useState<RSMatrixResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [recomputing, setRecomputing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);

  // Filter & view state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [filterMode, setFilterMode] = useState<'all' | 'leaders' | 'laggards' | 'insufficient'>('all');

  // 1. Load the real universes and the instruments eligible to act as a benchmark. No preset fallbacks:
  //    the API resolves both by UUID, so the UI can only offer what the exchange master actually contains.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [groupsRes, instrumentsRes] = await Promise.allSettled([
        api.request<{ data?: GroupOption[] }>('GET', '/groups?limit=100'),
        api.request<{ data?: InstrumentOption[] }>('GET', '/instruments?limit=200&status=ACTIVE'),
      ]);
      if (cancelled) return;

      if (groupsRes.status === 'fulfilled') {
        const list = groupsRes.value.data ?? [];
        setGroups(list);
        if (list.length === 0) {
          setConfigError(
            'No market groups are defined. Create a group in the Group Builder, then return to compute its relative strength.',
          );
        } else {
          const preferred = list.find((g) => g.code === 'NIFTY500' || g.code === 'NIFTY50') ?? list[0]!;
          setSelectedGroupId(preferred.id);
        }
      } else {
        setConfigError(problemMessage(groupsRes.reason, 'Failed to load market groups'));
      }

      if (instrumentsRes.status === 'fulfilled') {
        const list = [...(instrumentsRes.value.data ?? [])].sort((a, b) => {
          const ai = BENCHMARK_TYPE_ORDER.indexOf(a.instrumentType);
          const bi = BENCHMARK_TYPE_ORDER.indexOf(b.instrumentType);
          if (ai !== bi) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
          return a.symbol.localeCompare(b.symbol);
        });
        setBenchmarks(list);
        if (list.length > 0) setBaseInstrumentId((current) => current || list[0]!.id);
      } else if (!cancelled) {
        setConfigError(problemMessage(instrumentsRes.reason, 'Failed to load instruments'));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api]);

  // 2. Fetch the RS matrix for the current configuration.
  const loadMatrix = useCallback(async () => {
    if (!selectedGroupId || !baseInstrumentId) {
      setMatrixData(null);
      setLoading(false);
      return;
    }
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        groupId: selectedGroupId,
        baseInstrumentId,
        windows: selectedWindows.join(','),
        priceMode,
        sortWindow: String(sortWindow),
        includeAllTrends: 'true',
      });
      const res = await api.request<RSMatrixResponse>('GET', `/rs/matrix?${params.toString()}`);
      if (seq !== requestSeq.current) return;
      setMatrixData(res);
      if (res.sortWindow) setSortWindow(res.sortWindow);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(problemMessage(err, 'Failed to load RS Matrix'));
      setMatrixData(null);
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [api, selectedGroupId, baseInstrumentId, selectedWindows, priceMode, sortWindow]);

  useEffect(() => {
    void loadMatrix();
  }, [loadMatrix]);

  // 3. On-demand compute trigger
  const handleRecompute = async () => {
    if (!selectedGroupId || !baseInstrumentId) return;
    setRecomputing(true);
    setError(null);
    try {
      await api.request('POST', '/rs/compute', {
        groupId: selectedGroupId,
        baseInstrumentId,
        windows: selectedWindows,
        priceMode,
      });
      await loadMatrix();
    } catch (err) {
      setError(problemMessage(err, 'Recomputation failed'));
    } finally {
      setRecomputing(false);
    }
  };

  // Toggle window inclusion
  const toggleWindow = (w: RSWindow) => {
    if (selectedWindows.includes(w)) {
      if (selectedWindows.length === 1) return; // Keep at least one
      const updated = selectedWindows.filter((win) => win !== w);
      setSelectedWindows(updated);
      if (sortWindow === w) setSortWindow(updated[0]!);
    } else {
      const updated = [...selectedWindows, w].sort((a, b) => a - b) as RSWindow[];
      setSelectedWindows(updated);
    }
  };

  // Filter rows
  const filteredRows = useMemo(() => {
    if (!matrixData?.rows) return [];
    return matrixData.rows.filter((r) => {
      const matchesSearch =
        searchQuery.trim() === '' ||
        r.symbol.toLowerCase().includes(searchQuery.toLowerCase()) ||
        r.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (r.sectorCode && r.sectorCode.toLowerCase().includes(searchQuery.toLowerCase()));

      if (!matchesSearch) return false;

      if (filterMode === 'leaders') return r.isLeader;
      if (filterMode === 'laggards') return r.isLaggard;
      if (filterMode === 'insufficient') return r.insufficientHistory;
      return true;
    });
  }, [matrixData?.rows, searchQuery, filterMode]);

  // Render score pill with color intensity
  const renderScore = (scoreStr: string | null | undefined) => {
    if (scoreStr === null || scoreStr === undefined)
      return <span style={{ color: 'var(--ts-text-muted)' }}>{DASH}</span>;
    const scoreNum = parseFloat(scoreStr);
    if (!Number.isFinite(scoreNum)) return <span style={{ color: 'var(--ts-text-muted)' }}>{DASH}</span>;
    const color =
      scoreNum > 0 ? 'var(--ts-bullish)' : scoreNum < 0 ? 'var(--ts-bearish)' : 'var(--ts-text-secondary)';
    return (
      <span className="tabular-nums" style={{ color }}>
        {scoreNum > 0 ? '+' : ''}
        {scoreNum.toFixed(2)}%
      </span>
    );
  };

  // Render trend badge
  const renderTrend = (trend: 'UP' | 'DOWN' | 'FLAT' | null) => {
    if (!trend) return <span style={{ color: 'var(--ts-text-muted)' }}>{DASH}</span>;
    if (trend === 'UP') {
      return (
        <span className="ts-badge ts-badge-success" style={{ fontSize: 11, padding: '2px 6px' }}>
          ▲ UP
        </span>
      );
    }
    if (trend === 'DOWN') {
      return (
        <span className="ts-badge ts-badge-danger" style={{ fontSize: 11, padding: '2px 6px' }}>
          ▼ DOWN
        </span>
      );
    }
    return (
      <span
        className="ts-badge"
        style={{
          fontSize: 11,
          padding: '2px 6px',
          background: 'var(--ts-bg-surface-secondary)',
          color: 'var(--ts-text-secondary)',
        }}
      >
        ■ FLAT
      </span>
    );
  };

  const configMissing = !selectedGroupId || !baseInstrumentId;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Header bar */}
      <div
        className="ts-card"
        style={{
          padding: '20px 24px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <IconMatrix size={24} style={{ color: 'var(--ts-primary)' }} />
          <div>
            <h1 className="ts-page-title" style={{ margin: 0 }}>
              Relative Strength (RS) Matrix
            </h1>
            <div style={{ fontSize: 12, color: 'var(--ts-text-muted)' }}>
              Ratio-of-returns methodology (04 §7), ordinal ranking 1..n, leaders &amp; laggards
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {matrixData && (
            <span
              className={`ts-badge ${matrixData.meta.isStale ? 'ts-badge-warning' : 'ts-badge-info'}`}
              title={
                matrixData.meta.isStale
                  ? `The stored RS snapshot was computed before the ${formatSessionDate(
                      matrixData.asOfDate,
                    )} session closed. Recompute to rank against the current session.`
                  : `Ranked from the ${formatSessionDate(matrixData.asOfDate)} end-of-day session, computed ${new Date(
                      matrixData.meta.computedAt,
                    ).toLocaleString()}.`
              }
              style={{ fontSize: 10, letterSpacing: '0.04em' }}
            >
              {matrixData.meta.isStale ? 'STALE SNAPSHOT' : 'CURRENT SNAPSHOT'} ·{' '}
              {formatSessionDate(matrixData.asOfDate)}
            </span>
          )}
          <button
            type="button"
            className="ts-btn ts-btn-secondary ts-btn-sm"
            onClick={() => void handleRecompute()}
            disabled={recomputing || loading || configMissing}
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
            title="Recompute the RS snapshots for this group and benchmark"
          >
            <IconRefresh
              size={14}
              {...(recomputing ? { style: { animation: 'ts-pulse 1s ease-in-out infinite' } } : {})}
            />
            {recomputing ? 'Computing…' : 'Recompute'}
          </button>
        </div>
      </div>

      {(error || configError) && (
        <ErrorState
          message={error ?? configError ?? ''}
          {...(error ? { onRetry: () => void loadMatrix() } : {})}
        />
      )}

      {groups.length === 0 || benchmarks.length === 0 ? (
        <EmptyState
          title="RS Matrix needs a universe and a benchmark"
          detail={
            configError ??
            'Load a market group and at least one instrument with an end-of-day series before computing relative strength.'
          }
        />
      ) : null}

      {/* Controls & Selectors */}
      <div
        className="ts-card"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'flex-end',
          gap: 14,
          padding: '12px 16px',
        }}
      >
        {/* Market Group */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <label
            htmlFor="rs-group"
            style={{ fontSize: 11, fontWeight: 600, color: 'var(--ts-text-secondary)' }}
          >
            UNIVERSE / GROUP
          </label>
          <select
            id="rs-group"
            className="ts-select"
            value={selectedGroupId}
            onChange={(e) => setSelectedGroupId(e.target.value)}
            style={{ minWidth: 180, fontSize: 13 }}
          >
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name} ({g.code})
              </option>
            ))}
          </select>
        </div>

        {/* Benchmark */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <label
            htmlFor="rs-base"
            style={{ fontSize: 11, fontWeight: 600, color: 'var(--ts-text-secondary)' }}
          >
            BENCHMARK (BASE)
          </label>
          <select
            id="rs-base"
            className="ts-select"
            value={baseInstrumentId}
            onChange={(e) => setBaseInstrumentId(e.target.value)}
            style={{ minWidth: 220, fontSize: 13 }}
          >
            {benchmarks.map((i) => (
              <option key={i.id} value={i.id}>
                {i.symbol} — {i.name} ({i.instrumentType})
              </option>
            ))}
          </select>
        </div>

        {/* Price Mode */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--ts-text-secondary)' }}>
            PRICE BASIS
          </span>
          <div className="ts-tab-bar">
            <button
              type="button"
              className={`ts-tab-item ${priceMode === 'ADJUSTED' ? 'ts-tab-item-active' : ''}`}
              onClick={() => setPriceMode('ADJUSTED')}
              title="Split- and bonus-adjusted closes"
            >
              Adjusted
            </button>
            <button
              type="button"
              className={`ts-tab-item ${priceMode === 'RAW' ? 'ts-tab-item-active' : ''}`}
              onClick={() => setPriceMode('RAW')}
              title="Unadjusted traded closes"
            >
              Raw
            </button>
          </div>
        </div>

        {/* Windows */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--ts-text-secondary)' }}>
            WINDOWS (SESSIONS)
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            {DEFAULT_WINDOWS.map((w) => {
              const active = selectedWindows.includes(w);
              const isSort = sortWindow === w;
              return (
                <button
                  key={w}
                  type="button"
                  className={`ts-btn ts-btn-sm ${active ? 'ts-btn-secondary' : 'ts-btn-secondary'}`}
                  aria-pressed={active}
                  style={{
                    padding: '4px 8px',
                    fontSize: 11,
                    background: active ? 'var(--ts-bg-selected)' : 'transparent',
                    borderColor: isSort ? 'var(--ts-primary)' : undefined,
                    fontWeight: isSort ? 600 : 400,
                    opacity: active ? 1 : 0.65,
                  }}
                  onClick={() => toggleWindow(w)}
                  title={isSort ? `Sorted by W=${w}` : `Include W=${w}`}
                >
                  {w}D {isSort ? '★' : ''}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Findings banner (E11.3 Corporate Action Gate) */}
      {matrixData?.meta.findings && matrixData.meta.findings.length > 0 && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            padding: 12,
            borderRadius: 6,
            background: 'var(--ts-warning-bg)',
            border: '1px solid var(--ts-warning-border)',
            color: 'var(--ts-warning)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13 }}>
            <IconAlertTriangle size={16} />
            Data Quality Warning: Unexplained Price Discontinuities ({matrixData.meta.findings.length})
          </div>
          <div style={{ fontSize: 12, color: 'var(--ts-text-secondary)' }}>
            The corporate-action gate excluded the following instruments from ranking to prevent false
            laggards:
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
            {matrixData.meta.findings.map((f: RSMatrixFinding, i: number) => (
              <span
                key={i}
                className="ts-badge ts-badge-warning"
                style={{ fontSize: 11, padding: '2px 8px' }}
                title={f.message}
              >
                {f.symbol}: {f.message}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Summary KPI Strip */}
      {matrixData && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: 12,
          }}
        >
          <div className="ts-metric-card">
            <span className="ts-metric-label">Universe</span>
            <span className="ts-metric-value tabular-nums">{matrixData.memberCount}</span>
            <span style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}>
              {matrixData.scoredCount} scored ({matrixData.memberCount - matrixData.scoredCount} missing)
            </span>
          </div>

          <div className="ts-metric-card">
            <span className="ts-metric-label">Leaders (Top 10%)</span>
            <span className="ts-metric-value tabular-nums" style={{ color: 'var(--ts-bullish)' }}>
              {matrixData.meta.leaderCount}
            </span>
            <span style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}>
              Rank ≤ {matrixData.meta.leaderCount}
            </span>
          </div>

          <div className="ts-metric-card">
            <span className="ts-metric-label">Laggards (Bottom 10%)</span>
            <span className="ts-metric-value tabular-nums" style={{ color: 'var(--ts-bearish)' }}>
              {matrixData.meta.laggardCount}
            </span>
            <span style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}>
              Rank &gt; {matrixData.scoredCount - matrixData.meta.laggardCount}
            </span>
          </div>

          <div className="ts-metric-card">
            <span className="ts-metric-label">As Of Session</span>
            <span className="ts-metric-value tabular-nums" style={{ fontSize: 18 }}>
              {formatSessionDate(matrixData.asOfDate)}
            </span>
            <span style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}>
              {matrixData.priceMode} · vs {matrixData.base.symbol}
              {matrixData.meta.isStale ? ' · stale' : ''}
            </span>
          </div>
        </div>
      )}

      {/* Filter and Search Bar */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div style={{ position: 'relative', width: 280, maxWidth: '100%' }}>
          <IconSearch
            size={14}
            style={{
              position: 'absolute',
              left: 10,
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'var(--ts-text-muted)',
            }}
          />
          <input
            type="search"
            className="ts-input"
            placeholder="Search symbol, company, sector…"
            aria-label="Search RS matrix rows"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ paddingLeft: 32, fontSize: 13, width: '100%' }}
          />
        </div>

        <div className="ts-tab-bar" style={{ flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`ts-tab-item ${filterMode === 'all' ? 'ts-tab-item-active' : ''}`}
            onClick={() => setFilterMode('all')}
          >
            All ({matrixData?.rows.length || 0})
          </button>
          <button
            type="button"
            className={`ts-tab-item ${filterMode === 'leaders' ? 'ts-tab-item-active' : ''}`}
            onClick={() => setFilterMode('leaders')}
          >
            Leaders ({matrixData?.meta.leaderCount || 0})
          </button>
          <button
            type="button"
            className={`ts-tab-item ${filterMode === 'laggards' ? 'ts-tab-item-active' : ''}`}
            onClick={() => setFilterMode('laggards')}
          >
            Laggards ({matrixData?.meta.laggardCount || 0})
          </button>
          <button
            type="button"
            className={`ts-tab-item ${filterMode === 'insufficient' ? 'ts-tab-item-active' : ''}`}
            onClick={() => setFilterMode('insufficient')}
          >
            Ineligible
          </button>
        </div>
      </div>

      {/* Main Table */}
      <div className="ts-table-container">
        <table className="ts-table" style={{ width: '100%' }}>
          <thead>
            <tr>
              <th style={{ width: 60 }}>Rank</th>
              <th>Instrument</th>
              <th>Sector</th>
              <th style={{ textAlign: 'right' }}>Close</th>

              {selectedWindows.map((w) => (
                <th
                  key={w}
                  style={{
                    textAlign: 'right',
                    cursor: 'pointer',
                    userSelect: 'none',
                    color: sortWindow === w ? 'var(--ts-primary)' : undefined,
                  }}
                  onClick={() => setSortWindow(w)}
                  title={`Sort matrix by ${w}D window`}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    RS {w}D{sortWindow === w && <span>▼</span>}
                  </span>
                </th>
              ))}

              <th style={{ textAlign: 'right' }}>Percentile</th>
              <th style={{ textAlign: 'center' }}>Trend ({sortWindow}D)</th>
              <th style={{ textAlign: 'center' }}>Classification</th>
              <th style={{ textAlign: 'center', width: 80 }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <SkeletonRows rows={8} columns={8 + selectedWindows.length} />
            ) : filteredRows.length === 0 ? (
              <tr>
                <td
                  colSpan={8 + selectedWindows.length}
                  style={{ padding: 32, textAlign: 'center', color: 'var(--ts-text-muted)' }}
                >
                  {matrixData
                    ? 'No instruments match this filter.'
                    : 'No RS snapshot is available for this group and benchmark.'}
                </td>
              </tr>
            ) : (
              filteredRows.map((row: RSMatrixRow) => {
                const sortRank = row.ranks[String(sortWindow)];
                const isInsufficient = row.insufficientHistory || sortRank === null;

                return (
                  <tr
                    key={row.instrumentId}
                    style={{
                      opacity: isInsufficient ? 0.6 : 1,
                      background: row.isLeader
                        ? 'var(--ts-bullish-tint)'
                        : row.isLaggard
                          ? 'var(--ts-bearish-tint)'
                          : undefined,
                    }}
                  >
                    <td className="tabular-nums" style={{ color: 'var(--ts-text-secondary)' }}>
                      {sortRank ? `#${sortRank}` : DASH}
                    </td>

                    <td>
                      <div style={{ fontWeight: 550 }}>{row.symbol}</div>
                      <div style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}>{row.name}</div>
                    </td>

                    <td style={{ color: 'var(--ts-text-secondary)', fontSize: 12 }}>
                      {row.sectorCode || DASH}
                    </td>

                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      {row.close ? `₹${parseFloat(row.close).toFixed(2)}` : DASH}
                    </td>

                    {selectedWindows.map((w) => {
                      const sc = row.scores[String(w)];
                      const rk = row.ranks[String(w)];
                      return (
                        <td key={w} style={{ textAlign: 'right' }}>
                          <div>{renderScore(sc)}</div>
                          {rk !== null && rk !== undefined && (
                            <div style={{ fontSize: 10, color: 'var(--ts-text-muted)' }}>#{rk}</div>
                          )}
                        </td>
                      );
                    })}

                    <td className="tabular-nums" style={{ textAlign: 'right', fontSize: 12 }}>
                      {row.percentiles[String(sortWindow)]
                        ? `${(parseFloat(row.percentiles[String(sortWindow)]!) * 100).toFixed(1)}%`
                        : DASH}
                    </td>

                    <td style={{ textAlign: 'center' }}>{renderTrend(row.trend)}</td>

                    <td style={{ textAlign: 'center' }}>
                      {row.isLeader ? (
                        <span
                          className="ts-badge ts-badge-success"
                          style={{ fontSize: 11, padding: '2px 8px' }}
                        >
                          ★ LEADER
                        </span>
                      ) : row.isLaggard ? (
                        <span
                          className="ts-badge ts-badge-danger"
                          style={{ fontSize: 11, padding: '2px 8px' }}
                        >
                          ▼ LAGGARD
                        </span>
                      ) : isInsufficient ? (
                        <span
                          className="ts-badge"
                          style={{
                            fontSize: 10,
                            padding: '2px 6px',
                            background: 'var(--ts-bg-surface-secondary)',
                            color: 'var(--ts-text-muted)',
                          }}
                        >
                          INELIGIBLE
                        </span>
                      ) : (
                        <span style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}>NEUTRAL</span>
                      )}
                    </td>

                    <td style={{ textAlign: 'center' }}>
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        <button
                          type="button"
                          className="ts-btn ts-btn-secondary ts-btn-sm"
                          style={{ padding: 4 }}
                          onClick={() => onOpenChart(row.instrumentId, 'CANDLE')}
                          title={`Open ${row.symbol} candlestick chart`}
                        >
                          <IconChart size={14} />
                        </button>
                        <button
                          type="button"
                          className="ts-btn ts-btn-secondary ts-btn-sm"
                          style={{ padding: 4 }}
                          onClick={() => onOpenChart(row.instrumentId, 'RENKO')}
                          title={`Open ${row.symbol} Renko chart`}
                        >
                          <IconRenko size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
