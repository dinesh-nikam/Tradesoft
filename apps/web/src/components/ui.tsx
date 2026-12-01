import type { ReactNode } from 'react';

// Shared presentation primitives. They carry no data logic: every figure a caller passes is already
// resolved from the API, and a missing value renders as an em dash rather than a substitute.

export const DASH = '—';

export function formatPrice(value: string | number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || value === '') return DASH;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n.toFixed(digits) : DASH;
}

export function formatPct(value: string | number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || value === '') return DASH;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return DASH;
  return `${n > 0 ? '+' : ''}${n.toFixed(digits)}%`;
}

export function formatRatio(value: string | number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || value === '') return DASH;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? `${n.toFixed(digits)} : 1` : DASH;
}

export function formatVolume(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return DASH;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return DASH;
  if (n >= 1_00_00_000) return `${(n / 1_00_00_000).toFixed(2)} Cr`;
  if (n >= 1_00_000) return `${(n / 1_00_000).toFixed(2)} L`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

/** A session date from the API (`YYYY-MM-DD`) shown as `13 Mar 2026`; never uses the client's clock. */
export function formatSessionDate(value: string | null | undefined): string {
  if (!value) return DASH;
  const [y, m, d] = value.split('-').map(Number);
  if (!y || !m || !d) return value;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d} ${months[m - 1]} ${y}`;
}

export function changeColor(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'var(--ts-text-muted)';
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n === 0) return 'var(--ts-text-secondary)';
  return n > 0 ? 'var(--ts-bullish)' : 'var(--ts-bearish)';
}

export function PageHeader({
  icon,
  title,
  subtitle,
  badge,
  actions,
}: {
  icon?: ReactNode;
  title: string;
  subtitle?: string;
  badge?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        flexWrap: 'wrap',
        gap: 12,
      }}
    >
      <div style={{ minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {icon}
          <h2 className="ts-page-title" style={{ margin: 0 }}>
            {title}
          </h2>
          {badge}
        </div>
        {subtitle && (
          <p
            style={{
              color: 'var(--ts-text-secondary)',
              fontSize: 13,
              margin: '4px 0 0 0',
              maxWidth: 720,
              lineHeight: 1.5,
            }}
          >
            {subtitle}
          </p>
        )}
      </div>
      {actions && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{actions}</div>}
    </div>
  );
}

/** The age and completeness of the session behind every figure on the screen. */
export function DataAgeBadge({
  asOfDate,
  isComplete,
  updatedAt,
}: {
  asOfDate: string | null | undefined;
  isComplete?: boolean | null;
  updatedAt?: string | null;
}) {
  const hasSession = asOfDate !== null && asOfDate !== undefined;
  const completenessKnown = typeof isComplete === 'boolean';
  const tone = !hasSession
    ? {
        bg: 'var(--ts-bg-surface-secondary)',
        border: 'var(--ts-border-medium)',
        fg: 'var(--ts-text-secondary)',
      }
    : isComplete === false
      ? { bg: 'var(--ts-warning-bg)', border: 'var(--ts-warning-border)', fg: 'var(--ts-warning)' }
      : { bg: 'var(--ts-primary-bg)', border: 'var(--ts-border-medium)', fg: 'var(--ts-primary)' };
  const label = !hasSession
    ? 'NO SESSION DATA'
    : completenessKnown
      ? `${isComplete ? 'COMPLETE' : 'PARTIAL'} EOD · ${formatSessionDate(asOfDate)}`
      : `EOD · ${formatSessionDate(asOfDate)}`;
  return (
    <span
      className="ts-badge"
      style={{
        backgroundColor: tone.bg,
        border: `1px solid ${tone.border}`,
        color: tone.fg,
        fontSize: 10,
        letterSpacing: '0.04em',
      }}
      title={
        hasSession
          ? `Every figure on this screen is the ${formatSessionDate(asOfDate)} end-of-day session${
              updatedAt ? `, last computed ${new Date(updatedAt).toLocaleString()}` : ''
            }. This is not live intraday data.`
          : 'No end-of-day session has been processed for this exchange yet.'
      }
    >
      {label}
    </span>
  );
}

export function EmptyState({
  title,
  detail,
  action,
}: {
  title: string;
  detail?: string;
  action?: ReactNode;
}) {
  return (
    <div
      className="ts-card"
      style={{ padding: 32, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 8 }}
      role="status"
    >
      <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--ts-text-primary)' }}>{title}</div>
      {detail && (
        <div style={{ fontSize: 12, color: 'var(--ts-text-secondary)', maxWidth: 520, margin: '0 auto' }}>
          {detail}
        </div>
      )}
      {action && <div style={{ marginTop: 6 }}>{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="ts-alert ts-alert-error" role="alert" style={{ alignItems: 'center', gap: 12 }}>
      <div style={{ flex: 1, fontSize: 13 }}>{message}</div>
      {onRetry && (
        <button type="button" className="ts-btn ts-btn-secondary ts-btn-sm" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function SkeletonRows({ rows = 5, columns = 6 }: { rows?: number; columns?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, r) => (
        <tr key={r} aria-hidden="true">
          {Array.from({ length: columns }, (_, c) => (
            <td key={c}>
              <div
                style={{
                  height: 10,
                  width: c === 0 ? '55%' : '80%',
                  borderRadius: 3,
                  backgroundColor: 'var(--ts-bg-surface-secondary)',
                }}
              />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

export function MetricCard({
  label,
  value,
  detail,
  tone,
}: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  tone?: string;
}) {
  return (
    <div className="ts-metric-card ts-metric-card--panel">
      <span className="ts-metric-label">{label}</span>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <span className="ts-metric-value" style={tone ? { color: tone } : undefined}>
          {value}
        </span>
      </div>
      {detail && (
        <span
          className="ts-metric-detail"
          style={{ fontSize: 11, color: 'var(--ts-text-muted)', lineHeight: 1.4 }}
        >
          {detail}
        </span>
      )}
    </div>
  );
}
