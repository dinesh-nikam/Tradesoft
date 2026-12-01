import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconScanner, IconChart, IconRenko, IconSearch, IconRefresh } from '../../components/icons.tsx';
import {
  DataAgeBadge,
  EmptyState,
  ErrorState,
  PageHeader,
  SkeletonRows,
  changeColor,
  formatPct,
  formatPrice,
  formatVolume,
  DASH,
} from '../../components/ui.tsx';

type PresetId =
  | 'FIFTY_TWO_WEEK_HIGH'
  | 'FIFTY_TWO_WEEK_LOW'
  | 'VOLUME_SPIKE'
  | 'GOLDEN_CROSS'
  | 'DEATH_CROSS'
  | 'OPEN_EQ_LOW'
  | 'OPEN_EQ_HIGH'
  | 'MA_CROSS_UP'
  | 'MA_CROSS_DOWN';

const PRESETS: { id: PresetId; label: string; description: string }[] = [
  {
    id: 'FIFTY_TWO_WEEK_HIGH',
    label: '52-week high',
    description: 'Close at or above the trailing 252-session high.',
  },
  {
    id: 'FIFTY_TWO_WEEK_LOW',
    label: '52-week low',
    description: 'Close at or below the trailing 252-session low.',
  },
  {
    id: 'VOLUME_SPIKE',
    label: 'Volume spike',
    description: 'Session volume at least twice the trailing average (configurable 5D, 10D, 20D lookback).',
  },
  {
    id: 'GOLDEN_CROSS',
    label: 'Golden cross',
    description: 'SMA 50 closed above SMA 200 this session.',
  },
  {
    id: 'DEATH_CROSS',
    label: 'Death cross',
    description: 'SMA 50 closed below SMA 200 this session.',
  },
  {
    id: 'OPEN_EQ_LOW',
    label: 'Open = low',
    description: 'The session opened at its low, a bullish rejection pattern.',
  },
  {
    id: 'OPEN_EQ_HIGH',
    label: 'Open = high',
    description: 'The session opened at its high, a bearish rejection pattern.',
  },
  {
    id: 'MA_CROSS_UP',
    label: 'MA cross up',
    description: 'A chosen fast SMA crossed above a slower SMA on the newest bucket.',
  },
  {
    id: 'MA_CROSS_DOWN',
    label: 'MA cross down',
    description: 'A chosen fast SMA crossed below a slower SMA on the newest bucket.',
  },
];

const MA_PERIODS = [20, 50, 200] as const;
const TIMEFRAMES = ['15m', '60m', '75m', '1D', '1W', '1M'] as const;
const VOLUME_LOOKBACKS = [5, 10, 20] as const;

interface GroupOption {
  id: string;
  code: string;
  name: string;
}

interface ScanItem {
  instrumentId: string;
  symbol: string;
  name: string;
  exchangeCode: string;
  close: string;
  changePct: string | null;
  volume: string;
  avgVolume5?: string | null;
  avgVolume10?: string | null;
  avgVolume20: string | null;
  volumeSpikeRatio: string | null;
  rsi14: string | null;
  high52w: string | null;
  low52w: string | null;
  sectorCode?: string | null;
  sectorName?: string | null;
}

interface ScanResponse {
  preset: PresetId;
  label: string;
  signal: string;
  timeframe: string;
  groupId: string | null;
  asOfDate: string | null;
  indicatorAsOf: string | null;
  runAt: string;
  universeCount: number;
  matchedCount: number;
  items: ScanItem[];
}

export function Scanners({
  api,
  onOpenChart,
}: {
  api: Api;
  onOpenChart: (id: string, mode: 'CANDLE' | 'RENKO') => void;
}) {
  const [preset, setPreset] = useState<PresetId>('FIFTY_TWO_WEEK_HIGH');
  const [groupId, setGroupId] = useState('');
  const [timeframe, setTimeframe] = useState<(typeof TIMEFRAMES)[number]>('1D');
  const [fast, setFast] = useState<(typeof MA_PERIODS)[number]>(50);
  const [slow, setSlow] = useState<(typeof MA_PERIODS)[number]>(200);
  const [volumeLookback, setVolumeLookback] = useState<(typeof VOLUME_LOOKBACKS)[number]>(20);
  const [groups, setGroups] = useState<GroupOption[]>([]);
  const [groupsFailed, setGroupsFailed] = useState(false);
  const [result, setResult] = useState<ScanResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const requestSeq = useRef(0);

  const isMaPreset = preset === 'MA_CROSS_UP' || preset === 'MA_CROSS_DOWN';
  const isVolumeSpikePreset = preset === 'VOLUME_SPIKE';
  const activePreset = PRESETS.find((p) => p.id === preset) ?? PRESETS[0]!;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await api.request<{ data?: GroupOption[]; items?: GroupOption[] }>(
          'GET',
          '/groups?limit=100',
        );
        if (!cancelled) setGroups(res.data ?? res.items ?? []);
      } catch {
        if (!cancelled) setGroupsFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api]);

  const runScan = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ preset, timeframe, limit: '100' });
      if (groupId) params.set('groupId', groupId);
      if (isVolumeSpikePreset) {
        params.set('lookback', String(volumeLookback));
        params.set('volumeLookback', String(volumeLookback));
      }
      if (isMaPreset) {
        params.set('fast', String(fast));
        params.set('slow', String(slow));
      }
      const res = await api.request<ScanResponse>('GET', `/scanners/run?${params.toString()}`);
      if (seq !== requestSeq.current) return;
      setResult(res);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setResult(null);
      setError(problemMessage(err, 'The scan could not be completed.'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [api, preset, timeframe, groupId, isVolumeSpikePreset, volumeLookback, isMaPreset, fast, slow]);

  useEffect(() => {
    void runScan();
  }, [runScan]);

  const rows = useMemo(() => {
    const items = result?.items ?? [];
    const needle = filter.trim().toLowerCase();
    if (!needle) return items;
    return items.filter(
      (i) =>
        i.symbol.toLowerCase().includes(needle) ||
        i.name.toLowerCase().includes(needle) ||
        (i.sectorCode ?? '').toLowerCase().includes(needle) ||
        (i.sectorName ?? '').toLowerCase().includes(needle),
    );
  }, [result, filter]);

  const exportCsv = () => {
    if (!result || result.items.length === 0) return;
    const header = [
      'Symbol',
      'Name',
      'Exchange',
      'Sector',
      'SessionDate',
      'Close',
      'ChangePct',
      'Volume',
      'AvgVolume5',
      'AvgVolume10',
      'AvgVolume20',
      'VolumeSpikeRatio',
      'RSI14',
      'High52W',
      'Low52W',
      'Preset',
      'Signal',
    ].join(',');
    const esc = (v: string | null | undefined) => `"${(v ?? '').replace(/"/g, '""')}"`;
    const lines = result.items.map((i) =>
      [
        esc(i.symbol),
        esc(i.name),
        esc(i.exchangeCode),
        esc(i.sectorCode),
        esc(result.asOfDate),
        esc(i.close),
        esc(i.changePct),
        esc(i.volume),
        esc(i.avgVolume5),
        esc(i.avgVolume10),
        esc(i.avgVolume20),
        esc(i.volumeSpikeRatio),
        esc(i.rsi14),
        esc(i.high52w),
        esc(i.low52w),
        esc(result.preset),
        esc(result.signal),
      ].join(','),
    );
    const blob = new Blob([[header, ...lines].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `tradesoft-scan-${result.preset.toLowerCase()}-${result.asOfDate ?? 'no-session'}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <PageHeader
        icon={<IconScanner size={24} style={{ color: 'var(--ts-primary)' }} />}
        title="Scanner"
        subtitle="Preset screens evaluated against the latest validated bars and indicator snapshots. Results are session-dated end-of-day findings, not live intraday signals."
        badge={result ? <DataAgeBadge asOfDate={result.asOfDate} isComplete={null} /> : undefined}
        actions={
          <>
            <button
              type="button"
              className="ts-btn ts-btn-secondary ts-btn-sm"
              onClick={exportCsv}
              disabled={!result || result.items.length === 0}
            >
              Export CSV
            </button>
            <button
              type="button"
              className="ts-btn ts-btn-primary ts-btn-sm"
              onClick={() => void runScan()}
              disabled={loading}
            >
              <IconRefresh size={13} />
              <span>{loading ? 'Scanning…' : 'Run scan'}</span>
            </button>
          </>
        }
      />

      <div
        className="ts-card"
        style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <div className="ts-tab-bar" style={{ flexWrap: 'wrap' }}>
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`ts-tab-item ${preset === p.id ? 'ts-tab-item-active' : ''}`}
              onClick={() => setPreset(p.id)}
              title={p.description}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
            <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
              Universe
            </span>
            <select
              className="ts-select"
              value={groupId}
              onChange={(e) => setGroupId(e.target.value)}
              style={{ height: 30, fontSize: 12, minWidth: 190 }}
              disabled={groups.length === 0}
            >
              <option value="">All active equities &amp; ETFs</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name} ({g.code})
                </option>
              ))}
            </select>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
            <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
              Timeframe
            </span>
            <select
              className="ts-select"
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value as (typeof TIMEFRAMES)[number])}
              style={{ height: 30, fontSize: 12, width: 100 }}
            >
              {TIMEFRAMES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>

          {isVolumeSpikePreset && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
              <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
                Lookback
              </span>
              <select
                className="ts-select"
                value={volumeLookback}
                onChange={(e) =>
                  setVolumeLookback(Number(e.target.value) as (typeof VOLUME_LOOKBACKS)[number])
                }
                style={{ height: 30, fontSize: 12, width: 110 }}
              >
                {VOLUME_LOOKBACKS.map((lb) => (
                  <option key={lb} value={lb}>
                    {lb}-day ({lb}D)
                  </option>
                ))}
              </select>
            </label>
          )}

          {isMaPreset && (
            <>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
                  Fast SMA
                </span>
                <select
                  className="ts-select"
                  value={fast}
                  onChange={(e) => setFast(Number(e.target.value) as (typeof MA_PERIODS)[number])}
                  style={{ height: 30, fontSize: 12, width: 100 }}
                >
                  {MA_PERIODS.map((p) => (
                    <option key={p} value={p} disabled={p >= slow}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
                <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
                  Slow SMA
                </span>
                <select
                  className="ts-select"
                  value={slow}
                  onChange={(e) => setSlow(Number(e.target.value) as (typeof MA_PERIODS)[number])}
                  style={{ height: 30, fontSize: 12, width: 100 }}
                >
                  {MA_PERIODS.map((p) => (
                    <option key={p} value={p} disabled={p <= fast}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}

          <div style={{ position: 'relative', marginLeft: 'auto' }}>
            <input
              type="search"
              className="ts-input"
              placeholder="Filter results…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              style={{ height: 30, fontSize: 12, paddingLeft: 26, width: 200 }}
              aria-label="Filter scan results"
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

        <div style={{ fontSize: 12, color: 'var(--ts-text-secondary)' }}>
          <strong style={{ color: 'var(--ts-text-primary)' }}>{activePreset.label}:</strong>{' '}
          {activePreset.description}
          {groupsFailed && (
            <span style={{ color: 'var(--ts-warning)', marginLeft: 8 }}>
              Market groups could not be loaded; scanning the full active universe.
            </span>
          )}
        </div>
      </div>

      {error && <ErrorState message={error} onRetry={() => void runScan()} />}

      {result && !error && (
        <div
          style={{
            display: 'flex',
            gap: 20,
            flexWrap: 'wrap',
            fontSize: 12,
            color: 'var(--ts-text-secondary)',
            padding: '0 2px',
          }}
        >
          <span>
            <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
              Matched{' '}
            </span>
            <strong className="tabular-nums" style={{ color: 'var(--ts-text-primary)' }}>
              {result.matchedCount}
            </strong>{' '}
            of <span className="tabular-nums">{result.universeCount}</span> instruments
          </span>
          <span>
            <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
              Session{' '}
            </span>
            <strong className="tabular-nums" style={{ color: 'var(--ts-text-primary)' }}>
              {result.asOfDate ?? DASH}
            </strong>
          </span>
          {isMaPreset && (
            <span>
              <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
                Indicator bucket{' '}
              </span>
              <strong
                style={{ color: result.indicatorAsOf ? 'var(--ts-text-primary)' : 'var(--ts-warning)' }}
              >
                {result.indicatorAsOf ?? 'stale — no cross reported'}
              </strong>
            </span>
          )}
          <span>
            <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
              Computed{' '}
            </span>
            <span className="tabular-nums">{new Date(result.runAt).toLocaleString()}</span>
          </span>
        </div>
      )}

      {!error && result && result.asOfDate === null && (
        <EmptyState
          title="No validated bars for this timeframe"
          detail={`The ${timeframe} bars have not been ingested or validated yet, so no ${activePreset.label.toLowerCase()} scan can run.`}
        />
      )}

      {!error && result && result.asOfDate !== null && (
        <div className="ts-table-container">
          <table className="ts-table">
            <thead>
              <tr>
                <th>Symbol</th>
                <th>Name</th>
                <th>Sector</th>
                <th style={{ textAlign: 'right' }}>Close</th>
                <th style={{ textAlign: 'right' }}>Change</th>
                <th style={{ textAlign: 'right' }}>RSI (14)</th>
                <th style={{ textAlign: 'right' }}>Volume</th>
                <th style={{ textAlign: 'right' }}>
                  {isVolumeSpikePreset ? `vs ${volumeLookback}D` : 'vs 20D'}
                </th>
                <th style={{ textAlign: 'right' }}>52W range</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && !result ? (
                <SkeletonRows rows={6} columns={10} />
              ) : rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={10}
                    style={{ textAlign: 'center', padding: 32, color: 'var(--ts-text-muted)' }}
                  >
                    {filter
                      ? 'No matched instrument passes the current result filter.'
                      : `No instrument matched ${activePreset.label.toLowerCase()} on ${result.asOfDate}.`}
                  </td>
                </tr>
              ) : (
                rows.map((i) => (
                  <tr key={i.instrumentId}>
                    <td>
                      <span style={{ color: 'var(--ts-primary)', fontWeight: 600 }}>{i.symbol}</span>
                      <span className="ts-badge ts-badge-neutral" style={{ marginLeft: 6, fontSize: 9 }}>
                        {i.exchangeCode}
                      </span>
                    </td>
                    <td style={{ fontSize: 12 }}>{i.name}</td>
                    <td>
                      {i.sectorName ? (
                        <span
                          className="ts-badge ts-badge-neutral"
                          style={{ fontSize: 10 }}
                          title={i.sectorCode ?? ''}
                        >
                          {i.sectorName}
                        </span>
                      ) : (
                        <span style={{ color: 'var(--ts-text-muted)' }}>{DASH}</span>
                      )}
                    </td>
                    <td className="tabular-nums" style={{ textAlign: 'right', fontWeight: 600 }}>
                      {formatPrice(i.close)}
                    </td>
                    <td
                      className="tabular-nums"
                      style={{ textAlign: 'right', fontWeight: 600, color: changeColor(i.changePct) }}
                    >
                      {formatPct(i.changePct)}
                    </td>
                    <td
                      className="tabular-nums"
                      style={{
                        textAlign: 'right',
                        color:
                          i.rsi14 === null
                            ? 'var(--ts-text-muted)'
                            : Number(i.rsi14) >= 70
                              ? 'var(--ts-bearish)'
                              : Number(i.rsi14) <= 30
                                ? 'var(--ts-bullish)'
                                : 'var(--ts-text-primary)',
                      }}
                    >
                      {i.rsi14 === null ? DASH : Number(i.rsi14).toFixed(1)}
                    </td>
                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      {formatVolume(i.volume)}
                    </td>
                    <td className="tabular-nums" style={{ textAlign: 'right' }}>
                      {i.volumeSpikeRatio ? `${Number(i.volumeSpikeRatio).toFixed(1)}×` : DASH}
                    </td>
                    <td
                      className="tabular-nums"
                      style={{ textAlign: 'right', fontSize: 11, color: 'var(--ts-text-secondary)' }}
                    >
                      {formatPrice(i.low52w)} – {formatPrice(i.high52w)}
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button
                        type="button"
                        className="ts-btn ts-btn-secondary ts-btn-sm"
                        style={{ padding: '2px 6px', marginRight: 4 }}
                        onClick={() => onOpenChart(i.instrumentId, 'CANDLE')}
                        title={`Candlestick chart for ${i.symbol}`}
                      >
                        <IconChart size={12} />
                      </button>
                      <button
                        type="button"
                        className="ts-btn ts-btn-secondary ts-btn-sm"
                        style={{ padding: '2px 6px' }}
                        onClick={() => onOpenChart(i.instrumentId, 'RENKO')}
                        title={`Renko chart for ${i.symbol}`}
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
      )}
    </div>
  );
}
