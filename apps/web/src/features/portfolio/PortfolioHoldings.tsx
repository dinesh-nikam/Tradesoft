import { useCallback, useEffect, useState } from 'react';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconRefresh } from '../../components/icons.tsx';
import { EmptyState, ErrorState, MetricCard, PageHeader, SkeletonRows } from '../../components/ui.tsx';
import { SectionCard } from '../agents/agent-ui.tsx';
import { getPortfolioHoldings, syncPortfolioHoldings, type PortfolioHoldingsSnapshot } from './api.ts';

function formatInr(value: string | null | undefined): string {
  if (!value) return '—';
  const sign = value.startsWith('-') ? '-' : '';
  const abs = value.replace(/^-/, '');
  const [intPart = '0', decPart = '00'] = abs.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}₹${formattedInt}.${decPart.slice(0, 2).padEnd(2, '0')}`;
}

function formatQty(value: string | null | undefined): string {
  if (!value) return '—';
  const [intPart = '0', decPart] = value.split('.');
  if (!decPart || /^0+$/.test(decPart)) {
    return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  return `${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${decPart.slice(0, 3)}`;
}

function pnlTone(value: string | null | undefined): string {
  if (!value || value === '0' || value === '0.00') return 'ts-badge-neutral';
  return value.startsWith('-') ? 'ts-badge-warn' : 'ts-badge-ok';
}

export function PortfolioHoldings({ api, perms }: { api: Api; perms: ReadonlySet<string> }) {
  const canSync = perms.has('execution:write');
  const [snapshot, setSnapshot] = useState<PortfolioHoldingsSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const loadHoldings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getPortfolioHoldings(api);
      setSnapshot(data);
    } catch (err) {
      setError(problemMessage(err, 'Unable to load portfolio holdings snapshot.'));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadHoldings();
  }, [loadHoldings]);

  const handleSync = async () => {
    if (!canSync) return;
    setSyncing(true);
    setNotice(null);
    try {
      const synced = await syncPortfolioHoldings(api);
      setSnapshot(synced);
      setNotice({
        kind: 'ok',
        text: `Synced ${synced.equityCount} demat equity holdings and ${synced.mfCount} mutual fund holdings from ${synced.brokerAdapterId}.`,
      });
    } catch (err) {
      setNotice({
        kind: 'err',
        text: problemMessage(err, 'Kite Connect read-only portfolio sync failed.'),
      });
    } finally {
      setSyncing(false);
    }
  };

  const executionMode = snapshot?.executionMode ?? 'SHADOW';
  const equityHoldings = snapshot?.equityHoldings ?? [];
  const mfHoldings = snapshot?.mfHoldings ?? [];

  return (
    <div className="ts-page">
      <PageHeader
        title="Portfolio &amp; MF Holdings (Read-Only)"
        subtitle="Synced Zerodha Kite demat equities and Coin mutual fund holdings. Read-only tracking view — automated MF SIP placement remains deferred."
        actions={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <span className="ts-badge ts-badge-neutral">READ-ONLY SYNC</span>
            <span className={`ts-badge ${executionMode === 'SHADOW' ? 'ts-badge-neutral' : 'ts-badge-warn'}`}>
              OMS {executionMode}
            </span>
            <button
              type="button"
              className="ts-btn ts-btn-secondary"
              onClick={() => void loadHoldings()}
              disabled={loading || syncing}
            >
              <IconRefresh /> Refresh
            </button>
            <button
              type="button"
              className="ts-btn ts-btn-primary"
              onClick={() => void handleSync()}
              disabled={!canSync || syncing}
              title={
                canSync
                  ? 'Fetch latest demat equity and MF holdings from Kite Connect'
                  : 'Requires execution:write permission'
              }
            >
              {syncing ? 'Syncing Kite...' : 'Sync from Kite'}
            </button>
          </div>
        }
      />

      {error ? <ErrorState message={error} onRetry={() => void loadHoldings()} /> : null}

      {notice ? (
        <div
          className="ts-card"
          style={{
            marginBottom: 12,
            padding: '10px 14px',
            borderColor: notice.kind === 'err' ? 'var(--ts-red, #e5484d)' : 'var(--ts-green, #30a46c)',
          }}
        >
          {notice.text}
        </div>
      ) : null}

      <div className="ts-grid-4">
        <MetricCard
          label="Total Current Value"
          value={snapshot ? formatInr(snapshot.totalCurrentValue) : '—'}
          detail={`Last synced: ${snapshot?.syncedAt ?? 'Never'}`}
        />
        <MetricCard
          label="Combined Unrealized P&amp;L"
          value={snapshot ? formatInr(snapshot.totalUnrealizedPnl) : '—'}
          detail={`${snapshot?.equityCount ?? 0} equity · ${snapshot?.mfCount ?? 0} MF folios`}
        />
        <MetricCard
          label="Demat Equity Value"
          value={snapshot ? formatInr(snapshot.equityCurrentValue) : '—'}
          detail={`Invested: ${snapshot ? formatInr(snapshot.equityInvestedValue) : '—'}`}
        />
        <MetricCard
          label="Mutual Fund Value"
          value={snapshot ? formatInr(snapshot.mfCurrentValue) : '—'}
          detail={`Invested: ${snapshot ? formatInr(snapshot.mfInvestedValue) : '—'} (Read-Only)`}
        />
      </div>

      <SectionCard
        title="Demat Equity &amp; ETF Holdings"
        subtitle="Cached CNC/MTF demat holdings from Kite `/portfolio/holdings` including T1 pending delivery quantities."
      >
        {loading && !snapshot ? (
          <SkeletonRows rows={5} />
        ) : equityHoldings.length === 0 ? (
          <EmptyState
            title="No demat equity holdings synced"
            detail="Configure Kite credentials and click Sync from Kite to pull live demat holdings."
          />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Exchange</th>
                  <th>ISIN</th>
                  <th>Qty</th>
                  <th>T1 Qty</th>
                  <th>Avg Price</th>
                  <th>LTP</th>
                  <th>Day Chg %</th>
                  <th>Unrealized P&amp;L</th>
                </tr>
              </thead>
              <tbody>
                {equityHoldings.map((h) => (
                  <tr key={`${h.exchange}:${h.tradingsymbol}`}>
                    <td>
                      <strong>{h.tradingsymbol}</strong>
                    </td>
                    <td>{h.exchange}</td>
                    <td className="ts-muted">{h.isin ?? '—'}</td>
                    <td>{formatQty(h.quantity)}</td>
                    <td>{formatQty(h.t1Quantity)}</td>
                    <td>{formatInr(h.averagePrice)}</td>
                    <td>{formatInr(h.lastPrice)}</td>
                    <td>{h.dayChangePct}%</td>
                    <td>
                      <span className={`ts-badge ${pnlTone(h.pnl)}`}>{formatInr(h.pnl)}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <SectionCard
        title="Mutual Fund Holdings (Read-Only)"
        subtitle="Synced from Kite Coin `/mf/holdings`. Direct MF purchase and SIP scheduling stay disabled until explicitly enabled."
      >
        {loading && !snapshot ? (
          <SkeletonRows rows={4} />
        ) : mfHoldings.length === 0 ? (
          <EmptyState
            title="No mutual fund holdings synced"
            detail="Click Sync from Kite to import Coin mutual fund folios and latest NAV valuations."
          />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Fund Name</th>
                  <th>Folio</th>
                  <th>Units</th>
                  <th>Avg NAV</th>
                  <th>Current NAV</th>
                  <th>NAV Date</th>
                  <th>Unrealized P&amp;L</th>
                </tr>
              </thead>
              <tbody>
                {mfHoldings.map((m) => (
                  <tr key={`${m.folio}:${m.tradingsymbol}`}>
                    <td>
                      <strong>{m.fundName}</strong>
                    </td>
                    <td className="ts-muted">{m.folio}</td>
                    <td>{formatQty(m.quantity)}</td>
                    <td>{formatInr(m.averagePrice)}</td>
                    <td>{formatInr(m.lastPrice)}</td>
                    <td className="ts-muted">{m.lastPriceDate ?? '—'}</td>
                    <td>
                      <span className={`ts-badge ${pnlTone(m.pnl)}`}>{formatInr(m.pnl)}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
