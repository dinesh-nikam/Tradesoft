import { useCallback, useEffect, useState } from 'react';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { DASH, EmptyState, ErrorState, MetricCard, PageHeader, SkeletonRows } from '../../components/ui.tsx';

interface DataQualityReport {
  totalTrades: number;
  firstTrade: string | null;
  lastTrade: string | null;
  distinctTradingDays: number;
  classifiedTrades: number;
  unclassifiedTrades: number;
  tradesWithRMultiple: number;
  tradesWithMFE: number;
  tradesWithMAE: number;
  dataQualityNotes: string[];
}

function asText(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return DASH;
  return String(value);
}

function pctShare(numerator: number, denominator: number): string {
  if (denominator <= 0) return DASH;
  return `${((numerator / denominator) * 100).toFixed(1)}%`;
}

export function DataQuality({ api }: { api: Api }) {
  const [report, setReport] = useState<DataQualityReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await api.request<DataQualityReport>('GET', '/data-quality'));
    } catch (err) {
      setReport(null);
      setError(problemMessage(err, 'Data quality report could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const hasData = report !== null && report.totalTrades > 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        title="Data Quality"
        subtitle="Completeness of your stored trade history. Counts and timestamps are shown exactly as returned by the API."
        badge={
          report ? (
            <span className="ts-badge ts-badge-info" style={{ fontFamily: 'var(--ts-font-mono)' }}>
              {report.totalTrades} TRADE{report.totalTrades === 1 ? '' : 'S'}
            </span>
          ) : undefined
        }
        actions={
          <button
            type="button"
            className="ts-btn ts-btn-secondary ts-btn-sm"
            onClick={() => void load()}
            disabled={loading}
          >
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        }
      />

      {error && <ErrorState message={error} onRetry={() => void load()} />}

      {loading && !report && !error && (
        <div className="ts-card" aria-busy="true" aria-label="Loading data quality report">
          <div className="ts-table-container">
            <table className="ts-table">
              <tbody>
                <SkeletonRows rows={4} columns={4} />
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!loading && !error && report && !hasData && (
        <EmptyState
          title="No trade history yet"
          detail="Import or record completed trades to evaluate data quality coverage. This screen reports only stored trade history."
          action={
            <button type="button" className="ts-btn ts-btn-secondary ts-btn-sm" onClick={() => void load()}>
              Refresh
            </button>
          }
        />
      )}

      {!error && report && hasData && (
        <>
          <section
            aria-labelledby="dq-coverage-heading"
            style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
          >
            <h3
              id="dq-coverage-heading"
              className="ts-label-tech"
              style={{ margin: 0, color: 'var(--ts-text-secondary)' }}
            >
              Coverage
            </h3>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: 12,
              }}
            >
              <MetricCard
                label="Total trades"
                value={asText(report.totalTrades)}
                detail="Stored completed trades"
              />
              <MetricCard
                label="Distinct trading days"
                value={asText(report.distinctTradingDays)}
                detail="Unique entry dates"
              />
              <MetricCard
                label="First trade"
                value={asText(report.firstTrade)}
                detail="Earliest entry timestamp (verbatim)"
              />
              <MetricCard
                label="Last trade"
                value={asText(report.lastTrade)}
                detail="Latest exit timestamp (verbatim)"
              />
            </div>
          </section>

          <section
            aria-labelledby="dq-classification-heading"
            style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
          >
            <h3
              id="dq-classification-heading"
              className="ts-label-tech"
              style={{ margin: 0, color: 'var(--ts-text-secondary)' }}
            >
              Classification & enrichment
            </h3>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: 12,
              }}
            >
              <MetricCard
                label="Classified trades"
                value={asText(report.classifiedTrades)}
                detail={`${pctShare(report.classifiedTrades, report.totalTrades)} of total`}
                {...(report.classifiedTrades < report.totalTrades * 0.5 ? { tone: 'var(--ts-warning)' } : {})}
              />
              <MetricCard
                label="Unclassified trades"
                value={asText(report.unclassifiedTrades)}
                detail="Missing setup code"
                tone={report.unclassifiedTrades > 0 ? 'var(--ts-text-secondary)' : 'var(--ts-bullish)'}
              />
              <MetricCard
                label="Trades with R-multiple"
                value={asText(report.tradesWithRMultiple)}
                detail={`${pctShare(report.tradesWithRMultiple, report.totalTrades)} of total`}
              />
              <MetricCard
                label="Trades with MFE"
                value={asText(report.tradesWithMFE)}
                detail={`${pctShare(report.tradesWithMFE, report.totalTrades)} of total`}
                {...(report.tradesWithMFE < report.totalTrades * 0.5 ? { tone: 'var(--ts-warning)' } : {})}
              />
              <MetricCard
                label="Trades with MAE"
                value={asText(report.tradesWithMAE)}
                detail={`${pctShare(report.tradesWithMAE, report.totalTrades)} of total`}
              />
            </div>
          </section>

          <section
            aria-labelledby="dq-notes-heading"
            style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
          >
            <h3
              id="dq-notes-heading"
              className="ts-label-tech"
              style={{ margin: 0, color: 'var(--ts-text-secondary)' }}
            >
              Data quality notes
            </h3>
            {report.dataQualityNotes.length === 0 ? (
              <div className="ts-alert ts-alert-success" role="status">
                <div style={{ fontSize: 13 }}>
                  No data quality warnings. Trade history coverage meets current thresholds.
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {report.dataQualityNotes.map((note, index) => (
                  <div
                    key={`${index}-${note.slice(0, 24)}`}
                    className="ts-alert ts-alert-warning"
                    role="status"
                    aria-label={`Data quality note ${index + 1}`}
                  >
                    <div style={{ fontSize: 13, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{note}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {!loading && !error && !report && (
        <EmptyState
          title="No data quality report"
          detail="The data quality endpoint did not return a report."
          action={
            <button type="button" className="ts-btn ts-btn-secondary ts-btn-sm" onClick={() => void load()}>
              Retry
            </button>
          }
        />
      )}
    </div>
  );
}
