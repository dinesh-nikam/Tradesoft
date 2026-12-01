import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiProblem, problemMessage, type Api } from '../../lib/api.ts';

interface Source {
  id: string;
  code: string;
  name: string;
  kind: string;
  exchangeCode: string | null;
  config: { adapter?: string };
  isActive: boolean;
}

interface Batch {
  id: string;
  source: { id: string; code: string; name: string };
  exchangeCode: string;
  batchType: string;
  status: string;
  timeframe: string | null;
  supersedesBatchId: string | null;
  supersededByBatchId: string | null;
  file: { originalFilename: string; byteSize: number; sha256: string } | null;
  counts: {
    totalRows: number;
    acceptedRows: number;
    rejectedRows: number;
    insertedBars: number;
    updatedBars: number;
    unchangedBars: number;
  };
  errorSummary: {
    primaryCode?: string;
    message?: string;
    checks?: { code: string; passed: boolean; detail?: string }[];
  } | null;
  requestedBy: { displayName: string } | null;
  receivedAt: string;
  completedAt: string | null;
}

interface Reject {
  rowNumber: number;
  code: string;
  message: string;
  field: string | null;
  rawRow: Record<string, string>;
}

const TERMINAL = ['COMPLETED', 'VALIDATION_FAILED', 'PROCESSING_FAILED', 'RECONCILIATION_FAILED'];
const ADAPTERS = ['csv.generic.eod', 'csv.nse.bhavcopy', 'csv.bse.bhavcopy', 'csv.mcx.eod', 'csv.ncdex.eod'];
const REFERENCE_KINDS = [
  'CALENDAR',
  'INSTRUMENTS',
  'SECTOR_MEMBERSHIPS',
  'INDEX_MEMBERSHIPS',
  'CORPORATE_ACTIONS',
  'GROUP_MEMBERS',
];

/**
 * The Imports screen (08 Phase 5): upload a file, follow its batch through validation, persistence and
 * reconciliation, browse and export its rejects, reprocess it, or submit a correction. Every control appears
 * only with the permission its endpoint needs.
 */
export function Imports({ api, perms }: { api: Api; perms: ReadonlySet<string> }) {
  const [sources, setSources] = useState<Source[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState<Batch | null>(null);
  const [rejects, setRejects] = useState<{ data: Reject[]; next: string | null }>({ data: [], next: null });
  const [batchType, setBatchType] = useState('EOD_CSV');
  const [message, setMessage] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const loadSources = useCallback(async () => {
    setSources((await api.request<{ data: Source[] }>('GET', '/ingestion/sources')).data);
  }, [api]);
  const loadBatches = useCallback(async () => {
    const q = status ? `&status=${status}` : '';
    setBatches((await api.request<{ data: Batch[] }>('GET', `/ingestion/batches?limit=50${q}`)).data);
  }, [api, status]);

  const open = useCallback(
    async (id: string) => {
      try {
        setSelected(await api.request<Batch>('GET', `/ingestion/batches/${id}`));
        const page = await api.request<{ data: Reject[]; page: { nextCursor: string | null } }>(
          'GET',
          `/ingestion/batches/${id}/rejects?limit=50`,
        );
        setRejects({ data: page.data, next: page.page.nextCursor });
      } catch (err) {
        setMessage(problemMessage(err, 'The batch could not be loaded'));
      }
    },
    [api],
  );

  useEffect(() => {
    void loadSources();
  }, [loadSources]);
  useEffect(() => {
    void loadBatches();
  }, [loadBatches]);

  useEffect(() => {
    if (batches.every((b) => TERMINAL.includes(b.status))) return;
    const timer = setInterval(() => {
      void loadBatches();
      if (selected && !TERMINAL.includes(selected.status)) void open(selected.id);
    }, 3000);
    return () => clearInterval(timer);
  }, [batches, selected, loadBatches, open]);

  const moreRejects = async () => {
    if (!selected || !rejects.next) return;
    const page = await api.request<{ data: Reject[]; page: { nextCursor: string | null } }>(
      'GET',
      `/ingestion/batches/${selected.id}/rejects?limit=50&cursor=${rejects.next}`,
    );
    setRejects({ data: [...rejects.data, ...page.data], next: page.page.nextCursor });
  };

  const exportRejects = async () => {
    if (!selected) return;
    try {
      const csv = await api.request<string>('GET', `/ingestion/batches/${selected.id}/rejects.csv`);
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `rejects-${selected.id}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setMessage(problemMessage(err, 'The export failed'));
    }
  };

  const submit = async (path: string, form: FormData, done: string) => {
    try {
      const out = await api.request<{ batchId: string; status: string }>('POST', path, form, {
        'idempotency-key': crypto.randomUUID(),
      });
      setMessage(`${done} Batch ${out.batchId.slice(0, 8)} is ${out.status}.`);
      await loadBatches();
      await open(out.batchId);
      return true;
    } catch (err) {
      const existing =
        err instanceof ApiProblem
          ? (err.problem as unknown as { existingBatchId?: string }).existingBatchId
          : undefined;
      setMessage(problemMessage(err, 'The upload failed'));
      if (existing) await open(existing);
      return false;
    }
  };

  const upload = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const target = e.currentTarget;
    const form = new FormData(target);
    for (const [k, v] of [...form.entries()]) if (v === '') form.delete(k);
    setUploading(true);
    try {
      if (await submit('/ingestion/uploads', form, 'Uploaded.')) target.reset();
    } finally {
      setUploading(false);
    }
  };

  const correct = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selected) return;
    const target = e.currentTarget;
    const form = new FormData(target);
    form.set('sourceId', selected.source.id);
    form.set('exchangeCode', selected.exchangeCode);
    form.set('supersedesBatchId', selected.id);
    if (await submit('/market-data/corrections', form, 'Correction submitted.')) target.reset();
  };

  const act = async (action: 'reprocess' | 'reconcile') => {
    if (!selected) return;
    try {
      const out = await api.request<{ batchId: string }>(
        'POST',
        `/ingestion/batches/${selected.id}/${action}`,
      );
      setMessage(
        action === 'reprocess' ? 'A new batch was created from the same file.' : 'Reconciliation queued.',
      );
      await loadBatches();
      await open(out.batchId);
    } catch (err) {
      setMessage(problemMessage(err, `The ${action} request failed`));
    }
  };

  const createSource = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const target = e.currentTarget;
    const f = new FormData(target);
    try {
      await api.request('POST', '/ingestion/sources', {
        code: String(f.get('code')),
        name: String(f.get('name')),
        kind: 'CSV',
        ...(f.get('exchangeCode') ? { exchangeCode: String(f.get('exchangeCode')) } : {}),
        config: { adapter: String(f.get('adapter')) },
      });
      setMessage('Data source created.');
      target.reset();
      await loadSources();
    } catch (err) {
      setMessage(problemMessage(err, 'The data source could not be created'));
    }
  };

  const toggleSource = async (s: Source) => {
    try {
      await api.request('PATCH', `/ingestion/sources/${s.id}`, { isActive: !s.isActive });
      await loadSources();
    } catch (err) {
      setMessage(problemMessage(err, 'The data source could not be changed'));
    }
  };

  const getStatusBadge = (s: string) => {
    switch (s) {
      case 'COMPLETED':
        return <span className="ts-badge ts-badge-success">{s}</span>;
      case 'PROCESSING':
      case 'VALIDATING':
        return <span className="ts-badge ts-badge-warning">{s}</span>;
      case 'RECEIVED':
      case 'VALIDATED':
        return <span className="ts-badge ts-badge-info">{s}</span>;
      default:
        return <span className="ts-badge ts-badge-danger">{s}</span>;
    }
  };

  const active = sources.filter((s) => s.isActive);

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
            Imports & Market Data Ingestion
          </h2>
          <p style={{ color: 'var(--ts-text-secondary)', fontSize: 13, margin: 0 }}>
            Upload bhavcopy files, audit staging batches, inspect validation rejections, and trigger
            reconciliations.
          </p>
        </div>
      </div>

      {message && (
        <div className="ts-alert ts-alert-success" role="status">
          <div>{message}</div>
        </div>
      )}

      {/* Upload File Form */}
      {perms.has('ingestion:submit') && (
        <div className="ts-card" style={{ backgroundColor: 'var(--ts-bg-surface)' }}>
          <div className="ts-card-header">
            <h3 className="ts-card-title">Upload Market Data File</h3>
          </div>
          <form
            onSubmit={(e) => void upload(e)}
            style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
          >
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: 12,
              }}
            >
              <div>
                <label className="ts-label">File (.csv, .txt)</label>
                <input name="file" type="file" accept=".csv,.txt" className="ts-input" required />
              </div>
              <div>
                <label className="ts-label">Data Source</label>
                <select name="sourceId" className="ts-select" required>
                  {active.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} ({s.name})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="ts-label">Exchange Code</label>
                <input
                  name="exchangeCode"
                  defaultValue="NSE"
                  className="ts-input"
                  required
                  pattern="[A-Z]{2,8}"
                />
              </div>
              <div>
                <label className="ts-label">Batch Type</label>
                <select
                  name="batchType"
                  value={batchType}
                  onChange={(e) => setBatchType(e.target.value)}
                  className="ts-select"
                >
                  <option value="EOD_CSV">End of day</option>
                  <option value="INTRADAY_CSV">Intraday</option>
                  <option value="REFERENCE">Reference data</option>
                </select>
              </div>
              {batchType === 'INTRADAY_CSV' && (
                <div>
                  <label className="ts-label">Timeframe</label>
                  <select name="timeframe" className="ts-select">
                    {['15m', '60m', '75m', '120m', '240m'].map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {batchType === 'REFERENCE' && (
                <div>
                  <label className="ts-label">Reference Kind</label>
                  <select name="referenceKind" className="ts-select">
                    {REFERENCE_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {k}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <button
              type="submit"
              disabled={active.length === 0 || uploading}
              className="ts-btn ts-btn-primary"
              style={{ alignSelf: 'flex-start', marginTop: 4 }}
            >
              {uploading ? 'Uploading…' : 'Upload File'}
            </button>
          </form>
        </div>
      )}

      {/* Batches Filter & Table */}
      <div className="ts-card" style={{ backgroundColor: 'var(--ts-bg-surface)' }}>
        <div className="ts-card-header">
          <h3 className="ts-card-title">Batches</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <label className="ts-label" style={{ margin: 0 }}>
              Status
            </label>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="ts-select"
              style={{ width: 150 }}
            >
              <option value="">All Statuses</option>
              {['RECEIVED', 'VALIDATING', 'VALIDATED', 'PROCESSING', ...TERMINAL].map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void loadBatches()}
              className="ts-btn ts-btn-secondary ts-btn-sm"
            >
              Refresh
            </button>
          </div>
        </div>

        <div className="ts-table-container">
          <table className="ts-table">
            <thead>
              <tr>
                <th>Received</th>
                <th>File</th>
                <th>Exchange</th>
                <th>Type</th>
                <th>Status</th>
                <th style={{ textAlign: 'right' }}>Total Rows</th>
                <th style={{ textAlign: 'right' }}>Rejected</th>
              </tr>
            </thead>
            <tbody>
              {batches.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    style={{ padding: 24, textAlign: 'center', color: 'var(--ts-text-tertiary)' }}
                  >
                    No ingestion batches found.
                  </td>
                </tr>
              ) : (
                batches.map((b) => (
                  <tr key={b.id} aria-selected={selected?.id === b.id}>
                    <td>
                      <button
                        type="button"
                        onClick={() => void open(b.id)}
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
                        {new Date(b.receivedAt).toLocaleString()}
                      </button>
                    </td>
                    <td style={{ color: 'var(--ts-text-secondary)' }}>{b.file?.originalFilename ?? '—'}</td>
                    <td>
                      <span className="ts-badge ts-badge-neutral">{b.exchangeCode}</span>
                    </td>
                    <td style={{ fontSize: 12 }}>{b.batchType}</td>
                    <td>{getStatusBadge(b.status)}</td>
                    <td style={{ textAlign: 'right' }} className="tabular-nums">
                      {b.counts.totalRows}
                    </td>
                    <td style={{ textAlign: 'right' }} className="tabular-nums">
                      {b.counts.rejectedRows > 0 ? (
                        <span style={{ color: 'var(--ts-bearish)', fontWeight: 600 }}>
                          {b.counts.rejectedRows}
                        </span>
                      ) : (
                        b.counts.rejectedRows
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Selected Batch Inspection Drawer */}
      {selected && (
        <article
          aria-label="Batch detail"
          className="ts-card"
          style={{
            backgroundColor: 'var(--ts-bg-surface-elevated)',
            border: '1px solid var(--ts-border-medium)',
          }}
        >
          <div className="ts-card-header">
            <div>
              <h3 className="ts-card-title">
                Batch {selected.id.slice(0, 8)} — {selected.status}
              </h3>
              <p className="ts-card-subtitle" style={{ marginTop: 2 }}>
                {selected.source.name}, {selected.exchangeCode}, {selected.batchType}
                {selected.timeframe ? ` ${selected.timeframe}` : ''}
                {selected.requestedBy ? `, by ${selected.requestedBy.displayName}` : ''}.{' '}
                {selected.file && `${selected.file.originalFilename} (${selected.file.byteSize} bytes).`}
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

          <div
            style={{
              padding: 12,
              backgroundColor: 'var(--ts-bg-input)',
              borderRadius: 'var(--ts-radius-md)',
              border: '1px solid var(--ts-border-subtle)',
              marginBottom: 16,
              fontSize: 13,
            }}
          >
            <p style={{ margin: 0 }}>
              Rows {selected.counts.totalRows}: accepted <strong>{selected.counts.acceptedRows}</strong>,
              rejected{' '}
              <strong style={{ color: selected.counts.rejectedRows > 0 ? 'var(--ts-bearish)' : 'inherit' }}>
                {selected.counts.rejectedRows}
              </strong>
              . Bars inserted <strong>{selected.counts.insertedBars}</strong>, updated{' '}
              <strong>{selected.counts.updatedBars}</strong>, unchanged {selected.counts.unchangedBars}.
            </p>
          </div>

          {selected.supersedesBatchId && (
            <p style={{ fontSize: 13 }}>
              Supersedes{' '}
              <button
                type="button"
                onClick={() => void open(selected.supersedesBatchId!)}
                className="ts-btn ts-btn-secondary ts-btn-sm"
              >
                {selected.supersedesBatchId.slice(0, 8)}
              </button>
            </p>
          )}
          {selected.supersededByBatchId && (
            <p style={{ fontSize: 13 }}>
              Superseded by{' '}
              <button
                type="button"
                onClick={() => void open(selected.supersededByBatchId!)}
                className="ts-btn ts-btn-secondary ts-btn-sm"
              >
                {selected.supersededByBatchId.slice(0, 8)}
              </button>
            </p>
          )}

          {selected.errorSummary?.primaryCode && (
            <div className="ts-alert ts-alert-error" role="alert">
              <div>
                <strong>{selected.errorSummary.primaryCode}:</strong> {selected.errorSummary.message}
              </div>
            </div>
          )}

          {selected.errorSummary?.checks && (
            <ul style={{ margin: '0 0 16px 20px', fontSize: 13 }}>
              {selected.errorSummary.checks.map((c) => (
                <li key={c.code} style={{ color: c.passed ? 'var(--ts-bullish)' : 'var(--ts-bearish)' }}>
                  {c.passed ? 'Passed' : 'Failed'} {c.code}
                  {c.detail ? ` — ${c.detail}` : ''}
                </li>
              ))}
            </ul>
          )}

          <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
            {perms.has('ingestion:retry') && TERMINAL.includes(selected.status) && selected.file && (
              <button
                type="button"
                onClick={() => void act('reprocess')}
                className="ts-btn ts-btn-secondary ts-btn-sm"
              >
                Reprocess the file
              </button>
            )}
            {perms.has('ingestion:reconcile') && selected.status === 'PROCESSING' && (
              <button
                type="button"
                onClick={() => void act('reconcile')}
                className="ts-btn ts-btn-primary ts-btn-sm"
              >
                Run reconciliation
              </button>
            )}
          </div>

          <h4 style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>Rejected rows</h4>
          {rejects.data.length === 0 ? (
            <p style={{ color: 'var(--ts-text-tertiary)', fontSize: 13 }}>None.</p>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void exportRejects()}
                className="ts-btn ts-btn-secondary ts-btn-sm"
                style={{ marginBottom: 10 }}
              >
                Download as CSV
              </button>
              <div className="ts-table-container">
                <table className="ts-table">
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Code</th>
                      <th>Field</th>
                      <th>Message</th>
                      <th>Row as received</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rejects.data.map((r) => (
                      <tr key={r.rowNumber}>
                        <td className="tabular-nums">{r.rowNumber}</td>
                        <td>
                          <span className="ts-badge ts-badge-danger">{r.code}</span>
                        </td>
                        <td>{r.field ?? ''}</td>
                        <td style={{ color: 'var(--ts-bearish)' }}>{r.message}</td>
                        <td>
                          <code style={{ fontFamily: 'var(--ts-font-mono)', fontSize: 11 }}>
                            {Object.values(r.rawRow).join(',')}
                          </code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {rejects.next && (
                <button
                  type="button"
                  onClick={() => void moreRejects()}
                  className="ts-btn ts-btn-secondary ts-btn-sm"
                  style={{ marginTop: 10 }}
                >
                  More rejects
                </button>
              )}
            </>
          )}

          {perms.has('marketdata:correct') &&
            TERMINAL.includes(selected.status) &&
            selected.batchType !== 'REFERENCE' && (
              <form
                onSubmit={(e) => void correct(e)}
                style={{ marginTop: 20, borderTop: '1px solid var(--ts-border-subtle)', paddingTop: 16 }}
              >
                <h4 style={{ fontSize: 14, fontWeight: 600, marginBottom: 10 }}>
                  Submit a correction for this batch
                </h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div>
                    <label className="ts-label">Corrected file (.csv, .txt)</label>
                    <input name="file" type="file" accept=".csv,.txt" className="ts-input" required />
                  </div>
                  <div>
                    <label className="ts-label">Justification (20 to 1,000 characters)</label>
                    <textarea
                      name="justification"
                      required
                      minLength={20}
                      maxLength={1000}
                      rows={3}
                      className="ts-textarea"
                    />
                  </div>
                  <button type="submit" className="ts-btn ts-btn-primary" style={{ alignSelf: 'flex-start' }}>
                    Submit correction
                  </button>
                </div>
              </form>
            )}
        </article>
      )}

      {/* Data Sources Section */}
      {perms.has('settings:write') && (
        <div className="ts-card" style={{ backgroundColor: 'var(--ts-bg-surface)' }}>
          <div className="ts-card-header">
            <h3 className="ts-card-title">Data sources</h3>
          </div>
          <div className="ts-table-container" style={{ marginBottom: 16 }}>
            <table className="ts-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Name</th>
                  <th>Exchange</th>
                  <th>Adapter</th>
                  <th style={{ textAlign: 'right' }}>Active Status</th>
                </tr>
              </thead>
              <tbody>
                {sources.map((s) => (
                  <tr key={s.id}>
                    <td style={{ fontWeight: 600, fontFamily: 'var(--ts-font-mono)' }}>{s.code}</td>
                    <td>{s.name}</td>
                    <td>
                      <span className="ts-badge ts-badge-neutral">{s.exchangeCode ?? 'any'}</span>
                    </td>
                    <td style={{ fontSize: 12, color: 'var(--ts-text-secondary)' }}>
                      {s.config.adapter ?? '—'}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        onClick={() => void toggleSource(s)}
                        className={`ts-btn ts-btn-sm ${s.isActive ? 'ts-btn-danger' : 'ts-btn-success'}`}
                      >
                        {s.isActive ? 'Disable' : 'Enable'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <form onSubmit={(e) => void createSource(e)}>
            <h4 style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>Add a CSV data source</h4>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: 12,
                marginBottom: 12,
              }}
            >
              <div>
                <label className="ts-label">Code</label>
                <input
                  name="code"
                  required
                  pattern="[A-Z][A-Z0-9_]{1,39}"
                  className="ts-input"
                  placeholder="e.g. NSE_BHAVCOPY"
                />
              </div>
              <div>
                <label className="ts-label">Name</label>
                <input name="name" required className="ts-input" placeholder="e.g. NSE Bhavcopy EOD" />
              </div>
              <div>
                <label className="ts-label">Exchange</label>
                <input name="exchangeCode" pattern="[A-Z]{2,8}" className="ts-input" placeholder="NSE" />
              </div>
              <div>
                <label className="ts-label">Adapter</label>
                <select name="adapter" className="ts-select">
                  {ADAPTERS.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <button type="submit" className="ts-btn ts-btn-primary">
              Add source
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
