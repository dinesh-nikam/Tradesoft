import { useCallback, useEffect, useRef, useState } from 'react';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconAgentReports, IconRefresh } from '../../components/icons.tsx';
import { EmptyState, ErrorState, PageHeader, SkeletonRows } from '../../components/ui.tsx';
import { getAgentReport, getAgentReports } from './api.ts';
import { JsonBlock, SectionCard, StatusBadge, TextList, formatTimestamp } from './agent-ui.tsx';
import type { AgentResearchReport, ApiPage } from './types.ts';

export interface ResearchReportFilters {
  executionId: string;
  agentCode: string;
  from: string;
  to: string;
}

export const EMPTY_REPORT_FILTERS: ResearchReportFilters = {
  executionId: '',
  agentCode: '',
  from: '',
  to: '',
};

export function buildReportQuery(filters: ResearchReportFilters, cursor?: string | null): string {
  const query = new URLSearchParams();
  if (filters.executionId.trim()) query.set('executionId', filters.executionId.trim());
  if (filters.agentCode.trim()) query.set('agentCode', filters.agentCode.trim());
  if (filters.from) query.set('from', filters.from);
  if (filters.to) query.set('to', filters.to);
  if (cursor) query.set('cursor', cursor);
  query.set('limit', '20');
  return `?${query.toString()}`;
}

export function validateReportFilters(filters: ResearchReportFilters): string | null {
  if (
    filters.executionId.trim() &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      filters.executionId.trim(),
    )
  ) {
    return 'Execution ID must be a UUID.';
  }
  if (filters.agentCode.trim() && !/^[A-Z][A-Z0-9_]*$/.test(filters.agentCode.trim())) {
    return 'Agent code must use uppercase letters, numbers, and underscores.';
  }
  if (filters.from && filters.to && filters.from > filters.to) return 'From date must not be after To date.';
  return null;
}

export interface ResearchReportsData {
  reports: AgentResearchReport[];
  page: ApiPage<AgentResearchReport>['page'];
}

export function ResearchReportsView({
  data,
  filters,
  loading,
  error,
  filterError,
  hasPrevious,
  hasNext,
  detail,
  detailLoading,
  detailError,
  onFiltersChange,
  onApply,
  onPrevious,
  onNext,
  onOpenReport,
  onCloseReport,
  onRetry,
}: {
  data: ResearchReportsData | null;
  filters: ResearchReportFilters;
  loading: boolean;
  error?: string | undefined;
  filterError?: string | undefined;
  hasPrevious: boolean;
  hasNext: boolean;
  detail: AgentResearchReport | null;
  detailLoading: boolean;
  detailError?: string | undefined;
  onFiltersChange?: (filters: ResearchReportFilters) => void;
  onApply?: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  onOpenReport?: (id: string) => void;
  onCloseReport?: () => void;
  onRetry?: () => void;
}) {
  const update = (patch: Partial<ResearchReportFilters>) => onFiltersChange?.({ ...filters, ...patch });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        icon={<IconAgentReports size={24} style={{ color: 'var(--ts-primary)' }} />}
        title="Research Reports"
        subtitle="Browse persisted agent research and open the full provenance, evidence, confidence, limitations, and Markdown report."
        badge={<span className="ts-badge ts-badge-info">agent:read</span>}
      />

      <div className="ts-card" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, flex: '1 1 230px' }}>
          Execution ID
          <input
            className="ts-input"
            value={filters.executionId}
            onChange={(event) => update({ executionId: event.target.value })}
            placeholder="UUID"
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, flex: '1 1 180px' }}>
          Agent code
          <input
            className="ts-input"
            value={filters.agentCode}
            maxLength={64}
            onChange={(event) => update({ agentCode: event.target.value.toUpperCase() })}
            placeholder="MARKET_RESEARCH"
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          From
          <input
            className="ts-input"
            type="date"
            value={filters.from}
            onChange={(event) => update({ from: event.target.value })}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          To
          <input
            className="ts-input"
            type="date"
            value={filters.to}
            onChange={(event) => update({ to: event.target.value })}
          />
        </label>
        <button type="button" className="ts-btn ts-btn-primary" onClick={onApply} disabled={loading}>
          Apply filters
        </button>
      </div>

      {filterError && <ErrorState message={filterError} />}
      {error && <ErrorState message={error} {...(onRetry ? { onRetry } : {})} />}

      {loading && !data ? (
        <div className="ts-card" aria-busy="true" aria-label="Loading research reports">
          <div className="ts-table-container">
            <table className="ts-table">
              <tbody>
                <SkeletonRows rows={6} columns={5} />
              </tbody>
            </table>
          </div>
        </div>
      ) : data && data.reports.length === 0 && !error ? (
        <EmptyState
          title="No research reports match these filters"
          detail="Change the execution, agent, or date range. Reports appear only after a persisted agent run."
        />
      ) : data ? (
        <SectionCard
          title="Research report results"
          subtitle={`${data.reports.length} report${data.reports.length === 1 ? '' : 's'} on this page`}
          actions={
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="ts-btn ts-btn-secondary ts-btn-sm"
                onClick={onPrevious}
                disabled={!hasPrevious || loading}
              >
                Previous
              </button>
              <button
                type="button"
                className="ts-btn ts-btn-secondary ts-btn-sm"
                onClick={onNext}
                disabled={!hasNext || loading}
              >
                Next
              </button>
            </div>
          }
        >
          <div className="ts-table-container">
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Question</th>
                  <th>Execution</th>
                  <th>Confidence</th>
                  <th>Findings</th>
                  <th>Created</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.reports.map((report) => (
                  <tr key={report.id}>
                    <td style={{ minWidth: 280, maxWidth: 520 }}>{report.question}</td>
                    <td className="tabular-nums" style={{ fontSize: 10 }}>
                      {report.executionId}
                    </td>
                    <td>
                      <StatusBadge status={report.confidence.level} />
                    </td>
                    <td>{report.findings.length}</td>
                    <td style={{ fontSize: 11 }}>{formatTimestamp(report.createdAt)}</td>
                    <td>
                      <button
                        type="button"
                        className="ts-btn ts-btn-secondary ts-btn-sm"
                        onClick={() => onOpenReport?.(report.id)}
                      >
                        Open report
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      ) : null}

      {detailLoading && (
        <div
          className="ts-card"
          style={{ padding: 20, fontSize: 12, color: 'var(--ts-text-muted)' }}
          role="status"
        >
          Loading report detail…
        </div>
      )}
      {detailError && <ErrorState message={detailError} />}
      {detail && <ReportDetails report={detail} onClose={onCloseReport} />}
    </div>
  );
}

export function ReportDetails({
  report,
  onClose,
}: {
  report: AgentResearchReport;
  onClose?: (() => void) | undefined;
}) {
  return (
    <SectionCard
      title="Research report"
      subtitle={`Created ${formatTimestamp(report.createdAt)} · confidence ${report.confidence.level}`}
      actions={
        onClose ? (
          <button type="button" className="ts-btn ts-btn-secondary ts-btn-sm" onClick={onClose}>
            Close report
          </button>
        ) : undefined
      }
    >
      <div style={{ padding: 20, display: 'grid', gap: 20 }}>
        <div>
          <h3 style={{ margin: '0 0 8px', fontSize: 16 }}>{report.question}</h3>
          <div style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}>
            Report ID: {report.id} · Execution: {report.executionId}
          </div>
        </div>

        <JsonBlock value={report.scope} label="Scope" />

        <div>
          <h4 style={{ margin: '0 0 8px', fontSize: 13 }}>Data provenance</h4>
          <div className="ts-table-container">
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Dataset</th>
                  <th>Source</th>
                  <th>As of</th>
                  <th>Computed</th>
                  <th>Records</th>
                </tr>
              </thead>
              <tbody>
                {report.dataProvenance.map((item, index) => (
                  <tr key={`${item.dataset}-${index}`}>
                    <td>{item.dataset}</td>
                    <td>{item.source}</td>
                    <td style={{ fontSize: 11 }}>{formatTimestamp(item.asOf)}</td>
                    <td style={{ fontSize: 11 }}>{formatTimestamp(item.computedAt)}</td>
                    <td>{item.recordCount ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div>
          <h4 style={{ margin: '0 0 8px', fontSize: 13 }}>Methodology</h4>
          <p style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--ts-text-secondary)' }}>
            {report.methodology.description}
          </p>
          <TextList items={report.methodology.steps} emptyText="No methodology steps recorded." />
          <div style={{ marginTop: 8 }}>
            <JsonBlock value={report.methodology.deterministicInputs} label="Deterministic inputs" />
          </div>
        </div>

        {report.indicators.length > 0 && (
          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 13 }}>Indicators</h4>
            <div className="ts-table-container">
              <table className="ts-table">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Value</th>
                    <th>Timeframe</th>
                    <th>As of</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {report.indicators.map((indicator, index) => (
                    <tr key={`${indicator.code}-${index}`}>
                      <td>{indicator.code}</td>
                      <td className="tabular-nums">{indicator.value}</td>
                      <td>{indicator.timeframe ?? '—'}</td>
                      <td style={{ fontSize: 11 }}>{formatTimestamp(indicator.asOf)}</td>
                      <td style={{ fontSize: 11 }}>{indicator.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div style={{ display: 'grid', gap: 12 }}>
          <h4 style={{ margin: 0, fontSize: 13 }}>Findings</h4>
          {report.findings.map((finding) => (
            <article key={finding.position} className="ts-card" style={{ padding: 16 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}>#{finding.position}</span>
                <strong style={{ fontSize: 13 }}>{finding.title}</strong>
                <StatusBadge status={finding.confidence} />
                <span style={{ fontSize: 11, color: 'var(--ts-text-muted)' }}>{finding.agentCode}</span>
              </div>
              <p
                style={{ margin: '8px 0', fontSize: 12, lineHeight: 1.6, color: 'var(--ts-text-secondary)' }}
              >
                {finding.summary}
              </p>
              <TextList items={finding.bullets} emptyText="No finding bullets." />
              {Object.keys(finding.metrics).length > 0 && (
                <div style={{ marginTop: 8 }}>
                  <JsonBlock value={finding.metrics} label="Finding metrics" />
                </div>
              )}
              <div style={{ marginTop: 8, fontSize: 11, color: 'var(--ts-text-muted)' }}>
                Confidence reasons: {finding.confidenceReasons.join(' ')}
              </div>
            </article>
          ))}
        </div>

        <div>
          <h4 style={{ margin: '0 0 8px', fontSize: 13 }}>Evidence</h4>
          <div className="ts-table-container">
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Kind</th>
                  <th>Dataset</th>
                  <th>Description</th>
                  <th>As of</th>
                  <th>Execution</th>
                </tr>
              </thead>
              <tbody>
                {report.evidence.map((evidence) => (
                  <tr key={evidence.id}>
                    <td>
                      <StatusBadge status={evidence.kind} />
                    </td>
                    <td>{evidence.dataset}</td>
                    <td style={{ maxWidth: 420, fontSize: 12 }}>{evidence.description}</td>
                    <td style={{ fontSize: 11 }}>{formatTimestamp(evidence.asOf)}</td>
                    <td style={{ fontSize: 10 }}>{evidence.executionId ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}
        >
          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 13 }}>Confidence</h4>
            <p style={{ margin: '0 0 8px', fontSize: 12 }}>
              {report.confidence.level} · {report.confidence.methodology}
            </p>
            <TextList items={report.confidence.reasons} emptyText="No confidence reasons." />
          </div>
          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 13 }}>Conflicts</h4>
            <TextList items={report.conflicts} emptyText="No conflicts recorded." />
          </div>
          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 13 }}>Risks</h4>
            <TextList items={report.risks} emptyText="No risks recorded." />
          </div>
          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 13 }}>Limitations</h4>
            <TextList items={report.limitations} emptyText="No limitations recorded." />
          </div>
        </div>

        <div>
          <h4 style={{ margin: '0 0 8px', fontSize: 13 }}>Markdown report</h4>
          <pre
            style={{
              margin: 0,
              padding: 16,
              borderRadius: 'var(--ts-radius-sm)',
              border: '1px solid var(--ts-border-subtle)',
              backgroundColor: 'var(--ts-bg-canvas-secondary)',
              color: 'var(--ts-text-secondary)',
              fontFamily: 'var(--ts-font-mono)',
              fontSize: 11,
              lineHeight: 1.6,
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              maxHeight: 480,
              overflow: 'auto',
            }}
          >
            {report.markdown}
          </pre>
        </div>
      </div>
    </SectionCard>
  );
}

export function ResearchReports({ api }: { api: Api }) {
  const [filters, setFilters] = useState<ResearchReportFilters>(EMPTY_REPORT_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState<ResearchReportFilters>(EMPTY_REPORT_FILTERS);
  const [data, setData] = useState<ResearchReportsData | null>(null);
  const [cursorHistory, setCursorHistory] = useState<Array<string | null>>([null]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [filterError, setFilterError] = useState<string>();
  const [reloadToken, setReloadToken] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AgentResearchReport | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string>();
  const requestSequence = useRef(0);
  const cursor = cursorHistory[cursorHistory.length - 1] ?? null;

  const loadPage = useCallback(
    async (nextCursor: string | null) => {
      const sequence = ++requestSequence.current;
      setLoading(true);
      setError(undefined);
      try {
        const page = await getAgentReports(api, buildReportQuery(appliedFilters, nextCursor));
        if (sequence === requestSequence.current) setData({ reports: page.data, page: page.page });
      } catch (loadError) {
        if (sequence === requestSequence.current)
          setError(problemMessage(loadError, 'Could not load research reports.'));
      } finally {
        if (sequence === requestSequence.current) setLoading(false);
      }
    },
    [api, appliedFilters],
  );

  useEffect(() => {
    void loadPage(null);
  }, [loadPage, reloadToken]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDetailError(undefined);
      return;
    }
    let alive = true;
    setDetailLoading(true);
    setDetailError(undefined);
    void getAgentReport(api, selectedId)
      .then((report) => {
        if (alive) setDetail(report);
      })
      .catch((loadError: unknown) => {
        if (alive) setDetailError(problemMessage(loadError, 'Could not load the research report.'));
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [api, selectedId]);

  const applyFilters = () => {
    const validation = validateReportFilters(filters);
    setFilterError(validation ?? undefined);
    if (validation) return;
    setAppliedFilters({ ...filters });
    setCursorHistory([null]);
    setReloadToken((value) => value + 1);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <button
        type="button"
        className="ts-btn ts-btn-secondary ts-btn-sm"
        onClick={() => void loadPage(cursor)}
        disabled={loading}
      >
        <IconRefresh size={13} /> {loading ? 'Loading…' : 'Refresh'}
      </button>
      <ResearchReportsView
        data={data}
        filters={filters}
        loading={loading}
        error={error}
        filterError={filterError}
        hasPrevious={cursorHistory.length > 1}
        hasNext={data?.page.hasMore ?? false}
        detail={detail}
        detailLoading={detailLoading}
        detailError={detailError}
        onFiltersChange={setFilters}
        onApply={applyFilters}
        onPrevious={() => {
          if (cursorHistory.length <= 1) return;
          const history = cursorHistory.slice(0, -1);
          setCursorHistory(history);
          void loadPage(history[history.length - 1] ?? null);
        }}
        onNext={() => {
          const nextCursor = data?.page.nextCursor;
          if (nextCursor) {
            setCursorHistory((history) => [...history, nextCursor]);
            void loadPage(nextCursor);
          }
        }}
        onOpenReport={setSelectedId}
        onCloseReport={() => setSelectedId(null)}
        onRetry={() => void loadPage(cursor)}
      />
    </div>
  );
}
