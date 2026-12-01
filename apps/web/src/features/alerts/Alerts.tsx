import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { PageHeader } from '../../components/ui.tsx';
import type { Api } from '../../lib/api.ts';
import { problemMessage } from '../../lib/api.ts';

interface AlertRule {
  id: string;
  userId: string;
  symbol: string;
  condition: string;
  threshold: string;
  isActive: boolean;
  createdAt: string;
}

interface AlertEvent {
  id: string;
  ruleId: string;
  userId: string;
  symbol: string;
  triggeredAt: string;
  payload: Record<string, unknown>;
  acknowledged: boolean;
}

interface InsiderTxn {
  id: string;
  instrumentSymbol: string;
  personName: string;
  personRole: string;
  transactionType: string;
  quantity: string;
  price: string | null;
  transactionDate: string;
  disclosureSource: string | null;
  disclosureUrl: string | null;
}

const CONDITION_KEYS = ['condition', 'ruleCondition', 'rule_condition', 'alertCondition', 'type'];
const THRESHOLD_KEYS = [
  'threshold',
  'thresholdValue',
  'threshold_value',
  'ruleThreshold',
  'rule_threshold',
  'triggerValue',
  'trigger_value',
];
const OBSERVED_KEYS = [
  'observedValue',
  'observed_value',
  'observed',
  'currentValue',
  'current_value',
  'close',
  'price',
  'rsi',
  'rsi14',
  'changePct',
  'change_pct',
  'volume',
  'volumeMultiple',
  'volume_multiple',
  'value',
];
export const BAR_TIME_KEYS = [
  'barTime',
  'bar_time',
  'barTimestamp',
  'bar_timestamp',
  'barAt',
  'bar_at',
  'snapshotAt',
  'snapshot_at',
  'evaluatedAt',
  'evaluated_at',
  'asOf',
  'as_of',
  'timestamp',
  'time',
  'sessionDate',
  'session_date',
];

const DASH = '—';

/** ISO timestamps arrive from the API in UTC; slice them instead of reformatting with the browser's clock. */
function utcStamp(value: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/.exec(value.trim());
  return match ? `${match[1]} ${match[2]} UTC` : value || DASH;
}

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return DASH;
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  return JSON.stringify(value) ?? DASH;
}

/** Reads the first present payload key, including dotted paths, without coercing decimal strings. */
function payloadRaw(payload: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    let value: unknown = payload;
    for (const part of key.split('.')) {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        value = undefined;
        break;
      }
      value = (value as Record<string, unknown>)[part];
    }
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

function payloadText(payload: Record<string, unknown>, keys: readonly string[]): string {
  const value = payloadRaw(payload, keys);
  return value === undefined ? DASH : scalarText(value);
}

export function payloadUtc(payload: Record<string, unknown>, keys: readonly string[]): string {
  const value = payloadRaw(payload, keys);
  return typeof value === 'string' ? utcStamp(value) : DASH;
}

/** A compact, deterministic reading of the JSONB event payload — no implicit money formatting. */
function payloadSummary(payload: Record<string, unknown>): string {
  const entries = Object.entries(payload ?? {});
  if (entries.length === 0) return DASH;
  const head = entries.slice(0, 4).map(([key, value]) => `${key}=${scalarText(value)}`);
  return entries.length > 4 ? `${head.join(' · ')} · +${entries.length - 4}` : head.join(' · ');
}

/** Only http(s) disclosures are rendered as links; other schemes are shown as plain source text. */
function safeHttpUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function BellGlyph() {
  return (
    <svg
      width="26"
      height="26"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ color: 'var(--ts-primary)' }}
    >
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
      <path d="M13.7 21a2 2 0 0 1-3.4 0" />
    </svg>
  );
}

export function Alerts({ api }: { api: Api }) {
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [events, setEvents] = useState<AlertEvent[]>([]);
  const [insider, setInsider] = useState<InsiderTxn[]>([]);
  const [rulesLoading, setRulesLoading] = useState(true);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [insiderLoading, setInsiderLoading] = useState(true);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [insiderError, setInsiderError] = useState<string | null>(null);
  const [evaluateError, setEvaluateError] = useState<string | null>(null);

  const [symbolFilter, setSymbolFilter] = useState('');
  const [appliedSymbol, setAppliedSymbol] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [evaluating, setEvaluating] = useState(false);

  const [symbol, setSymbol] = useState('');
  const [condition, setCondition] = useState('');
  const [threshold, setThreshold] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadRules = useCallback(async () => {
    setRulesLoading(true);
    try {
      const res = await api.request<{ items: AlertRule[] }>('GET', '/alerts');
      setRules(res.items);
      setRulesError(null);
    } catch (e) {
      setRulesError(problemMessage(e, 'Failed to load alert rules'));
    } finally {
      setRulesLoading(false);
    }
  }, [api]);

  const loadEvents = useCallback(async (): Promise<boolean> => {
    setEventsLoading(true);
    try {
      const res = await api.request<{ items: AlertEvent[] }>('GET', '/alerts/events');
      setEvents(res.items);
      setEventsError(null);
      return true;
    } catch (e) {
      setEventsError(problemMessage(e, 'Failed to load alert events'));
      return false;
    } finally {
      setEventsLoading(false);
    }
  }, [api]);

  const loadInsider = useCallback(
    async (filter: string) => {
      setInsiderLoading(true);
      try {
        const trimmed = filter.trim();
        const query = trimmed ? `?symbol=${encodeURIComponent(trimmed)}` : '';
        const res = await api.request<{ items: InsiderTxn[] }>('GET', `/insider${query}`);
        setInsider(res.items);
        setInsiderError(null);
      } catch (e) {
        setInsiderError(problemMessage(e, 'Failed to load insider transactions'));
      } finally {
        setInsiderLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    void Promise.all([loadRules(), loadEvents(), loadInsider('')]);
  }, [loadRules, loadEvents, loadInsider]);

  const refreshAll = async () => {
    setRefreshing(true);
    setNotice(null);
    await Promise.all([loadRules(), loadEvents(), loadInsider(appliedSymbol)]);
    setRefreshing(false);
  };

  const evaluateNow = async () => {
    if (evaluating) return;
    setEvaluating(true);
    setEvaluateError(null);
    setNotice(null);
    try {
      await api.request('POST', '/alerts/evaluate');
      const refreshed = await loadEvents();
      if (refreshed) setNotice('Alert rules evaluated. Events refreshed.');
    } catch (e) {
      setEvaluateError(problemMessage(e, 'Failed to evaluate alert rules'));
    } finally {
      setEvaluating(false);
    }
  };

  const createRule = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const nextSymbol = symbol.trim();
    const nextCondition = condition.trim();
    const nextThreshold = threshold.trim();
    if (!nextSymbol || !nextCondition || !nextThreshold) {
      setFormError('Symbol, condition and threshold are required.');
      return;
    }
    setFormBusy(true);
    setFormError(null);
    setNotice(null);
    try {
      await api.request<AlertRule>('POST', '/alerts', {
        symbol: nextSymbol,
        condition: nextCondition,
        threshold: nextThreshold,
      });
      setSymbol('');
      setCondition('');
      setThreshold('');
      setNotice(`Alert rule created for ${nextSymbol}.`);
      await loadRules();
    } catch (err) {
      setFormError(problemMessage(err, 'Failed to create alert rule'));
    } finally {
      setFormBusy(false);
    }
  };

  const deleteRule = async (rule: AlertRule) => {
    setDeletingId(rule.id);
    setDeleteError(null);
    setNotice(null);
    try {
      await api.request<{ deleted: boolean }>('DELETE', `/alerts/${encodeURIComponent(rule.id)}`);
      setNotice(`Deleted the alert rule for ${rule.symbol}.`);
      await loadRules();
    } catch (err) {
      setDeleteError(problemMessage(err, `Failed to delete the alert rule for ${rule.symbol}`));
    } finally {
      setDeletingId(null);
    }
  };

  const applyFilter = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const next = symbolFilter.trim();
    setAppliedSymbol(next);
    void loadInsider(next);
  };

  const clearFilter = () => {
    setSymbolFilter('');
    setAppliedSymbol('');
    void loadInsider('');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20, padding: 20 }}>
      <PageHeader
        icon={<BellGlyph />}
        title="Alerts & Insider"
        subtitle="Price rules, triggered events and disclosed insider transactions. Values are shown exactly as stored."
        badge={
          <span className="ts-badge ts-badge-info" style={{ fontFamily: 'var(--ts-font-mono)' }}>
            {rules.length} RULE{rules.length === 1 ? '' : 'S'}
          </span>
        }
        actions={
          <button
            type="button"
            className="ts-btn ts-btn-secondary"
            onClick={() => void refreshAll()}
            disabled={refreshing}
          >
            {refreshing ? 'Refreshing…' : 'Refresh all'}
          </button>
        }
      />

      {notice && (
        <p className="ts-alert ts-alert-success" role="status" aria-live="polite">
          {notice}
        </p>
      )}
      {formError && (
        <p className="ts-alert ts-alert-error" role="alert">
          {formError}
        </p>
      )}
      {deleteError && (
        <p className="ts-alert ts-alert-error" role="alert">
          {deleteError}
        </p>
      )}

      <section className="ts-card" aria-labelledby="alerts-create-heading">
        <div className="ts-card-header">
          <div>
            <h3 className="ts-card-title" id="alerts-create-heading">
              Create Alert Rule
            </h3>
            <div className="ts-card-subtitle">
              Thresholds are decimal strings; the stored precision is preserved verbatim.
            </div>
          </div>
        </div>
        <form onSubmit={(e) => void createRule(e)}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: 12,
              alignItems: 'end',
            }}
          >
            <div>
              <label className="ts-label" htmlFor="alert-symbol">
                Symbol
              </label>
              <input
                className="ts-input"
                id="alert-symbol"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                placeholder="e.g. RELIANCE"
                autoComplete="off"
              />
            </div>
            <div>
              <label className="ts-label" htmlFor="alert-condition">
                Condition
              </label>
              <input
                className="ts-input"
                id="alert-condition"
                value={condition}
                onChange={(e) => setCondition(e.target.value)}
                placeholder="e.g. CROSS_ABOVE"
                autoComplete="off"
              />
            </div>
            <div>
              <label className="ts-label" htmlFor="alert-threshold">
                Threshold
              </label>
              <input
                className="ts-input ts-num"
                id="alert-threshold"
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                placeholder="e.g. 2450.5000"
                inputMode="decimal"
                autoComplete="off"
              />
            </div>
            <button className="ts-btn ts-btn-primary" type="submit" disabled={formBusy}>
              {formBusy ? 'Creating…' : 'Create rule'}
            </button>
          </div>
        </form>
      </section>

      <section className="ts-card" aria-labelledby="alerts-rules-heading">
        <div className="ts-card-header">
          <h3 className="ts-card-title" id="alerts-rules-heading">
            Alert Rules
          </h3>
        </div>
        {rulesError && (
          <p className="ts-alert ts-alert-error" role="alert">
            {rulesError}
          </p>
        )}
        <div className="ts-table-container" aria-busy={rulesLoading}>
          <table className="ts-table">
            <caption className="ts-label-tech" style={{ padding: '8px 14px', textAlign: 'left' }}>
              Rules ordered by creation time, newest first
            </caption>
            <thead>
              <tr>
                <th scope="col">Symbol</th>
                <th scope="col">Condition</th>
                <th scope="col">Threshold</th>
                <th scope="col">Active</th>
                <th scope="col">Created (UTC)</th>
                <th scope="col">
                  <span className="ts-label-tech">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rulesLoading ? (
                <tr>
                  <td colSpan={6} role="status">
                    Loading alert rules…
                  </td>
                </tr>
              ) : rules.length === 0 ? (
                <tr>
                  <td colSpan={6}>No alert rules yet. Create one above.</td>
                </tr>
              ) : (
                rules.map((rule) => (
                  <tr key={rule.id}>
                    <td className="ts-num">{rule.symbol}</td>
                    <td>{rule.condition}</td>
                    <td className="ts-num">{rule.threshold}</td>
                    <td>
                      <span className={`ts-badge ${rule.isActive ? 'ts-badge-success' : 'ts-badge-warning'}`}>
                        {rule.isActive ? 'Active' : 'Paused'}
                      </span>
                    </td>
                    <td className="ts-num" title={rule.createdAt}>
                      {utcStamp(rule.createdAt)}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="ts-btn ts-btn-secondary ts-btn-sm"
                        aria-label={`Delete alert rule for ${rule.symbol}`}
                        onClick={() => void deleteRule(rule)}
                        disabled={deletingId === rule.id}
                      >
                        {deletingId === rule.id ? 'Deleting…' : 'Delete'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="ts-card" aria-labelledby="alerts-events-heading">
        <div className="ts-card-header">
          <div>
            <h3 className="ts-card-title" id="alerts-events-heading">
              Triggered Events
            </h3>
            <div className="ts-card-subtitle">
              Evaluation reads stored indicator snapshots and never places an order.
            </div>
          </div>
          <button
            type="button"
            className="ts-btn ts-btn-secondary"
            onClick={() => void evaluateNow()}
            disabled={evaluating}
            aria-busy={evaluating}
            aria-controls="alerts-events-table"
            aria-describedby={evaluateError ? 'alerts-evaluate-error' : undefined}
          >
            {evaluating ? 'Evaluating…' : 'Evaluate now'}
          </button>
        </div>
        {evaluateError && (
          <p className="ts-alert ts-alert-error" role="alert" id="alerts-evaluate-error">
            {evaluateError}
          </p>
        )}
        {eventsError && (
          <p className="ts-alert ts-alert-error" role="alert">
            {eventsError}
          </p>
        )}
        <div className="ts-table-container" aria-busy={eventsLoading || evaluating}>
          <table className="ts-table" id="alerts-events-table">
            <caption className="ts-label-tech" style={{ padding: '8px 14px', textAlign: 'left' }}>
              Most recent 100 events, newest first
            </caption>
            <thead>
              <tr>
                <th scope="col">Symbol</th>
                <th scope="col">Triggered (UTC)</th>
                <th scope="col">Acknowledged</th>
                <th scope="col">Condition</th>
                <th scope="col">Threshold</th>
                <th scope="col">Observed</th>
                <th scope="col">Bar time (UTC)</th>
                <th scope="col">Payload summary</th>
              </tr>
            </thead>
            <tbody>
              {eventsLoading ? (
                <tr>
                  <td colSpan={8} role="status">
                    Loading alert events…
                  </td>
                </tr>
              ) : events.length === 0 ? (
                <tr>
                  <td colSpan={8}>No alert events have been triggered.</td>
                </tr>
              ) : (
                events.map((event) => (
                  <tr key={event.id}>
                    <td className="ts-num">{event.symbol}</td>
                    <td className="ts-num" title={event.triggeredAt}>
                      {utcStamp(event.triggeredAt)}
                    </td>
                    <td>
                      <span
                        className={`ts-badge ${event.acknowledged ? 'ts-badge-success' : 'ts-badge-warning'}`}
                      >
                        {event.acknowledged ? 'Yes' : 'No'}
                      </span>
                    </td>
                    <td>{payloadText(event.payload, CONDITION_KEYS)}</td>
                    <td className="ts-num">{payloadText(event.payload, THRESHOLD_KEYS)}</td>
                    <td className="ts-num">{payloadText(event.payload, OBSERVED_KEYS)}</td>
                    <td className="ts-num">{payloadUtc(event.payload, BAR_TIME_KEYS)}</td>
                    <td
                      className="ts-num"
                      style={{ maxWidth: 520, overflowWrap: 'anywhere', fontSize: 12 }}
                      title={JSON.stringify(event.payload)}
                    >
                      {payloadSummary(event.payload)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="ts-card" aria-labelledby="alerts-insider-heading">
        <div className="ts-card-header">
          <div>
            <h3 className="ts-card-title" id="alerts-insider-heading">
              Insider Transactions
            </h3>
            <div className="ts-card-subtitle">Disclosed transactions are read-only.</div>
          </div>
          <form
            onSubmit={applyFilter}
            style={{ display: 'flex', alignItems: 'end', gap: 8, flexWrap: 'wrap' }}
          >
            <div>
              <label className="ts-label" htmlFor="insider-symbol-filter">
                Symbol filter
              </label>
              <input
                className="ts-input"
                id="insider-symbol-filter"
                value={symbolFilter}
                onChange={(e) => setSymbolFilter(e.target.value)}
                placeholder="All symbols"
                autoComplete="off"
              />
            </div>
            <button className="ts-btn ts-btn-secondary" type="submit" disabled={insiderLoading}>
              Apply
            </button>
            <button
              className="ts-btn ts-btn-secondary"
              type="button"
              onClick={clearFilter}
              disabled={insiderLoading || appliedSymbol === ''}
            >
              Clear
            </button>
          </form>
        </div>
        {insiderError && (
          <p className="ts-alert ts-alert-error" role="alert">
            {insiderError}
          </p>
        )}
        <div className="ts-table-container" aria-busy={insiderLoading}>
          <table className="ts-table">
            <caption className="ts-label-tech" style={{ padding: '8px 14px', textAlign: 'left' }}>
              {appliedSymbol ? `Disclosures for ${appliedSymbol}` : 'All disclosures, newest first'}
            </caption>
            <thead>
              <tr>
                <th scope="col">Symbol</th>
                <th scope="col">Person</th>
                <th scope="col">Role</th>
                <th scope="col">Type</th>
                <th scope="col">Quantity</th>
                <th scope="col">Price</th>
                <th scope="col">Date</th>
                <th scope="col">Source</th>
              </tr>
            </thead>
            <tbody>
              {insiderLoading ? (
                <tr>
                  <td colSpan={8} role="status">
                    Loading insider transactions…
                  </td>
                </tr>
              ) : insider.length === 0 ? (
                <tr>
                  <td colSpan={8}>
                    {appliedSymbol
                      ? `No insider transactions found for ${appliedSymbol}.`
                      : 'No insider transactions recorded.'}
                  </td>
                </tr>
              ) : (
                insider.map((txn) => {
                  const href = safeHttpUrl(txn.disclosureUrl);
                  const tone =
                    txn.transactionType === 'BUY'
                      ? 'ts-badge-success'
                      : txn.transactionType === 'SELL'
                        ? 'ts-badge-danger'
                        : 'ts-badge-warning';
                  return (
                    <tr key={txn.id}>
                      <td className="ts-num">{txn.instrumentSymbol}</td>
                      <td>{txn.personName}</td>
                      <td>{txn.personRole}</td>
                      <td>
                        <span className={`ts-badge ${tone}`}>{txn.transactionType}</span>
                      </td>
                      <td className="ts-num">{txn.quantity}</td>
                      <td className="ts-num">{txn.price ?? DASH}</td>
                      <td className="ts-num">{txn.transactionDate}</td>
                      <td>
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={txn.disclosureSource ?? txn.disclosureUrl ?? undefined}
                          >
                            {txn.disclosureSource ?? 'Disclosure'} ↗
                          </a>
                        ) : (
                          (txn.disclosureSource ?? DASH)
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
