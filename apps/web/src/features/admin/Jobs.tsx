import { useCallback, useEffect, useState } from 'react';
import { problemMessage, type Api } from '../../lib/api.ts';

interface Job {
  id: string;
  jobType: string;
  queue: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  completedAt: string | null;
}

interface JobDetail extends Job {
  payload: unknown;
  runAfter: string;
  lastError: { name?: string; message?: string; attempt?: number; at?: string } | null;
  correlationId: string;
}

interface Attempt {
  attemptNo: number;
  workerId: string;
  status: string;
  startedAt: string;
  durationMs: number | null;
  error: { message?: string } | null;
}

/**
 * Job administration (03 §5.4, 05 §11.10): list jobs by status, inspect a dead letter's error and attempts,
 * retry it with job:retry, or cancel a queued job with job:cancel.
 */
export function Jobs({ api, perms }: { api: Api; perms: ReadonlySet<string> }) {
  const [status, setStatus] = useState('DEAD_LETTER');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selected, setSelected] = useState<(JobDetail & { history: Attempt[] }) | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = status ? `?status=${status}` : '';
      setJobs((await api.request<{ data: Job[] }>('GET', `/admin/jobs${q}`)).data);
    } catch (err) {
      setMessage(problemMessage(err, 'Failed to load background jobs'));
    } finally {
      setLoading(false);
    }
  }, [api, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const open = async (id: string) => {
    try {
      const [detail, attempts] = await Promise.all([
        api.request<JobDetail>('GET', `/admin/jobs/${id}`),
        api.request<{ data: Attempt[] }>('GET', `/admin/jobs/${id}/attempts`),
      ]);
      setSelected({ ...detail, history: attempts.data });
    } catch (err) {
      setMessage(problemMessage(err, 'The job could not be loaded'));
    }
  };

  const act = async (id: string, action: 'retry' | 'cancel') => {
    try {
      await api.request('POST', `/admin/jobs/${id}/${action}`);
      setMessage(action === 'retry' ? 'The job is queued again.' : 'The job is cancelled.');
      setSelected(null);
      await load();
    } catch (err) {
      setMessage(problemMessage(err, `The ${action} failed`));
    }
  };

  const getStatusBadge = (s: string) => {
    switch (s) {
      case 'COMPLETED':
        return <span className="ts-badge ts-badge-success">{s}</span>;
      case 'RUNNING':
        return <span className="ts-badge ts-badge-warning">{s}</span>;
      case 'QUEUED':
        return <span className="ts-badge ts-badge-info">{s}</span>;
      case 'DEAD_LETTER':
      case 'FAILED':
        return <span className="ts-badge ts-badge-danger">{s}</span>;
      default:
        return <span className="ts-badge ts-badge-neutral">{s}</span>;
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Page Header */}
      <div
        className="ts-card"
        style={{
          position: 'relative',
          overflow: 'hidden',
          padding: '20px 24px',
          border: '1px solid var(--ts-border-subtle)',
          borderRadius: 'var(--ts-radius-lg)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div style={{ position: 'relative', zIndex: 1 }}>
          <h2 className="ts-page-title" style={{ margin: '0 0 4px 0' }}>
            Background Jobs
          </h2>
          <p style={{ color: 'var(--ts-text-secondary)', fontSize: 13, margin: 0 }}>
            Inspect worker queues, dead-letter items, error traces, and retry operations.
          </p>
        </div>
      </div>

      {message && (
        <div className="ts-alert ts-alert-success" role="status">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            style={{ flexShrink: 0 }}
          >
            <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
            <polyline points="22 4 12 14.01 9 11.01" />
          </svg>
          <div>{message}</div>
        </div>
      )}

      {/* Filter and Control Bar */}
      <div
        className="ts-card"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 16,
          padding: '12px 18px',
          backgroundColor: 'var(--ts-bg-surface)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <label className="ts-label" style={{ margin: 0 }}>
            Status
          </label>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="ts-select"
            style={{ width: 170 }}
          >
            <option value="">All Statuses</option>
            {['QUEUED', 'RUNNING', 'COMPLETED', 'DEAD_LETTER', 'CANCELLED'].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="ts-btn ts-btn-secondary"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {/* Jobs Table */}
      <div className="ts-table-container">
        <table className="ts-table">
          <thead>
            <tr>
              <th>Created</th>
              <th>Type</th>
              <th>Queue</th>
              <th>Status</th>
              <th>Attempts</th>
              <th style={{ textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {jobs.length === 0 ? (
              <tr>
                <td
                  colSpan={6}
                  style={{ padding: 30, textAlign: 'center', color: 'var(--ts-text-tertiary)' }}
                >
                  {loading ? 'Loading queue jobs…' : 'No jobs found in selected status.'}
                </td>
              </tr>
            ) : (
              jobs.map((j) => (
                <tr key={j.id}>
                  <td>
                    <button
                      type="button"
                      onClick={() => void open(j.id)}
                      className="tabular-nums"
                      style={{
                        background: 'none',
                        border: 'none',
                        color: 'var(--ts-primary)',
                        cursor: 'pointer',
                        fontWeight: 600,
                        padding: 0,
                        textDecoration: 'underline',
                      }}
                    >
                      {new Date(j.createdAt).toLocaleString()}
                    </button>
                  </td>
                  <td style={{ fontWeight: 600 }}>{j.jobType}</td>
                  <td>
                    <span className="ts-badge ts-badge-neutral">{j.queue}</span>
                  </td>
                  <td>{getStatusBadge(j.status)}</td>
                  <td className="tabular-nums" style={{ color: 'var(--ts-text-secondary)' }}>
                    {j.attempts} of {j.maxAttempts}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', gap: 6 }}>
                      {j.status === 'DEAD_LETTER' && perms.has('job:retry') && (
                        <button
                          type="button"
                          onClick={() => void act(j.id, 'retry')}
                          className="ts-btn ts-btn-primary ts-btn-sm"
                        >
                          Retry
                        </button>
                      )}
                      {j.status === 'QUEUED' && perms.has('job:cancel') && (
                        <button
                          type="button"
                          onClick={() => void act(j.id, 'cancel')}
                          className="ts-btn ts-btn-danger ts-btn-sm"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Detailed Inspection Drawer/Card */}
      {selected && (
        <article
          aria-label="Job detail"
          className="ts-card"
          style={{
            backgroundColor: 'var(--ts-bg-surface-elevated)',
            border: '1px solid var(--ts-border-medium)',
          }}
        >
          <div className="ts-card-header">
            <div>
              <h3 className="ts-card-title">
                {selected.jobType} — {selected.status}
              </h3>
              <p className="ts-card-subtitle tabular-nums" style={{ marginTop: 2 }}>
                Job ID: {selected.id} | Correlation: {selected.correlationId}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelected(null)}
              className="ts-btn ts-btn-secondary ts-btn-sm"
            >
              Close
            </button>
          </div>

          <div style={{ marginBottom: 16 }}>
            <div
              style={{ fontSize: 12, fontWeight: 600, color: 'var(--ts-text-secondary)', marginBottom: 6 }}
            >
              Payload:
            </div>
            <div
              style={{
                backgroundColor: 'var(--ts-bg-input)',
                padding: '10px 14px',
                borderRadius: 'var(--ts-radius-md)',
                border: '1px solid var(--ts-border-subtle)',
                fontFamily: 'var(--ts-font-mono)',
                fontSize: 12,
                color: 'var(--ts-text-primary)',
                overflowX: 'auto',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
              }}
            >
              <code>{JSON.stringify(selected.payload, null, 2)}</code>
            </div>
          </div>

          {selected.lastError && (
            <div className="ts-alert ts-alert-error" role="alert" style={{ marginBottom: 16 }}>
              <div>
                <strong>{selected.lastError.name}:</strong> {selected.lastError.message} (attempt{' '}
                {selected.lastError.attempt}, {selected.lastError.at})
              </div>
            </div>
          )}

          <div style={{ marginTop: 12 }}>
            <h4 style={{ fontSize: 13, fontWeight: 600, marginBottom: 8, color: 'var(--ts-text-secondary)' }}>
              Execution Attempts History
            </h4>
            <div className="ts-table-container">
              <table className="ts-table">
                <thead>
                  <tr>
                    <th>Attempt</th>
                    <th>Worker</th>
                    <th>Status</th>
                    <th>Started</th>
                    <th>Duration</th>
                    <th>Error</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.history.map((a) => (
                    <tr key={a.attemptNo}>
                      <td className="tabular-nums">{a.attemptNo}</td>
                      <td style={{ fontFamily: 'var(--ts-font-mono)', fontSize: 12 }}>{a.workerId}</td>
                      <td>{getStatusBadge(a.status)}</td>
                      <td className="tabular-nums">{new Date(a.startedAt).toLocaleString()}</td>
                      <td className="tabular-nums">{a.durationMs === null ? '—' : `${a.durationMs} ms`}</td>
                      <td style={{ color: 'var(--ts-bearish)', fontSize: 12 }}>{a.error?.message ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </article>
      )}
    </div>
  );
}
