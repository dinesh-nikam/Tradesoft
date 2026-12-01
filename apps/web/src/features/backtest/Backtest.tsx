import { useCallback, useEffect, useState } from 'react';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconChart, IconRefresh } from '../../components/icons.tsx';
import {
  DASH,
  EmptyState,
  ErrorState,
  MetricCard,
  PageHeader,
  SkeletonRows,
  changeColor,
  formatPrice,
} from '../../components/ui.tsx';

interface Instrument {
  id: string;
  symbol: string;
  name?: string;
  exchangeCode?: string;
}

interface Metrics {
  tradeCount: number;
  winCount: number;
  lossCount: number;
  winRatePct: string;
  grossProfit: string;
  grossLoss: string;
  profitFactor: string | null;
  averageWin: string;
  averageLoss: string;
  riskRewardRatio: string | null;
  expectancy: string;
  totalReturnPct: string;
  cagrPct: string | null;
  maxDrawdownPct: string;
  exposurePct: string;
  totalCosts: string;
}

interface TradeRow {
  seq: number;
  side: string;
  entrySessionDate: string;
  entryPrice: string;
  exitSessionDate: string;
  exitPrice: string;
  quantity: string;
  grossPnl: string;
  costs: string;
  netPnl: string;
  returnPct: string;
  holdingBars: number;
  exitReason: string;
}

interface RunDetail {
  run: {
    id: string;
    strategyCode: string;
    instrument: { symbol: string; name: string };
    timeframe: string;
    from: string;
    to: string;
    status: string;
    initialCapital: string;
    finalEquity: string | null;
    metrics: Metrics | null;
    completedAt: string | null;
  };
  trades: TradeRow[];
  provenance: { engineVersion: string; executionDelayBars: number; biasControls: string[] };
}

interface RunSummary {
  id: string;
  strategyCode: string;
  symbol: string;
  timeframe: string;
  status: string;
  totalReturnPct: string | null;
  maxDrawdownPct: string | null;
  tradeCount: number | null;
  createdAt: string;
}

const PRESETS = [
  { id: 'MA_GOLDEN_CROSS', label: 'SMA golden cross', entry: 'MA_CROSSOVER' as const },
  { id: 'BREAKOUT_20', label: '20-bar breakout', entry: 'PRICE_BREAKOUT' as const },
];

const today = () => new Date().toISOString().slice(0, 10);
const yearAgo = () => new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);

export function Backtest({ api }: { api: Api }) {
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [instrumentId, setInstrumentId] = useState('');
  const [timeframe, setTimeframe] = useState('1D');
  const [from, setFrom] = useState(yearAgo);
  const [to, setTo] = useState(today);
  const [capital, setCapital] = useState('100000');
  const [preset, setPreset] = useState<'MA_GOLDEN_CROSS' | 'BREAKOUT_20'>('MA_GOLDEN_CROSS');
  const [fast, setFast] = useState('50');
  const [slow, setSlow] = useState('200');
  const [lookback, setLookback] = useState('20');
  const [stopLoss, setStopLoss] = useState('5');
  const [target, setTarget] = useState('');
  const [maxBars, setMaxBars] = useState('');
  const [allowShort, setAllowShort] = useState(false);
  const [running, setRunning] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadRuns = useCallback(async () => {
    setLoadingList(true);
    setLoadError(null);
    try {
      const res = await api.request<{ data: RunSummary[] }>('GET', '/backtests/runs?limit=25');
      setRuns(res.data);
    } catch (error) {
      setLoadError(problemMessage(error, 'Could not load backtest runs'));
    } finally {
      setLoadingList(false);
    }
  }, [api]);

  useEffect(() => {
    void (async () => {
      try {
        const res = await api.request<{ data: Instrument[] }>('GET', '/instruments?limit=200');
        setInstruments(res.data);
        setInstrumentId((current) => current || (res.data[0]?.id ?? ''));
      } catch {
        setInstruments([]);
      }
    })();
    void loadRuns();
  }, [api, loadRuns]);

  const openRun = async (id: string) => {
    setDetailLoading(true);
    try {
      setDetail(await api.request<RunDetail>('GET', `/backtests/runs/${id}`));
    } catch (error) {
      setLoadError(problemMessage(error, 'Could not load the backtest run'));
    } finally {
      setDetailLoading(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (!instrumentId) {
      setFormError('Select an instrument.');
      return;
    }
    const entry =
      preset === 'MA_GOLDEN_CROSS'
        ? {
            type: 'MA_CROSSOVER',
            maType: 'SMA',
            fastPeriod: Number(fast),
            slowPeriod: Number(slow),
            direction: 'BULLISH',
          }
        : { type: 'PRICE_BREAKOUT', lookback: Number(lookback), direction: 'HIGH' };
    const strategy = {
      code: preset,
      entry,
      exit: { type: 'NONE' },
      ...(stopLoss.trim() !== '' ? { stopLossPct: stopLoss.trim() } : {}),
      ...(target.trim() !== '' ? { targetPct: target.trim() } : {}),
      ...(maxBars.trim() !== '' ? { maxBarsInTrade: Number(maxBars) } : {}),
    };

    setRunning(true);
    try {
      const res = await api.request<RunDetail>('POST', '/backtests/runs', {
        strategy,
        instrumentId,
        timeframe,
        from,
        to,
        initialCapital: capital,
        allowShort,
      });
      setDetail(res);
      await loadRuns();
    } catch (error) {
      setFormError(problemMessage(error, 'The backtest could not be executed'));
    } finally {
      setRunning(false);
    }
  };

  const metrics = detail?.run.metrics ?? null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        icon={<IconChart />}
        title="Backtesting"
        subtitle="Executes a saved or inline strategy over stored canonical bars. Signals are evaluated on a bar close and filled at a later bar's open, so the engine cannot look ahead."
        badge={<span className="ts-badge ts-badge-info">backtest/v1</span>}
        actions={
          <button type="button" className="ts-btn ts-btn-secondary ts-btn-sm" onClick={() => void loadRuns()}>
            <IconRefresh size={14} /> Refresh
          </button>
        }
      />

      <form
        className="ts-card"
        onSubmit={(e) => void submit(e)}
        style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
      >
        <h3 style={{ margin: 0, fontSize: 14 }}>New run</h3>
        <div
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            Instrument
            <select
              className="ts-input"
              value={instrumentId}
              onChange={(e) => setInstrumentId(e.target.value)}
            >
              {instruments.length === 0 && <option value="">No instruments available</option>}
              {instruments.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.symbol}
                  {i.name ? ` — ${i.name}` : ''}
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            Timeframe
            <select className="ts-input" value={timeframe} onChange={(e) => setTimeframe(e.target.value)}>
              {['1D', '1W', '1M', '60m', '15m'].map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            From
            <input className="ts-input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            To
            <input className="ts-input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            Initial capital
            <input
              className="ts-input"
              value={capital}
              onChange={(e) => setCapital(e.target.value)}
              inputMode="decimal"
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            Strategy
            <select
              className="ts-input"
              value={preset}
              onChange={(e) => setPreset(e.target.value as 'MA_GOLDEN_CROSS' | 'BREAKOUT_20')}
            >
              {PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          {preset === 'MA_GOLDEN_CROSS' ? (
            <>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                Fast period
                <input
                  className="ts-input"
                  value={fast}
                  onChange={(e) => setFast(e.target.value)}
                  inputMode="numeric"
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                Slow period
                <input
                  className="ts-input"
                  value={slow}
                  onChange={(e) => setSlow(e.target.value)}
                  inputMode="numeric"
                />
              </label>
            </>
          ) : (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              Lookback bars
              <input
                className="ts-input"
                value={lookback}
                onChange={(e) => setLookback(e.target.value)}
                inputMode="numeric"
              />
            </label>
          )}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            Stop loss %
            <input
              className="ts-input"
              value={stopLoss}
              onChange={(e) => setStopLoss(e.target.value)}
              inputMode="decimal"
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            Target %
            <input
              className="ts-input"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              inputMode="decimal"
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            Max bars in trade
            <input
              className="ts-input"
              value={maxBars}
              onChange={(e) => setMaxBars(e.target.value)}
              inputMode="numeric"
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, alignSelf: 'end' }}>
            <input type="checkbox" checked={allowShort} onChange={(e) => setAllowShort(e.target.checked)} />
            Allow short entries
          </label>
        </div>
        {formError && <ErrorState message={formError} />}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button type="submit" className="ts-btn ts-btn-primary" disabled={running}>
            {running ? 'Running…' : 'Run backtest'}
          </button>
        </div>
      </form>

      {detailLoading && <SkeletonRows rows={3} columns={4} />}

      {detail && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="ts-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 15 }}>
                  {detail.run.strategyCode} · {detail.run.instrument.symbol} · {detail.run.timeframe}
                </h3>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--ts-text-secondary)' }}>
                  {detail.run.from} → {detail.run.to} · {detail.run.status} · engine{' '}
                  {detail.provenance.engineVersion} · execution delay {detail.provenance.executionDelayBars}{' '}
                  bar(s)
                </p>
              </div>
              <span className="ts-badge ts-badge-info">
                final equity {detail.run.finalEquity ? formatPrice(detail.run.finalEquity, 2) : DASH}
              </span>
            </div>
          </div>

          {metrics && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: 12,
              }}
            >
              <MetricCard
                label="Total return"
                value={`${metrics.totalReturnPct}%`}
                tone={changeColor(metrics.totalReturnPct)}
              />
              <MetricCard label="Max drawdown" value={`${metrics.maxDrawdownPct}%`} />
              <MetricCard label="CAGR" value={metrics.cagrPct === null ? DASH : `${metrics.cagrPct}%`} />
              <MetricCard
                label="Trades"
                value={metrics.tradeCount}
                detail={`${metrics.winCount} win / ${metrics.lossCount} loss`}
              />
              <MetricCard label="Win rate" value={`${metrics.winRatePct}%`} />
              <MetricCard label="Profit factor" value={metrics.profitFactor ?? DASH} />
              <MetricCard label="Expectancy / trade" value={formatPrice(metrics.expectancy, 2)} />
              <MetricCard label="Exposure" value={`${metrics.exposurePct}%`} />
              <MetricCard
                label="Total costs"
                value={formatPrice(metrics.totalCosts, 2)}
                detail="brokerage, STT, GST, stamp duty, slippage"
              />
            </div>
          )}

          <div className="ts-card" style={{ padding: 0, overflow: 'auto' }}>
            {detail.trades.length === 0 ? (
              <EmptyState
                title="No trades"
                detail="The strategy produced no entry signals over this window."
              />
            ) : (
              <table className="ts-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Side</th>
                    <th>Entry</th>
                    <th>Exit</th>
                    <th>Qty</th>
                    <th>Gross</th>
                    <th>Costs</th>
                    <th>Net</th>
                    <th>Return</th>
                    <th>Bars</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.trades.map((t) => (
                    <tr key={t.seq}>
                      <td className="tabular-nums">{t.seq}</td>
                      <td>{t.side}</td>
                      <td className="tabular-nums">
                        {t.entrySessionDate} @ {formatPrice(t.entryPrice, 2)}
                      </td>
                      <td className="tabular-nums">
                        {t.exitSessionDate} @ {formatPrice(t.exitPrice, 2)}
                      </td>
                      <td className="tabular-nums">{formatPrice(t.quantity, 0)}</td>
                      <td className="tabular-nums">{formatPrice(t.grossPnl, 2)}</td>
                      <td className="tabular-nums">{formatPrice(t.costs, 2)}</td>
                      <td className="tabular-nums" style={{ color: changeColor(t.netPnl) }}>
                        {formatPrice(t.netPnl, 2)}
                      </td>
                      <td className="tabular-nums" style={{ color: changeColor(t.returnPct) }}>
                        {t.returnPct}%
                      </td>
                      <td className="tabular-nums">{t.holdingBars}</td>
                      <td>{t.exitReason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="ts-card">
            <h4 style={{ margin: '0 0 8px', fontSize: 13 }}>Bias controls applied</h4>
            <ul
              style={{
                margin: 0,
                paddingLeft: 18,
                fontSize: 12,
                color: 'var(--ts-text-secondary)',
                lineHeight: 1.7,
              }}
            >
              {detail.provenance.biasControls.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="ts-card" style={{ padding: 0 }}>
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--ts-border-subtle)' }}>
          <h3 style={{ margin: 0, fontSize: 14 }}>Recent runs</h3>
        </div>
        {loadError ? (
          <ErrorState message={loadError} onRetry={() => void loadRuns()} />
        ) : loadingList ? (
          <SkeletonRows rows={4} columns={6} />
        ) : runs.length === 0 ? (
          <EmptyState title="No backtests yet" detail="Run one above; results are stored and reproducible." />
        ) : (
          <table className="ts-table">
            <thead>
              <tr>
                <th>Strategy</th>
                <th>Instrument</th>
                <th>TF</th>
                <th>Status</th>
                <th>Return</th>
                <th>Max DD</th>
                <th>Trades</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id} onClick={() => void openRun(r.id)} style={{ cursor: 'pointer' }}>
                  <td>{r.strategyCode}</td>
                  <td>{r.symbol}</td>
                  <td>{r.timeframe}</td>
                  <td>{r.status}</td>
                  <td className="tabular-nums" style={{ color: changeColor(r.totalReturnPct) }}>
                    {r.totalReturnPct ?? DASH}
                  </td>
                  <td className="tabular-nums">{r.maxDrawdownPct ?? DASH}</td>
                  <td className="tabular-nums">{r.tradeCount ?? DASH}</td>
                  <td className="tabular-nums">{new Date(r.createdAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
