import React, { useCallback, useEffect, useState } from 'react';
import { problemMessage, type Api } from '../../lib/api.ts';
import { IconAudit, IconSearch } from '../../components/icons.tsx';

interface AuditEvent {
  id: string;
  occurredAt: string;
  actorType: string;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  metadata: unknown;
  correlationId: string | null;
}

interface SecurityEvent {
  id: string;
  occurredAt: string;
  eventType: string;
  severity: string;
  userId: string | null;
  clientIp: string | null;
  details: unknown;
  correlationId: string | null;
}

interface VerifyResponse {
  verified: boolean;
  eventCount?: number;
  brokenChainAt?: string;
  reason?: string;
}

export function Audit({ api }: { api: Api }) {
  const [tab, setTab] = useState<'audit' | 'security'>('audit');
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [securityEvents, setSecurityEvents] = useState<SecurityEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [filterAction, setFilterAction] = useState('');
  const [filterEntityType, setFilterEntityType] = useState('');
  const [selectedEvent, setSelectedEvent] = useState<AuditEvent | SecurityEvent | null>(null);

  // Verification state
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyResponse | null>(null);

  const loadAuditEvents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (filterAction) params.set('action', filterAction);
      if (filterEntityType) params.set('entityType', filterEntityType);
      const res = await api.request<{ data: AuditEvent[] }>(
        'GET',
        `/admin/audit-events${params.toString() ? `?${params.toString()}` : ''}`,
      );
      setAuditEvents(res.data);
    } catch (err) {
      setError(problemMessage(err, 'Failed to load audit events'));
    } finally {
      setLoading(false);
    }
  }, [api, filterAction, filterEntityType]);

  const loadSecurityEvents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.request<{ data: SecurityEvent[] }>('GET', '/admin/security-events');
      setSecurityEvents(res.data);
    } catch (err) {
      setError(problemMessage(err, 'Failed to load security events'));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (tab === 'audit') {
      void loadAuditEvents();
    } else {
      void loadSecurityEvents();
    }
  }, [tab, loadAuditEvents, loadSecurityEvents]);

  const handleVerifyChain = async () => {
    setVerifying(true);
    try {
      const res = await api.request<VerifyResponse>('GET', '/admin/audit-events/verify');
      setVerifyResult(res);
    } catch (err) {
      setVerifyResult({
        verified: false,
        reason: err instanceof Error ? err.message : 'Verification failed',
      });
    } finally {
      setVerifying(false);
    }
  };

  const getSeverityBadge = (severity: string) => {
    switch (severity.toUpperCase()) {
      case 'CRITICAL':
      case 'HIGH':
        return 'ts-badge-danger';
      case 'WARN':
      case 'WARNING':
        return 'ts-badge-warning';
      case 'INFO':
        return 'ts-badge-info';
      default:
        return 'ts-badge-neutral';
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Top Banner & Header */}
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
          gap: 16,
        }}
      >
        <div style={{ position: 'relative', zIndex: 1, maxWidth: 640 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
            <IconAudit size={24} style={{ color: 'var(--ts-primary)' }} />
            <h2 className="ts-page-title" style={{ margin: 0 }}>
              Audit & Cryptographic Security Log
            </h2>
          </div>
          <p style={{ color: 'var(--ts-text-secondary)', fontSize: 13, margin: 0 }}>
            Tamper-evident audit trail backed by SHA-256 HMAC cryptographic chain verification (D-05-17).
          </p>
        </div>

        {/* Cryptographic Chain Integrity Card */}
        <div
          style={{
            position: 'relative',
            zIndex: 1,
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            padding: '10px 16px',
            borderRadius: 'var(--ts-radius-md)',
            backgroundColor: 'var(--ts-bg-surface-elevated)',
            border: '1px solid var(--ts-border-subtle)',
            backdropFilter: 'blur(8px)',
          }}
        >
          <div>
            <div className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
              Chain Integrity
            </div>
            <div style={{ fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
              {verifyResult ? (
                verifyResult.verified ? (
                  <span style={{ color: 'var(--ts-bullish)' }}>Cryptographically Valid</span>
                ) : (
                  <span style={{ color: 'var(--ts-bearish)' }}>Chain Mismatch</span>
                )
              ) : (
                <span style={{ color: 'var(--ts-text-tertiary)' }}>Unverified in session</span>
              )}
            </div>
          </div>
          <button
            type="button"
            className="ts-btn ts-btn-secondary ts-btn-sm"
            onClick={() => void handleVerifyChain()}
            disabled={verifying}
            style={{ minWidth: 100 }}
          >
            {verifying ? 'Verifying…' : 'Verify Chain'}
          </button>
        </div>
      </div>

      {error && (
        <div className="ts-alert ts-alert-error" role="status">
          {error}
        </div>
      )}

      {/* Tabs & Filter Bar */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <nav aria-label="Audit views" className="ts-tab-bar">
          <button
            type="button"
            className={`ts-tab-item ${tab === 'audit' ? 'ts-tab-item-active' : ''}`}
            onClick={() => setTab('audit')}
          >
            System Audit Trail ({auditEvents.length})
          </button>
          <button
            type="button"
            className={`ts-tab-item ${tab === 'security' ? 'ts-tab-item-active' : ''}`}
            onClick={() => setTab('security')}
          >
            Security Events ({securityEvents.length})
          </button>
        </nav>

        {tab === 'audit' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ position: 'relative' }}>
              <input
                type="search"
                placeholder="Filter by action…"
                value={filterAction}
                onChange={(e) => setFilterAction(e.target.value)}
                className="ts-input"
                style={{ paddingLeft: 28, fontSize: 12, height: 32, width: 180 }}
              />
              <span
                style={{
                  position: 'absolute',
                  left: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--ts-text-tertiary)',
                  pointerEvents: 'none',
                }}
              >
                <IconSearch size={14} />
              </span>
            </div>
            <input
              type="text"
              placeholder="Filter by entity…"
              value={filterEntityType}
              onChange={(e) => setFilterEntityType(e.target.value)}
              className="ts-input"
              style={{ fontSize: 12, height: 32, width: 140 }}
            />
            <button
              type="button"
              className="ts-btn ts-btn-secondary ts-btn-sm"
              onClick={() => void loadAuditEvents()}
            >
              Reload
            </button>
          </div>
        )}
      </div>

      {/* Data Table */}
      <div className="ts-table-container">
        {loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--ts-text-secondary)' }}>
            <div className="ts-live-dot" style={{ margin: '0 auto 12px auto' }} />
            Loading cryptographic logs…
          </div>
        ) : tab === 'audit' ? (
          <table className="ts-table">
            <thead>
              <tr>
                <th>Timestamp (UTC)</th>
                <th>Action</th>
                <th>Entity Type</th>
                <th>Entity ID</th>
                <th>Actor</th>
                <th>Correlation</th>
                <th style={{ textAlign: 'right' }}>Payload</th>
              </tr>
            </thead>
            <tbody>
              {auditEvents.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', padding: 32, color: 'var(--ts-text-muted)' }}>
                    No audit records matching filter criteria.
                  </td>
                </tr>
              ) : (
                auditEvents.map((ev) => (
                  <tr key={ev.id}>
                    <td className="tabular-nums" style={{ fontSize: 12 }}>
                      {ev.occurredAt.slice(0, 19).replace('T', ' ')}
                    </td>
                    <td>
                      <span
                        className="ts-badge ts-badge-info"
                        style={{ fontFamily: 'var(--ts-font-mono)', fontSize: 11 }}
                      >
                        {ev.action}
                      </span>
                    </td>
                    <td style={{ color: 'var(--ts-text-secondary)', fontSize: 12 }}>{ev.entityType}</td>
                    <td
                      className="tabular-nums"
                      style={{
                        maxWidth: 160,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        fontSize: 12,
                      }}
                      title={ev.entityId}
                    >
                      {ev.entityId}
                    </td>
                    <td style={{ fontSize: 12 }}>
                      <span style={{ color: 'var(--ts-text-secondary)' }}>{ev.actorType}:</span>{' '}
                      <span className="tabular-nums">
                        {ev.actorUserId ? ev.actorUserId.slice(0, 8) : 'system'}
                      </span>
                    </td>
                    <td
                      className="tabular-nums"
                      style={{
                        fontSize: 11,
                        color: 'var(--ts-text-muted)',
                        maxWidth: 100,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                      title={ev.correlationId ?? undefined}
                    >
                      {ev.correlationId ? ev.correlationId.slice(0, 8) : '—'}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="ts-btn ts-btn-secondary ts-btn-sm"
                        style={{ padding: '2px 8px', fontSize: 11 }}
                        onClick={() => setSelectedEvent(ev)}
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        ) : (
          <table className="ts-table">
            <thead>
              <tr>
                <th>Timestamp (UTC)</th>
                <th>Event Type</th>
                <th>Severity</th>
                <th>Client IP</th>
                <th>User ID</th>
                <th>Correlation</th>
                <th style={{ textAlign: 'right' }}>Details</th>
              </tr>
            </thead>
            <tbody>
              {securityEvents.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', padding: 32, color: 'var(--ts-text-muted)' }}>
                    No security incidents recorded.
                  </td>
                </tr>
              ) : (
                securityEvents.map((ev) => (
                  <tr key={ev.id}>
                    <td className="tabular-nums" style={{ fontSize: 12 }}>
                      {ev.occurredAt.slice(0, 19).replace('T', ' ')}
                    </td>
                    <td>
                      <span style={{ fontWeight: 600, fontSize: 12 }}>{ev.eventType}</span>
                    </td>
                    <td>
                      <span className={`ts-badge ${getSeverityBadge(ev.severity)}`}>{ev.severity}</span>
                    </td>
                    <td className="tabular-nums" style={{ fontSize: 12 }}>
                      {ev.clientIp ?? '—'}
                    </td>
                    <td className="tabular-nums" style={{ fontSize: 12 }}>
                      {ev.userId ? ev.userId.slice(0, 8) : '—'}
                    </td>
                    <td
                      className="tabular-nums"
                      style={{
                        fontSize: 11,
                        color: 'var(--ts-text-muted)',
                        maxWidth: 100,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                      title={ev.correlationId ?? undefined}
                    >
                      {ev.correlationId ? ev.correlationId.slice(0, 8) : '—'}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="ts-btn ts-btn-secondary ts-btn-sm"
                        style={{ padding: '2px 8px', fontSize: 11 }}
                        onClick={() => setSelectedEvent(ev)}
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>

      {/* Detail Inspector Modal */}
      {selectedEvent && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'var(--ts-overlay)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100,
            padding: 20,
          }}
          onClick={() => setSelectedEvent(null)}
        >
          <div
            className="ts-card"
            style={{
              width: '100%',
              maxWidth: 680,
              maxHeight: '85vh',
              overflowY: 'auto',
              backgroundColor: 'var(--ts-bg-surface-elevated)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ts-card-header">
              <div>
                <h3 className="ts-card-title">
                  {'action' in selectedEvent
                    ? `Audit Event: ${selectedEvent.action}`
                    : `Security Event: ${selectedEvent.eventType}`}
                </h3>
                <span className="ts-card-subtitle tabular-nums">
                  ID: {selectedEvent.id} | Occurred: {selectedEvent.occurredAt}
                </span>
              </div>
              <button
                type="button"
                className="ts-btn ts-btn-secondary ts-btn-sm"
                onClick={() => setSelectedEvent(null)}
              >
                Close
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {'action' in selectedEvent ? (
                <>
                  <div>
                    <label className="ts-label">Entity Details</label>
                    <div
                      style={{
                        padding: '8px 12px',
                        backgroundColor: 'var(--ts-bg-input)',
                        borderRadius: 'var(--ts-radius-md)',
                        fontSize: 12,
                        fontFamily: 'var(--ts-font-mono)',
                      }}
                    >
                      Type: {selectedEvent.entityType} | ID: {selectedEvent.entityId}
                    </div>
                  </div>

                  {selectedEvent.before !== undefined && selectedEvent.before !== null && (
                    <div>
                      <label className="ts-label">Before State</label>
                      <pre
                        style={{
                          margin: 0,
                          padding: 12,
                          backgroundColor: 'var(--ts-bg-input)',
                          borderRadius: 'var(--ts-radius-md)',
                          fontSize: 12,
                          fontFamily: 'var(--ts-font-mono)',
                          overflowX: 'auto',
                          color: 'var(--ts-bearish-text)',
                        }}
                      >
                        {JSON.stringify(selectedEvent.before, null, 2)}
                      </pre>
                    </div>
                  )}

                  {selectedEvent.after !== undefined && selectedEvent.after !== null && (
                    <div>
                      <label className="ts-label">After State</label>
                      <pre
                        style={{
                          margin: 0,
                          padding: 12,
                          backgroundColor: 'var(--ts-bg-input)',
                          borderRadius: 'var(--ts-radius-md)',
                          fontSize: 12,
                          fontFamily: 'var(--ts-font-mono)',
                          overflowX: 'auto',
                          color: 'var(--ts-bullish-text)',
                        }}
                      >
                        {JSON.stringify(selectedEvent.after, null, 2)}
                      </pre>
                    </div>
                  )}

                  {selectedEvent.metadata !== undefined && selectedEvent.metadata !== null && (
                    <div>
                      <label className="ts-label">Metadata</label>
                      <pre
                        style={{
                          margin: 0,
                          padding: 12,
                          backgroundColor: 'var(--ts-bg-input)',
                          borderRadius: 'var(--ts-radius-md)',
                          fontSize: 12,
                          fontFamily: 'var(--ts-font-mono)',
                          overflowX: 'auto',
                          color: 'var(--ts-text-secondary)',
                        }}
                      >
                        {JSON.stringify(selectedEvent.metadata, null, 2)}
                      </pre>
                    </div>
                  )}
                </>
              ) : (
                <div>
                  <label className="ts-label">Event Details</label>
                  <pre
                    style={{
                      margin: 0,
                      padding: 12,
                      backgroundColor: 'var(--ts-bg-input)',
                      borderRadius: 'var(--ts-radius-md)',
                      fontSize: 12,
                      fontFamily: 'var(--ts-font-mono)',
                      overflowX: 'auto',
                      color: 'var(--ts-text-secondary)',
                    }}
                  >
                    {JSON.stringify(selectedEvent.details, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
