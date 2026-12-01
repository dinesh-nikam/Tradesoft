import { useCallback, useEffect, useState, useMemo } from 'react';
import { problemMessage, type Api } from '../../lib/api.ts';
import { IconSearch, IconChart, IconRenko } from '../../components/icons.tsx';
import { Heatmap } from './Heatmap.tsx';

export interface Exchange {
  id: string;
  code: string;
  name: string;
  timezone: string;
}

export interface Instrument {
  id: string;
  exchangeId: string;
  exchangeCode: string;
  symbol: string;
  series: string;
  name: string;
  instrumentType: string;
  assetClass: string;
  tickSize: string;
  status: string;
}

interface InstrumentsResponse {
  data: Instrument[];
}

interface ExchangesResponse {
  data: Exchange[];
}

export interface MarketsProps {
  api: Api;
  onOpenChart?: (id: string, mode: 'CANDLE' | 'RENKO') => void;
  onNavigate?: (path: string) => void;
}

type SortField = 'symbol' | 'name' | 'exchangeCode' | 'instrumentType' | 'status';
type SortOrder = 'asc' | 'desc';

export function Markets({ api, onOpenChart, onNavigate }: MarketsProps) {
  const [marketView, setMarketView] = useState<'table' | 'heatmap'>('table');
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [selectedExchange, setSelectedExchange] = useState<string>('');
  const [selectedType, setSelectedType] = useState<string>('ALL');
  const [query, setQuery] = useState('');
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sortField, setSortField] = useState<SortField>('symbol');
  const [sortOrder, setSortOrder] = useState<SortOrder>('asc');
  const [copiedSymbol, setCopiedSymbol] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const res = await api.request<ExchangesResponse>('GET', '/exchanges');
        setExchanges(res.data ?? []);
      } catch (err) {
        setError(problemMessage(err, 'Failed to load exchanges'));
      }
    })();
  }, [api]);

  const fetchInstruments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (query.trim().length >= 2) params.set('q', query.trim());
      if (selectedExchange) params.set('exchangeId', selectedExchange);
      params.set('status', 'ACTIVE');
      params.set('limit', '100');

      const queryString = params.toString() ? `?${params.toString()}` : '';
      const res = await api.request<InstrumentsResponse>('GET', `/instruments${queryString}`);
      setInstruments(res.data ?? []);
    } catch (err) {
      setError(problemMessage(err, 'Failed to load instruments'));
    } finally {
      setLoading(false);
    }
  }, [api, query, selectedExchange]);

  useEffect(() => {
    void fetchInstruments();
  }, [fetchInstruments]);

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortOrder('asc');
    }
  };

  const copyToClipboard = (symbol: string) => {
    navigator.clipboard?.writeText(symbol);
    setCopiedSymbol(symbol);
    setTimeout(() => setCopiedSymbol(null), 1500);
  };

  const filteredAndSorted = useMemo(() => {
    let result = [...instruments];

    if (selectedType !== 'ALL') {
      result = result.filter((i) => i.instrumentType.toUpperCase() === selectedType.toUpperCase());
    }

    result.sort((a, b) => {
      const valA = (a[sortField] ?? '').toString().toLowerCase();
      const valB = (b[sortField] ?? '').toString().toLowerCase();
      if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
      if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
      return 0;
    });

    return result;
  }, [instruments, selectedType, sortField, sortOrder]);

  const instrumentTypes = useMemo(() => {
    const types = new Set(instruments.map((i) => i.instrumentType));
    return ['ALL', ...Array.from(types)];
  }, [instruments]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Workspace Header & Stats */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 14,
        }}
      >
        <div>
          <h2 className="ts-page-title" style={{ marginBottom: 4 }}>
            Markets & Instruments
          </h2>
          <p style={{ color: 'var(--ts-text-secondary)', fontSize: 13, margin: 0 }}>
            Browse traded instruments across exchanges, view details, and open chart or Renko views.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div className="ts-tab-bar">
            <button
              type="button"
              className={`ts-tab-item ${marketView === 'table' ? 'ts-tab-item-active' : ''}`}
              onClick={() => setMarketView('table')}
            >
              Securities List
            </button>
            <button
              type="button"
              className={`ts-tab-item ${marketView === 'heatmap' ? 'ts-tab-item-active' : ''}`}
              onClick={() => setMarketView('heatmap')}
            >
              Market Treemap &amp; Heatmap
            </button>
          </div>

          <div className="ts-metric-card" style={{ padding: '6px 14px' }}>
            <span className="ts-label-tech" style={{ color: 'var(--ts-text-tertiary)' }}>
              Securities
            </span>
            <span className="tabular-nums" style={{ fontSize: 16, color: 'var(--ts-primary)' }}>
              {instruments.length}
            </span>
          </div>
          <div className="ts-metric-card" style={{ padding: '6px 14px' }}>
            <span className="ts-label-tech" style={{ color: 'var(--ts-text-tertiary)' }}>
              Exchanges
            </span>
            <span className="tabular-nums" style={{ fontSize: 16, color: 'var(--ts-text-primary)' }}>
              {exchanges.length}
            </span>
          </div>
        </div>
      </div>

      {error && (
        <div className="ts-alert ts-alert-error" role="alert">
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

      {marketView === 'heatmap' ? (
        <Heatmap
          api={api}
          onOpenChart={(instrumentId, mode) => {
            if (onOpenChart) {
              onOpenChart(instrumentId, mode);
            } else if (onNavigate) {
              onNavigate(
                mode === 'RENKO'
                  ? `/renko?instrumentId=${instrumentId}`
                  : `/charts?instrumentId=${instrumentId}`,
              );
            }
          }}
        />
      ) : (
        <>
          {/* Filter and Search Bar */}
          <div
            className="ts-card"
            style={{
              padding: '14px 18px',
              display: 'flex',
              gap: 16,
              alignItems: 'center',
              flexWrap: 'wrap',
              backgroundColor: 'var(--ts-bg-surface)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label className="ts-label" style={{ margin: 0, whiteSpace: 'nowrap' }}>
                Exchange:
              </label>
              <select
                value={selectedExchange}
                onChange={(e) => setSelectedExchange(e.target.value)}
                className="ts-select"
                style={{ width: 180 }}
              >
                <option value="">All Exchanges</option>
                {exchanges.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.code} - {ex.name}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 260 }}>
              <label className="ts-label" style={{ margin: 0, whiteSpace: 'nowrap' }}>
                Search:
              </label>
              <div style={{ position: 'relative', width: '100%' }}>
                <span
                  style={{
                    position: 'absolute',
                    left: 10,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    color: 'var(--ts-text-muted)',
                    display: 'flex',
                  }}
                >
                  <IconSearch size={14} />
                </span>
                <input
                  type="text"
                  placeholder="Symbol or name (min 2 chars)..."
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void fetchInstruments();
                  }}
                  className="ts-input"
                  style={{ paddingLeft: 32 }}
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() => void fetchInstruments()}
              className="ts-btn ts-btn-primary"
              disabled={loading}
            >
              {loading ? 'Searching...' : 'Search'}
            </button>
          </div>

          {/* Quick Category Chips */}
          {instrumentTypes.length > 2 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: 'var(--ts-text-tertiary)', marginRight: 4 }}>
                Filter Type:
              </span>
              {instrumentTypes.map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => setSelectedType(type)}
                  className={`ts-tab-item ${selectedType === type ? 'ts-tab-item-active' : ''}`}
                  style={{
                    borderRadius: 'var(--ts-radius-full)',
                    padding: '3px 12px',
                    fontSize: 11,
                    border:
                      selectedType === type
                        ? '1px solid var(--ts-primary)'
                        : '1px solid var(--ts-border-subtle)',
                  }}
                >
                  {type}
                </button>
              ))}
            </div>
          )}

          {/* Instruments Table */}
          <div className="ts-table-container">
            <table className="ts-table">
              <thead>
                <tr>
                  <th onClick={() => handleSort('symbol')} style={{ cursor: 'pointer' }}>
                    Symbol {sortField === 'symbol' ? (sortOrder === 'asc' ? '↑' : '↓') : ''}
                  </th>
                  <th onClick={() => handleSort('name')} style={{ cursor: 'pointer' }}>
                    Name {sortField === 'name' ? (sortOrder === 'asc' ? '↑' : '↓') : ''}
                  </th>
                  <th onClick={() => handleSort('exchangeCode')} style={{ cursor: 'pointer' }}>
                    Exchange {sortField === 'exchangeCode' ? (sortOrder === 'asc' ? '↑' : '↓') : ''}
                  </th>
                  <th onClick={() => handleSort('instrumentType')} style={{ cursor: 'pointer' }}>
                    Type {sortField === 'instrumentType' ? (sortOrder === 'asc' ? '↑' : '↓') : ''}
                  </th>
                  <th>Asset Class</th>
                  <th onClick={() => handleSort('status')} style={{ cursor: 'pointer' }}>
                    Status {sortField === 'status' ? (sortOrder === 'asc' ? '↑' : '↓') : ''}
                  </th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredAndSorted.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      style={{ padding: 40, textAlign: 'center', color: 'var(--ts-text-tertiary)' }}
                    >
                      {loading ? 'Loading instruments…' : 'No instruments found matching your criteria.'}
                    </td>
                  </tr>
                ) : (
                  filteredAndSorted.map((inst) => (
                    <tr key={inst.id}>
                      <td>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <span
                            className="tabular-nums"
                            style={{
                              fontWeight: 550,
                              color: 'var(--ts-primary)',
                              backgroundColor: 'var(--ts-primary-bg)',
                              padding: '3px 8px',
                              borderRadius: 'var(--ts-radius-sm)',
                              border: '1px solid var(--ts-primary-border)',
                            }}
                          >
                            {inst.symbol}
                          </span>
                          <button
                            type="button"
                            onClick={() => copyToClipboard(inst.symbol)}
                            title="Copy Symbol"
                            style={{
                              background: 'none',
                              border: 'none',
                              color:
                                copiedSymbol === inst.symbol
                                  ? 'var(--ts-bullish)'
                                  : 'var(--ts-text-tertiary)',
                              cursor: 'pointer',
                              padding: 2,
                              fontSize: 11,
                            }}
                          >
                            {copiedSymbol === inst.symbol ? '✓' : '⧉'}
                          </button>
                        </div>
                      </td>
                      <td style={{ fontWeight: 500, color: 'var(--ts-text-primary)' }}>{inst.name}</td>
                      <td>
                        <span className="ts-badge ts-badge-neutral">{inst.exchangeCode}</span>
                      </td>
                      <td style={{ color: 'var(--ts-text-secondary)', fontSize: 12 }}>
                        {inst.instrumentType}
                      </td>
                      <td style={{ color: 'var(--ts-text-secondary)', fontSize: 12 }}>{inst.assetClass}</td>
                      <td>
                        <span
                          className={`ts-badge ${
                            inst.status === 'ACTIVE' ? 'ts-badge-success' : 'ts-badge-danger'
                          }`}
                        >
                          {inst.status}
                        </span>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: 6, justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            onClick={() => {
                              if (onOpenChart) onOpenChart(inst.id, 'CANDLE');
                              else if (onNavigate) onNavigate(`/charts?instrumentId=${inst.id}`);
                            }}
                            className="ts-btn ts-btn-secondary ts-btn-sm"
                            title={`Open Candlestick Chart for ${inst.symbol}`}
                          >
                            <IconChart size={14} style={{ color: 'var(--ts-primary)' }} />
                            <span>Chart</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (onOpenChart) onOpenChart(inst.id, 'RENKO');
                              else if (onNavigate) onNavigate(`/renko?instrumentId=${inst.id}`);
                            }}
                            className="ts-btn ts-btn-secondary ts-btn-sm"
                            title={`Open Renko Chart for ${inst.symbol}`}
                          >
                            <IconRenko size={14} style={{ color: 'var(--ts-warning)' }} />
                            <span>Renko</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
