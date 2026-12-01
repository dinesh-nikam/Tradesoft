import type { ReactNode } from 'react';
import { DASH } from '../../components/ui.tsx';
import type { Agent } from './types.ts';

const STATUS_TONES: Record<string, string> = {
  ACTIVE: 'ts-badge-success',
  HEALTHY: 'ts-badge-success',
  SUCCEEDED: 'ts-badge-success',
  SETTLED: 'ts-badge-success',
  REGISTERED: 'ts-badge-info',
  QUEUED: 'ts-badge-info',
  RUNNING: 'ts-badge-info',
  READY: 'ts-badge-info',
  DRAFT: 'ts-badge-neutral',
  UNKNOWN: 'ts-badge-warning',
  DEGRADED: 'ts-badge-warning',
  CANCELLING: 'ts-badge-warning',
  RECONCILIATION_REQUIRED: 'ts-badge-warning',
  PARTIAL: 'ts-badge-warning',
  DISABLED: 'ts-badge-neutral',
  ARCHIVED: 'ts-badge-neutral',
  CANCELLED: 'ts-badge-neutral',
  SKIPPED: 'ts-badge-neutral',
  FAILED: 'ts-badge-danger',
  UNAVAILABLE: 'ts-badge-danger',
  RETRY_WAIT: 'ts-badge-warning',
  PENDING: 'ts-badge-neutral',
};

export function StatusBadge({ status }: { status: string }) {
  return <span className={`ts-badge ${STATUS_TONES[status] ?? 'ts-badge-neutral'}`}>{status}</span>;
}

export function ProviderHealthBadge({ status }: { status: string }) {
  return <StatusBadge status={status} />;
}

export function formatTimestamp(value: string | null | undefined): string {
  if (!value) return DASH;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? `${date.toISOString().replace('T', ' ').slice(0, 19)} UTC` : DASH;
}

export function formatDuration(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  if (value >= 60_000) return `${(value / 60_000).toFixed(1)} min`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)} s`;
  return `${value} ms`;
}

export function formatTokens(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isSafeInteger(value)) return DASH;
  return value.toLocaleString('en-US');
}

export function formatCost(value: string | null | undefined, currency: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return DASH;
  return `${currency ?? 'USD'} ${value}`;
}

export function isStaleTimestamp(value: string | null | undefined, now: number, maxAgeMs: number): boolean {
  if (!value) return true;
  const timestamp = Date.parse(value);
  return !Number.isFinite(timestamp) || now - timestamp > maxAgeMs;
}

export function FreshnessBadge({
  lastCheckedAt,
  now,
  maxAgeMs = 300_000,
}: {
  lastCheckedAt: string | null | undefined;
  now: number;
  maxAgeMs?: number;
}) {
  const stale = isStaleTimestamp(lastCheckedAt, now, maxAgeMs);
  return (
    <span className={`ts-badge ${stale ? 'ts-badge-warning' : 'ts-badge-success'}`}>
      {stale ? 'HEALTH CHECK STALE' : 'HEALTH CHECK FRESH'}
    </span>
  );
}

export function SectionCard({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="ts-card" style={{ padding: 0, overflow: 'hidden' }}>
      <div className="ts-card-header ts-panel-header">
        <div>
          <h3 className="ts-card-title" style={{ margin: 0 }}>
            {title}
          </h3>
          {subtitle && <span className="ts-card-subtitle">{subtitle}</span>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function JsonBlock({ value, label = 'Structured data' }: { value: unknown; label?: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
      <span className="ts-label-tech" style={{ color: 'var(--ts-text-muted)' }}>
        {label}
      </span>
      <pre
        style={{
          margin: 0,
          padding: 12,
          borderRadius: 'var(--ts-radius-sm)',
          border: '1px solid var(--ts-border-subtle)',
          backgroundColor: 'var(--ts-bg-canvas-secondary)',
          color: 'var(--ts-text-secondary)',
          fontFamily: 'var(--ts-font-mono)',
          fontSize: 11,
          lineHeight: 1.55,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
          maxHeight: 320,
          overflow: 'auto',
        }}
      >
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

export function AgentLink({
  agent,
  onNavigate,
  children,
}: {
  agent: Pick<Agent, 'id' | 'name' | 'code'>;
  onNavigate?: ((path: string) => void) | undefined;
  children?: ReactNode;
}) {
  const path = `/agents/${encodeURIComponent(agent.id)}`;
  return (
    <a
      href={path}
      onClick={(event) => {
        if (!onNavigate) return;
        event.preventDefault();
        onNavigate(path);
      }}
      style={{ color: 'var(--ts-primary)', fontWeight: 600, textDecoration: 'none' }}
    >
      {children ?? agent.name}
      <span style={{ display: 'block', color: 'var(--ts-text-muted)', fontSize: 10, fontWeight: 400 }}>
        {agent.code}
      </span>
    </a>
  );
}

export function ExecutionLink({
  executionId,
  onNavigate,
  children,
}: {
  executionId: string;
  onNavigate?: ((path: string) => void) | undefined;
  children?: ReactNode;
}) {
  const path = `/agents/executions?executionId=${encodeURIComponent(executionId)}`;
  return (
    <a
      href={path}
      onClick={(event) => {
        if (!onNavigate) return;
        event.preventDefault();
        onNavigate(path);
      }}
      style={{ color: 'var(--ts-primary)', fontFamily: 'var(--ts-font-mono)', fontSize: 11 }}
    >
      {children ?? executionId}
    </a>
  );
}

export function TextList({ items, emptyText }: { items: readonly string[]; emptyText: string }) {
  if (items.length === 0) return <span style={{ color: 'var(--ts-text-muted)' }}>{emptyText}</span>;
  return (
    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.6 }}>
      {items.map((item, index) => (
        <li key={`${index}-${item}`} style={{ color: 'var(--ts-text-secondary)' }}>
          {item}
        </li>
      ))}
    </ul>
  );
}
