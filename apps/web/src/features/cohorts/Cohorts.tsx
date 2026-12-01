import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { problemMessage, type Api } from '../../lib/api.ts';

const EMPTY = '—';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const STATE_STYLE: CSSProperties = {
  padding: '24px 12px',
  textAlign: 'center',
  color: 'var(--ts-text-tertiary)',
  fontSize: 13,
};

interface Cohort {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  memberCount: number;
}

interface MemberPerformance {
  userId: string;
  displayName: string;
  tradeCount: number;
  winRate: string;
  expectancy: string;
  avgR: string | null;
  maxDrawdown: string;
  profitFactor: string | null;
}

interface CohortReport {
  cohortName: string;
  memberCount: number;
  aggregateTradeCount: number;
  aggregateWinRate: string;
  aggregateExpectancy: string;
  topPerformer: string | null;
  bottomPerformer: string | null;
  members: MemberPerformance[];
  spreadExpectancy: string;
}

type Notice = { tone: 'success' | 'error'; text: string };

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function readArray(value: unknown, ...keys: string[]): unknown[] {
  if (Array.isArray(value)) return value;
  const root = asRecord(value);
  for (const key of keys) {
    const candidate = root[key];
    if (Array.isArray(candidate)) return candidate;
  }
  return [];
}

/** Wire text is copied verbatim; no numeric coercion is applied to money, scores or identifiers. */
function text(source: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return EMPTY;
}

function readDecimal(source: Record<string, unknown>, ...keys: string[]): string {
  return text(source, ...keys);
}

function readNullableText(source: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
}

function readCount(source: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

function readCohort(value: unknown): Cohort | null {
  const root = asRecord(value);
  const nested = asRecord(root.cohort);
  const source = Object.keys(nested).length > 0 ? nested : root;
  const id = text(source, 'id', 'cohortId', 'cohort_id');
  if (id === EMPTY) return null;
  const memberCount = readCount(source, 'memberCount', 'member_count');
  return {
    id,
    name: text(source, 'name', 'cohortName', 'cohort_name'),
    description: text(source, 'description'),
    createdAt: text(source, 'createdAt', 'created_at'),
    memberCount: memberCount ?? (Array.isArray(source.members) ? source.members.length : 0),
  };
}

function readCohorts(value: unknown): Cohort[] {
  return readArray(value, 'items', 'cohorts', 'data')
    .map(readCohort)
    .filter((cohort): cohort is Cohort => cohort !== null);
}

function readMember(value: unknown): MemberPerformance {
  const source = asRecord(value);
  return {
    userId: text(source, 'userId', 'user_id'),
    displayName: text(source, 'displayName', 'display_name', 'name'),
    tradeCount: readCount(source, 'tradeCount', 'trade_count') ?? 0,
    winRate: readDecimal(source, 'winRate', 'win_rate'),
    expectancy: readDecimal(source, 'expectancy'),
    avgR: readNullableText(source, 'avgR', 'avg_r'),
    maxDrawdown: readDecimal(source, 'maxDrawdown', 'max_drawdown'),
    profitFactor: readNullableText(source, 'profitFactor', 'profit_factor'),
  };
}

function readReport(value: unknown): CohortReport {
  const root = asRecord(value);
  const nested = asRecord(root.report);
  const source = Object.keys(nested).length > 0 ? nested : root;
  const members = readArray(source.members ?? root.members, 'items').map(readMember);
  return {
    cohortName: text(source, 'cohortName', 'cohort_name', 'name'),
    memberCount: readCount(source, 'memberCount', 'member_count') ?? members.length,
    aggregateTradeCount: readCount(source, 'aggregateTradeCount', 'aggregate_trade_count') ?? 0,
    aggregateWinRate: readDecimal(source, 'aggregateWinRate', 'aggregate_win_rate'),
    aggregateExpectancy: readDecimal(source, 'aggregateExpectancy', 'aggregate_expectancy'),
    topPerformer: readNullableText(source, 'topPerformer', 'top_performer'),
    bottomPerformer: readNullableText(source, 'bottomPerformer', 'bottom_performer'),
    members,
    spreadExpectancy: readDecimal(source, 'spreadExpectancy', 'spread_expectancy'),
  };
}

function DecimalValue({ value }: { value: string }) {
  const negative = value !== EMPTY && value.trim().startsWith('-');
  return (
    <span className="ts-num" style={negative ? { color: 'var(--ts-bearish-text)' } : undefined}>
      {value}
    </span>
  );
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <dl className="ts-metric-card">
      <dt className="ts-metric-label">{label}</dt>
      <dd className="ts-metric-value">
        {typeof value === 'number' ? value : <DecimalValue value={value} />}
      </dd>
    </dl>
  );
}

/** Coach cohort reporting. Decimal fields are displayed exactly as they arrive from the API. */
export function Cohorts({ api, canWrite }: { api: Api; canWrite: boolean }) {
  const [cohorts, setCohorts] = useState<Cohort[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [report, setReport] = useState<CohortReport | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  const loadCohorts = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      const items = readCohorts(await api.request<unknown>('GET', '/cohorts'));
      setCohorts(items);
      setSelectedId((current) =>
        current !== null && items.some((item) => item.id === current) ? current : (items[0]?.id ?? null),
      );
    } catch (err) {
      setListError(problemMessage(err, 'Cohorts could not be loaded.'));
    } finally {
      setListLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadCohorts();
  }, [loadCohorts]);

  useEffect(() => {
    if (selectedId === null) {
      setReport(null);
      setReportError(null);
      setReportLoading(false);
      return;
    }
    let alive = true;
    setReportLoading(true);
    setReportError(null);
    void (async () => {
      try {
        const next = readReport(
          await api.request<unknown>('GET', `/cohorts/${encodeURIComponent(selectedId)}/report`),
        );
        if (alive) setReport(next);
      } catch (err) {
        if (alive) {
          setReport(null);
          setReportError(problemMessage(err, 'The cohort report could not be loaded.'));
        }
      } finally {
        if (alive) setReportLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [api, selectedId, reloadKey]);

  const createCohort = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim();
    const description = String(data.get('description') ?? '').trim();
    if (name.length === 0) {
      setNotice({ tone: 'error', text: 'A cohort name is required.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const created = await api.request<unknown>('POST', '/cohorts', {
        name,
        description: description.length > 0 ? description : null,
      });
      form.reset();
      await loadCohorts();
      const createdId = readCohort(created)?.id;
      if (createdId !== undefined && createdId !== EMPTY) setSelectedId(createdId);
      setNotice({ tone: 'success', text: `Cohort “${name}” created.` });
    } catch (err) {
      setNotice({ tone: 'error', text: problemMessage(err, 'The cohort could not be created.') });
    } finally {
      setBusy(false);
    }
  };

  const addMember = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (selectedId === null) return;
    const form = event.currentTarget;
    const userId = String(new FormData(form).get('userId') ?? '').trim();
    if (!UUID_PATTERN.test(userId)) {
      setNotice({ tone: 'error', text: 'Enter a valid user UUID.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await api.request('POST', `/cohorts/${encodeURIComponent(selectedId)}/members`, { userId });
      form.reset();
      setReloadKey((key) => key + 1);
      void loadCohorts();
      setNotice({ tone: 'success', text: 'Member added to the cohort.' });
    } catch (err) {
      setNotice({ tone: 'error', text: problemMessage(err, 'The member could not be added.') });
    } finally {
      setBusy(false);
    }
  };

  const selected = cohorts.find((cohort) => cohort.id === selectedId);
  const performerExpectancy = (name: string | null) =>
    name === null
      ? EMPTY
      : (report?.members.find((member) => member.displayName === name)?.expectancy ?? EMPTY);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div>
          <h2 className="ts-page-title" style={{ margin: '0 0 4px 0' }}>
            Cohorts
          </h2>
          <p style={{ color: 'var(--ts-text-secondary)', fontSize: 13, margin: 0 }}>
            Coach cohorts and comparative execution reports. Figures appear exactly as calculated.
          </p>
        </div>
        <span className="ts-badge ts-badge-info">{cohorts.length} Cohorts</span>
      </div>

      {notice && (
        <div
          className={`ts-alert ${notice.tone === 'error' ? 'ts-alert-error' : 'ts-alert-success'}`}
          role={notice.tone === 'error' ? 'alert' : 'status'}
        >
          <div>{notice.text}</div>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
            flex: '1 1 300px',
            minWidth: 280,
            maxWidth: 380,
          }}
        >
          <section className="ts-card">
            <div className="ts-card-header">
              <div>
                <h3 className="ts-card-title">All cohorts</h3>
                <p className="ts-card-subtitle">Select a cohort to load its report</p>
              </div>
              <button
                type="button"
                className="ts-btn ts-btn-secondary ts-btn-sm"
                onClick={() => void loadCohorts()}
                disabled={listLoading}
              >
                Refresh
              </button>
            </div>
            {listError ? (
              <div className="ts-alert ts-alert-error" role="alert">
                {listError}
              </div>
            ) : listLoading ? (
              <div style={STATE_STYLE} role="status">
                Loading cohorts…
              </div>
            ) : cohorts.length === 0 ? (
              <div style={STATE_STYLE}>
                No cohorts yet. {canWrite ? 'Create one below to get started.' : ''}
              </div>
            ) : (
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
                {cohorts.map((cohort) => {
                  const active = cohort.id === selectedId;
                  return (
                    <li key={cohort.id}>
                      <button
                        type="button"
                        aria-current={active ? 'true' : undefined}
                        onClick={() => setSelectedId(cohort.id)}
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 5,
                          padding: '10px 12px',
                          borderRadius: 'var(--ts-radius-md)',
                          border: `1px solid ${active ? 'var(--ts-primary-border)' : 'var(--ts-border-subtle)'}`,
                          backgroundColor: active ? 'var(--ts-primary-bg)' : 'var(--ts-bg-surface)',
                          color: 'var(--ts-text-primary)',
                          cursor: 'pointer',
                        }}
                      >
                        <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                          <span style={{ fontSize: 13, fontWeight: 600 }}>{cohort.name}</span>
                          <span className="ts-badge ts-badge-neutral">{cohort.memberCount} members</span>
                        </span>
                        {cohort.description !== EMPTY && (
                          <span style={{ fontSize: 12, color: 'var(--ts-text-secondary)' }}>
                            {cohort.description}
                          </span>
                        )}
                        <span
                          style={{
                            fontFamily: 'var(--ts-font-mono)',
                            fontSize: 10,
                            color: 'var(--ts-text-muted)',
                            overflowWrap: 'anywhere',
                          }}
                        >
                          {cohort.id}
                          {cohort.createdAt !== EMPTY ? ` · ${cohort.createdAt}` : ''}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {canWrite && (
            <section className="ts-card">
              <div className="ts-card-header">
                <h3 className="ts-card-title">Create a cohort</h3>
              </div>
              <form onSubmit={(event) => void createCohort(event)} style={{ display: 'grid', gap: 12 }}>
                <div>
                  <label className="ts-label" htmlFor="cohort-name">
                    Name
                  </label>
                  <input id="cohort-name" name="name" className="ts-input" required maxLength={120} />
                </div>
                <div>
                  <label className="ts-label" htmlFor="cohort-description">
                    Description
                  </label>
                  <textarea id="cohort-description" name="description" className="ts-textarea" rows={2} />
                </div>
                <button type="submit" className="ts-btn ts-btn-primary" disabled={busy}>
                  Create cohort
                </button>
              </form>
            </section>
          )}

          {canWrite && selectedId !== null && (
            <section className="ts-card">
              <div className="ts-card-header">
                <div>
                  <h3 className="ts-card-title">Add a member</h3>
                  <p className="ts-card-subtitle">{selected?.name ?? selectedId}</p>
                </div>
              </div>
              <form onSubmit={(event) => void addMember(event)} style={{ display: 'grid', gap: 12 }}>
                <div>
                  <label className="ts-label" htmlFor="cohort-user-id">
                    User ID
                  </label>
                  <input
                    id="cohort-user-id"
                    name="userId"
                    className="ts-input"
                    placeholder="00000000-0000-4000-8000-000000000000"
                    required
                  />
                </div>
                <button type="submit" className="ts-btn ts-btn-primary" disabled={busy}>
                  Add member
                </button>
              </form>
            </section>
          )}

          {!canWrite && (
            <p style={{ color: 'var(--ts-text-tertiary)', fontSize: 12, margin: 0 }}>
              Read-only access: coach:write is required to create cohorts or add members.
            </p>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, flex: '2 1 640px', minWidth: 0 }}>
          {selectedId === null ? (
            <div className="ts-card" style={STATE_STYLE}>
              Select a cohort to view its report.
            </div>
          ) : reportError ? (
            <div className="ts-alert ts-alert-error" role="alert">
              {reportError}
            </div>
          ) : reportLoading ? (
            <div className="ts-card" style={STATE_STYLE} role="status">
              Loading cohort report…
            </div>
          ) : report === null ? (
            <div className="ts-card" style={STATE_STYLE}>
              No report is available for this cohort.
            </div>
          ) : (
            <>
              <section className="ts-card">
                <div className="ts-card-header">
                  <div>
                    <h3 className="ts-card-title">
                      {report.cohortName !== EMPTY ? report.cohortName : (selected?.name ?? 'Cohort report')}
                    </h3>
                    <p className="ts-card-subtitle">Aggregate performance across cohort members</p>
                  </div>
                  <button
                    type="button"
                    className="ts-btn ts-btn-secondary ts-btn-sm"
                    onClick={() => setReloadKey((key) => key + 1)}
                  >
                    Refresh report
                  </button>
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                    gap: 12,
                  }}
                >
                  <Metric label="Members" value={report.memberCount} />
                  <Metric label="Aggregate trades" value={report.aggregateTradeCount} />
                  <Metric label="Aggregate win rate" value={report.aggregateWinRate} />
                  <Metric label="Aggregate expectancy" value={report.aggregateExpectancy} />
                </div>
              </section>

              <section
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                  gap: 12,
                }}
              >
                <article className="ts-metric-card">
                  <span className="ts-metric-label">Top performer</span>
                  <span className="ts-metric-value" style={{ fontSize: 16 }}>
                    {report.topPerformer ?? EMPTY}
                  </span>
                  <span
                    className="ts-metric-detail"
                    style={{ fontSize: 12, color: 'var(--ts-text-secondary)' }}
                  >
                    Expectancy <DecimalValue value={performerExpectancy(report.topPerformer)} />
                  </span>
                </article>
                <article className="ts-metric-card">
                  <span className="ts-metric-label">Bottom performer</span>
                  <span className="ts-metric-value" style={{ fontSize: 16 }}>
                    {report.bottomPerformer ?? EMPTY}
                  </span>
                  <span
                    className="ts-metric-detail"
                    style={{ fontSize: 12, color: 'var(--ts-text-secondary)' }}
                  >
                    Expectancy <DecimalValue value={performerExpectancy(report.bottomPerformer)} />
                  </span>
                </article>
                <article className="ts-metric-card">
                  <span className="ts-metric-label">Expectancy spread</span>
                  <span className="ts-metric-value">
                    <DecimalValue value={report.spreadExpectancy} />
                  </span>
                  <span
                    className="ts-metric-detail"
                    style={{ fontSize: 12, color: 'var(--ts-text-secondary)' }}
                  >
                    Top minus bottom
                  </span>
                </article>
              </section>

              <section className="ts-card">
                <div className="ts-card-header">
                  <div>
                    <h3 className="ts-card-title">Member performance</h3>
                    <p className="ts-card-subtitle">Decimal values are shown verbatim</p>
                  </div>
                </div>
                <div className="ts-table-container">
                  <table className="ts-table">
                    <thead>
                      <tr>
                        <th>Member</th>
                        <th>User ID</th>
                        <th style={{ textAlign: 'right' }}>Trades</th>
                        <th style={{ textAlign: 'right' }}>Win rate</th>
                        <th style={{ textAlign: 'right' }}>Expectancy</th>
                        <th style={{ textAlign: 'right' }}>Avg R</th>
                        <th style={{ textAlign: 'right' }}>Max drawdown</th>
                        <th style={{ textAlign: 'right' }}>Profit factor</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.members.length === 0 ? (
                        <tr>
                          <td colSpan={8} style={STATE_STYLE}>
                            No cohort members have completed trades yet.
                          </td>
                        </tr>
                      ) : (
                        report.members.map((member) => (
                          <tr key={member.userId !== EMPTY ? member.userId : member.displayName}>
                            <td style={{ fontWeight: 600, color: 'var(--ts-text-primary)' }}>
                              {member.displayName}
                              {member.displayName === report.topPerformer && (
                                <span className="ts-badge ts-badge-success" style={{ marginLeft: 6 }}>
                                  Top
                                </span>
                              )}
                              {member.displayName === report.bottomPerformer && (
                                <span className="ts-badge ts-badge-danger" style={{ marginLeft: 6 }}>
                                  Bottom
                                </span>
                              )}
                            </td>
                            <td
                              style={{
                                fontFamily: 'var(--ts-font-mono)',
                                fontSize: 11,
                                color: 'var(--ts-text-secondary)',
                                overflowWrap: 'anywhere',
                              }}
                            >
                              {member.userId}
                            </td>
                            <td className="ts-num" style={{ textAlign: 'right' }}>
                              {member.tradeCount}
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <DecimalValue value={member.winRate} />
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <DecimalValue value={member.expectancy} />
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <DecimalValue value={member.avgR ?? EMPTY} />
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <DecimalValue value={member.maxDrawdown} />
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <DecimalValue value={member.profitFactor ?? EMPTY} />
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
