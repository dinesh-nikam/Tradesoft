import { useCallback, useEffect, useRef, useState } from 'react';
import { PriceChart, type ChartMarkerData } from '../chart/PriceChart.tsx';
import type { ChartBarData } from '../chart/types.ts';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';

interface BrokerImportResult {
  batchId: string;
  brokerCode: string | null;
  acceptedRows: number;
  rejectedRows: number;
  matchedTrades: number;
  errors: string[];
}

interface PortfolioExposureRow {
  sector: string;
  exposure: string;
  pct: string;
}

interface PortfolioStrategyRow {
  strategy: string;
  exposure: string;
  pct: string;
}

interface PositionSizeBucket {
  bucket: string;
  count: number;
}

interface PortfolioRisk {
  totalExposure: string;
  topConcentrationPct: string;
  maxSinglePositionPct: string;
  sectorExposure: PortfolioExposureRow[];
  strategyExposure: PortfolioStrategyRow[];
  positionSizeBuckets: PositionSizeBucket[];
  drawdown: { maxDrawdown: string; maxDrawdownPct: string };
  positionCount: number;
}

interface PnlDay {
  date: string;
  pnl: string;
  tradeCount: number;
}

interface CompletedTrade {
  id: string;
  instrument_symbol: string;
  side: string;
  quantity: string;
  entry_price: string;
  exit_price: string;
  entry_timestamp: string;
  exit_timestamp: string;
  net_pnl: string;
  setup_code: string | null;
  mfe?: string | null;
  mae?: string | null;
  exit_efficiency?: string | null;
}

/** The journal chart endpoint echoes the trade row, chart data and journal notes together. */
interface JournalChartTrade {
  id?: string;
  instrument_symbol?: string;
  instrumentSymbol?: string;
  side?: string;
  entry_price?: string;
  entryPrice?: string;
  exit_price?: string;
  exitPrice?: string;
  entry_timestamp?: string;
  entryTimestamp?: string;
  exit_timestamp?: string;
  exitTimestamp?: string;
  net_pnl?: string;
  netPnl?: string;
}

interface JournalChartEntry {
  id?: string;
  entryTimestamp?: string | null;
  thesis?: string | null;
  entryReasoning?: string | null;
  riskPlan?: string | null;
  exitReasoning?: string | null;
  postTradeReview?: string | null;
  tags?: string[] | null;
}

interface JournalChartResponse {
  trade: JournalChartTrade | null;
  bars: ChartBarData[];
  markers: ChartMarkerData[];
  journalEntries: JournalChartEntry[];
}

type Confidence = 'LOW' | 'MODERATE' | 'HIGH';

interface BehavioralFlag {
  code: string;
  title: string;
  evidence: string;
  occurrences: number;
  confidence: Confidence;
}

interface SetupAnalytics {
  setupCode: string;
  tradeCount: number;
  winRate: string;
  expectancy: string;
  avgR: string | null;
}

interface AuditReport {
  flags: BehavioralFlag[];
  setups: SetupAnalytics[];
}

interface EdgeAuditRow {
  id: string;
  trade_count: number;
  win_count: number;
  loss_count: number;
  win_rate: string | null;
  avg_win: string | null;
  avg_loss: string | null;
  expectancy: string | null;
  profit_factor: string | null;
  payoff_ratio: string | null;
  max_drawdown: string | null;
  avg_r: string | null;
  consecutive_losses: number | null;
  consecutive_wins?: number | null;
  recovery_factor: string | null;
  confidence_level: Confidence;
  calculation_version: string;
  computed_at: string;
  report_json: AuditReport & {
    riskAdjusted?: { sharpeRatio: string | null; sortinoRatio: string | null; calmarRatio: string | null };
    statisticalSignificance?: string;
    expectancyCI?: { lower: string; upper: string } | null;
    avgTradeQuality?: string | null;
    dataQuality?: {
      dataCompleteness: string;
      warnings: string[];
      distinctTradingDays: number;
      setupsClassified: number;
      setupsUnclassified: number;
    };
  };
}

interface AnomalySummary {
  daysAnalysed: number;
  anomalyCount: number;
  medianPnl: string;
  mad: string;
  dispersionMethod: string;
}

interface AnomalyItem {
  date: string;
  pnl: string;
  robustScore: string;
  direction: string;
  reason: string;
}

interface AnomalySurface {
  summary: AnomalySummary;
  items: AnomalyItem[];
}

const EMPTY = '—';
const EMPTY_REPORT: AuditReport = { flags: [], setups: [] };

/** First non-empty wire string; decimals are never reformatted or converted here. */
function firstText(...values: Array<string | null | undefined>): string {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return EMPTY;
}

function JournalNotes({ entry }: { entry: JournalChartEntry }) {
  const notes = [
    { label: 'Thesis', value: entry.thesis ?? EMPTY },
    { label: 'Entry reasoning', value: entry.entryReasoning ?? EMPTY },
    { label: 'Risk plan', value: entry.riskPlan ?? EMPTY },
    { label: 'Exit reasoning', value: entry.exitReasoning ?? EMPTY },
    { label: 'Post-trade review', value: entry.postTradeReview ?? EMPTY },
  ];
  const tags = entry.tags ?? [];
  return (
    <article className="ts-metric-card" style={{ gap: 10, alignItems: 'stretch' }} aria-label="Journal entry">
      {entry.entryTimestamp && (
        <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
          {entry.entryTimestamp}
        </span>
      )}
      {notes.map((note) => (
        <div key={note.label}>
          <span className="ts-label-tech" style={{ color: 'var(--ts-text-secondary)' }}>
            {note.label}
          </span>
          <p
            style={{
              margin: '4px 0 0',
              fontSize: 13,
              lineHeight: 1.55,
              color: 'var(--ts-text-primary)',
              whiteSpace: 'pre-wrap',
            }}
          >
            {note.value}
          </p>
        </div>
      ))}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {tags.length === 0 ? (
          <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
            No tags
          </span>
        ) : (
          tags.map((tag) => (
            <span className="ts-badge ts-badge-neutral" key={tag}>
              {tag}
            </span>
          ))
        )}
      </div>
    </article>
  );
}

function PnlValue({ value }: { value: string }) {
  const negative = value.trim().startsWith('-');
  return (
    <span
      className="ts-num"
      style={{ color: negative ? 'var(--ts-bearish-text)' : 'var(--ts-bullish-text)' }}
    >
      {value}
    </span>
  );
}

function SideBadge({ side }: { side: string }) {
  const bullish = side === 'LONG' || side === 'BUY';
  return <span className={`ts-badge ${bullish ? 'ts-badge-success' : 'ts-badge-danger'}`}>{side}</span>;
}

function ConfidenceBadge({ level }: { level: Confidence }) {
  const variant =
    level === 'HIGH' ? 'ts-badge-success' : level === 'MODERATE' ? 'ts-badge-warning' : 'ts-badge-neutral';
  return <span className={`ts-badge ${variant}`}>{level}</span>;
}

function DirectionBadge({ direction }: { direction: string }) {
  const normalized = direction.trim().toUpperCase();
  const positive = ['UP', 'WIN', 'PROFIT', 'POSITIVE', 'BULLISH', 'SPIKE'].includes(normalized);
  const negative = ['DOWN', 'LOSS', 'NEGATIVE', 'BEARISH', 'DROP'].includes(normalized);
  const variant = positive ? 'ts-badge-success' : negative ? 'ts-badge-danger' : 'ts-badge-neutral';
  return (
    <span className={`ts-badge ${variant}`} aria-label={`Anomaly direction: ${direction}`}>
      {direction}
    </span>
  );
}

function CountMetric({ label, value }: { label: string; value: number | null }) {
  return (
    <dl className="ts-metric-card">
      <dt className="ts-metric-label">{label}</dt>
      <dd className="ts-metric-value">{value ?? EMPTY}</dd>
    </dl>
  );
}

function DecimalMetric({ label, value }: { label: string; value: string | null }) {
  const negative = value != null && value.trim().startsWith('-');
  return (
    <dl className="ts-metric-card">
      <dt className="ts-metric-label">{label}</dt>
      <dd className="ts-metric-value" style={negative ? { color: 'var(--ts-bearish-text)' } : undefined}>
        {value ?? EMPTY}
      </dd>
    </dl>
  );
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/** Wire decimal strings are copied verbatim; no numeric coercion is applied to money or scores. */
function readDecimalField(source: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return EMPTY;
}

function readCountField(source: Record<string, unknown>, ...keys: string[]): number {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return 0;
}

/** The engine carries deviation, not prose; derive the reason from its verbatim decimal strings. */
function anomalyReason(direction: string, deviation: string, score: string): string {
  const label = direction === EMPTY ? 'Robust score' : direction;
  if (deviation !== EMPTY) return `${label}: daily P&L deviates ${deviation} from the median`;
  if (score !== EMPTY) return `${label}: robust score ${score} exceeds the threshold`;
  return `${label}: outside the robust threshold`;
}

/** Accepts engine and snake_case wire spellings for the summary and item collections. */
function readAnomalySurface(value: unknown): AnomalySurface {
  const root = asRecord(value);
  const nestedSummary = asRecord(root.summary);
  const summary = Object.keys(nestedSummary).length > 0 ? nestedSummary : root;
  const rawItems = Array.isArray(root.items)
    ? root.items
    : Array.isArray(root.anomalies)
      ? root.anomalies
      : [];
  return {
    summary: {
      daysAnalysed: readCountField(summary, 'daysAnalysed', 'days_analysed', 'dayCount'),
      anomalyCount: readCountField(summary, 'anomalyCount', 'anomaly_count'),
      medianPnl: readDecimalField(summary, 'medianPnl', 'median_pnl', 'median'),
      mad: readDecimalField(summary, 'mad', 'MAD', 'dispersion', 'medianAbsoluteDeviation'),
      dispersionMethod: readDecimalField(summary, 'dispersionMethod', 'dispersion_method'),
    },
    items: rawItems.map((raw): AnomalyItem => {
      const item = asRecord(raw);
      const date = readDecimalField(item, 'date', 'tradeDate', 'trade_date');
      const pnl = readDecimalField(item, 'pnl', 'netPnl', 'net_pnl');
      const robustScore = readDecimalField(item, 'robustScore', 'robust_score', 'score');
      const direction = readDecimalField(item, 'direction');
      const deviation = readDecimalField(item, 'deviation');
      const wireReason = readDecimalField(item, 'reason', 'explanation');
      return {
        date,
        pnl,
        robustScore,
        direction,
        reason: wireReason !== EMPTY ? wireReason : anomalyReason(direction, deviation, robustScore),
      };
    }),
  };
}

function isConfidence(value: unknown): value is Confidence {
  return value === 'LOW' || value === 'MODERATE' || value === 'HIGH';
}

/** Older rows carry `{}` in report_json, and JSONB can arrive as a string depending on the transport. */
function readReport(value: unknown): AuditReport {
  let raw = value;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw) as unknown;
    } catch {
      raw = null;
    }
  }
  const root = asRecord(raw);
  const flags = Array.isArray(root.flags)
    ? root.flags.map((item): BehavioralFlag => {
        const r = asRecord(item);
        const fallback = typeof item === 'string' ? item : 'UNKNOWN';
        return {
          code: typeof r.code === 'string' ? r.code : fallback,
          title: typeof r.title === 'string' ? r.title : fallback,
          evidence: typeof r.evidence === 'string' ? r.evidence : EMPTY,
          occurrences: typeof r.occurrences === 'number' ? r.occurrences : 0,
          confidence: isConfidence(r.confidence) ? r.confidence : 'LOW',
        };
      })
    : [];
  const setups = Array.isArray(root.setups)
    ? root.setups.map((item): SetupAnalytics => {
        const r = asRecord(item);
        return {
          setupCode: typeof r.setupCode === 'string' ? r.setupCode : EMPTY,
          tradeCount: typeof r.tradeCount === 'number' ? r.tradeCount : 0,
          winRate: typeof r.winRate === 'string' ? r.winRate : EMPTY,
          expectancy: typeof r.expectancy === 'string' ? r.expectancy : EMPTY,
          avgR: typeof r.avgR === 'string' ? r.avgR : null,
        };
      })
    : [];
  return { flags, setups };
}

function formatComputedAt(value: string): string {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? value : `${new Date(ms).toISOString().replace('T', ' ').slice(0, 19)} UTC`;
}

export function Trades({ api }: { api: Api }) {
  const [csv, setCsv] = useState('');
  const [filename, setFilename] = useState('trades.csv');
  const [status, setStatus] = useState<string | null>(null);
  const [audit, setAudit] = useState<EdgeAuditRow | null>(null);
  const [auditLoading, setAuditLoading] = useState(true);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [brokerCsv, setBrokerCsv] = useState('');
  const [brokerFilename, setBrokerFilename] = useState('broker-trades.csv');
  const [brokerHint, setBrokerHint] = useState('');
  const [brokerResult, setBrokerResult] = useState<BrokerImportResult | null>(null);

  const [calendar, setCalendar] = useState<PnlDay[]>([]);
  const [trades, setTrades] = useState<CompletedTrade[]>([]);
  const [risk, setRisk] = useState<PortfolioRisk | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [riskError, setRiskError] = useState<string | null>(null);
  const [calendarLoading, setCalendarLoading] = useState(true);
  const [tradesLoading, setTradesLoading] = useState(true);
  const [riskLoading, setRiskLoading] = useState(true);
  const [anomalySurface, setAnomalySurface] = useState<AnomalySurface | null>(null);
  const [anomalyLoading, setAnomalyLoading] = useState(true);
  const [anomalyError, setAnomalyError] = useState<string | null>(null);

  const chartRequestRef = useRef(0);
  const [chartTradeId, setChartTradeId] = useState<string | null>(null);
  const [chartData, setChartData] = useState<JournalChartResponse | null>(null);
  const [chartLoading, setChartLoading] = useState(false);
  const [chartError, setChartError] = useState<string | null>(null);

  const report = audit ? readReport(audit.report_json) : EMPTY_REPORT;

  const loadCalendar = useCallback(async () => {
    setCalendarLoading(true);
    try {
      const res = await api.request<{ items: PnlDay[] }>('GET', '/trades/pnl-calendar');
      setCalendar(res.items);
    } catch (e) {
      setDataError(problemMessage(e, 'Failed to load P&L calendar'));
    } finally {
      setCalendarLoading(false);
    }
  }, [api]);

  const loadTrades = useCallback(async () => {
    setTradesLoading(true);
    try {
      const res = await api.request<{ items: CompletedTrade[] }>('GET', '/trades');
      setTrades(res.items);
    } catch (e) {
      setDataError(problemMessage(e, 'Failed to load completed trades'));
    } finally {
      setTradesLoading(false);
    }
  }, [api]);

  const loadRisk = useCallback(async () => {
    setRiskLoading(true);
    try {
      const res = await api.request<PortfolioRisk>('GET', '/portfolio/risk');
      setRisk(res);
      setRiskError(null);
    } catch (e) {
      setRiskError(problemMessage(e, 'Failed to load portfolio risk'));
    } finally {
      setRiskLoading(false);
    }
  }, [api]);

  const loadAnomalies = useCallback(async () => {
    setAnomalyLoading(true);
    try {
      const res = await api.request<unknown>('GET', '/anomalies');
      setAnomalySurface(readAnomalySurface(res));
      setAnomalyError(null);
    } catch (e) {
      setAnomalyError(problemMessage(e, 'Failed to load anomaly surface'));
    } finally {
      setAnomalyLoading(false);
    }
  }, [api]);

  const refreshData = useCallback(async () => {
    setDataError(null);
    await Promise.all([loadCalendar(), loadTrades(), loadRisk(), loadAnomalies()]);
  }, [loadCalendar, loadTrades, loadRisk, loadAnomalies]);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  const loadAudit = useCallback(async () => {
    setAuditLoading(true);
    try {
      const res = await api.request<{ item: EdgeAuditRow | null }>('GET', '/trades/audit/latest');
      setAudit(res.item);
      setAuditError(null);
    } catch (e) {
      setAuditError(problemMessage(e, 'Failed to load the latest edge audit'));
    } finally {
      setAuditLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  const handleChart = useCallback(
    async (trade: CompletedTrade) => {
      const requestId = ++chartRequestRef.current;
      setChartTradeId(trade.id);
      setChartData(null);
      setChartError(null);
      setChartLoading(true);
      try {
        const res = await api.request<JournalChartResponse>(
          'GET',
          `/journal/chart/${encodeURIComponent(trade.id)}`,
        );
        if (requestId !== chartRequestRef.current) return;
        setChartData(res);
      } catch (e) {
        if (requestId !== chartRequestRef.current) return;
        setChartError(problemMessage(e, 'Failed to load journal chart'));
      } finally {
        if (requestId === chartRequestRef.current) setChartLoading(false);
      }
    },
    [api],
  );

  function closeChart() {
    chartRequestRef.current += 1;
    setChartTradeId(null);
    setChartData(null);
    setChartError(null);
    setChartLoading(false);
  }

  async function handleImport() {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const res = await api.request<Record<string, unknown>>('POST', '/trades/import', {
        filename,
        csvContent: csv,
      });
      setStatus(
        `Imported: ${res.acceptedRows} accepted, ${res.rejectedRows} rejected, ${res.matchedTrades} matched.`,
      );
      await refreshData();
    } catch (e) {
      setError(problemMessage(e, 'Import failed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleBrokerImport() {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const hint = brokerHint.trim();
      const res = await api.request<BrokerImportResult>('POST', '/trades/import-broker', {
        filename: brokerFilename,
        csvContent: brokerCsv,
        ...(hint ? { brokerHint: hint } : {}),
      });
      setBrokerResult(res);
      setStatus(
        `Broker import: ${res.acceptedRows} accepted, ${res.rejectedRows} rejected, ` +
          `${res.matchedTrades} matched. Detected broker: ${res.brokerCode ?? 'unknown'}.`,
      );
      await refreshData();
    } catch (e) {
      setError(problemMessage(e, 'Broker import failed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleEnrich() {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const res = await api.request<{ updated: number }>('POST', '/trades/enrich-mfe');
      setStatus(`MFE enrichment complete: ${res.updated} trade(s) updated.`);
      await refreshData();
    } catch (e) {
      setError(problemMessage(e, 'MFE enrichment failed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleAudit() {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await api.request('POST', '/trades/audit', {});
      await loadAudit();
    } catch (e) {
      setError(problemMessage(e, 'Audit failed'));
    } finally {
      setBusy(false);
    }
  }

  const selectedTrade = trades.find((trade) => trade.id === chartTradeId) ?? null;
  const chartTrade = chartData?.trade ?? null;
  const chartSymbol =
    selectedTrade?.instrument_symbol ??
    firstText(chartTrade?.instrument_symbol, chartTrade?.instrumentSymbol);
  const chartBars: ChartBarData[] = Array.isArray(chartData?.bars) ? (chartData?.bars ?? []) : [];
  const chartMarkers: ChartMarkerData[] = Array.isArray(chartData?.markers) ? (chartData?.markers ?? []) : [];
  const journalEntries: JournalChartEntry[] = Array.isArray(chartData?.journalEntries)
    ? (chartData?.journalEntries ?? [])
    : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20, padding: 20 }}>
      <h2 className="ts-section-heading">Trade Audit</h2>

      {status && (
        <p className="ts-alert ts-alert-success" role="status" aria-live="polite">
          {status}
        </p>
      )}
      {error && (
        <p className="ts-alert ts-alert-error" role="alert">
          {error}
        </p>
      )}
      {dataError && (
        <p className="ts-alert ts-alert-error" role="alert">
          {dataError}
        </p>
      )}

      <section className="ts-card" aria-labelledby="trades-generic-heading">
        <div className="ts-card-header">
          <div>
            <h3 className="ts-card-title" id="trades-generic-heading">
              Generic CSV Import
            </h3>
            <div className="ts-card-subtitle">
              symbol, side, quantity, price, timestamp, brokerage, taxes, setup
            </div>
          </div>
          <button className="ts-btn ts-btn-secondary" onClick={handleImport} disabled={busy || !csv.trim()}>
            Import CSV
          </button>
        </div>
        <div style={{ display: 'grid', gap: 12 }}>
          <div>
            <label className="ts-label" htmlFor="trades-filename">
              Filename
            </label>
            <input
              className="ts-input"
              id="trades-filename"
              value={filename}
              onChange={(e) => setFilename(e.target.value)}
            />
          </div>
          <div>
            <label className="ts-label" htmlFor="trades-csv">
              CSV content
            </label>
            <textarea
              className="ts-textarea"
              id="trades-csv"
              value={csv}
              onChange={(e) => setCsv(e.target.value)}
              rows={12}
              style={{ fontFamily: 'var(--ts-font-mono)' }}
            />
          </div>
        </div>
      </section>

      <section className="ts-card" aria-labelledby="trades-broker-heading">
        <div className="ts-card-header">
          <div>
            <h3 className="ts-card-title" id="trades-broker-heading">
              Broker CSV Import
            </h3>
            <div className="ts-card-subtitle">
              Broker format is detected from the header; a hint overrides detection.
            </div>
          </div>
          <button
            className="ts-btn ts-btn-primary"
            onClick={handleBrokerImport}
            disabled={busy || !brokerCsv.trim()}
          >
            Import Broker CSV
          </button>
        </div>
        <div
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}
        >
          <div>
            <label className="ts-label" htmlFor="trades-broker-filename">
              Filename
            </label>
            <input
              className="ts-input"
              id="trades-broker-filename"
              value={brokerFilename}
              onChange={(e) => setBrokerFilename(e.target.value)}
            />
          </div>
          <div>
            <label className="ts-label" htmlFor="trades-broker-hint">
              Broker hint (optional)
            </label>
            <input
              className="ts-input"
              id="trades-broker-hint"
              placeholder="ZERODHA, UPSTOX, ..."
              value={brokerHint}
              onChange={(e) => setBrokerHint(e.target.value)}
            />
          </div>
        </div>
        <div style={{ marginTop: 12 }}>
          <label className="ts-label" htmlFor="trades-broker-csv">
            Broker CSV content
          </label>
          <textarea
            className="ts-textarea"
            id="trades-broker-csv"
            value={brokerCsv}
            onChange={(e) => setBrokerCsv(e.target.value)}
            rows={12}
            style={{ fontFamily: 'var(--ts-font-mono)' }}
          />
        </div>
        {brokerResult && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: 12,
              marginTop: 16,
            }}
          >
            <div className="ts-metric-card">
              <span className="ts-metric-label">Detected broker</span>
              <span className="ts-metric-value" style={{ fontSize: 18 }}>
                {brokerResult.brokerCode ?? EMPTY}
              </span>
            </div>
            <div className="ts-metric-card">
              <span className="ts-metric-label">Accepted rows</span>
              <span className="ts-metric-value">{brokerResult.acceptedRows}</span>
            </div>
            <div className="ts-metric-card">
              <span className="ts-metric-label">Rejected rows</span>
              <span className="ts-metric-value">{brokerResult.rejectedRows}</span>
            </div>
            <div className="ts-metric-card">
              <span className="ts-metric-label">Matched trades</span>
              <span className="ts-metric-value">{brokerResult.matchedTrades}</span>
            </div>
          </div>
        )}
      </section>

      <section className="ts-card" aria-labelledby="trades-enrich-heading">
        <div className="ts-card-header">
          <div>
            <h3 className="ts-card-title" id="trades-enrich-heading">
              MFE / MAE Enrichment
            </h3>
            <div className="ts-card-subtitle">
              Recompute maximum favourable excursion from stored market bars.
            </div>
          </div>
          <button className="ts-btn ts-btn-success" onClick={handleEnrich} disabled={busy}>
            Enrich MFE
          </button>
        </div>
      </section>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 20 }}>
        <section className="ts-card" aria-labelledby="trades-calendar-heading">
          <div className="ts-card-header">
            <h3 className="ts-card-title" id="trades-calendar-heading">
              P&amp;L Calendar
            </h3>
          </div>
          {calendarLoading ? (
            <p className="ts-card-subtitle" role="status">
              Loading calendar...
            </p>
          ) : (
            <div className="ts-table-container">
              <table className="ts-table">
                <caption className="ts-label-tech" style={{ padding: '8px 14px', textAlign: 'left' }}>
                  Daily net P&amp;L by exit date
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Net P&amp;L</th>
                    <th scope="col">Trades</th>
                  </tr>
                </thead>
                <tbody>
                  {calendar.length === 0 ? (
                    <tr>
                      <td colSpan={3}>No trade days yet.</td>
                    </tr>
                  ) : (
                    calendar.map((day) => (
                      <tr key={day.date}>
                        <td className="ts-num">{day.date}</td>
                        <td>
                          <PnlValue value={day.pnl} />
                        </td>
                        <td className="ts-num">{day.tradeCount}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="ts-card" aria-labelledby="trades-list-heading">
          <div className="ts-card-header">
            <h3 className="ts-card-title" id="trades-list-heading">
              Completed Trades
            </h3>
          </div>
          {tradesLoading ? (
            <p className="ts-card-subtitle" role="status">
              Loading trades...
            </p>
          ) : trades.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center' }}>
              <p style={{ color: 'var(--ts-text-secondary)', fontSize: 14, marginBottom: 12 }}>
                No completed trades yet. Import your trading history to get started.
              </p>
              <p style={{ color: 'var(--ts-text-tertiary)', fontSize: 12, marginBottom: 16 }}>
                Use the <strong>Broker CSV Import</strong> above to import trades from Zerodha, Upstox, or
                other brokers. Once imported, TradeSoft will automatically compute your edge audit, detect
                behavioral patterns, and analyze portfolio risk.
              </p>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                <span className="ts-badge ts-badge-info">1. Import trades</span>
                <span className="ts-badge ts-badge-info">2. Run Edge Audit</span>
                <span className="ts-badge ts-badge-info">3. Review behavioral flags</span>
              </div>
            </div>
          ) : (
            <div className="ts-table-container">
              <table className="ts-table">
                <caption className="ts-label-tech" style={{ padding: '8px 14px', textAlign: 'left' }}>
                  Most recent completed trades
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Symbol</th>
                    <th scope="col">Side</th>
                    <th scope="col">Quantity</th>
                    <th scope="col">Net P&amp;L</th>
                    <th scope="col">MFE</th>
                    <th scope="col">MAE</th>
                    <th scope="col">Exit efficiency</th>
                    <th scope="col">Setup</th>
                    <th scope="col">Journal</th>
                  </tr>
                </thead>
                <tbody>
                  {trades.map((trade) => (
                    <tr key={trade.id}>
                      <td className="ts-num">{trade.instrument_symbol}</td>
                      <td>
                        <SideBadge side={trade.side} />
                      </td>
                      <td className="ts-num">{trade.quantity}</td>
                      <td>
                        <PnlValue value={trade.net_pnl} />
                      </td>
                      <td className="ts-num">{trade.mfe ?? EMPTY}</td>
                      <td className="ts-num">{trade.mae ?? EMPTY}</td>
                      <td className="ts-num">{trade.exit_efficiency ?? EMPTY}</td>
                      <td>{trade.setup_code ?? EMPTY}</td>
                      <td>
                        <button
                          type="button"
                          className="ts-btn ts-btn-secondary ts-btn-sm"
                          onClick={() => void handleChart(trade)}
                          aria-pressed={chartTradeId === trade.id}
                          aria-controls="journal-chart-panel"
                        >
                          Chart
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {chartTradeId && (
        <section className="ts-card" id="journal-chart-panel" aria-labelledby="journal-chart-heading">
          <div className="ts-card-header">
            <div>
              <h3 className="ts-card-title" id="journal-chart-heading">
                Journal Chart · {chartSymbol}
              </h3>
              <div className="ts-card-subtitle">
                Daily bars around the trade with entry, exit and journal markers.
              </div>
            </div>
            <button type="button" className="ts-btn ts-btn-secondary ts-btn-sm" onClick={closeChart}>
              Close
            </button>
          </div>

          {chartLoading ? (
            <p className="ts-card-subtitle" role="status">
              Loading journal chart...
            </p>
          ) : chartError ? (
            <p className="ts-alert ts-alert-error" role="alert">
              {chartError}
            </p>
          ) : !chartData ? (
            <p className="ts-card-subtitle" role="status">
              No journal chart data available for this trade.
            </p>
          ) : (
            <>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                  gap: 12,
                  marginBottom: 16,
                }}
              >
                <DecimalMetric label="Side" value={firstText(chartTrade?.side)} />
                <DecimalMetric
                  label="Entry price"
                  value={firstText(chartTrade?.entry_price, chartTrade?.entryPrice)}
                />
                <DecimalMetric
                  label="Exit price"
                  value={firstText(chartTrade?.exit_price, chartTrade?.exitPrice)}
                />
                <DecimalMetric label="Net P&L" value={firstText(chartTrade?.net_pnl, chartTrade?.netPnl)} />
              </div>

              {chartBars.length === 0 ? (
                <p className="ts-card-subtitle" role="status">
                  No market bars are available for this trade yet.
                </p>
              ) : (
                <PriceChart bars={chartBars} markers={chartMarkers} mode="CANDLE" height={360} />
              )}

              <h4
                className="ts-label-tech"
                style={{ color: 'var(--ts-text-secondary)', margin: '18px 0 10px' }}
              >
                Journal notes
              </h4>
              {journalEntries.length === 0 ? (
                <p className="ts-card-subtitle" role="status">
                  No journal notes recorded for this trade.
                </p>
              ) : (
                <div style={{ display: 'grid', gap: 12 }}>
                  {journalEntries.map((entry, index) => (
                    <JournalNotes key={entry.id ?? index} entry={entry} />
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      )}

      <section className="ts-card" aria-labelledby="anomaly-surface-heading">
        <div className="ts-card-header">
          <div>
            <h3 className="ts-card-title" id="anomaly-surface-heading">
              Anomaly Surface
            </h3>
            <div className="ts-card-subtitle">
              Robust outliers in daily net P&amp;L, scored with median absolute deviation.
            </div>
          </div>
        </div>

        {anomalyError && (
          <p className="ts-alert ts-alert-error" role="alert">
            {anomalyError}
          </p>
        )}

        {anomalyLoading ? (
          <p className="ts-card-subtitle" role="status">
            Loading anomaly surface...
          </p>
        ) : !anomalySurface ? (
          <p className="ts-card-subtitle" role="status">
            No anomaly surface data available.
          </p>
        ) : (
          <>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                gap: 12,
              }}
            >
              <CountMetric label="Days analysed" value={anomalySurface.summary.daysAnalysed} />
              <CountMetric label="Anomaly count" value={anomalySurface.summary.anomalyCount} />
              <DecimalMetric label="Median P&L" value={anomalySurface.summary.medianPnl} />
              <dl className="ts-metric-card">
                <dt className="ts-metric-label">MAD</dt>
                <dd className="ts-metric-value">{anomalySurface.summary.mad}</dd>
                <dd className="ts-metric-detail">scale: {anomalySurface.summary.dispersionMethod}</dd>
              </dl>
            </div>

            {anomalySurface.items.length === 0 ? (
              <p className="ts-card-subtitle" role="status" style={{ marginTop: 16 }}>
                No anomalous trading days detected in the analysed window.
              </p>
            ) : (
              <div className="ts-table-container" style={{ marginTop: 16 }}>
                <table className="ts-table">
                  <caption className="ts-label-tech" style={{ padding: '8px 14px', textAlign: 'left' }}>
                    Daily P&amp;L outliers ranked by robust score
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Net P&amp;L</th>
                      <th scope="col">Robust score</th>
                      <th scope="col">Direction</th>
                      <th scope="col">Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {anomalySurface.items.map((item, index) => (
                      <tr key={`${item.date}-${index}`}>
                        <td className="ts-num">{item.date}</td>
                        <td>
                          <PnlValue value={item.pnl} />
                        </td>
                        <td className="ts-num">{item.robustScore}</td>
                        <td>
                          <DirectionBadge direction={item.direction} />
                        </td>
                        <td>{item.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      <section className="ts-card" aria-labelledby="portfolio-risk-heading">
        <div className="ts-card-header">
          <div>
            <h3 className="ts-card-title" id="portfolio-risk-heading">
              Portfolio Risk
            </h3>
            <div className="ts-card-subtitle">
              Exposure, concentration and drawdown from current positions
            </div>
          </div>
        </div>

        {riskError && (
          <p className="ts-alert ts-alert-error" role="alert">
            {riskError}
          </p>
        )}

        {riskLoading ? (
          <p className="ts-card-subtitle" role="status">
            Loading portfolio risk...
          </p>
        ) : !risk ? (
          <p className="ts-card-subtitle" role="status">
            No portfolio risk data available.
          </p>
        ) : (
          <>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                gap: 12,
              }}
            >
              <DecimalMetric label="Total exposure" value={risk.totalExposure} />
              <DecimalMetric label="Top concentration %" value={risk.topConcentrationPct} />
              <DecimalMetric label="Max single position %" value={risk.maxSinglePositionPct} />
              <DecimalMetric label="Max drawdown" value={risk.drawdown.maxDrawdown} />
              <DecimalMetric label="Max drawdown %" value={risk.drawdown.maxDrawdownPct} />
              <CountMetric label="Positions" value={risk.positionCount} />
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
                gap: 16,
                marginTop: 20,
              }}
            >
              <div className="ts-table-container">
                <table className="ts-table">
                  <caption className="ts-label-tech" style={{ padding: '8px 14px', textAlign: 'left' }}>
                    Exposure by sector
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Sector</th>
                      <th scope="col">Exposure</th>
                      <th scope="col">Share %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {risk.sectorExposure.length === 0 ? (
                      <tr>
                        <td colSpan={3}>No sector exposure yet.</td>
                      </tr>
                    ) : (
                      risk.sectorExposure.map((row) => (
                        <tr key={row.sector}>
                          <td>{row.sector}</td>
                          <td className="ts-num">{row.exposure}</td>
                          <td className="ts-num">{row.pct}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="ts-table-container">
                <table className="ts-table">
                  <caption className="ts-label-tech" style={{ padding: '8px 14px', textAlign: 'left' }}>
                    Exposure by strategy
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Strategy</th>
                      <th scope="col">Exposure</th>
                      <th scope="col">Share %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {risk.strategyExposure.length === 0 ? (
                      <tr>
                        <td colSpan={3}>No strategy exposure yet.</td>
                      </tr>
                    ) : (
                      risk.strategyExposure.map((row) => (
                        <tr key={row.strategy}>
                          <td>{row.strategy}</td>
                          <td className="ts-num">{row.exposure}</td>
                          <td className="ts-num">{row.pct}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="ts-table-container">
                <table className="ts-table">
                  <caption className="ts-label-tech" style={{ padding: '8px 14px', textAlign: 'left' }}>
                    Position size buckets
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Share of exposure</th>
                      <th scope="col">Positions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {risk.positionSizeBuckets.length === 0 ? (
                      <tr>
                        <td colSpan={2}>No position size buckets yet.</td>
                      </tr>
                    ) : (
                      risk.positionSizeBuckets.map((bucket) => (
                        <tr key={bucket.bucket}>
                          <td className="ts-num">{bucket.bucket}</td>
                          <td className="ts-num">{bucket.count}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </section>

      <section className="ts-card" aria-labelledby="trades-audit-heading">
        <div className="ts-card-header">
          <div>
            <h3 className="ts-card-title" id="trades-audit-heading">
              Edge Audit
            </h3>
            {audit && (
              <div className="ts-card-subtitle">
                v{audit.calculation_version} · computed {formatComputedAt(audit.computed_at)} ·{' '}
                <ConfidenceBadge level={audit.confidence_level} />
              </div>
            )}
          </div>
          <button className="ts-btn ts-btn-secondary" onClick={handleAudit} disabled={busy}>
            Run Edge Audit
          </button>
        </div>

        {auditError && (
          <p className="ts-alert ts-alert-error" role="alert">
            {auditError}
          </p>
        )}

        {audit && audit.trade_count < 30 && (
          <p className="ts-alert ts-alert-warning" role="status" style={{ marginBottom: 12 }}>
            Low confidence: only {audit.trade_count} trades in sample. Edge audit metrics become reliable at
            30+ trades and high confidence at 100+. Behavioral flags require sufficient data to trigger.
          </p>
        )}

        {auditLoading ? (
          <p className="ts-card-subtitle" role="status">
            Loading edge audit...
          </p>
        ) : !audit ? (
          <p className="ts-card-subtitle" role="status">
            No edge audit has been computed yet. Run one to generate a report.
          </p>
        ) : (
          <>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                gap: 12,
              }}
            >
              <CountMetric label="Trades" value={audit.trade_count} />
              <CountMetric label="Wins" value={audit.win_count} />
              <CountMetric label="Losses" value={audit.loss_count} />
              <DecimalMetric label="Win rate" value={audit.win_rate} />
              <DecimalMetric label="Avg win" value={audit.avg_win} />
              <DecimalMetric label="Avg loss" value={audit.avg_loss} />
              <DecimalMetric label="Expectancy" value={audit.expectancy} />
              <DecimalMetric label="Profit factor" value={audit.profit_factor} />
              <DecimalMetric label="Payoff ratio" value={audit.payoff_ratio} />
              <DecimalMetric label="Max drawdown" value={audit.max_drawdown} />
              <DecimalMetric label="Avg R" value={audit.avg_r} />
              <CountMetric label="Max consecutive losses" value={audit.consecutive_losses} />
              <DecimalMetric label="Recovery factor" value={audit.recovery_factor} />
            </div>
            {audit.report_json.riskAdjusted && (
              <div style={{ marginTop: 16 }}>
                <h4 className="ts-label-tech" style={{ color: 'var(--ts-text-secondary)', marginBottom: 10 }}>
                  Risk-Adjusted Metrics
                </h4>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                    gap: 12,
                  }}
                >
                  <DecimalMetric label="Sharpe ratio" value={audit.report_json.riskAdjusted.sharpeRatio} />
                  <DecimalMetric label="Sortino ratio" value={audit.report_json.riskAdjusted.sortinoRatio} />
                  <DecimalMetric label="Calmar ratio" value={audit.report_json.riskAdjusted.calmarRatio} />
                  <DecimalMetric
                    label="Avg trade quality"
                    value={audit.report_json.avgTradeQuality ?? null}
                  />
                </div>
              </div>
            )}
            {audit.report_json.statisticalSignificance && (
              <div style={{ marginTop: 16 }}>
                <h4 className="ts-label-tech" style={{ color: 'var(--ts-text-secondary)', marginBottom: 10 }}>
                  Statistical Significance
                </h4>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span
                    className={
                      'ts-badge ' +
                      (audit.report_json.statisticalSignificance === 'SIGNIFICANT'
                        ? 'ts-badge-success'
                        : audit.report_json.statisticalSignificance === 'MARGINAL'
                          ? 'ts-badge-warning'
                          : 'ts-badge-neutral')
                    }
                  >
                    {audit.report_json.statisticalSignificance.replace(/_/g, ' ')}
                  </span>
                  {audit.report_json.expectancyCI && (
                    <span className="ts-card-subtitle">
                      Expectancy 95% CI: [{audit.report_json.expectancyCI.lower},{' '}
                      {audit.report_json.expectancyCI.upper}]
                    </span>
                  )}
                </div>
                <p className="ts-card-subtitle" style={{ marginTop: 8, fontSize: 12 }}>
                  {audit.report_json.statisticalSignificance === 'SIGNIFICANT'
                    ? 'Your edge is statistically significant - unlikely to be due to chance.'
                    : audit.report_json.statisticalSignificance === 'MARGINAL'
                      ? 'Your edge is marginally significant - more data needed for confidence.'
                      : 'Your edge is not statistically significant - results may be due to chance.'}
                </p>
              </div>
            )}
            {audit.report_json.dataQuality && (
              <div style={{ marginTop: 16 }}>
                <h4 className="ts-label-tech" style={{ color: 'var(--ts-text-secondary)', marginBottom: 10 }}>
                  Data Quality
                </h4>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                  <span
                    className={
                      'ts-badge ' +
                      (audit.report_json.dataQuality.dataCompleteness === 'HIGH'
                        ? 'ts-badge-success'
                        : audit.report_json.dataQuality.dataCompleteness === 'MODERATE'
                          ? 'ts-badge-warning'
                          : 'ts-badge-neutral')
                    }
                  >
                    {audit.report_json.dataQuality.dataCompleteness}
                  </span>
                  <span className="ts-card-subtitle">
                    {audit.report_json.dataQuality.distinctTradingDays} trading days,{' '}
                    {audit.report_json.dataQuality.setupsClassified} classified setups
                  </span>
                </div>
                {audit.report_json.dataQuality.warnings.length > 0 && (
                  <ul style={{ margin: 0, paddingLeft: 20, fontSize: 12, color: 'var(--ts-text-tertiary)' }}>
                    {audit.report_json.dataQuality.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
                gap: 16,
                marginTop: 20,
              }}
            >
              <div>
                <h4 className="ts-label-tech" style={{ color: 'var(--ts-text-secondary)', marginBottom: 10 }}>
                  Behavioral Flags
                </h4>
                {report.flags.length === 0 ? (
                  <p className="ts-card-subtitle" role="status">
                    No behavioral flags detected. This means no repeatable behavioral patterns were found in
                    your trading history. Note: flags require at least 3 occurrences to trigger.
                  </p>
                ) : (
                  <ul style={{ display: 'grid', gap: 10, listStyle: 'none' }}>
                    {report.flags.map((flag) => (
                      <li key={flag.code} className="ts-metric-card" style={{ gap: 8 }}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                          }}
                        >
                          <span style={{ fontWeight: 550 }}>{flag.title}</span>
                          <ConfidenceBadge level={flag.confidence} />
                        </div>
                        <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
                          {flag.code} · {flag.occurrences} occurrence(s)
                        </span>
                        <p className="ts-card-subtitle">{flag.evidence}</p>
                        <p style={{ fontSize: 11, color: 'var(--ts-text-tertiary)', marginTop: 4 }}>
                          {flag.code === 'REVENGE_TRADING'
                            ? 'Rapid re-entry after a losing trade may indicate emotional decision-making. Review these instances to see if they were planned or reactive.'
                            : flag.code === 'SIZE_ESCALATION'
                              ? 'Increasing position risk after losses is a common pattern that can accelerate drawdowns. Consider fixed position sizing rules.'
                              : flag.code === 'OVERTRADING'
                                ? 'Trading significantly more than your personal baseline on certain days may indicate overconfidence or chasing. Review those sessions.'
                                : flag.code === 'TIME_OF_DAY_WEAKNESS'
                                  ? 'Consistently negative results in specific hours suggest a time-based edge gap. Consider avoiding those hours or adjusting strategy.'
                                  : 'Review this pattern to determine if it represents a repeatable behavioral tendency.'}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="ts-table-container">
                <table className="ts-table">
                  <caption className="ts-label-tech" style={{ padding: '8px 14px', textAlign: 'left' }}>
                    Performance by setup
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Setup</th>
                      <th scope="col">Trades</th>
                      <th scope="col">Win rate</th>
                      <th scope="col">Expectancy</th>
                      <th scope="col">Avg R</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.setups.length === 0 ? (
                      <tr>
                        <td colSpan={5}>No setup analytics available.</td>
                      </tr>
                    ) : (
                      report.setups.map((setup) => (
                        <tr key={setup.setupCode}>
                          <td>{setup.setupCode}</td>
                          <td className="ts-num">{setup.tradeCount}</td>
                          <td className="ts-num">{setup.winRate}</td>
                          <td>
                            <PnlValue value={setup.expectancy} />
                          </td>
                          <td className="ts-num">{setup.avgR ?? EMPTY}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
