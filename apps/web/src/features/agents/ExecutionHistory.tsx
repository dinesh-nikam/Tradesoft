import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AGENT_EXECUTION_STATUSES } from '@tradesoft/contracts';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';
import { IconAgentExecutions, IconRefresh } from '../../components/icons.tsx';
import { EmptyState, ErrorState, PageHeader, SkeletonRows } from '../../components/ui.tsx';
import { getAgentExecutionDetail, getAgentExecutions } from './api.ts';
import { JsonBlock, SectionCard, StatusBadge, formatDuration, formatTimestamp } from './agent-ui.tsx';
import type { AgentExecution, AgentExecutionDetail, ApiPage } from './types.ts';

export interface ExecutionHistoryFilters {
  status: string;
  agentId: string;
  workflowId: string;
}

export const EMPTY_EXECUTION_FILTERS: ExecutionHistoryFilters = { status: '', agentId: '', workflowId: '' };

export function buildExecutionQuery(filters: ExecutionHistoryFilters, cursor?: string | null): string {
  const query = new URLSearchParams();
  if (filters.status) query.set('status', filters.status);
  if (filters.agentId.trim()) query.set('agentId', filters.agentId.trim());
  if (filters.workflowId.trim()) query.set('workflowId', filters.workflowId.trim());
  if (cursor) query.set('cursor', cursor);
  query.set('limit', '25');
  return `?${query.toString()}`;
}

export function validateExecutionFilters(filters: ExecutionHistoryFilters): string | null {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (filters.agentId.trim() && !uuid.test(filters.agentId.trim())) return 'Agent ID must be a UUID.';
  if (filters.workflowId.trim() && !uuid.test(filters.workflowId.trim()))
    return 'Workflow ID must be a UUID.';
  return null;
}

export interface ExecutionHistoryData {
  executions: AgentExecution[];
  page: ApiPage<AgentExecution>['page'];
}

export function ExecutionHistoryView({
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
  onOpenExecution,
  onRetry,
}: {
  data: ExecutionHistoryData | null;
  filters: ExecutionHistoryFilters;
  loading: boolean;
  error?: string | undefined;
  filterError?: string | undefined;
  hasPrevious: boolean;
  hasNext: boolean;
  detail: AgentExecutionDetail | null;
  detailLoading: boolean;
  detailError?: string | undefined;
  onFiltersChange?: (filters: ExecutionHistoryFilters) => void;
  onApply?: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  onOpenExecution?: (id: string) => void;
  onRetry?: () => void;
}) {
  const update = (patch: Partial<ExecutionHistoryFilters>) => onFiltersChange?.({ ...filters, ...patch });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <PageHeader
        icon={<IconAgentExecutions size={24} style={{ color: 'var(--ts-primary)' }} />}
        title="Execution History"
        subtitle="Query durable agent executions, inspect ordered steps and events, and page through results with opaque cursors."
        badge={<span className="ts-badge ts-badge-info">agent:read</span>}
      />

      <div className="ts-card" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, minWidth: 180 }}>
          Status
          <select
            className="ts-select"
            value={filters.status}
            onChange={(event) => update({ status: event.target.value })}
          >
            <option value="">All statuses</option>
            {AGENT_EXECUTION_STATUSES.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, flex: '1 1 240px' }}>
          Agent ID
          <input
            className="ts-input"
            value={filters.agentId}
            onChange={(event) => update({ agentId: event.target.value })}
            placeholder="UUID"
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, flex: '1 1 240px' }}>
          Workflow ID
          <input
            className="ts-input"
            value={filters.workflowId}
            onChange={(event) => update({ workflowId: event.target.value })}
            placeholder="UUID"
          />
        </label>
        <button type="button" className="ts-btn ts-btn-primary" onClick={onApply} disabled={loading}>
          Apply filters
        </button>
      </div>

      {filterError && <ErrorState message={filterError} />}
      {error && <ErrorState message={error} {...(onRetry ? { onRetry } : {})} />}

      {loading && !data ? (
        <div className="ts-card" aria-busy="true" aria-label="Loading execution history">
          <div className="ts-table-container">
            <table className="ts-table">
              <tbody>
                <SkeletonRows rows={7} columns={6} />
              </tbody>
            </table>
          </div>
        </div>
      ) : data && data.executions.length === 0 && !error ? (
        <EmptyState
          title="No executions match these filters"
          detail="Change the status, agent, or workflow filter. The history never substitutes sample executions."
        />
      ) : data ? (
        <SectionCard
          title="Execution results"
          subtitle={`${data.executions.length} execution${data.executions.length === 1 ? '' : 's'} on this page`}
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
                  <th>Execution</th>
                  <th>Workflow</th>
                  <th>Status</th>
                  <th>Remote outcome</th>
                  <th>Created</th>
                  <th>Deadline</th>
                </tr>
              </thead>
              <tbody>
                {data.executions.map((execution) => (
                  <tr key={execution.id}>
                    <td>
                      <button
                        type="button"
                        className="ts-btn ts-btn-secondary ts-btn-sm"
                        onClick={() => onOpenExecution?.(execution.id)}
                      >
                        {execution.id}
                      </button>
                    </td>
                    <td style={{ fontSize: 11 }}>
                      <div className="tabular-nums">{execution.workflowId}</div>
                      <div style={{ color: 'var(--ts-text-muted)' }}>v{execution.workflowVersion}</div>
                    </td>
                    <td>
                      <StatusBadge status={execution.status} />
                    </td>
                    <td>
                      <StatusBadge status={execution.remoteOutcomeState} />
                    </td>
                    <td style={{ fontSize: 11 }}>{formatTimestamp(execution.createdAt)}</td>
                    <td style={{ fontSize: 11 }}>{formatTimestamp(execution.deadline)}</td>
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
          aria-busy="true"
          aria-label="Loading execution detail"
          style={{ padding: 20, fontSize: 12, color: 'var(--ts-text-muted)' }}
        >
          Loading execution detail…
        </div>
      )}
      {detailError && <ErrorState message={detailError} />}
      {detail && <ExecutionDetailPanel detail={detail} />}
    </div>
  );
}

function ExecutionDetailPanel({ detail }: { detail: AgentExecutionDetail }) {
  const { execution, steps, events } = detail;
  return (
    <SectionCard title="Execution detail" subtitle={`Ordered evidence for ${execution.id}`}>
      <div style={{ padding: 16, display: 'grid', gap: 16 }}>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: 10,
            fontSize: 12,
          }}
        >
          <Detail label="Status" value={<StatusBadge status={execution.status} />} />
          <Detail label="Remote outcome" value={<StatusBadge status={execution.remoteOutcomeState} />} />
          <Detail label="Workflow" value={`${execution.workflowId} v${execution.workflowVersion}`} />
          <Detail label="Started" value={formatTimestamp(execution.startedAt)} />
          <Detail label="Completed" value={formatTimestamp(execution.completedAt)} />
          <Detail label="Cancellation requested" value={formatTimestamp(execution.cancellationRequestedAt)} />
          <Detail label="Budget" value={`${execution.budget.currency} ${execution.budget.maxCost}`} />
          <Detail label="Fingerprint" value={execution.fingerprint} />
        </div>

        <div>
          <h4 style={{ margin: '0 0 8px', fontSize: 13 }}>Steps</h4>
          {steps.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--ts-text-muted)' }}>No step records are available.</div>
          ) : (
            <div className="ts-table-container">
              <table className="ts-table">
                <thead>
                  <tr>
                    <th>Step</th>
                    <th>Status</th>
                    <th>Attempts</th>
                    <th>Started</th>
                    <th>Ended</th>
                  </tr>
                </thead>
                <tbody>
                  {steps.map((step) => (
                    <tr key={step.stepKey}>
                      <td style={{ fontWeight: 600 }}>{step.stepKey}</td>
                      <td>
                        <StatusBadge status={step.status} />
                      </td>
                      <td>{step.attemptCount}</td>
                      <td style={{ fontSize: 11 }}>{formatTimestamp(step.startedAt)}</td>
                      <td style={{ fontSize: 11 }}>{formatTimestamp(step.endedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}
        >
          {steps
            .filter((step) => step.error)
            .map((step) => (
              <JsonBlock key={`error-${step.stepKey}`} value={step.error} label={`${step.stepKey} error`} />
            ))}
        </div>

        <div>
          <h4 style={{ margin: '0 0 8px', fontSize: 13 }}>Events</h4>
          {events.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--ts-text-muted)' }}>
              No execution events are recorded.
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 8 }}>
              {events.map((event) => (
                <details
                  key={event.id}
                  style={{
                    border: '1px solid var(--ts-border-subtle)',
                    borderRadius: 'var(--ts-radius-sm)',
                    padding: 10,
                  }}
                >
                  <summary style={{ cursor: 'pointer', fontSize: 12 }}>
                    #{event.sequence} · {event.type} · {formatTimestamp(event.createdAt)}
                  </summary>
                  <div style={{ marginTop: 8 }}>
                    <JsonBlock value={event.payload} label="Event payload" />
                  </div>
                </details>
              ))}
            </div>
          )}
        </div>

        {detail.childExecutionIds.length > 0 && (
          <div style={{ fontSize: 12 }}>
            <strong>Child executions:</strong> {detail.childExecutionIds.join(', ')}
          </div>
        )}
        {detail.reportIds.length > 0 && (
          <div style={{ fontSize: 12 }}>
            <strong>Research reports:</strong> {detail.reportIds.join(', ')}
          </div>
        )}
        {execution.startedAt && execution.completedAt && (
          <div style={{ fontSize: 12, color: 'var(--ts-text-muted)' }}>
            Duration: {formatDuration(Date.parse(execution.completedAt) - Date.parse(execution.startedAt))}
          </div>
        )}
      </div>
    </SectionCard>
  );
}

function Detail({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
      <span style={{ color: 'var(--ts-text-muted)', fontSize: 11 }}>{label}</span>
      <span style={{ fontSize: 12, overflowWrap: 'anywhere' }}>{value}</span>
    </div>
  );
}

export function ExecutionHistory({
  api,
  initialExecutionId,
}: {
  api: Api;
  initialExecutionId?: string | null;
}) {
  const [filters, setFilters] = useState<ExecutionHistoryFilters>(EMPTY_EXECUTION_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState<ExecutionHistoryFilters>(EMPTY_EXECUTION_FILTERS);
  const [data, setData] = useState<ExecutionHistoryData | null>(null);
  const [cursorHistory, setCursorHistory] = useState<Array<string | null>>([null]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [filterError, setFilterError] = useState<string>();
  const [reloadToken, setReloadToken] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(initialExecutionId ?? null);
  const [detail, setDetail] = useState<AgentExecutionDetail | null>(null);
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
        const page = await getAgentExecutions(api, buildExecutionQuery(appliedFilters, nextCursor));
        if (sequence === requestSequence.current) setData({ executions: page.data, page: page.page });
      } catch (loadError) {
        if (sequence === requestSequence.current)
          setError(problemMessage(loadError, 'Could not load execution history.'));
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
    setSelectedId(initialExecutionId ?? null);
  }, [initialExecutionId]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDetailError(undefined);
      return;
    }
    let alive = true;
    setDetailLoading(true);
    setDetailError(undefined);
    void getAgentExecutionDetail(api, selectedId)
      .then((next) => {
        if (alive) setDetail(next);
      })
      .catch((loadError: unknown) => {
        if (alive) setDetailError(problemMessage(loadError, 'Could not load execution detail.'));
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [api, selectedId]);

  const applyFilters = () => {
    const validation = validateExecutionFilters(filters);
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
      <ExecutionHistoryView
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
        onOpenExecution={setSelectedId}
        onRetry={() => void loadPage(cursor)}
      />
    </div>
  );
}
