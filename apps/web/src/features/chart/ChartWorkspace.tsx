import React, { useEffect, useState, useCallback } from 'react';
import type { Api } from '../../lib/api.ts';
import type { ChartBundleResponse, SavedView } from './types.ts';
import { PriceChart } from './PriceChart.tsx';
import { IconChart, IconRenko } from '../../components/icons.tsx';

const TIMEFRAMES = ['15m', '60m', '75m', '120m', '240m', '1D', '1W', '1M', '3M', '1Y'] as const;
const RENKO_BRICK_PCTS = ['0.1', '0.15', '0.25', '0.5', '1', '2', '3', '5'] as const;
const AVAILABLE_OVERLAYS = [
  { code: 'SMA_20', label: 'SMA 20', color: 'var(--ts-chart-ind-sma)' },
  { code: 'SMA_50', label: 'SMA 50', color: 'var(--ts-chart-series-5)' },
  { code: 'SMA_200', label: 'SMA 200', color: 'var(--ts-chart-series-2)' },
  { code: 'EMA_20', label: 'EMA 20', color: 'var(--ts-chart-ind-ema)' },
  { code: 'EMA_50', label: 'EMA 50', color: 'var(--ts-chart-series-3)' },
  { code: 'BB_20_2', label: 'Bollinger (20, 2)', color: 'var(--ts-chart-ind-bollinger)' },
  { code: 'RSI_14', label: 'RSI 14', color: 'var(--ts-chart-ind-rsi)' },
  { code: 'ADX_14', label: 'ADX 14', color: 'var(--ts-chart-ind-adx)' },
  { code: 'DMI_PLUS_14', label: 'DMI+ (14)', color: 'var(--ts-chart-ind-dmi-pos)' },
  { code: 'DMI_MINUS_14', label: 'DMI- (14)', color: 'var(--ts-chart-ind-dmi-neg)' },
  { code: 'FIBONACCI', label: 'Fibonacci Levels', color: 'var(--ts-chart-ind-fibonacci)' },
];

export interface ChartWorkspaceProps {
  api: Api;
  initialInstrumentId?: string | undefined;
  initialMode?: 'CANDLE' | 'RENKO' | undefined;
}

export const ChartWorkspace: React.FC<ChartWorkspaceProps> = ({
  api,
  initialInstrumentId,
  initialMode = 'CANDLE',
}) => {
  const [instrumentId, setInstrumentId] = useState<string>(initialInstrumentId ?? '');
  const [mode, setMode] = useState<'CANDLE' | 'RENKO'>(initialMode);
  const [timeframe, setTimeframe] = useState<string>('1D');
  const [adjustment, setAdjustment] = useState<'RAW' | 'ADJUSTED'>('ADJUSTED');
  const [activeOverlays, setActiveOverlays] = useState<string[]>(['SMA_20']);

  // Renko options
  const [brickPct, setBrickPct] = useState<string>('1');
  const [priceSource, setPriceSource] = useState<'CLOSE' | 'HIGH_LOW'>('CLOSE');
  const [reversalBricks, setReversalBricks] = useState<number>(2);

  // History paging
  const [historyBars, setHistoryBars] = useState<number>(250);

  // State
  const [bundle, setBundle] = useState<ChartBundleResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Saved views
  const [savedViews, setSavedViews] = useState<SavedView[]>([]);
  const [selectedViewId, setSelectedViewId] = useState<string>('');
  const [newViewName, setNewViewName] = useState<string>('');
  const [savingView, setSavingView] = useState<boolean>(false);

  // Instrument list for selector if none provided
  const [instruments, setInstruments] = useState<Array<{ id: string; symbol: string; name: string }>>([]);

  // Fetch instruments on load
  useEffect(() => {
    if (initialInstrumentId) {
      setInstrumentId(initialInstrumentId);
    }
  }, [initialInstrumentId]);

  useEffect(() => {
    if (initialMode) {
      setMode(initialMode);
    }
  }, [initialMode]);

  useEffect(() => {
    void (async () => {
      try {
        const res = await api.request<{
          instruments?: Array<{ id: string; symbol: string; name: string }>;
          data?: Array<{ id: string; symbol: string; name: string }>;
          items?: Array<{ id: string; symbol: string; name: string }>;
        }>('GET', '/instruments?limit=50');
        const list = res.instruments ?? res.data ?? res.items ?? [];
        setInstruments(list);
        if (!instrumentId && list.length > 0) {
          setInstrumentId(list[0]!.id);
        } else if (instrumentId && list.length > 0) {
          const matched = list.find(
            (i) => i.id === instrumentId || i.symbol.toUpperCase() === instrumentId.toUpperCase(),
          );
          if (matched && matched.id !== instrumentId) {
            setInstrumentId(matched.id);
          }
        }
      } catch {
        // fallback
      }
    })();
  }, [api, instrumentId]);

  // Keyboard shortcuts (1=15m, 2=60m, 3=1D, 4=1W, c=Candle, r=Renko)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.key === '1') setTimeframe('15m');
      else if (e.key === '2') setTimeframe('60m');
      else if (e.key === '3') setTimeframe('1D');
      else if (e.key === '4') setTimeframe('1W');
      else if (e.key.toLowerCase() === 'c') setMode('CANDLE');
      else if (e.key.toLowerCase() === 'r') setMode('RENKO');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Fetch saved views
  const loadSavedViews = useCallback(async () => {
    try {
      const res = await api.request<{ views: SavedView[] }>('GET', '/saved-views?kind=CHART');
      setSavedViews(res.views);
    } catch {
      // ignore
    }
  }, [api]);

  useEffect(() => {
    void loadSavedViews();
  }, [loadSavedViews]);

  // Fetch chart bundle
  const loadChartData = useCallback(async () => {
    if (!instrumentId) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('timeframe', timeframe);
      params.set('adjustment', adjustment);

      const apiOverlays = activeOverlays.filter((o) => o !== 'FIBONACCI');
      if (apiOverlays.length > 0 && adjustment !== 'RAW') {
        params.set('indicators', apiOverlays.join(','));
      }

      if (mode === 'RENKO') {
        params.set('renkoBrickPct', brickPct);
        params.set('renkoPriceSource', priceSource);
        params.set('renkoReversalBricks', String(reversalBricks));
      }

      params.set('limit', String(historyBars));

      const data = await api.request<ChartBundleResponse>(
        'GET',
        `/charts/${instrumentId}?${params.toString()}`,
      );
      setBundle(data);
    } catch (err: unknown) {
      const e = err as { detail?: string; message?: string };
      setError(e.detail ?? e.message ?? 'Failed to load chart data');
    } finally {
      setLoading(false);
    }
  }, [
    api,
    instrumentId,
    timeframe,
    adjustment,
    activeOverlays,
    mode,
    brickPct,
    priceSource,
    reversalBricks,
    historyBars,
  ]);

  useEffect(() => {
    void loadChartData();
  }, [loadChartData]);

  // Toggle overlay
  const toggleOverlay = (code: string) => {
    if (activeOverlays.includes(code)) {
      setActiveOverlays(activeOverlays.filter((c) => c !== code));
    } else {
      if (activeOverlays.length >= 8) {
        alert('Maximum 8 overlays allowed');
        return;
      }
      if (adjustment === 'RAW') {
        setAdjustment('ADJUSTED');
      }
      setActiveOverlays([...activeOverlays, code]);
    }
  };

  // Switch adjustment
  const handleAdjustmentChange = (nextAdj: 'RAW' | 'ADJUSTED') => {
    if (nextAdj === 'RAW' && activeOverlays.length > 0) {
      if (
        window.confirm(
          'Requesting RAW prices cannot be combined with indicators (D-05-15). Clear overlays to proceed with RAW?',
        )
      ) {
        setActiveOverlays([]);
        setAdjustment('RAW');
      }
      return;
    }
    setAdjustment(nextAdj);
  };

  // Load older history
  const handleLoadOlder = () => {
    setHistoryBars((prev) => Math.min(2000, prev + 250));
  };

  // Export CSV (D-05-12)
  const handleExportCsv = async () => {
    if (!instrumentId) return;
    try {
      const url = `/api/v1/charts/${instrumentId}/export?timeframe=${timeframe}`;
      window.open(url, '_blank');
    } catch {
      alert('Failed to export CSV');
    }
  };

  // Apply saved view
  const handleSelectView = (viewId: string) => {
    setSelectedViewId(viewId);
    const view = savedViews.find((v) => v.id === viewId);
    if (!view) return;
    const cfg = view.config;
    if (cfg.timeframe) setTimeframe(cfg.timeframe);
    if (cfg.adjustment) setAdjustment(cfg.adjustment);
    if (cfg.indicators) setActiveOverlays(cfg.indicators);
    if (cfg.mode) setMode(cfg.mode);
    if (cfg.renko) {
      if (cfg.renko.brickPct) setBrickPct(cfg.renko.brickPct);
      if (cfg.renko.priceSource) setPriceSource(cfg.renko.priceSource);
      if (cfg.renko.reversalBricks) setReversalBricks(cfg.renko.reversalBricks);
    }
  };

  // Save current view
  const handleSaveView = async () => {
    if (!newViewName.trim()) {
      alert('Please enter a name for the view');
      return;
    }
    setSavingView(true);
    try {
      await api.request('POST', '/saved-views', {
        kind: 'CHART',
        name: newViewName.trim(),
        config: {
          timeframe,
          adjustment,
          indicators: activeOverlays,
          mode,
          renko: {
            brickPct,
            priceSource,
            reversalBricks,
          },
        },
        isShared: false,
      });
      setNewViewName('');
      await loadSavedViews();
      alert('View saved successfully');
    } catch (err: unknown) {
      const e = err as { detail?: string; message?: string };
      alert(`Error saving view: ${e.detail ?? e.message}`);
    } finally {
      setSavingView(false);
    }
  };

  // Delete saved view
  const handleDeleteView = async () => {
    if (!selectedViewId) return;
    if (!window.confirm('Delete this saved view?')) return;
    try {
      await api.request('DELETE', `/saved-views/${selectedViewId}`);
      setSelectedViewId('');
      await loadSavedViews();
    } catch {
      alert('Failed to delete view');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* 1. Header Toolbar */}
      <div
        className="ts-card"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '12px 16px',
          gap: 16,
          backgroundColor: 'var(--ts-bg-surface)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          {instruments.length > 0 && (
            <select
              data-testid="instrument-select"
              value={instrumentId}
              onChange={(e) => setInstrumentId(e.target.value)}
              className="ts-select"
              style={{ width: 240, fontWeight: 550 }}
            >
              {instruments.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.symbol} — {i.name}
                </option>
              ))}
            </select>
          )}

          {bundle && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', fontSize: 13 }}>
              <div>
                <span style={{ fontWeight: 600, color: 'var(--ts-text-primary)' }}>
                  {bundle.instrument.name}
                </span>
                <span className="ts-badge ts-badge-neutral" style={{ marginLeft: 6 }}>
                  {bundle.instrument.exchangeCode}
                </span>
                {bundle.corporateActions && bundle.corporateActions.length > 0 && (
                  <span className="ts-badge ts-badge-warning" style={{ marginLeft: 6 }}>
                    {bundle.corporateActions.length} Corp Action
                    {bundle.corporateActions.length > 1 ? 's' : ''}
                  </span>
                )}
              </div>
              {bundle.statistics52w && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    color: 'var(--ts-text-secondary)',
                    fontSize: 12,
                  }}
                >
                  <span>
                    52W H:{' '}
                    <strong className="tabular-nums" style={{ color: 'var(--ts-bullish)' }}>
                      {bundle.statistics52w.high252}
                    </strong>
                  </span>
                  <span>
                    52W L:{' '}
                    <strong className="tabular-nums" style={{ color: 'var(--ts-bearish)' }}>
                      {bundle.statistics52w.low252}
                    </strong>
                  </span>
                  <span>
                    Close:{' '}
                    <strong className="tabular-nums" style={{ color: 'var(--ts-text-primary)' }}>
                      {bundle.statistics52w.close}
                    </strong>
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* View Mode (Candle vs Renko) */}
        <div className="ts-tab-bar">
          <button
            type="button"
            data-testid="mode-candle"
            onClick={() => setMode('CANDLE')}
            className={`ts-tab-item ${mode === 'CANDLE' ? 'ts-tab-item-active' : ''}`}
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          >
            <IconChart size={14} />
            <span>Candlestick</span>
          </button>
          <button
            type="button"
            data-testid="mode-renko"
            onClick={() => setMode('RENKO')}
            className={`ts-tab-item ${mode === 'RENKO' ? 'ts-tab-item-active' : ''}`}
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          >
            <IconRenko size={14} />
            <span>Renko</span>
          </button>
        </div>
      </div>

      {/* Snapshot KPI Indicators Strip */}
      {bundle?.snapshot && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
            gap: 10,
          }}
        >
          {bundle.snapshot.rsi14 && (
            <div className="ts-metric-card" style={{ padding: '10px 14px' }}>
              <div className="ts-metric-label">RSI (14)</div>
              <div
                className="ts-metric-value"
                style={{
                  fontSize: 18,
                  color:
                    Number(bundle.snapshot.rsi14) >= 70
                      ? 'var(--ts-bearish)'
                      : Number(bundle.snapshot.rsi14) <= 30
                        ? 'var(--ts-bullish)'
                        : 'var(--ts-primary)',
                }}
              >
                {Number(bundle.snapshot.rsi14).toFixed(2)}
              </div>
            </div>
          )}
          {bundle.snapshot.adx14 && (
            <div className="ts-metric-card" style={{ padding: '10px 14px' }}>
              <div className="ts-metric-label">ADX (14) Strength</div>
              <div className="ts-metric-value" style={{ fontSize: 18, color: 'var(--ts-text-primary)' }}>
                {Number(bundle.snapshot.adx14).toFixed(2)}
              </div>
            </div>
          )}
          {bundle.snapshot.atr14 && (
            <div className="ts-metric-card" style={{ padding: '10px 14px' }}>
              <div className="ts-metric-label">ATR (14) Range</div>
              <div className="ts-metric-value" style={{ fontSize: 18, color: 'var(--ts-warning)' }}>
                {Number(bundle.snapshot.atr14).toFixed(2)}
              </div>
            </div>
          )}
          {bundle.snapshot.pctFromHigh252 && (
            <div className="ts-metric-card" style={{ padding: '10px 14px' }}>
              <div className="ts-metric-label">% From 52W High</div>
              <div
                className="ts-metric-value"
                style={{
                  fontSize: 18,
                  color:
                    Number(bundle.snapshot.pctFromHigh252) < 0 ? 'var(--ts-bearish)' : 'var(--ts-bullish)',
                }}
              >
                {Number(bundle.snapshot.pctFromHigh252).toFixed(2)}%
              </div>
            </div>
          )}
        </div>
      )}

      {/* 2. Controls & Timeframe bar */}
      <div
        className="ts-card"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 14,
          padding: '10px 16px',
          backgroundColor: 'var(--ts-bg-surface)',
          fontSize: 13,
        }}
      >
        {/* Timeframes */}
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              data-testid={`timeframe-${tf}`}
              onClick={() => setTimeframe(tf)}
              className="ts-btn ts-btn-sm"
              style={{
                padding: '4px 8px',
                minWidth: 36,
                backgroundColor: timeframe === tf ? 'var(--ts-primary)' : 'var(--ts-bg-input)',
                color: timeframe === tf ? 'var(--ts-primary-fg)' : 'var(--ts-text-secondary)',
                borderColor: timeframe === tf ? 'var(--ts-primary)' : 'var(--ts-border-subtle)',
                fontWeight: timeframe === tf ? 600 : 500,
              }}
            >
              {tf}
            </button>
          ))}
        </div>

        <div style={{ height: 20, width: 1, backgroundColor: 'var(--ts-border-subtle)' }} />

        {/* Adjustment */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ color: 'var(--ts-text-secondary)', fontSize: 12 }}>Adj:</span>
          <select
            data-testid="adjustment-select"
            value={adjustment}
            onChange={(e) => handleAdjustmentChange(e.target.value as 'RAW' | 'ADJUSTED')}
            className="ts-select"
            style={{ width: 120, padding: '4px 26px 4px 8px', fontSize: 12 }}
          >
            <option value="ADJUSTED">ADJUSTED</option>
            <option value="RAW">RAW</option>
          </select>
        </div>

        {/* Renko Controls */}
        {mode === 'RENKO' && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              backgroundColor: 'var(--ts-bg-input)',
              padding: '4px 10px',
              borderRadius: 'var(--ts-radius-md)',
              border: '1px solid var(--ts-border-subtle)',
            }}
          >
            <span style={{ color: 'var(--ts-text-secondary)', fontSize: 12 }}>Brick %:</span>
            <select
              data-testid="renko-brick-pct"
              value={brickPct}
              onChange={(e) => setBrickPct(e.target.value)}
              className="ts-select"
              style={{ width: 85, padding: '3px 24px 3px 6px', fontSize: 12 }}
            >
              {RENKO_BRICK_PCTS.map((pct) => (
                <option key={pct} value={pct}>
                  {pct}%
                </option>
              ))}
            </select>

            <span style={{ color: 'var(--ts-text-secondary)', fontSize: 12 }}>Source:</span>
            <select
              data-testid="renko-price-source"
              value={priceSource}
              onChange={(e) => setPriceSource(e.target.value as 'CLOSE' | 'HIGH_LOW')}
              className="ts-select"
              style={{ width: 105, padding: '3px 24px 3px 6px', fontSize: 12 }}
            >
              <option value="CLOSE">CLOSE</option>
              <option value="HIGH_LOW">HIGH_LOW</option>
            </select>

            <span style={{ color: 'var(--ts-text-secondary)', fontSize: 12 }}>Reversal:</span>
            <select
              data-testid="renko-reversal-bricks"
              value={reversalBricks}
              onChange={(e) => setReversalBricks(Number(e.target.value))}
              className="ts-select"
              style={{ width: 70, padding: '3px 24px 3px 6px', fontSize: 12 }}
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* History and Actions */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto' }}>
          <button
            type="button"
            data-testid="load-older-btn"
            onClick={handleLoadOlder}
            className="ts-btn ts-btn-secondary ts-btn-sm"
          >
            Load Older ({historyBars} bars)
          </button>

          <button
            type="button"
            data-testid="export-csv-btn"
            onClick={handleExportCsv}
            className="ts-btn ts-btn-secondary ts-btn-sm"
          >
            Export CSV
          </button>
        </div>
      </div>

      {/* 3. Overlays Toolbar */}
      {mode === 'CANDLE' && (
        <div
          className="ts-card"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 12,
            padding: '8px 16px',
            fontSize: 12,
            backgroundColor: 'var(--ts-bg-surface)',
          }}
        >
          <span style={{ fontWeight: 600, color: 'var(--ts-text-secondary)' }}>Overlays:</span>
          {AVAILABLE_OVERLAYS.map((ov) => {
            const isChecked = activeOverlays.includes(ov.code);
            return (
              <label
                key={ov.code}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  cursor: 'pointer',
                  padding: '3px 8px',
                  borderRadius: 'var(--ts-radius-sm)',
                  backgroundColor: isChecked ? 'var(--ts-primary-bg)' : 'transparent',
                  border: isChecked ? '1px solid var(--ts-primary-border)' : '1px solid transparent',
                  transition: 'all var(--ts-transition-fast)',
                }}
              >
                <input
                  type="checkbox"
                  data-testid={`overlay-checkbox-${ov.code}`}
                  checked={isChecked}
                  onChange={() => toggleOverlay(ov.code)}
                  style={{ accentColor: 'var(--ts-primary)' }}
                />
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    backgroundColor: ov.color,
                  }}
                />
                <span
                  style={{
                    color: isChecked ? 'var(--ts-text-primary)' : 'var(--ts-text-secondary)',
                    fontWeight: isChecked ? 600 : 400,
                  }}
                >
                  {ov.label}
                </span>
              </label>
            );
          })}
        </div>
      )}

      {mode === 'RENKO' && (
        <div
          className="ts-card"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '8px 16px',
            fontSize: 12,
            backgroundColor: 'var(--ts-bg-surface)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontWeight: 600, color: 'var(--ts-text-primary)' }}>Renko engine (04 §6):</span>
            <span style={{ color: 'var(--ts-text-secondary)', fontSize: 11 }}>
              Fixed {brickPct}% box sizing with {reversalBricks}-brick trend reversal gate
            </span>
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 11,
              color: 'var(--ts-text-muted)',
            }}
          >
            <span>Source: {priceSource}</span>
            <span>•</span>
            <span>Total Bricks: {bundle?.renko?.bricks.length ?? 0}</span>
          </div>
        </div>
      )}

      {/* 4. Saved Views Bar */}
      <div
        className="ts-card"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 10,
          padding: '8px 16px',
          fontSize: 12,
          backgroundColor: 'var(--ts-bg-surface)',
        }}
      >
        <span style={{ fontWeight: 600, color: 'var(--ts-text-secondary)' }}>Saved Views:</span>
        <select
          data-testid="saved-views-select"
          value={selectedViewId}
          onChange={(e) => handleSelectView(e.target.value)}
          className="ts-select"
          style={{ width: 160, padding: '4px 26px 4px 8px', fontSize: 12 }}
        >
          <option value="">Default View</option>
          {savedViews.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>

        {selectedViewId && (
          <button
            type="button"
            data-testid="delete-view-btn"
            onClick={handleDeleteView}
            className="ts-btn ts-btn-danger ts-btn-sm"
          >
            Delete
          </button>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
          <input
            type="text"
            placeholder="New view name"
            data-testid="new-view-name-input"
            value={newViewName}
            onChange={(e) => setNewViewName(e.target.value)}
            className="ts-input"
            style={{ width: 160, padding: '4px 8px', fontSize: 12 }}
          />
          <button
            type="button"
            data-testid="save-view-btn"
            disabled={savingView}
            onClick={handleSaveView}
            className="ts-btn ts-btn-secondary ts-btn-sm"
          >
            {savingView ? 'Saving...' : 'Save View'}
          </button>
        </div>
      </div>

      {/* 5. Error banner */}
      {error && (
        <div data-testid="chart-error" className="ts-alert ts-alert-error" role="alert">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            style={{ flexShrink: 0 }}
          >
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          <div>{error}</div>
        </div>
      )}

      {/* 6. Chart Canvas */}
      {loading && !bundle && (
        <div
          className="ts-card"
          style={{
            height: 550,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexDirection: 'column',
            gap: 12,
            color: 'var(--ts-text-secondary)',
          }}
        >
          <div className="ts-live-dot" />
          <span>Loading chart series data…</span>
        </div>
      )}

      {bundle && (
        <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <PriceChart
              bars={bundle.bars}
              indicators={bundle.indicators}
              renkoBricks={bundle.renko?.bricks ?? []}
              mode={mode}
              activeOverlays={activeOverlays}
              height={550}
            />
          </div>
        </div>
      )}
    </div>
  );
};
